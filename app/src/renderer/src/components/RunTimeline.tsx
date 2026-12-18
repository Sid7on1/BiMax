import type {} from '../global';
import React, { useEffect, useRef, useState } from 'react';
import type { RunTimeline as Timeline } from '../../../../../src/engine/api';
import type { ThreadList } from '../../../shared/threads';
import type { Outbound } from '../protocol';
import { Button } from './ui/button';
import { onReceiptPoll, SingleFlightRefresh } from '../refresh.controller';
import { FinishAlert } from './FinishAlert';

const STEP = { read: 'Read', edit: 'Edit', command: 'Command', other: 'Tool' };
const ACTIVE_STEP = { read: 'Reading files', edit: 'Editing files', command: 'Running a command', other: 'Using a tool' };

const STATUS: Record<Timeline['status'], string> = {
  running: 'Run in progress', recovering: 'Recovering verification', completed: 'Run complete',
  failed: 'Run incomplete', interrupted: 'Run interrupted', 'needs-review': 'Review required',
};
type TimelineRead = { run: Timeline | null };
type Action = 'resume' | 'stop' | 'retry';
type Waiting = NonNullable<ThreadList['threads'][number]['waiting']> | 'turn';
const testsPassed = (count: number) => `${count} ${count === 1 ? 'test' : 'tests'} passed`;
const USAGE_PHASES = { planning: 'Planning', repair: 'Repair', resume: 'Resume' } as const;
const number = new Intl.NumberFormat();
const QUEUE_STATUS: Record<Waiting, string> = {
  memory: 'Waiting for memory to free up.',
  engine: 'Waiting for Bimax to start.',
  resume: 'Retry when you’re ready.',
  folder: 'Waiting for the other run in this folder.',
  storage: 'Waiting for storage.',
  turn: 'Waiting for the current reply to finish.',
};

