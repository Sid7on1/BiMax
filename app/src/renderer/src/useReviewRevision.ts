import type {} from './global';
import { useEffect, useMemo, useState } from 'react';
import { onReceiptPoll, SingleFlightRefresh } from './refresh.controller';
import { currentChecks, verificationState, type ReviewSnapshot } from './protocol';

export function reviewAtRevision(review: ReviewSnapshot, revision: string | null): ReviewSnapshot {
  const verifications = review.verifications.map(check => {
    if (revision && check.workspaceRevision === revision) return check;
    return { ...check, stale: true, revisionUnknown: !revision || !check.workspaceRevision };
  });
  if (!verifications.some(check => check.stale)) return review;
  // Approval and work in progress take precedence. Otherwise both the label
  // and the explanation must come from the evidence for this revision.
  if (!['verified', 'checkpointed', 'verification_failed', 'unverified'].includes(review.state))
    return { ...review, verifications };
  const verdict = verificationState(review.changes, verifications);
  const state = verdict === 'verified' && review.state === 'checkpointed' ? 'checkpointed' : verdict;
  let nextAction = review.nextAction;
  if (state === 'verification_failed') {
    const failure = currentChecks(review.changes, verifications).findLast(run => !run.ok);
    nextAction = `Check failed (${failure?.command.slice(0, 60)}). Inspect the failure before relying on these changes.`;
  } else if (state === 'verified') {
    nextAction = 'Passing checks cover the recorded code changes.';
  } else if (state === 'unverified') {
    const available = verifications.filter(check => !check.stale);
    nextAction = available.length ? 'No passing check covers all current edits.'
      : verifications.at(-1)?.revisionUnknown ? 'The saved checks could not be matched to the current workspace.'
      : 'The saved checks are out of date for this workspace.';
  }
  return { ...review, verifications, state, nextAction };
}

export function useReviewRevision(threadId: string | undefined, review: ReviewSnapshot | null): ReviewSnapshot | null {
  const [observed, setObserved] = useState<{ threadId: string; receipt?: string; revision: string | null }>();
  const hasReceipts = !!review?.verifications.length;
  const receipt = review?.verifications.findLast(check => !!check.workspaceRevision)?.workspaceRevision;
  const read = window.bimax.threads.workspaceRevision;
  useEffect(() => {
    if (!threadId || !receipt || !read) return;
    const reader = new SingleFlightRefresh<string>({
      expectedProject: threadId,
      fetch: () => read(threadId),
      stampOf: () => null,
      onResult: revision => setObserved(previous =>
        previous?.threadId === threadId && previous.receipt === receipt && previous.revision === revision
          ? previous : { threadId, receipt, revision }),
    });
    const changed = () => {
      // Invalidate immediately. No earlier read can reinstate this receipt.
      reader.setGeneration(reader.generation + 1);
      setObserved(undefined);
      if (!document.hidden) reader.request();
    };
    const stop = window.bimax.files.onChanged(changed);
    const offPoll = onReceiptPoll(() => reader.poll());
    if (!document.hidden) reader.request();
    return () => { reader.dispose(); stop(); offPoll(); };
  }, [threadId, receipt, read]);
  return useMemo(() => {
    if (!review || !hasReceipts) return review;
    const revision = receipt && observed && observed.threadId === threadId && observed.receipt === receipt ? observed.revision : null;
    return reviewAtRevision(review, revision);
  }, [threadId, review, observed, hasReceipts, receipt, read]);
}
