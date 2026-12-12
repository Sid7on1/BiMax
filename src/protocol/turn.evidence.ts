import path from 'node:path';
import { engineEvents, type ToolCallEntry } from '../engine/events';
import { checkpointVerificationCommand, normalizeVerificationCommand } from '../core/run.verification';
import { redactForLedger } from '../core/execution.ledger';
import { isEvidenceCommand, isRepoWideEvidenceCommand } from '../mind/epistemic.ledger';
import { hasUncertainPipelineExit } from '../tools/shell.readonly';
import type { CheckSnapshot } from '../outcome/completion.check';
import type { ProviderAccessStatus } from './provider.access';

interface Verification {
  command: string;
  ok: boolean;
  passes?: number;
  files?: string[];
}

const RUN = /^(?:(?:please|then|also|and)\s+)*(?:run|rerun|execute)\s+(?:exactly\s+)?/i;
const RECEIPT_ONLY = /\s+and report (?:the result|what changed and what passed)[.!]?$/i;

function namedVerification(clauses: string[]): string | undefined {
  const directives = clauses.map(clause => clause.trim()).filter(clause => RUN.test(clause));
  if (directives.length !== 1) return undefined;
  const tail = directives[0].replace(RUN, '').replace(RECEIPT_ONLY, '');
  const quoted = /^`([^`]+)`[.!?]?$/.exec(tail);
  const bare = tail.endsWith('...') ? tail : tail.replace(/[.!?]$/, '');
  const command = normalizeVerificationCommand(quoted?.[1] ?? bare);
  if (command.length > 400 || !checkpointVerificationCommand(command) || redactForLedger(command) !== command) return undefined;
  if (quoted || isRepoWideEvidenceCommand(command) || /^(?:npm|pnpm|yarn) run (?:lint|typecheck)$/.test(command) || /^node (?:\.\/)?[\w./-]+\.[cm]?js$/.test(command)) return command;
  return undefined;
}

/** Keep a literally requested command for checking the receipt. It does not select a workflow. */
export function requestedVerificationCommand(prompt: string): string | undefined {
  const request = prompt.trim().replace(/^(?:(?:please|(?:can|could|would) you)\s+)*/i, '');
  const clauses = request.split(/[.!?]\s+|\n|\s+(?=and (?:then )?(?:run|verify|test)\b)/i);
  return namedVerification(clauses);
}

function literal(value: string): string {
  // eslint-disable-next-line no-control-regex -- Replace ASCII control characters before rendering a command or path.
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const width = Math.max(0, ...[...text.matchAll(/`+/g)].map(match => match[0].length)) + 1;
  const ticks = '`'.repeat(width);
  return width === 1 ? ticks + text + ticks : `${ticks} ${text} ${ticks}`;
}