export function RunTimeline({ threadId, answeredTurn, needsInput, onReview, onEvidence, compact = false }: {
  threadId: string;
  answeredTurn?: string;
  needsInput: boolean;
  onReview: () => void;
  onEvidence: (threadId: string, command: string | undefined, recordedCheck: boolean, interrupted: boolean) => void;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [run, setRun] = useState<Timeline | null>(null);
  const [pending, setPending] = useState<ReadonlySet<Action>>(() => new Set());
  const inFlight = useRef(new Set<Action>());
  const reader = useRef<SingleFlightRefresh<TimelineRead> | null>(null);
  const [error, setError] = useState('');
  const [readFailed, setReadFailed] = useState(false);
  const [queue, setQueue] = useState<{ waiting: Waiting; count: number }>();
  const active = run?.status === 'running' || run?.status === 'recovering';

  useEffect(() => {
    let live = true;
    const controller = new SingleFlightRefresh<TimelineRead>({
      expectedProject: threadId,
      fetch: async () => ({ run: await window.bimax.threads.runState(threadId) }),
      stampOf: () => null,
      onResult: result => {
        // A missing checkpoint is a successful read. Only a failed IPC call
        // needs a retry, and only that error clears on the next good read.
        setRun(result?.run ?? null);
        setReadFailed(result === null);
      },
    });
    reader.current = controller;
    const refresh = () => {
      controller.setGeneration(controller.generation + 1);
      controller.request();
    };
    let listed = false;
    let haveList = false;
    let selected: ThreadList['threads'][number] | undefined;
    const updateQueue = (list: ThreadList) => {
      if (!live) return;
      const next = list.threads.find(thread => thread.id === threadId);
      const count = next?.queued ?? 0;
      const waiting = next?.waiting ?? (count ? 'turn' : undefined);
      setQueue(current => current?.waiting === waiting && current?.count === count ? current
        : waiting ? { waiting, count } : undefined);
      if (haveList && (selected?.status !== next?.status || selected?.lastInputId !== next?.lastInputId)) refresh();
      haveList = true;
      selected = next;
    };
    const off = window.bimax.threads.onList((list: ThreadList) => {
      listed = true;
      updateQueue(list);
    });
    const offCheckpoint = window.bimax.onMessage((event: unknown, owner?: string) => {
      const msg = event as Outbound;
      if (owner === threadId && msg?.t === 'event' && msg.name === 'run_checkpoint_changed') refresh();
    });
    const offFiles = window.bimax.files.onChanged(() => { if (!document.hidden) refresh(); });
    void window.bimax.threads.list().then((list: ThreadList) => { if (!listed) updateQueue(list); }).catch(() => {});
    controller.request();
    return () => { live = false; reader.current = null; controller.dispose(); off(); offCheckpoint(); offFiles(); };
  }, [threadId]);

  const watchReceipt = !!run?.verification || !!run?.verificationStale || readFailed;
  useEffect(() => {
    if (!watchReceipt) return undefined;
    return onReceiptPoll(() => reader.current?.poll());
  }, [watchReceipt]);

  const recordedCheck = run?.status === 'completed' && !!run.verification;
  useEffect(() => {
    onEvidence(threadId, run?.pendingCheck, recordedCheck, run?.status === 'interrupted');
  }, [onEvidence, threadId, run?.pendingCheck, recordedCheck, run?.status]);

  if (!run && !error && !readFailed && !queue && !(needsInput && compact)) return null;
  // Keep queue delivery, interruptions and recovery actions accessible. Ordinary
  // progress, approvals and completed checks already have dedicated surfaces.
  const showRun = !compact || expanded || !!run?.canResume || run?.status === 'recovering' || run?.status === 'interrupted';
  if (!showRun && !queue && !error && !readFailed) return null;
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
      reader.current?.request();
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
  const staleLabel = run?.verificationUnknown ? 'Unconfirmed' : 'Out of date';
  const title = needsInput ? 'Waiting for you' : run?.status === 'recovering' ? STATUS.recovering
    : run?.status === 'failed' && answeredTurn === run.id ? 'Answer delivered · Work incomplete'
    : run?.status === 'needs-review' && run.verificationStale ? `Saved check · ${staleLabel}`
    : current?.verifying ? 'Running verification' : current ? ACTIVE_STEP[current.kind] : run ? STATUS[run.status] : undefined;
  const resume = run?.canResume && !needsInput && (
    <Button variant="accent" size="sm" disabled={pending.size > 0}
      onClick={() => void act('resume')}>{pending.has('resume') ? 'Resuming…' : 'Resume'}</Button>
  );
  const declaredChecks = new Set([run?.pendingCheck, run?.verification?.command, ...(run?.approvedStages?.map(stage => stage.command) ?? [])]);
  const checks = compact && !expanded ? [] : run?.steps.filter(step => step.kind === 'command'
    && (declaredChecks.has(step.label) || step.verifying || step.passedTests !== undefined || step.checkConfirmed)) ?? [];
  return (
    <section aria-label={run || needsInput ? 'Run timeline' : 'Message delivery'}
      className={`my-2 min-w-0 rounded-xl border border-line bg-raise/50 px-3 py-2.5 text-xs text-ink ${compact ? 'mx-4 max-h-[40vh] overflow-y-auto' : ''}`}>
      {queue && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="status" className="min-w-0 [overflow-wrap:anywhere]">
            <strong>{queue.count > 0 ? `${queue.count} ${queue.count === 1 ? 'message' : 'messages'} queued` : 'Run waiting to resume'}</strong>
            <p className="mt-0.5 text-dim">{QUEUE_STATUS[queue.waiting]}</p>
          </div>
          {queue.waiting === 'resume' && <Button variant="accent" size="sm" disabled={pending.size > 0}
            onClick={() => void act('retry')}>{pending.has('retry') ? 'Retrying…' : 'Retry queued messages'}</Button>}
        </div>
      )}
      {compact && showRun && title && <div className={`flex flex-wrap items-center justify-between gap-2 ${queue ? 'mt-2 border-t border-line pt-2' : ''}`}>
        <strong role="status">{title}</strong>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant={needsInput ? 'accent' : 'ghost'} size="sm" onClick={needsInput ? onReview : () => setExpanded(value => !value)}>
            {needsInput ? 'Review approval' : expanded ? 'Hide run' : 'Review run'}
          </Button>
          {!expanded && resume}
        </div>
      </div>}
      {showRun && (!compact || expanded) && run && <div className={queue ? 'mt-2 border-t border-line pt-2' : undefined}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div role="status" className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">
            <p className="flex items-center gap-2 text-[13px] font-semibold">
              <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${verification ? 'bg-moss' : active ? 'bg-ember' : 'bg-dim'}`}/>
              {title}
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
            {resume}
            {run.canStop && <Button variant="outline" size="sm"
              disabled={pending.has('stop') || (pending.size > 0 && !(run.status === 'recovering' && pending.has('resume')))}
              onClick={() => void act('stop')}>{pending.has('stop') ? 'Stopping…' : 'Stop'}</Button>}
          </div>
        </div>
        {checks.length > 0 && <section aria-label="Recorded checks" className="mt-3 border-t border-line pt-2">
          <h3 className="font-semibold">Recorded checks</h3>
          <ul className="mt-1 divide-y divide-line">
            {checks.map(step => <li key={step.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-1.5">
              <code className="min-w-0 flex-1 basis-28 [overflow-wrap:anywhere]">{step.label}</code>
              <span className={step.exitCode === 0 && !run.verificationStale ? 'text-moss' : step.exitCode && step.exitCode !== 0 ? 'text-rust' : 'text-dim'}>
                {run.verificationStale && step.exitCode === 0 ? `${staleLabel} · previously exited 0`
                  : step.exitCode === 0 && step.passedTests !== undefined ? testsPassed(step.passedTests)
                  : step.exitCode === 0 && step.checkConfirmed ? 'Confirmed · Exit 0'
                  : step.exitCode !== undefined ? `Exit ${step.exitCode}`
                    : step.state === 'started' ? active ? 'Running' : 'Result pending' : 'Result unavailable'}
              </span>
            </li>)}
          </ul>
        </section>}
        {run.status === 'running' && <FinishAlert key={run.id} id={threadId} />}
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
            {run.approvedStages.map((stage, index) => <li key={`${index}:${stage.file}`}>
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
              <span className="text-dim">{run?.verificationStale && step.exitCode === 0 ? `${staleLabel} · previously exited 0`
                : step.passedTests ? testsPassed(step.passedTests) : step.checkConfirmed ? 'Check passed' : step.exitCode !== undefined ? `Exit ${step.exitCode}`
                : step.state === 'started' ? (active ? 'Started' : 'Outcome unknown')
                  : step.state === 'interrupted' ? 'Interrupted' : step.state === 'failed' ? 'Failed' : 'Finished'}</span>
            </li>)}
          </ol>
        </details>}
      </div>}
      {readFailed && <p role="status" className="mt-1.5 text-dim">Couldn’t load this run. Retrying…</p>}
      {error && <p role="alert" className="mt-1.5 [overflow-wrap:anywhere]">{error}</p>}
    </section>
  );
}
