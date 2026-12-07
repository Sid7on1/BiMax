import React, { useEffect, useRef, useState } from 'react';
import type { RunTimeline as Timeline } from '../../../../../src/engine/api';
import type { ThreadList } from '../../../shared/threads';
import { Button } from './ui/button';

const STEP = { read: 'Read', edit: 'Edit', command: 'Command', other: 'Tool' };
const ACTIVE_STEP = { read: 'Reading files', edit: 'Editing files', command: 'Running a command', other: 'Using a tool' };

const STATUS: Record<Timeline['status'], string> = {
  running: 'Run in progress', recovering: 'Recovering verification', completed: 'Run complete',
  failed: 'Run incomplete', interrupted: 'Run interrupted', 'needs-review': 'Review required',
};
type Action = 'resume' | 'stop' | 'retry';
type Waiting = NonNullable<ThreadList['threads'][number]['waiting']>;
const testsPassed = (count: number) => `${count} ${count === 1 ? 'test' : 'tests'} passed`;
const USAGE_PHASES = { planning: 'Planning', repair: 'Repair', resume: 'Resume' } as const;
const number = new Intl.NumberFormat();
const QUEUE_STATUS: Record<Waiting, string> = {
  memory: 'Queued until engine memory is available',
  engine: 'Message saved. Waiting for Bimax to start.',
  resume: 'Messages saved for retry',
  folder: 'Waiting for another run in this folder',
  storage: 'Queued messages are waiting for storage',
};

