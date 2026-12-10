import { engineEvents, type ToolCallEntry } from '../engine/events';
import { checkpointVerificationCommand, normalizeVerificationCommand } from '../core/run.verification';
import { redactForLedger } from '../core/execution.ledger';
import { isRepoWideEvidenceCommand } from '../mind/epistemic.ledger';
import type { CheckSnapshot } from '../outcome/completion.check';
import type { ProviderAccessStatus } from './provider.access';

interface Verification {
  command: string;
  ok: boolean;
  passes?: number;
  files?: string[];
}

const REPAIR = /^(?:fix|repair|patch|resolve|correct|implement|refactor)\b[\s\S]*?\b(?:repo(?:sitory)?|code|source|bug|tests?|error|regression|build|function|module|component|files?|[\w-]+\.(?:tsx?|jsx?|cjs|mjs|py|rs|go|css))\b/i;
const VERIFY = /^(?:(?:please|then|also|and)\s+)*(?:(?:run|rerun|execute)\s+[^.!?\n]{0,120}\b(?:test\w*|verif\w*|check\w*|build|lint|typecheck|jest|vitest|pytest)\b|(?:verify|test|typecheck)\s+(?:the|this)\s+(?:edits?|changes?|patch|fix|tests?|build)\b)/i;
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
  if (quoted || isRepoWideEvidenceCommand(command) || /^node (?:\.\/)?[\w./-]+\.[cm]?js$/.test(command)) return command;
  return undefined;
}

/** Only an explicit terminal request for the observed result can skip the model's wrap-up. */
export function requestsVerificationReceipt(prompt: string, command: string): boolean {
  const tail = prompt.trim().split(/[.!?]\s+|\n/).at(-1)?.trim() ?? '';
  if (!RUN.test(tail) || !RECEIPT_ONLY.test(tail)) return false;
  return namedVerification([tail]) === command;
}

export function repositoryTaskIntent(prompt: string): { repair: boolean; verify: boolean; verificationCommand?: string } {
  const request = prompt.trim().replace(/^(?:(?:please|(?:can|could|would) you)\s+)*/i, '');
  const clauses = request.split(/[.!?]\s+|\n|\s+(?=and (?:then )?(?:run|verify|test)\b)/i);
  const repair = REPAIR.test(request);
  const verificationCommand = namedVerification(clauses);
  return { repair, verify: !!verificationCommand || clauses.some(clause => VERIFY.test(clause.trim())) ||
    (repair && /\b(?:and|then)\s+verify(?:\s+it)?\s*[.!?]?$/i.test(request)),
    ...(verificationCommand ? { verificationCommand } : {}) };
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
  let sawTool = recoveredFiles.length > 0;
  let failure: string | undefined;
  let providerAccess: ProviderAccessStatus | undefined;
  let limited = false;
  let attempted = false;
  let steered = false;
  let latestChangeAt = startedAt - 1;
  const onSteer = () => { steered = true; };
  const onStart = (call: ToolCallEntry) => {
    if (!requested || call.toolName !== 'BashTool') return;
    try {
      const { command } = JSON.parse(call.input);
      if (typeof command === 'string' && normalizeVerificationCommand(command) === requested) attempted = true;
    } catch { /* No structured command was observed. */ }
  };
  const onTool = () => { sawTool = true; };
  const onFailure = ({ kind, accessStatus }: { kind?: string; accessStatus?: ProviderAccessStatus } = {}) => {
    failure = kind ?? 'unknown';
    if (kind === 'provider') providerAccess = accessStatus;
  };
  const onLimit = () => { limited = true; };
  const onChange = ({ file }: { file?: string }) => {
    files.add(file ?? '');
    checks.clear();
    latestChangeAt = Date.now();
  };
  const onEvidence = ({ command, ok }: Verification) => {
    checks.set(normalizeVerificationCommand(command), { command, ok });
  };
  const onReport = ({ command, passes, reportedCoverageFiles }: {
    command: string; passes: number; reportedCoverageFiles?: string[];
  }) => { checks.set(normalizeVerificationCommand(command), { command, ok: true, passes, files: reportedCoverageFiles }); };
  const onCompletion = (snapshot: CheckSnapshot) => {
    if (!snapshot.checkedAt || snapshot.checkedAt < startedAt || snapshot.checkedAt <= latestChangeAt ||
      (snapshot.state !== 'passed' && snapshot.state !== 'failed')) return;
    for (const { check, ok } of snapshot.results) {
      if (check.kind === 'command' && !checks.has(normalizeVerificationCommand(check.command))) onEvidence({ command: check.command, ok });
    }
  };
  engineEvents.on('tool_call_result', onTool);
  engineEvents.on('tool_call', onStart);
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
      if (!requested || attempted || steered || failure || limited || !files.size || checks.has(requested)) return undefined;
      attempted = true;
      return `The edit is recorded, but no result was recorded for the requested check ${literal(requested)} after the latest change. If allowed, use BashTool to run only that check. Keep the existing edits. If blocked, state the blocker.`;
    },
    dispose() {
      engineEvents.off('tool_call_result', onTool);
      engineEvents.off('tool_call', onStart);
      engineEvents.off('steer_queued', onSteer);
      engineEvents.off('turn_failure', onFailure);
      engineEvents.off('turn_limit', onLimit);
      engineEvents.off('review_change', onChange);
      engineEvents.off('review_evidence', onEvidence);
      engineEvents.off('review_test_report', onReport);
      engineEvents.off('completion_check', onCompletion);
    },
    report(intent: ReturnType<typeof repositoryTaskIntent>): { text: string; incomplete: boolean; pendingCheck?: string } | undefined {
      if (!intent.repair && !intent.verify) return undefined;
      if (!sawTool) return { text: 'No tools ran. The repository task is still open.', incomplete: true, pendingCheck: requested };
      const changes = [...files].filter(Boolean);
      const summary: string[] = [];
      if (changes.length) {
        const shown = changes.slice(0, 5).map(literal).join(', ');
        summary.push(`Changed ${shown}${changes.length > 5 ? ` and ${changes.length - 5} more files` : ''}.`);
      } else if (files.size) summary.push('A repository change was recorded.');
      else if (intent.repair) summary.push('No repository changes were recorded for this turn.');
      for (const check of [...checks.values()].slice(-5)) {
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
      if (requested && missing) summary.push(`The requested check ${literal(requested)} has no result after the latest work. The task still needs verification.`);
      else if (!checks.size) summary.push('No verification result was recorded after the latest work.');
      return {
        text: summary.join('\n\n'),
        incomplete: (intent.repair && !files.size) || (intent.verify && missing) || [...checks.values()].some(check => !check.ok),
        pendingCheck: missing ? requested : undefined,
      };
    },
  };
}
