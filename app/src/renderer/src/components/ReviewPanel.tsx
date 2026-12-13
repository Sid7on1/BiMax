import React from 'react';
import { CheckCircle2, ChevronRight, CircleSlash, Clock3, Terminal } from 'lucide-react';
import type { ReviewSnapshot } from '../protocol';
import type { TranscriptItem } from '../engine.state';
import { toolProblem } from '../../../../../src/protocol/tool.activity';
import { ToolCard } from './Transcript';

export function ReviewPanel({ review, activity, items }: {
  review: ReviewSnapshot | null;
  activity?: React.ReactNode;
  items: TranscriptItem[];
}): React.ReactElement {
  const approvals = review?.approvals.filter(a => a.kind !== 'question').reverse() ?? [];
  const pending = approvals.filter(a => !a.resolution);
  const decisions = approvals.filter(a => a.resolution);
  const calls = items.filter(item => item.kind === 'tool').slice(-12).reverse();
  const issues = calls.filter(({ call }) => toolProblem(call)).length;
  const running = calls.filter(({ call }) => call.status === 'running').length;

  return <div className="tool-call-panel h-full overflow-y-auto px-1 pb-4 text-xs">
    {activity}
    {!activity && pending.map(a => <div key={a.id} className="mb-3 rounded-lg border border-amber/25 bg-amber/5 p-3">
      <div className="mb-1 flex items-center gap-1.5 font-medium text-amber"><Clock3 size={13} /> Waiting for approval</div>
      <p className="break-words text-ink">{a.question}</p>
    </div>)}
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
    ) : !activity && !pending.length && <div className="flex flex-col items-center gap-2 py-10 text-center">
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
