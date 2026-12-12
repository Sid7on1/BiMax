import React from 'react';
import { Clock3, CircleCheck, CircleX } from 'lucide-react';
import type { ReviewSnapshot } from '../protocol';
import type { TranscriptItem } from '../engine.state';
import { ToolCard } from './Transcript';

export function ReviewPanel({ review, activity, items }: {
  review: ReviewSnapshot | null;
  activity?: React.ReactNode;
  items: TranscriptItem[];
}): React.ReactElement {
  const recentApprovals = review?.approvals.filter(a => a.kind !== 'question' && (!activity || a.resolution)).reverse() ?? [];
  const calls = items.filter(item => item.kind === 'tool').slice(-12).reverse();
  return <div className="h-full overflow-y-auto">
    {activity}
    {!recentApprovals.length && !activity && <p className="text-xs text-dim">No approvals yet</p>}
      {recentApprovals.length > 0 && (
        <div className="mt-2 border-t border-line pt-2">
          <div className="mb-1 text-[9.5px] font-medium tracking-[0.08em] text-faint uppercase">Approvals</div>
          {recentApprovals.map((approval) => (
            <div key={`${approval.id}-${approval.requestedAt}`} className="flex items-start gap-1.5 py-0.5 text-[10.5px]">
              {!approval.resolution ? <Clock3 size={10} className="mt-0.5 shrink-0 text-amber" />
                : approval.resolution.approved ? <CircleCheck size={10} className="mt-0.5 shrink-0 text-moss" />
                  : <CircleX size={10} className="mt-0.5 shrink-0 text-rust" />}
              <span className="min-w-0 flex-1 break-words text-dim" title={approval.question}>{approval.question}</span>
              <span className="shrink-0 capitalize text-faint">{approval.kind}</span>
              <span className="shrink-0 text-dim">{!approval.resolution ? 'Pending' : approval.resolution.interrupted ? 'Interrupted'
                : approval.kind === 'question' ? 'Answered' : approval.resolution.approved ? 'Approved' : 'Declined'}</span>
            </div>
          ))}
        </div>
      )}

    <h2 className="mt-4 mb-2 border-t border-line pt-3 text-xs font-medium text-ink">Recent tool calls</h2>
    {!calls.length && <p className="text-xs text-dim">No tool calls yet</p>}
    {calls.map(({ call }) => <ToolCard key={call.activityId ?? call.id} call={call} />)}
  </div>;
}
