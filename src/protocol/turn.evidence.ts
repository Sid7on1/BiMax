import path from 'node:path';
import { createHash } from 'node:crypto';
import { engineEvents, type ToolCallEntry } from '../engine/events';
import { normalizeVerificationCommand } from '../core/run.verification';
import { redactForLedger } from '../core/execution.ledger';
import { isEvidenceCommand, isRepoWideEvidenceCommand } from '../mind/epistemic.ledger';
import { hasUncertainPipelineExit } from '../tools/shell.readonly';
import type { CheckSnapshot } from '../outcome/completion.check';
import type { ProviderAccessStatus } from './provider.access';
import { readPaths } from './tool.activity';

interface Verification {
  backgroundRunId?: string;
  repoWide?: boolean;
  checkedFiles?: string[];
  coveredFiles?: string[];
  wrapped?: boolean;
  workspaceRevision?: string;
  command: string;
  ok: boolean;
  problem?: 'failed' | 'empty' | 'missing' | 'changed';
  passes?: number;
  executionGaps?: string[];
  files?: string[];
}

export { requestedVerificationCommand, requestedVerificationCommands } from '../core/run.requirements';

function literal(value: string): string {
  // eslint-disable-next-line no-control-regex -- Replace ASCII control characters before rendering a command or path.
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const width = Math.max(0, ...[...text.matchAll(/`+/g)].map(match => match[0].length)) + 1;
  const ticks = '`'.repeat(width);
  return width === 1 ? ticks + text + ticks : `${ticks} ${text} ${ticks}`;
}

/** Collect the engine's own evidence for the current turn, in event order. */
export function trackTurnEvidence(startedAt: number, recoveredFiles: string[] = [], requested?: string | readonly string[], restored: Verification[] = [], runId?: string,
  events = engineEvents) {
  const required = typeof requested === 'string' ? [requested] : requested ?? [];
  const files = new Set(recoveredFiles);
  const checks = new Map<string, Verification>();
  // An ad hoc probe may have no test-runner receipt. Keep only an exact
  // identity and exit status. A nonzero exit alone need not mean a failing test.
  const diagnostics = new Set<string>();
  const otherExits = new Map<string, number>();
  const commandId = (command: string) => createHash('sha256').update(command).digest('hex');
  // Keep failed post-edit checks across further edits. A different green check
  // does not establish that the original problem went away.
  const unresolved = new Map<string, Verification['problem']>();
  // An input-safety refusal is not a new process result. Keep the reason
  // separate from tool output, even if the original failure preceded the edit.
  const refusedRetries = new Map<string, string>();
  const onRetryBlocked = ({ command, reason }: { command: string; reason: string }) => {
    refusedRetries.set(normalizeVerificationCommand(command), reason);
  };
  // Each failure gets one opportunity, even if another command failed first.
  // Bound the turn as well so varying command strings cannot sustain a loop.
  const offered = new Set<string>();
  let correctionRounds = 0;
  const reminded = new Set<string>();
  let lastCompletionAt = 0;
  const blocked = new Set<string>();
  const unavailable = (command: string) => blocked.has(command) || refusedRetries.has(command);
  const missingChecks = () => required.filter(command => !checks.has(command));
  let sawTool = recoveredFiles.length > 0;
  let recordedEdit = false;
  let attemptedCheck = false;
  let inspected = false;
  let requestedEdit = false;
  const onEditRequest = () => { requestedEdit = true; };
  let rejectedEdit = false;
  let failure: string | undefined;
  let providerAccess: ProviderAccessStatus | undefined;
  let limited = false;
  const attempted = new Set<string>();
  let maskedCheck = false;
  let steered = false;
  let latestChangeAt = startedAt - 1;
  const onSteer = () => { steered = true; requestedEdit = false; };
  let revision: string | undefined;
  // A follow-up check may supplement an answer only while its evidence is
  // still current. Never restore the explanation of a rejected repair.
  let explanation: { text: string; revision: string } | undefined;
  const observeRevision = (current?: string | null) => {
    if (current === undefined) return;
    if (current === null || (revision && current !== revision)) {
      explanation = undefined;
      checks.clear();
      diagnostics.clear();
      attempted.clear();
      otherExits.clear();
    }
    revision = current ?? undefined;
  };
  const onStart = ({ command, workspaceRevision }: { command: string; workspaceRevision?: string | null }) => {
    observeRevision(workspaceRevision);
    attemptedCheck = true;
    attempted.add(normalizeVerificationCommand(command));
    if (command && hasUncertainPipelineExit(command)) {
      const first = command.split('|', 1)[0];
      if (isEvidenceCommand(first) || /\bnpm run (?:lint|typecheck)\b/.test(first)) maskedCheck = true;
    }
  };
  const onTool = (call: ToolCallEntry) => {
    sawTool = true;
    if (!call.parentId && ['EditFileTool', 'MultiEditTool', 'WriteFileTool'].includes(call.toolName)) {
      if (call.status === 'error' || (call.outcome && call.outcome !== 'ok')) rejectedEdit = true;
      else if (call.status === 'success') recordedEdit = true;
    }
    if (!call.parentId && call.status === 'success' && call.toolName === 'ReadFileTool' &&
        (!call.listedDirectories || readPaths(call).length)) inspected = true;
    if (call?.toolName !== 'BashTool' || call.parentId) return;
    if (call.verificationProblem === 'changed' && !call.commandRunning) {
      // A changed test entry is a negative receipt in its own right. Drop
      // stale successes without erasing the explanation for the failure.
      for (const [key, check] of checks) if (check.ok) checks.delete(key);
      otherExits.clear();
    }
    if (call.outcome !== 'rejected' && call.outcome !== 'blocked') {
      if (files.size && call.status === 'success' && !call.commandRunning && Number.isInteger(call.exitCode)) {
        try {
          const { command, background } = JSON.parse(call.input);
          if (typeof command !== 'string' || background) return;
          const id = commandId(command);
          if (call.exitCode === 0) otherExits.delete(id);
          else otherExits.set(id, call.exitCode!);
        } catch { /* An unidentifiable process cannot resolve another result. */ }
      }
      return;
    }
    try {
      const { command } = JSON.parse(call.input);
      if (typeof command === 'string') blocked.add(normalizeVerificationCommand(command));
    } catch { /* No command to match. */ }
  };
  let reviewBlocked = false;
  const onFailure = ({ kind, accessStatus, revisit }: { kind?: string; accessStatus?: ProviderAccessStatus; revisit?: boolean } = {}) => {
    if (kind !== 'incomplete' || revisit !== true) reviewBlocked = true;
    failure = kind ?? 'unknown';
    if (kind === 'provider') providerAccess = accessStatus;
  };
  const onLimit = () => { limited = true; };
  const onCommit = () => observeRevision(null);
  const onChange = ({ file }: { file?: string }) => {
    rejectedEdit = false;
    explanation = undefined;
    diagnostics.clear();
    files.add(file ?? '');
    checks.clear();
    otherExits.clear();
    attempted.clear();
    maskedCheck = false;
    revision = undefined;
    latestChangeAt = Date.now();
  };
  const onEvidence = ({ command, ok, passes, files: scope, problem, executionGaps, workspaceRevision, backgroundRunId, wrapped, repoWide, checkedFiles, coveredFiles }: Verification) => {
    if (backgroundRunId && runId !== backgroundRunId) return;
    attemptedCheck = true;
    observeRevision(workspaceRevision);
    const key = normalizeVerificationCommand(command);
    // A separate shell status is useful diagnostic evidence. Filtered
    // output cannot certify a named check or supersede a real failure.
    if (wrapped && ok && (required.includes(key) || unresolved.has(key) || checks.get(key)?.ok === false)) {
      if (!checks.get(key)?.ok) diagnostics.add(key);
      return;
    }
    diagnostics.delete(key);
    if (!ok) explanation = undefined;
    refusedRetries.delete(key);
    checks.delete(key);
    checks.set(key, { command, ok, passes, files: scope, problem, executionGaps, workspaceRevision, wrapped,
      backgroundRunId, repoWide, coveredFiles: checkedFiles ?? coveredFiles });
    if (ok) unresolved.delete(key);
    else if (files.size) unresolved.set(key, problem);
  };
  const onReport = ({ command, passes, reportedCoverageFiles, executionGaps, workspaceRevision }: {
    command: string; passes: number; workspaceRevision?: string; reportedCoverageFiles?: string[]; executionGaps?: string[];
  }) => onEvidence({ command, ok: true, passes, files: reportedCoverageFiles, executionGaps, workspaceRevision });
  const onCompletion = (snapshot: CheckSnapshot) => {
    if (!snapshot.checkedAt || snapshot.checkedAt < startedAt || snapshot.checkedAt <= latestChangeAt ||
      (snapshot.state !== 'passed' && snapshot.state !== 'failed')) return;
    if (snapshot.checkedAt <= lastCompletionAt) return;
    lastCompletionAt = snapshot.checkedAt;
    for (const { check, ok } of snapshot.results) {
      if (check.kind !== 'command') continue;
      const key = normalizeVerificationCommand(check.command);
      // A boolean snapshot has no case identities or entry revision. Only a
      // fresh runner receipt can clear a contradictory test report.
      if (refusedRetries.has(key) || (ok && (unresolved.get(key) || checks.get(key)?.problem))) continue;
      if (checks.get(key)?.ok !== ok) onEvidence({ command: check.command, ok });
    }
  };
  for (const check of restored) onEvidence(check);
  events.on('tool_call_result', onTool);
  events.on('verification_started', onStart);
  events.on('verification_retry_blocked', onRetryBlocked);
  events.on('steer_queued', onSteer);
  events.on('turn_failure', onFailure);
  events.on('turn_limit', onLimit);
  events.on('review_edit_requested', onEditRequest);
  events.on('review_change', onChange);
  events.on('night_shift_commit', onCommit);
  events.on('review_evidence', onEvidence);
  events.on('review_test_report', onReport);
  events.on('completion_check', onCompletion);

  function checkedRevision() {
    if (!revision || limited || steered || unresolved.size || otherExits.size ||
      [...checks.values()].some(check => !check.ok || check.problem || check.executionGaps?.length)) return undefined;
    const current = [...checks.values()].filter(check => check.ok && !check.backgroundRunId &&
      !check.wrapped && check.workspaceRevision === revision && (check.repoWide || check.coveredFiles?.length));
    if (!current.length || required.some(command => {
      const check = checks.get(command);
      return !check || !current.includes(check);
    })) return undefined;
    const repoWide = current.some(check => check.repoWide);
    const covered = repoWide ? [] : [...new Set(current.flatMap(check => check.coveredFiles ?? []))];
    if (covered.length > 4096) return undefined;
    return { revision, repoWide, covered, commands: current.slice(-8).map(c => redactForLedger(c.command).slice(0, 300)) };
  }

  return {
    hasOpenFailure(): boolean {
      return !steered && !limited && !failure && [...checks].some(([command, check]) =>
        !check.ok && !!check.workspaceRevision && !unavailable(command));
    },
    // Completion text, boolean check snapshots and filtered pipelines cannot
    // certify the branch. Send the desktop only the current foreground proof.
    shiftReceipt() { return failure ? undefined : checkedRevision(); },
    // An incomplete answer can still leave a passing test on disk. The
    // reviewer can flag defects there, but cannot certify the turn.
    independentReviewRevision() { return reviewBlocked ? undefined : checkedRevision()?.revision; },
    verificationSnapshot(): string | undefined {
      if (steered || !checks.size) return undefined;
      const outcomes = [...checks.values()].slice(-8).map(check => ({
        command: redactForLedger(check.command).slice(0, 300),
        result: check.problem || (check.ok ? 'exited zero' : 'failed'),
        ...(check.wrapped ? { wrapped: true } : {}),
        ...(check.ok && check.passes !== undefined ? { reportedPasses: check.passes } : {}),
      }));
      return JSON.stringify({
        outcomes,
        scope: 'Separate command results, including background completions. An earlier pipeline stopping does not cancel a separate invocation. A failure does not establish its cause or how many cases ran.',
      });
    },
    // Runner totals count tests, not individual assertions or console
    // examples. Limit corrections to explicit counts in prose, not code.
    qualifyCounts(text: string): string {
      if (!sawTool && !checks.size) return text;
      const results = [...checks.values()];
      const totals = new Set(results.filter(c => c.ok && !c.problem && !c.wrapped && c.passes).map(c => c.passes));
      const incomplete = unresolved.size || refusedRetries.size || missingChecks().length || results.some(c => !c.ok || c.problem);
      const confirmed = (count: string) => totals.has(Number(count.replace(/,/g, '')));
      const claims = new RegExp([
        /`[^`]*`/,
        /(?<!not )\b(all (?:(?:tests|checks) )?passed)\b/,
        /\b(?:(ran|executed)\s+)?(?:all\s+)?(\d[\d,]*)\s+((?:ad[- ]hoc|manual|additional|extra)\s+)?(tests?|assertions?|checks?)\b(\s+(?:have\s+)?passed\b)?/,
        /\b(\d[\d,]*)\s+passed\b(?=\s*(?:[.,;!*?)]|$))/,
      ].map(pattern => pattern.source).join('|'), 'gi');
      let fence = '';
      return text.split('\n').map(line => {
        const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
        if (marker) {
          if (!fence) fence = marker;
          else if (marker.startsWith(fence)) fence = '';
          return line;
        }
        if (fence) return line;
        let unconfirmed = false;
        // A probe may print comparisons and exit zero without enforcing any
        // assertions. Keep its description, but don't certify a made-up total.
        return line.replace(claims,
          (whole, allPassed, verb, count, qualifier, unit, passed, summary) => {
            if (allPassed && (unconfirmed || incomplete)) return 'The recorded results do not confirm a clean run';
            if (summary) {
              unconfirmed = !confirmed(summary);
              return unconfirmed ? 'Pass count unconfirmed' : whole;
            }
            if (!count || (!verb && !passed)) return whole;
            unconfirmed = !!qualifier || !/^tests?$/i.test(unit) || !confirmed(count);
            if (!unconfirmed) return whole;
            if (verb) return verb + ' checks (count unconfirmed)';
            return /^assertion/i.test(unit) ? 'The number of passing assertions was not independently verified'
              : 'That passing check count was not confirmed by the recorded results';
          });
      }).join('\n');
    },
    get hasRecordedChanges() { return files.size > 0; },
    get noEditRecorded() { return requestedEdit && !files.size; },
    get rejectedEdit() { return rejectedEdit; },
    get editExpectedOrObserved() { return requestedEdit || files.size > 0 || rejectedEdit; },
    // A saved edit proves a write. Only a subsequent runner result can
    // support a test claim. A type check or a previous revision cannot.
    editConclusion(text: string, receipt?: string): string {
      if (!text.trim()) return text;
      const blocks = text.split(/(^[ \t]*(?:\x60{3}[^]*?^[ \t]*\x60{3}|~{3}[^]*?^[ \t]*~{3}))/gm);
      const plain = (value: string) => value.replace(/`[^`\n]*`/g, '').replace(/[*_]/g, '');
      const proseOnly = (parts: string[]) => plain(parts.filter((_, i) => i % 2 === 0).join('\n'));
      const prose = proseOnly(blocks);
      const claimsPass = /\b(?:tests?|checks?|suite|assertions?)\s+(?:(?:all|now|have|are|is|both)\s+)*(?:pass(?:ed|es|ing)?|green|succeed(?:ed)?|verified)\b|\ball (?:passed|green)|\b\d+ passed\b/i;
      // Qualifiers apply to their own clause. A later "not verified"
      // cannot cancel an earlier claim of a successful validation.
      const assertions = (value: string) => value.replace(/\b(?:not|never|isn['’]t|cannot|un)\s*(?:yet )?(?:fixed|resolved|verified|validated|tested)\b|\bnot all (?:tests|checks) passed\b/gi, '');
      const claimsFix = /\b(?:fixed|resolved|verified|validated|successfully tested|now works|no longer fails?|(?:both |all )?fix(?:es)? (?:are |is |have been )?(?:applied|complete|in place))\b/i;
      const claimsSuccess = (value: string) => claimsPass.test(value) || claimsFix.test(value);
      const claimsWrite = /\b(?:edited|updated|changed|applied|implemented|added|done|completed)\b/i.test(prose);
      // A green suite can still have lost assertions. Neither an edit nor
      // a passing test receipt measures whether prior coverage was preserved.
      const claimsCoverage = /\bcoverage (?:is |was |has been |remains )?(?:preserved|maintained|intact|unchanged)|\b(?:preserved|maintained) (?:all |the |existing |requested |test |original )*coverage\b/i.test(assertions(prose));
      const claimsResult = claimsSuccess(assertions(prose)) || claimsWrite || claimsCoverage;
      if (requestedEdit && !files.size && !rejectedEdit) {
        const note = 'No file change was recorded for this request.';
        return claimsResult ? note + ' The requested edit is unconfirmed.' : note + '\n\n' + text;
      }
      if (rejectedEdit && claimsResult)
        return [receipt, 'The last edit attempt failed. Its changes were not confirmed.'].filter(Boolean).join('\n\n');
      if (files.size && claimsCoverage)
        return [receipt, 'Preservation of test coverage was not verified.'].filter(Boolean).join('\n\n');
      if (!files.size || !receipt) return text;
      const current = [...checks.values()];
      const incomplete = unresolved.size || refusedRetries.size || missingChecks().length ||
        current.some(c => !c.ok || c.problem || c.executionGaps?.length);
      const tests = current.filter(c => c.ok && !c.problem && !c.wrapped && c.passes);
      // A scoped check with an empty list established no file coverage.
      // For older receipts without scope metadata, only a recognized
      // repository-wide invocation can establish scope from the command alone.
      const whole = tests.some(c => c.repoWide ||
        (c.repoWide === undefined && !c.files && !c.coveredFiles && isRepoWideEvidenceCommand(c.command)));
      const resolve = (file: string) => path.resolve(process.env.BIMAX_THREAD_ROOT || process.cwd(), file);
      const covered = new Set(tests.flatMap(c => c.coveredFiles ?? c.files ?? []).map(resolve));
      if (!incomplete && (whole || [...files].every(file => file && covered.has(resolve(file))))) return text;
      // A runner can report a precise total without verifying the whole fix.
      // Keep the explanation and code examples when only a conclusion is unsupported.
      const totals = new Set(tests.map(c => c.passes));
      const unsupported = (value: string) => claimsSuccess(assertions(value).replace(/\b(\d[\d,]*) (?:tests? )?passed\b/gi,
        (claim, count) => totals.has(Number(count.replace(/,/g, ''))) ? '' : claim));
      if (unsupported(prose)) {
        const kept = blocks.map((block, i) => i % 2 ? block : block.split(/(?<=[.!?])(?=\s)|(?=\n)/)
          .filter(sentence => !unsupported(plain(sentence))).join(''));
        const note = !incomplete && tests.length ? 'The tests did not confirm coverage of every edited file.' : undefined;
        return [unsupported(proseOnly(kept)) ? undefined : kept.join('').trim(), receipt, note].filter(Boolean).join('\n\n');
      }
      // A plain account of one recorded change can stand alone. Keep the
      // verification note when a check was requested, attempted or invalidated.
      if (recordedEdit && files.size === 1 && !attemptedCheck && !required.length && claimsWrite &&
          !/\b(?:tests?|checks?|build|verification|coverage|fix|bug|works?)\b/i.test(prose)) return text;
      if (checks.size || /\b(?:unverified|untested|unrun|not (?:yet )?(?:run|tested|executed|verified)|(?:didn['’]t|did not) (?:run|test|execute|verify)|tests? (?:were |was |remain )?(?:skipped|pending)|no tests? (?:were )?run)\b/i.test(prose)) return text;
      return text + '\n\nNo verification result was recorded after the latest edit.';
    },
    // The failed receipt remains visible. Only an unrequested diagnostic
    // alongside actual inspection can be separate from answer delivery.
    get diagnosticOnly() {
      return inspected && !files.size && !required.length && !restored.length && !lastCompletionAt &&
        !steered && !failure && !limited && !refusedRetries.size && !unresolved.size &&
        [...checks.values()].some(check => !check.ok) &&
        [...checks.values()].every(check => !check.problem);
    },
    get failed() { return failure !== undefined || limited; },
    get loopStopped() { return failure === 'loop_limit'; },
    get providerInterrupted() { return failure === 'provider' || failure === 'empty_response'; },
    get providerAccess() { return providerAccess; },
    get canReport() { return !limited && (failure === undefined || (failure === 'empty_response' && !sawTool)); },
    get limited() { return limited; },
    get hasSteering() { return steered; },
    get needsExplanation() {
      return !explanation && !unresolved.size && missingChecks().length > 0;
    },
    saveExplanation(text: string, at: string) {
      if (!steered && !failure && !unresolved.size && missingChecks().length && (!revision || revision === at))
        explanation ??= { text, revision: at };
    },
    get verifiedExplanation() {
      if (!explanation || steered || limited || failure || explanation.revision !== revision ||
          !required.every(key => checks.get(key)?.ok && checks.get(key)?.workspaceRevision === revision)) return undefined;
      return explanation.text;
    },
    verificationContinuation(): string | undefined {
      if (steered || failure || limited) return undefined;
      const failures = [...unresolved.keys()].filter(key => !unavailable(key) && !offered.has(key));
      const masked = !correctionRounds && maskedCheck && !checks.size && !required.length && !blocked.size;
      if (files.size && correctionRounds < 3 && (failures.length || masked)) {
        correctionRounds++;
        const reasons = {
          empty: 'no passing tests were reported',
          missing: 'previously failing cases were not confirmed passing',
          changed: 'the original test inputs changed',
          failed: 'the runner reported failed or cancelled tests',
        };
        const diagnostics = failures.map(key => {
          offered.add(key);
          const problem = unresolved.get(key);
          return literal(redactForLedger(key)) + (problem ? ' — ' + reasons[problem] : '');
        });
        return failures.length
          ? 'A check failed after your edit. Use the recorded diagnostics to correct issues caused by your changes and rerun only the allowed failed checks (' +
            diagnostics.join(', ') + '). If blocked or unrelated, report what remains. Do not change unrelated files.'
          : 'The verification pipeline can hide failures. Run the check directly if allowed, or report that verification is incomplete.';
      }
      const outstanding = missingChecks().filter(key => !unavailable(key) && !attempted.has(key) && !reminded.has(key));
      if (!outstanding.length) return undefined;
      for (const key of outstanding) reminded.add(key);
      return 'The user requested ' + outstanding.map(literal).join(', ') +
        '. No current result was recorded. If permitted, complete the missing checks without repeating finished work. Otherwise explain what prevented it.';
    },
    dispose() {
      events.off('tool_call_result', onTool);
      events.off('verification_started', onStart);
      events.off('verification_retry_blocked', onRetryBlocked);
      events.off('steer_queued', onSteer);
      events.off('turn_failure', onFailure);
      events.off('turn_limit', onLimit);
      events.off('review_edit_requested', onEditRequest);
      events.off('review_change', onChange);
      events.off('night_shift_commit', onCommit);
      events.off('review_evidence', onEvidence);
      events.off('review_test_report', onReport);
      events.off('completion_check', onCompletion);
    },
    report(): { text: string; incomplete: boolean; pendingCheck?: string; coverageNote?: string; commandNote?: string } | undefined {
      if (!required.length && !files.size && !checks.size && !refusedRetries.size) return undefined;
      if (required.length && !sawTool && !files.size && !checks.size)
        return { text: 'No tools ran. ' + required.map(key => 'The requested check ' + literal(key) + ' has no result.').join(' '),
          incomplete: true, pendingCheck: required[0] };
      const changes = [...files].filter(Boolean).map(file => {
        const relative = path.relative(process.cwd(), file);
        return relative && !relative.startsWith('..' + path.sep) ? relative : file;
      });
      const summary: string[] = [];
      let coverageNote: string | undefined;
      if (changes.length) {
        const shown = changes.slice(0, 5).map(literal).join(', ');
        summary.push(`Changed ${shown}${changes.length > 5 ? ` and ${changes.length - 5} more files` : ''}.`);
      } else if (files.size) summary.push('A repository change was recorded.');
      for (const [command, reason] of refusedRetries)
        summary.push(`Retry of ${literal(command)} was blocked. ${reason}`);
      for (const key of [...unresolved.keys()].filter(k => !checks.has(k) && !refusedRetries.has(k)).slice(-3))
        summary.push(`${literal(key)} failed earlier and has not been verified after the latest change.`);
      const recent = [...checks.values()].slice(-5);
      for (const key of required) {
        const named = checks.get(key);
        if (named && !recent.includes(named)) recent.unshift(named);
      }
      const omittedFailures = [...checks.values()].filter(check => !check.ok && !recent.includes(check));
      for (const check of [...omittedFailures, ...recent]) {
        if (check.problem === 'empty') summary.push(`${literal(check.command)} reported no passing tests.`);
        else if (check.problem === 'changed') summary.push(`${literal(check.command)} exited with code 0 after its test files changed. The original failure is unconfirmed.`);
        else if (check.problem === 'missing') summary.push(`${literal(check.command)} exited with code 0, but previously failing tests were not confirmed passing.`);
        else if (check.problem === 'failed') summary.push(`${literal(check.command)} reported failed or cancelled tests.`);
        else if (!check.ok) summary.push(`${literal(check.command)} failed.`);
        else if (check.passes === undefined) summary.push(`${literal(check.command)} finished with exit code 0.`);
        else {
          const scope = check.files?.slice(0, 5).map(literal).join(', ');
          const more = (check.files?.length ?? 0) - 5;
          summary.push(`${literal(check.command)} reported ${check.passes} passing test${check.passes === 1 ? '' : 's'}.` +
            (scope ? ` The runner reported coverage for ${scope}${more > 0 ? ` and ${more} more files` : ''}.` : ''));
        }
        if (check.ok && check.executionGaps?.length) {
          const shown = check.executionGaps.slice(0, 5).map(literal).join(', ');
          coverageNote = literal(redactForLedger(check.command)) + ' left code unexercised in ' + shown +
            (check.executionGaps.length > 5 ? ' and other edited files.' : '.');
          summary.push(coverageNote);
        }
      }
      let commandNote: string | undefined;
      if (otherExits.size && recent.some(check => check.ok)) {
        const reported = new Set([...checks.values()].map(check => commandId(check.command)));
        const exits = [...otherExits].filter(([id]) => !reported.has(id));
        if (exits.length) {
          commandNote = (exits.length === 1 ? 'A separate command exited with code ' + exits[0][1]
            : exits.length + ' other commands returned nonzero exit codes') + ' after the last edit. See Tool calls for details.';
          summary.push(commandNote);
        }
      }
      const missing = missingChecks();
      for (const key of missing) {
        if (unavailable(key)) summary.push('The requested check ' + literal(key) + ' was blocked or declined. No result was recorded.');
        else if (diagnostics.has(key)) summary.push(literal(key) + ' exited with code 0 inside a shell command. No independent test report was confirmed.');
        else summary.push('The requested check ' + literal(key) + ' has no result after the latest work. The task still needs verification.');
      }
      if (!required.length && !checks.size) summary.push('No verification result was recorded after the latest work.');
      const unverified = maskedCheck && !!files.size && !checks.size;
      if (unverified) summary.push('A shell pipeline can hide the check’s exit code. Run the check directly to verify the edit.');
      return {
        text: summary.join('\n\n'),
        incomplete: unverified || refusedRetries.size > 0 || unresolved.size > 0 || (missing.length > 0) || [...checks.values()].some(check => !check.ok),
        pendingCheck: missing[0],
        ...(coverageNote && { coverageNote }),
        ...(commandNote && { commandNote }),
      };
    },
  };
}