export function RunTimeline({ threadId, needsInput, onReview, onPendingCheck }: {
  threadId: string;
  needsInput: boolean;
  onReview: () => void;
  onPendingCheck: (threadId: string, command?: string) => void;
}) {
  const [run, setRun] = useState<Timeline | null>(null);
  const [pending, setPending] = useState<ReadonlySet<Action>>(() => new Set());
  const inFlight = useRef(new Set<Action>());
  const requestRefresh = useRef<() => void>(() => {});
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState<Waiting>();
  const active = run?.status === 'running' || run?.status === 'recovering';

  useEffect(() => {
    let active = true;
    let read = Promise.resolve();
    let queued = false;
    const refresh = () => {
      if (queued) return;
      queued = true;
      read = read.then(async () => {
        queued = false;
        try {
          const state = await window.bimax.threads.runState(threadId);
          if (active) setRun(state);
        } catch { if (active) setError('The saved run timeline could not be opened.'); }
      });
    };
    let listed = false;
    const updateQueue = (list: ThreadList) => {
      if (active) setWaiting(list.threads.find(thread => thread.id === threadId)?.waiting);
    };
    const off = window.bimax.threads.onList((list: ThreadList) => {
      listed = true;
      updateQueue(list);
      refresh();
    });
    void window.bimax.threads.list().then((list: ThreadList) => { if (!listed) updateQueue(list); }).catch(() => {});
    requestRefresh.current = refresh;
    refresh();
    return () => { active = false; off(); };
  }, [threadId]);

  useEffect(() => {
    if (!active) return;
    // Running commands can remain silent for minutes. Refresh the small saved checkpoint
    // while this timeline is visible, with at most one follow-up read already queued.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') requestRefresh.current();
    }, 750);
    return () => window.clearInterval(timer);
  }, [active]);

  useEffect(() => {
    onPendingCheck(threadId, run?.pendingCheck);
  }, [onPendingCheck, threadId, run?.pendingCheck]);

  if (!run && !error && !waiting) return null;
  const act = async (action: Action) => {
    const actions = inFlight.current;
    const stopRecovery = action === 'stop' && run?.status === 'recovering' && run.canStop && actions.has('resume');
    if (actions.has(action) || (actions.size && !stopRecovery) || (action !== 'retry' && !run)) return;
    actions.add(action);
    setPending(new Set(actions));
    setError('');
    try {
      if (action === 'retry') {
        if (!await window.bimax.threads.start(threadId)) throw new Error('Bimax could not start this conversation.');
      } else if (run) {
        const result = await window.bimax.threads.runAction(threadId, run.id, action);
        if (!result.ok) throw new Error(result.error || 'Bimax could not change this run.');
      }
      requestRefresh.current();
    } catch (error) { setError((error as Error).message); }
    finally {
      actions.delete(action);
      setPending(new Set(actions));
    }
  };
  const verification = run?.status === 'completed' ? run.verification : undefined;
  const stagedChecks = run?.approvedStages && run.steps.filter(step =>
    step.kind === 'command' && step.state === 'finished' && step.exitCode === 0 && (step.passedTests || step.checkConfirmed));
  const multipleChecks = stagedChecks && stagedChecks.length > 1;
  const passes = multipleChecks ? stagedChecks.reduce((total, step) => total + (step.passedTests ?? 0), 0) : verification?.passes;
  const checkLabel = multipleChecks && stagedChecks.some(step => step.checkConfirmed) ? `${stagedChecks.length} checks passed`
    : passes ? `${testsPassed(passes)}${multipleChecks ? ` across ${stagedChecks.length} checks` : ''}` : 'Check passed';
  const current = active ? run?.steps.findLast(step => step.state === 'started') : undefined;
  const changed = new Set(run?.steps.filter(step => step.kind === 'edit' && step.state === 'finished').map(step => step.label)).size;
  const queueStatus = waiting ? QUEUE_STATUS[waiting] : '';
  return (
    <section aria-label="Run timeline" className="mx-4 my-2 min-w-0 rounded-xl border border-line bg-raise/50 px-3 py-2.5 text-xs text-ink">
      {queueStatus && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-dim">{queueStatus}</p>
          {waiting === 'resume' && <Button variant="accent" size="sm" disabled={pending.size > 0}
            onClick={() => void act('retry')}>{pending.has('retry') ? 'Retrying…' : 'Retry queued messages'}</Button>}
        </div>
      )}
      {run && <div className={queueStatus ? 'mt-2 border-t border-line pt-2' : undefined}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div role="status" className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">
            <p className="flex items-center gap-2 text-[13px] font-semibold">
              <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${verification ? 'bg-moss' : active ? 'bg-ember' : 'bg-dim'}`}/>
              {run.status === 'recovering' ? STATUS.recovering
                : active && needsInput ? 'Waiting for you'
                : current?.verifying ? 'Running verification'
                  : current ? ACTIVE_STEP[current.kind] : STATUS[run.status]}
            </p>
            {current && !needsInput && <p className="mt-0.5 text-dim"><code>{current.label}</code></p>}
            {verification && <div data-run-receipt="" className="mt-1 text-dim">
              <p>
                {changed > 0 && `${changed} ${changed === 1 ? 'file' : 'files'} edited · `}
                <span className="text-moss">{checkLabel}</span>
              </p>
              {!multipleChecks && <code className="mt-0.5 block">{verification.command}</code>}
            </div>}
            {run.pendingCheck && <p className="mt-0.5 text-dim"><code>{run.pendingCheck}</code> still needs a result</p>}
            {run.recovery && <p className="mt-0.5 text-dim">{run.recovery}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {run.canResume && <Button variant="accent" size="sm" disabled={pending.size > 0}
              onClick={() => void act('resume')}>{pending.has('resume') ? 'Resuming…' : 'Resume'}</Button>}
            {run.canStop && <Button variant="outline" size="sm"
              disabled={pending.has('stop') || (pending.size > 0 && !(run.status === 'recovering' && pending.has('resume')))}
              onClick={() => void act('stop')}>{pending.has('stop') ? 'Stopping…' : 'Stop'}</Button>}
            <Button variant={run.status === 'needs-review' ? 'accent' : 'ghost'} size="sm" onClick={onReview}>Review</Button>
          </div>
        </div>
        {!!run.usage?.length && <details className="mt-1.5 min-w-0">
          <summary className="w-fit cursor-pointer rounded-sm py-1.5 text-dim hover:text-ink">Model usage by phase</summary>
          <dl className="space-y-1 py-1 [overflow-wrap:anywhere]">
            {Object.entries(USAGE_PHASES).map(([phase, label]) => {
              const usage = run.usage?.find(row => row.phase === phase);
              if (!usage) return null;
              return <div key={phase} className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                <dt className="font-medium">{label}</dt>
                <dd className="text-dim tabular-nums">
                  {number.format(usage.requests)} {usage.requests === 1 ? 'call' : 'calls'} · {number.format(usage.input + usage.output)} reported tokens
                  {usage.estimated > 0 && ` · ${number.format(usage.estimated)} estimated`}
                  {usage.pending > 0 && ` · ${number.format(usage.pending)} reserved`}
                </dd>
              </div>;
            })}
          </dl>
        </details>}
        {run.approvedStages && <details className="mt-1.5 min-w-0">
          <summary className="w-fit cursor-pointer rounded-sm py-1.5 text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-ember">
            Approved repair plan
          </summary>
          <ol className="ml-4 max-h-28 list-decimal space-y-2 overflow-y-auto [overflow-wrap:anywhere]">
            {run.approvedStages.map(stage => <li key={stage.file}>
              {stage.packageDir && <p className="font-semibold">{stage.packageDir}</p>}
              <p className="font-medium">{[stage.file, ...(stage.additionalFiles ?? [])].join(', ')}{stage.goal ? ` · ${stage.goal}` : ''}</p>
              <code className="text-dim">{stage.command}</code>
              {stage.generalCheck && <p className="text-dim">
                Check source <code>{stage.generalCheck.evidenceFile}</code> · Exit 0
                {stage.generalCheck.successLine && <> and <code>{stage.generalCheck.successLine}</code></>}
              </p>}
            </li>)}
          </ol>
        </details>}
        {run.steps.length > 0 && <details className="mt-1.5 min-w-0">
          <summary className="w-fit cursor-pointer rounded-sm py-1.5 text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-ember">
            {run.steps.length} recorded {run.steps.length === 1 ? 'step' : 'steps'}
          </summary>
          <ol className="mt-1 max-h-28 divide-y divide-line overflow-y-auto">
            {run.steps.map(step => <li key={step.id} className="flex flex-wrap justify-between gap-x-2 gap-y-1 py-1.5">
              <span className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
                <span className="text-dim">{step.retryOf ? 'Verification retry' : step.verifying ? 'Verification' : STEP[step.kind]} · </span>{step.label}
              </span>
              <span className="text-dim">{step.passedTests ? testsPassed(step.passedTests) : step.checkConfirmed ? 'Check passed' : step.exitCode !== undefined ? `Exit ${step.exitCode}`
                : step.state === 'started' ? (active ? 'Started' : 'Outcome unknown')
                  : step.state === 'interrupted' ? 'Interrupted' : step.state === 'failed' ? 'Failed' : 'Finished'}</span>
            </li>)}
          </ol>
        </details>}
      </div>}
      {error && <p role="alert" className="mt-1.5 [overflow-wrap:anywhere]">{error}</p>}
    </section>
  );
}
