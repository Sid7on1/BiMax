import type { RunCheckpoint, RunStep } from './run.checkpoint';
import { redactForLedger } from './execution.ledger';
import { checkpointVerificationCommand, normalizeVerificationCommand } from './run.verification';
import { isRepoWideEvidenceCommand } from '../mind/epistemic.ledger';

const RUN = /^(?:(?:please|then|also|and)\s+)*(?:run|rerun|execute)\s+(?:exactly\s+)?/i;
const RECEIPT_ONLY = /\s+and report (?:the result|what changed and what passed)[.!]?$/i;

function namedVerification(tail: string): string | undefined {
  const quoted = /^`([^`]+)`[.!?]?$/.exec(tail);
  const bare = tail.endsWith('...') ? tail : tail.replace(/[.!?]$/, '');
  const command = normalizeVerificationCommand(quoted?.[1] ?? bare);
  if (command.length > 400 || !checkpointVerificationCommand(command) || redactForLedger(command) !== command) return undefined;
  if (quoted || isRepoWideEvidenceCommand(command) || /^(?:npm|pnpm|yarn) run (?:lint|typecheck)$/.test(command) || /^node (?:\.\/)?[\w./-]+\.[cm]?js$/.test(command)) return command;
  return undefined;
}

/** Evidence labels only. Never dispatch commands from parsed user text.
 * Carry a directive across a list only while each item is a recognized check. */
export function requestedVerificationCommands(prompt: string): string[] {
  const commands = new Set<string>();
  // Timing belongs to the request, not the executable's argument list.
  const text = prompt.replace(/\s+before\s+and\s+after\b/gi, ' and after');
  for (const sentence of text.trim().split(/[.!?]\s+|[\n;]/)) {
    let listing = false;
    for (let clause of sentence.split(/,\s*|\s+(?:and|then)\s+/i)) {
      clause = clause.trim().replace(/^(?:(?:please|(?:can|could|would) you)\s+)*/i, '');
      const ensure = /^(?:then )?(?:make sure|ensure|verify) (?:that )?(.+?) pass(?:es)?[.!?]?$/i.exec(clause);
      if (!listing && !RUN.test(clause) && !ensure) continue;
      const command = namedVerification(ensure?.[1] ?? clause.replace(RUN, '').replace(RECEIPT_ONLY, ''));
      listing = !!command;
      if (command) commands.add(command);
    }
  }
  return [...commands];
}

/** A staged repair plan only supports a single named command. */
export function requestedVerificationCommand(prompt: string): string | undefined {
  const commands = requestedVerificationCommands(prompt);
  return commands.length === 1 ? commands[0] : undefined;
}

export function requestedChecks(run: RunCheckpoint): readonly string[] {
  return run.verificationCommands ?? (run.verificationCommand ? [run.verificationCommand] : []);
}

export function acceptsCheck(run: RunCheckpoint, command: string): boolean {
  return !run.verificationCommand || requestedChecks(run).includes(normalizeVerificationCommand(command));
}

// Reconstruct evidence from durable steps, never from an assistant message or
// a bare zero exit. Only combine checks that saw the same workspace revision.
export function confirmedChecks(run: RunCheckpoint): Map<string, RunStep> {
  const receipts = new Map<string, RunStep>();
  const required = requestedChecks(run);
  let revision: string | undefined;
  for (const step of run.steps) {
    if (step.kind === 'read' || step.notStarted) continue;
    if (step.kind !== 'command' || !step.workspaceRevision || step.workspaceRevision !== revision) receipts.clear();
    revision = step.workspaceRevision ?? undefined;
    if (step.kind !== 'command') continue;
    const key = normalizeVerificationCommand(step.label);
    receipts.delete(key);
    if (revision && required.includes(key) && step.state === 'finished' && !step.background &&
        step.exitCode === 0 && !step.verificationProblem && (step.checkConfirmed || step.passedTests ||
          (step.id === run.verification?.step && normalizeVerificationCommand(run.verification.command) === key)))
      receipts.set(key, step);
  }
  return receipts;
}

export function pendingRunCheck(run: RunCheckpoint): string | undefined {
  if (!run.verificationCommands) {
    return run.pendingCheck ?? (run.verificationCommand !== normalizeVerificationCommand(run.verification?.command ?? '')
      ? run.verificationCommand : undefined);
  }
  const receipts = confirmedChecks(run);
  return run.verificationCommands.find(key => !receipts.has(key));
}

export function validRequestedChecks(run: RunCheckpoint): boolean {
  const commands = run.verificationCommands;
  if (commands === undefined) return true;
  return Array.isArray(commands) && commands.length >= 2 && commands[0] === run.verificationCommand &&
    !run.stages && new Set(commands).size === commands.length &&
    commands.every(c => typeof c === 'string' && c.length <= 400 && normalizeVerificationCommand(c) === c &&
      checkpointVerificationCommand(c) && redactForLedger(c) === c);
}
