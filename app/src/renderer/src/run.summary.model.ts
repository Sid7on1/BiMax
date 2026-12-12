/**
 * What the latest run did, for the one quiet line the conversation ends on (UI fix list item 41: "stream the work,
 * design the ending — the completion summary controls what the user remembers about the whole run").
 *
 * The engine's review snapshot covers the whole session; a run is everything after the person's latest message. So
 * the run's changes are the files edited since that message, and whether they are checked is decided by the engine's
 * own verdict (`verificationState`, one definition shared through the protocol) applied to those files only — the
 * Review panel and this line can never disagree about what "checked" means.
 *
 * No line when the run changed nothing: a question answered needs no receipt, and a receipt on every reply is noise.
 */

import type { TranscriptItem } from './engine.state';
import { freshTestReport, requiresBuildVerification, verificationState, type ReviewSnapshot } from './protocol';

export type RunVerdict = 'in-progress' | 'verified' | 'failed' | 'unchecked' | 'no-check-needed' | 'stopped';

export interface RunSummary {
  /** Stable for one run: the id of the message that started it. */
  key: string;
  verdict: RunVerdict;
  /** What happened, in one line: "Changed retry.ts · npm test passed". */
  headline: string;
  /** What the person might do next, only when something is left to do. */
  next: string;
  files: { file: string; edits: number }[];
  /** The checks that ran during this run, oldest first. */
  checks: { command: string; ok: boolean }[];
}

const MAX_COMMAND = 48;

function shortCommand(command: string): string {
  const one = command.replace(/\s+/g, ' ').trim();
  return one.length > MAX_COMMAND ? `${one.slice(0, MAX_COMMAND - 1)}…` : one;
}

function baseName(file: string): string {
  return file.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? file;
}

/** The latest run's observed changes, with its verdict once work has settled. */
export function runSummary(items: TranscriptItem[], review: ReviewSnapshot | null, busy: boolean,
  earlierUser?: { id: string; at: number }, pendingCheck?: string): RunSummary | null {
  if (!review) return null;

  let start = earlierUser;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'msg' && item.msg.role === 'user') {
      const at = Date.parse(item.msg.timestamp);
      start = Number.isFinite(at) ? { id: item.msg.id, at } : undefined;
      break;
    }
  }
  if (!start) return null;
  const from = start;

  const changes = review.changes.filter((change) => change.lastAt >= from.at);
  if (changes.length === 0) return null;
  const checks = review.verifications.filter((run) => run.at >= from.at);

  const inProgress = busy || review.state === 'awaiting_approval' || review.state === 'applying';
  const verdict: RunVerdict = inProgress ? 'in-progress' : review.interrupted
    ? 'stopped'
    : pendingCheck ? 'unchecked' : !changes.some((change) => requiresBuildVerification(change.file))
      ? 'no-check-needed'
      : (() => {
        const state = verificationState(changes, review.verifications);
        return state === 'verified' ? 'verified' : state === 'verification_failed' ? 'failed' : 'unchecked';
      })();

  const deleted = changes.every(change => change.tools.length === 1 && change.tools[0] === 'DeleteTool');
  const verb = deleted ? 'Deleted' : 'Changed';
  const what = changes.length === 1 ? `${verb} ${baseName(changes[0].file)}` : `${verb} ${changes.length} files`;
  const last = [...checks].reverse().find(run => !run.stale && run.reportedPasses === undefined);
  const lastGreen = [...checks].reverse().find(run => !run.stale && run.reportedPasses === undefined && run.ok);
  const reported = freshTestReport(changes, checks);
  const headline = {
    'in-progress': `${what} · work in progress`,
    verified: `${what} · ${lastGreen ? `${shortCommand(lastGreen.command)} passed` : 'checked'}`,
    failed: `${what} · ${last ? `${shortCommand(last.command)} failed` : 'a check failed'}`,
    unchecked: pendingCheck ? `${what} · requested check pending`
      : reported === undefined ? `${what} · not checked yet` : `${what} · passing tests reported`,
    'no-check-needed': deleted ? what : `${what} · no test needed for text or media`,
    stopped: `Stopped · ${what.charAt(0).toLowerCase()}${what.slice(1)} so far`,
  }[verdict];
  const next = {
    'in-progress': '',
    verified: '',
    failed: 'Needs a fix before it can be trusted — the details are in Review.',
    unchecked: pendingCheck ? 'Open Review for the requested check.' : reported === undefined ? 'Review has no passing check that covers these edits.'
      : checks.at(-1)?.reportedCoverageFiles?.length ? 'Review lists the files the wrapper reported executing.'
        : 'Review has no coverage evidence for the changed files.',
    'no-check-needed': '',
    stopped: 'The run was stopped before it finished; check what it left.',
  }[verdict];

  return {
    key: `run-${from.id}`,
    verdict,
    headline,
    next,
    files: changes.map((change) => ({ file: change.file, edits: change.edits })),
    checks: checks.filter(run => !run.stale).map((run) => ({ command: run.command, ok: run.ok })),
  };
}
