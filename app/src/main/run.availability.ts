import { appendVerification, emptyFacts, normalizeVerificationCommand, toSnapshot, type ReviewSnapshot, type RunCheckpoint, type RunTimeline } from '../../../src/engine/desktop.state.api';
import type { ThreadSummary } from '../shared/threads';

export function hasRecordedRunWork(checkpoint: RunCheckpoint): boolean {
  return Boolean(checkpoint.stages?.length) || checkpoint.steps.some(step =>
    step?.kind === 'edit' || step?.kind === 'command' || step?.kind === 'other');
}

export function runAvailability(checkpoint: RunCheckpoint, summary: ThreadSummary, recovering: boolean, continuationWaiting: boolean):
  Pick<RunTimeline, 'status' | 'canResume' | 'canStop'> {
  const busy = summary.status === 'working' || summary.status === 'needs-you' || summary.status === 'starting';
  const status = recovering ? 'recovering' : checkpoint.status === 'running' && !busy
    ? checkpoint.planApproval === 'pending' ? 'needs-review' : 'interrupted' : checkpoint.status;
  const hasWork = hasRecordedRunWork(checkpoint)
    || (status === 'interrupted' && checkpoint.verificationCommand && checkpoint.planApproval !== 'pending');
  return {
    status,
    canResume: Boolean(hasWork) && !busy && !continuationWaiting && (status === 'interrupted' || status === 'failed'),
    canStop: busy && checkpoint.status === 'running',
  };
}

export function recoveredReview(id: string, checkpoint: RunCheckpoint, previous?: ReviewSnapshot | null): ReviewSnapshot | undefined {
  const step = checkpoint.steps.filter(candidate => candidate.kind !== 'read').at(-1);
  if (step?.kind !== 'command' || step.state !== 'finished' || step.exitCode === undefined) return undefined;
  const recorded = step.exitCode === 0 && checkpoint.verification?.step === step.id
    && normalizeVerificationCommand(checkpoint.verification.command) === normalizeVerificationCommand(step.label)
    ? checkpoint.verification : undefined;
  if (!recorded && step.exitCode === 0) return undefined;

  const at = Date.now();
  const facts = { ...emptyFacts(previous?.sessionId ?? id), ...previous,
    verifications: previous?.verifications.slice() ?? [], updatedAt: at };
  appendVerification(facts, {
    command: step.label, ok: step.exitCode === 0, at, settled: 0, coveredFiles: [], repoWide: false,
    generation: step.verificationGeneration,
    ...(step.workspaceRevision ? { workspaceRevision: step.workspaceRevision } : {}),
    ...(recorded?.passes ? { reportedPasses: recorded.passes } : {}),
    ...(recorded?.files ? { reportedCoverageFiles: recorded.files } : {}),
  });
  const interrupted = facts.interrupted || facts.approvals.some(approval => !approval.resolution);
  return toSnapshot({ ...facts, interrupted, approvals: facts.approvals.map(approval => approval.resolution
    ? approval : { ...approval, resolution: { approved: false, interrupted: true, value: '', at } }) });
}

export async function checkpointReceiptState(checkpoint: RunCheckpoint, read: (root: string) => Promise<string | null>):
  Promise<'current' | 'changed' | 'unknown'> {
  const receipt = checkpoint.verification;
  if (!receipt) return 'unknown';
  const step = checkpoint.steps.find(candidate => candidate.id === receipt.step);
  if (step?.kind !== 'command' || step.state !== 'finished' || step.exitCode !== 0 || !step.workspaceRevision
    || normalizeVerificationCommand(step.label) !== normalizeVerificationCommand(receipt.command)) return 'unknown';
  const revision = await read(checkpoint.root);
  if (!revision) return 'unknown';
  return revision === step.workspaceRevision ? 'current' : 'changed';
}