/** Collect the engine's own evidence for the current turn, in event order. */
export function trackTurnEvidence(startedAt: number, recoveredFiles: string[] = [], requested?: string) {
  const files = new Set(recoveredFiles);
  const checks = new Map<string, Verification>();
  // Keep failed post-edit checks across further edits. A different green check
  // does not establish that the original problem went away.
  const unresolved = new Set<string>();
  let correctionOffered = false;
  let blocked = false;
  let requestedBlocked = false;
  let sawTool = recoveredFiles.length > 0;
  let failure: string | undefined;
  let providerAccess: ProviderAccessStatus | undefined;
  let limited = false;
  let attempted = false;
  let maskedCheck = false;
  let steered = false;
  let latestChangeAt = startedAt - 1;
  const onSteer = () => { steered = true; };
  const onStart = ({ command }: { command: string }) => {
    if (requested && normalizeVerificationCommand(command) === requested) attempted = true;
    if (command && hasUncertainPipelineExit(command)) {
      const first = command.split('|', 1)[0];
      if (isEvidenceCommand(first) || /\bnpm run (?:lint|typecheck)\b/.test(first)) maskedCheck = true;
    }
  };
  const onTool = (call: ToolCallEntry) => {
    sawTool = true;
    if (call?.toolName !== 'BashTool' || (call.outcome !== 'rejected' && call.outcome !== 'blocked')) return;
    blocked = true;
    try {
      const args = JSON.parse(call.input);
      if (requested && typeof args.command === 'string' && normalizeVerificationCommand(args.command) === requested)
        requestedBlocked = true;
      onStart(args);
    } catch { /* No command to match. */ }
  };
  const onFailure = ({ kind, accessStatus }: { kind?: string; accessStatus?: ProviderAccessStatus } = {}) => {
    failure = kind ?? 'unknown';
    if (kind === 'provider') providerAccess = accessStatus;
  };
  const onLimit = () => { limited = true; };
  const onChange = ({ file }: { file?: string }) => {
    files.add(file ?? '');
    checks.clear();
    attempted = false;
    latestChangeAt = Date.now();
  };
  const onEvidence = ({ command, ok }: Verification) => {
    const key = normalizeVerificationCommand(command);
    checks.delete(key);
    checks.set(key, { command, ok });
    if (ok) unresolved.delete(key);
    else if (files.size) unresolved.add(key);
  };
  const onReport = ({ command, passes, reportedCoverageFiles }: {
    command: string; passes: number; reportedCoverageFiles?: string[];
  }) => {
    onEvidence({ command, ok: true });
    checks.set(normalizeVerificationCommand(command), { command, ok: true, passes, files: reportedCoverageFiles });
  };
  const onCompletion = (snapshot: CheckSnapshot) => {
    if (!snapshot.checkedAt || snapshot.checkedAt < startedAt || snapshot.checkedAt <= latestChangeAt ||
      (snapshot.state !== 'passed' && snapshot.state !== 'failed')) return;
    for (const { check, ok } of snapshot.results) {
      if (check.kind === 'command' && !checks.has(normalizeVerificationCommand(check.command))) onEvidence({ command: check.command, ok });
    }
  };
  engineEvents.on('tool_call_result', onTool);
  engineEvents.on('verification_started', onStart);
  engineEvents.on('steer_queued', onSteer);
  engineEvents.on('turn_failure', onFailure);
  engineEvents.on('turn_limit', onLimit);
  engineEvents.on('review_change', onChange);
  engineEvents.on('review_evidence', onEvidence);
  engineEvents.on('review_test_report', onReport);
  engineEvents.on('completion_check', onCompletion);

  return {
    get failed() { return failure !== undefined || limited; },
    get providerAccess() { return providerAccess; },
    get canReport() { return !limited && (failure === undefined || (failure === 'empty_response' && !sawTool)); },
    get limited() { return limited; },
    get hasSteering() { return steered; },
    verificationContinuation(): string | undefined {
      if (steered || failure || limited || blocked) return undefined;
      if (!requested) {
        if (!files.size) return undefined;
        if (correctionOffered || (!unresolved.size && (!maskedCheck || checks.size))) return undefined;
        correctionOffered = true;
        return unresolved.size
          ? 'A check failed after your edit. Use the recorded diagnostics to correct issues caused by your changes and rerun the failed check if allowed. If blocked or unrelated, report what remains. Do not change unrelated files.'
          : 'The verification pipeline can hide failures. Run the check directly if allowed, or report that verification is incomplete.';
      }
      if (correctionOffered || attempted || checks.has(requested)) return undefined;
      correctionOffered = true;
      return `The user requested ${literal(requested)}. No current result was recorded. If permitted, complete that check without repeating finished work. Otherwise explain what prevented it.`;
    },
    dispose() {
      engineEvents.off('tool_call_result', onTool);
      engineEvents.off('verification_started', onStart);
      engineEvents.off('steer_queued', onSteer);
      engineEvents.off('turn_failure', onFailure);
      engineEvents.off('turn_limit', onLimit);
      engineEvents.off('review_change', onChange);
      engineEvents.off('review_evidence', onEvidence);
      engineEvents.off('review_test_report', onReport);
      engineEvents.off('completion_check', onCompletion);
    },
    report(): { text: string; incomplete: boolean; pendingCheck?: string } | undefined {
      if (!requested && !files.size && !checks.size) return undefined;
      if (requested && !sawTool && !files.size && !checks.size)
        return { text: `No tools ran. The requested check ${literal(requested)} has no result.`, incomplete: true, pendingCheck: requested };
      const changes = [...files].filter(Boolean).map(file => {
        const relative = path.relative(process.cwd(), file);
        return relative && !relative.startsWith('..' + path.sep) ? relative : file;
      });
      const summary: string[] = [];
      if (changes.length) {
        const shown = changes.slice(0, 5).map(literal).join(', ');
        summary.push(`Changed ${shown}${changes.length > 5 ? ` and ${changes.length - 5} more files` : ''}.`);
      } else if (files.size) summary.push('A repository change was recorded.');
      for (const key of [...unresolved].filter(k => !checks.has(k)).slice(-3))
        summary.push(`${literal(key)} failed earlier and has not been verified after the latest change.`);
      const recent = [...checks.values()].slice(-5);
      const named = requested && checks.get(requested);
      if (named && !recent.includes(named)) recent.unshift(named);
      const omittedFailures = [...checks.values()].filter(check => !check.ok && !recent.includes(check));
      for (const check of [...omittedFailures, ...recent]) {
        if (!check.ok) summary.push(`${literal(check.command)} failed.`);
        else if (check.passes === undefined) summary.push(`${literal(check.command)} finished with exit code 0.`);
        else {
          const scope = check.files?.slice(0, 5).map(literal).join(', ');
          const more = (check.files?.length ?? 0) - 5;
          summary.push(`${literal(check.command)} reported ${check.passes} passing test${check.passes === 1 ? '' : 's'}.` +
            (scope ? ` The runner reported coverage for ${scope}${more > 0 ? ` and ${more} more files` : ''}.` : ''));
        }
      }
      const missing = requested ? !checks.has(requested) : !checks.size;
      if (requested && missing && requestedBlocked) summary.push('The requested check ' + literal(requested) + ' was blocked or declined. No result was recorded.');
      else if (requested && missing) summary.push(`The requested check ${literal(requested)} has no result after the latest work. The task still needs verification.`);
      else if (!checks.size) summary.push('No verification result was recorded after the latest work.');
      const unverified = maskedCheck && !!files.size && !checks.size;
      if (unverified) summary.push('A shell pipeline can hide the check’s exit code. Run the check directly to verify the edit.');
      return {
        text: summary.join('\n\n'),
        incomplete: unverified || unresolved.size > 0 || (!!requested && missing) || [...checks.values()].some(check => !check.ok),
        pendingCheck: missing ? requested : undefined,
      };
    },
  };
}
