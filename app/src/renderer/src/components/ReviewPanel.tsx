import React from 'react';
import { CheckCircle2, ChevronRight, CircleSlash, Clock3, Terminal } from 'lucide-react';
import type { ReviewSnapshot, SubAgentClaim } from '../protocol';
import type { TranscriptItem } from '../engine.state';
import { currentEvidence, toolProblem } from '../protocol';
import { ToolCard } from './Transcript';

export function ReviewPanel({ review, activity, items, subagents = [] }: {
  review: ReviewSnapshot | null;
  activity?: React.ReactNode;
  items: TranscriptItem[];
  subagents?: SubAgentClaim[];
}): React.ReactElement {
  const approvals = review?.approvals.filter(a => a.kind !== 'question').reverse() ?? [];
  const pending = approvals.filter(a => !a.resolution);
  const decisions = approvals.filter(a => a.resolution);
  const checks = review ? currentEvidence(review.changes, review.verifications) : [];
  const previous = !checks.length ? review?.verifications.at(-1) : undefined;
  const normalized = (file: string) => file.replace(/\\/g, '/').replace(/^\.\//, '');
  const changes = new Set(review?.changes.map(change => normalized(change.file)));
  const inconclusive = checks.filter(check => !check.ok && check.problem && check.problem !== 'failed').length;
  const failed = checks.filter(check => !check.ok).length - inconclusive;
  const passed = checks.filter(check => check.ok && check.reportedPasses === undefined).length;
  const reported = checks.filter(check => check.ok && check.reportedPasses !== undefined).length;
  const calls = items.filter(item => item.kind === 'tool').slice(-12).reverse();
  const issues = calls.filter(({ call }) => !call.recovered && toolProblem(call)).length;
  const running = calls.filter(({ call }) => call.status === 'running').length;

  return <div className="tool-call-panel h-full overflow-y-auto px-1 pb-4 text-xs">
    {activity}
    {!activity && pending.map(a => <div key={a.id} className="mb-3 rounded-lg border border-amber/25 bg-amber/5 p-3">
      <div className="mb-1 flex items-center gap-1.5 font-medium text-amber"><Clock3 size={13} /> Waiting for approval</div>
      <p className="break-words text-ink">{a.question}</p>
    </div>)}
    {previous && <p className="my-2 px-3 py-2 text-dim">
      {previous.revisionUnknown ? 'Could not confirm the last check against the current files.'
        : 'The last check is out of date for these files.'}
    </p>}
    {checks.length > 0 && <details className="group my-2 rounded-xl border border-line px-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 py-2.5 text-dim">
        <ChevronRight size={13} className="group-open:rotate-90" />
        <span className="mr-auto font-medium text-ink">Current checks</span>
        {passed > 0 && <span>{passed} passed</span>}
        {inconclusive > 0 && <span className="text-amber">{inconclusive} unconfirmed</span>}
        {failed > 0 && <span className="text-rust">{failed} failed</span>}
        {reported > 0 && <span>{reported} reported</span>}
      </summary>
      <ul className="divide-y divide-line">
        {checks.slice().reverse().map(check => {
          const issue = check.problem === 'empty' ? 'No tests ran'
            : check.problem === 'missing' ? 'Previously failing cases were not confirmed'
            : check.problem === 'changed' ? 'Check inputs changed' : 'Failed';
          const count = check.reportedPasses ?? check.testPasses;
          const covered = new Set(check.coveredFiles.map(normalized).filter(file => changes.has(file))).size;
          const scope = check.reportedPasses !== undefined ? 'Coverage unconfirmed' : check.repoWide ? 'Project check' : covered
            ? `${covered} changed file${covered === 1 ? '' : 's'} covered`
            : 'Coverage unconfirmed';
          return <li key={check.commandHash ?? check.command} className="py-2">
            <code className="text-ink [overflow-wrap:anywhere]">{check.command}</code>
            <p className="mt-1 text-dim">{!check.ok ? issue : count
              ? `${count} test${count === 1 ? '' : 's'} reported passing · ${scope}` : 'Passed · ' + scope}</p>
          </li>;
        })}
      </ul>
    </details>}
    {subagents.length > 0 && <WorkerPanel agents={subagents} items={items} />}
    {calls.length ? (
      <section aria-label="Recent tool calls">
        <header className="flex flex-wrap items-center gap-2 py-3">
          <h3 className="mr-auto font-medium text-ink">Recent activity <span className="ml-1 text-faint">{calls.length}</span></h3>
          {running > 0 && <span className="rounded-full bg-amber/10 px-2 py-0.5 text-amber">{running} running</span>}
          {issues > 0 && <span className="rounded-full bg-rust/10 px-2 py-0.5 text-rust">{issues} {issues === 1 ? 'issue' : 'issues'}</span>}
        </header>
        <div className="divide-y divide-line/60">
          {calls.map(({ call }) => <div className="py-1.5" key={call.activityId ?? call.id}>
            <ToolCard call={call} />
          </div>)}
        </div>
      </section>
    ) : !activity && !checks.length && !previous && !pending.length && !subagents.length && <div className="flex flex-col items-center gap-2 py-10 text-center">
      <Terminal size={20} className="text-faint" />
      <h3 className="font-medium text-ink">No tool calls yet</h3>
      <p className="max-w-52 leading-5 text-dim">When Bimax uses a tool, you can open its result here.</p>
    </div>}
    {decisions.length > 0 && <details className="group mt-3 border-t border-line pt-3">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-dim hover:text-ink">
        <ChevronRight size={13} className="group-open:rotate-90" /> Past approvals <span className="text-faint">{decisions.length}</span>
      </summary>
      {decisions.map(({ id, requestedAt, resolution, question }) => (
        <div key={id + '-' + requestedAt} className="mt-3 flex items-start gap-2 px-1 leading-4">
          {resolution?.approved ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-moss" />
            : <CircleSlash size={13} className="mt-0.5 shrink-0 text-rust" />}
          <div className="min-w-0">
            <div className="font-medium text-ink">{resolution?.interrupted ? 'Interrupted' : resolution?.approved ? 'Approved' : 'Declined'}</div>
            <p className="break-words text-dim">{question}</p>
          </div>
        </div>
      ))}
    </details>}
  </div>;
}


export function WorkerPanel({ agents, items }: { agents: SubAgentClaim[]; items: TranscriptItem[] }) {
  const workers = [...agents].sort((a, b) =>
    Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt);
  return <section aria-label="Sub-agents" className="pb-2">
    <h3 className="py-3 font-medium text-ink">Sub-agents</h3>
    <div className="divide-y divide-line rounded-xl border border-line bg-well/40">
      {workers.map(agent => {
        const active = agent.status === 'running';
        const label = active ? agent.queued ? 'Waiting' : 'Running'
          : agent.status === 'done' ? 'Reported' : 'Stopped';
        const scope = agent.scope === '(unscoped)' ? agent.agentType : agent.scope;
        const calls = items.filter(item => item.kind === 'tool' && item.call.parentId === agent.taskId).slice(-6).reverse();
        return <details key={agent.taskId} className="group px-3">
          <summary className="flex cursor-pointer list-none items-center gap-2 py-2.5">
            <ChevronRight size={12} className="shrink-0 text-dim group-open:rotate-90" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-ink">{scope}</div>
              <div className="mt-1 flex items-center gap-1.5 text-dim">
                <span className={active && !agent.queued ? 'text-moss' : agent.status === 'failed' ? 'text-amber' : ''}>{label}</span>
                <span>· {agent.toolCalls} {agent.toolCalls === 1 ? 'call' : 'calls'}</span>
              </div>
            </div>
          </summary>
          <div className="space-y-2 pb-3 text-dim">
            <p className="break-words">{scope}</p>
            {agent.status === 'failed' ? <p>No report was returned.</p>
              : agent.queued ? <p>Waiting for capacity in this turn.</p>
              : active && agent.progress ? <p className="break-words">{agent.progress}</p>
              : !active && agent.result ? <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{agent.result}</p> : null}
            {calls.map(item => item.kind === 'tool' && <ToolCard key={item.call.activityId ?? item.call.id} call={item.call} />)}
          </div>
        </details>;
      })}
    </div>
  </section>;
}
