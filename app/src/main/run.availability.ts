import type { RunCheckpoint, RunTimeline } from '../../../src/engine/desktop.state.api';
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
