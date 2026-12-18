import { threadActivity, type ThreadSummary } from '../../shared/threads';

export type WorkspaceAction = 'open' | 'approval' | 'review' | 'resume';
export type WorkspaceGroup = 'attention' | 'active' | 'recent';

export interface WorkspaceRun {
  thread: ThreadSummary;
  group: WorkspaceGroup;
  action: WorkspaceAction;
  status: string;
}

export function workspaceRuns(threads: readonly ThreadSummary[]): WorkspaceRun[] {
  return threads.filter(thread => thread.origin === 'project')
    .flatMap((thread): WorkspaceRun[] => {
      const entry = (group: WorkspaceGroup, action: WorkspaceAction): WorkspaceRun[] =>
        [{ thread, group, action, status: threadActivity(thread).label }];
      if (thread.status === 'needs-you') return entry('attention', 'approval');
      if (thread.waiting === 'storage') return entry('attention', 'open');
      if (thread.status === 'working' || thread.status === 'starting') return entry('active', 'open');
      if (thread.runAction) return entry('attention', thread.runAction);
      if (thread.queued || thread.wakes?.length) return entry('active', 'open');
      if (thread.outcome || thread.lastInputId) return entry('recent', thread.check ? 'review' : 'open');
      return [];
    }).sort((a, b) => Number(b.action === 'approval') - Number(a.action === 'approval') || b.thread.updatedAt - a.thread.updatedAt);
}

// Welcome has one primary action. Keep the workspace and chat ordering independent.
export function welcomePriority(runs: readonly WorkspaceRun[]): WorkspaceRun | undefined {
  return runs.find(run => run.action === 'approval')
    ?? runs.find(run => run.action === 'resume')
    ?? runs.find(run => run.action === 'review' && run.group === 'attention')
    ?? runs.find(run => run.action === 'review' && run.thread.check === 'failed')
    ?? runs.find(run => run.group === 'active')
    ?? runs.find(run => run.group === 'attention');
}

export function workspaceResumeTarget(thread: Pick<ThreadSummary, 'lastInputId'>, run: { id: string; canResume: boolean } | null): string | undefined {
  return run?.canResume && run.id === thread.lastInputId ? run.id : undefined;
}
