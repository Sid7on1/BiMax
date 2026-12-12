import { useEffect, useMemo, useState } from 'react';
import { verificationState, type ReviewSnapshot } from './protocol';

export function reviewAtRevision(review: ReviewSnapshot, revision: string | null): ReviewSnapshot {
  const verifications = review.verifications.map(check => ({
    ...check, stale: !revision || check.workspaceRevision !== revision,
  }));
  if (!verifications.some(check => check.stale)) return review;
  const canVerify = review.state === 'verified' || review.state === 'checkpointed' || review.state === 'verification_failed';
  const state = canVerify ? verificationState(review.changes, verifications) : review.state;
  return {
    ...review, verifications, state,
    nextAction: canVerify && state === 'unverified'
      ? 'The saved check is out of date. Run a check on the current workspace.' : review.nextAction,
  };
}

export function useReviewRevision(threadId: string | undefined, review: ReviewSnapshot | null): ReviewSnapshot | null {
  const [observed, setObserved] = useState<{ threadId: string; receipt?: string; revision: string | null }>();
  const hasReceipts = !!review?.verifications.length;
  const receipt = review?.verifications.at(-1)?.workspaceRevision;
  const read = window.bimax.threads.workspaceRevision;
  useEffect(() => {
    if (!threadId || !hasReceipts || !read) return;
    let live = true;
    let active = false;
    let refreshAgain = false;
    const refresh = async () => {
      if (active) { refreshAgain = true; return; }
      active = true;
      try {
        const revision = await read(threadId).catch(() => null);
        if (live && !refreshAgain) setObserved({ threadId, receipt, revision });
      } finally {
        active = false;
        if (live && refreshAgain) { refreshAgain = false; void refresh(); }
      }
    };
    void refresh();
    const stop = window.bimax.files.onChanged(() => {
      setObserved(undefined);
      void refresh();
    });
    const poll = setInterval(() => void refresh(), 4000);
    return () => { live = false; stop(); clearInterval(poll); };
  }, [threadId, hasReceipts, receipt, read]);
  return useMemo(() => {
    if (!review || !hasReceipts || !read) return review;
    const revision = observed && observed.threadId === threadId && observed.receipt === receipt ? observed.revision : null;
    return reviewAtRevision(review, revision);
  }, [threadId, review, observed, hasReceipts, receipt, read]);
}
