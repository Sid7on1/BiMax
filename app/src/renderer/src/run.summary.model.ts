/**
 * What the latest run did, for the one quiet line the conversation ends on (UI fix list item 41: "stream the work,
 * design the ending — the completion summary controls what the user remembers about the whole run").
 *
 * The engine's review snapshot covers the whole session; a run is everything after the person's latest message. So
 * the run's changes are the files edited since that message, and whether they are checked is decided by the engine's
 * own verdict (`verificationState`, one definition shared through the protocol) applied to those files only — the
 * Review panel and this line can never disagree about what "checked" means.
 *
 * A check-only request can have a result without edits. Ordinary conversation gets no receipt.
 * The run timeline owns interruption. Review's interrupted flag describes historical approvals.
 */

import type { TranscriptItem } from './engine.state';
import { currentChecks, describesCurrentChanges, freshTestReport, requiresBuildVerification, verificationCovers, verificationState, type ReviewSnapshot } from './protocol';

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
  checks: { command: string; ok: boolean; stale?: boolean; revisionUnknown?: boolean; reportedPasses?: number }[];
}

const MAX_COMMAND = 48;

function shortCommand(command: string): string {
  // Preserve the check itself when a long working directory would
  // otherwise consume the entire label. The recorded command stays intact.
  const one = command.replace(/\s+/g, ' ').trim().replace(/^cd (?:"[^"]+"|'[^']+'|[^\s;&|]+) && /, 'cd … && ');
  return one.length > MAX_COMMAND ? `${one.slice(0, MAX_COMMAND - 1)}…` : one;
}

function baseName(file: string): string {
  return file.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? file;
}

/** The latest run's observed changes, with its verdict once work has settled. */
export function runSummary(items: TranscriptItem[], review: ReviewSnapshot | null, busy: boolean,
  earlierUser?: { id: string; at: number }, pendingCheck?: string, interrupted = false): RunSummary | null {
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
  const checks = review.verifications.filter((run) => run.at >= from.at);
  if (!changes.length && !checks.length && !pendingCheck) return null;

  const inProgress = busy || review.state === 'awaiting_approval' || review.state === 'applying';
  const state = verificationState(changes, checks);
  const current = currentChecks(changes, checks);
  const failed = current.findLast(run => !run.ok);
  const covered = state === 'verified' ? current.findLast(run => verificationCovers(changes, [run])) : undefined;
  const reported = freshTestReport(changes, checks);
  const reportLabel = reported === undefined ? undefined
    : `${reported} ${reported === 1 ? 'test' : 'tests'} reported passing`;
  const verdict: RunVerdict = inProgress ? 'in-progress' : interrupted ? 'stopped'
    : state === 'verification_failed' ? 'failed' : pendingCheck ? 'unchecked'
    : state === 'verified' ? 'verified'
    : changes.length > 0 && reported === undefined && !changes.some(change => requiresBuildVerification(change.file)) ? 'no-check-needed' : 'unchecked';

  const deleted = changes.length > 0 && changes.every(change => change.tools.length === 1 && change.tools[0] === 'DeleteTool');
  const verb = deleted ? 'Deleted' : 'Changed';
  const what = changes.length === 0 ? 'No recorded edits' : changes.length === 1 ? `${verb} ${baseName(changes[0].file)}` : `${verb} ${changes.length} files`;
  const partial = current.at(-1);
  const previous = checks.at(-1);
  const outdated = previous?.stale && !partial && reported === undefined;
  const outdatedLabel = previous?.revisionUnknown ? 'check unconfirmed' : 'check out of date';
  const outdatedNote = previous?.revisionUnknown ? 'Could not confirm the saved check against the current workspace.'
    : 'The saved check is out of date for this workspace.';
  // A foreground exit is a recorded fact even for a custom command
  // whose coverage is unknown. Never promote it to verification evidence.
  let lastExit: number | undefined;
  if (!current.length && changes.length) {
    const lastEdit = Math.max(...changes.map(change => change.lastAt));
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.kind === 'msg' && item.msg.role === 'user') break;
      if (item.kind !== 'tool') continue;
      const call = item.call;
      if (call.parentId || call.commandRunning || call.status === 'running' ||
          !Number.isInteger(call.exitCode) || !(Date.parse(call.startTime) >= lastEdit)) continue;
      lastExit = call.exitCode;
      break;
    }
  }
  const commandFailure = lastExit !== undefined && lastExit > 0 ? 'Last command exited with code ' + lastExit : '';
  const checkResult = failed ? `${shortCommand(failed.command)} failed`
    : covered ? `${shortCommand(covered.command)} passed` : 'Checks passed across the changed files';
  // Describe only the scope of recorded commands. Do not infer what an
  // arbitrary project script actually exercised from the name of the script.
  const staticOnly = current.length > 0 && current.every(run =>
    /^(?:npx )?(?:tsc|eslint)(?:\s+[-\w./]+)*$/.test(run.command.trim()));
  const scope = staticOnly ? 'Static checks only. Runtime behavior remains unconfirmed.' : '';
  const headline = {
    'in-progress': `${what} · work in progress`,
    verified: `${what} · ${checkResult}`,
    failed: `${what} · ${checkResult}`,
    unchecked: pendingCheck ? `${what} · requested check pending`
      : reportLabel ? `${what} · ${reportLabel}`
      : commandFailure ? `${what} · ${commandFailure}`
      : outdated ? `${what} · ${outdatedLabel}`
      : partial ? `${what} · ${shortCommand(partial.command)} passed` : `${what} · not checked yet`,
    'no-check-needed': deleted ? what : `${what} · no check recorded`,
    stopped: `Stopped · ${what.charAt(0).toLowerCase()}${what.slice(1)} so far`,
  }[verdict];
  const next = {
    'in-progress': '',
    verified: scope,
    failed: pendingCheck ? 'The requested check is also pending.' : 'Check the failure details before relying on this change.',
    unchecked: pendingCheck ? shortCommand(pendingCheck) + ' has no current result.'
      : commandFailure ? 'Check the command output in the transcript. Coverage remains unconfirmed.'
      : outdated ? outdatedNote
      : reported === undefined ? partial ? 'Coverage of these edits is unconfirmed.' : 'No current build or test result recorded.'
      : checks.at(-1)?.reportedCoverageFiles?.length ? 'The test runner reported file paths, but coverage of these edits is unconfirmed.'
        : changes.length ? 'The runner did not say which changed files it tested.' : 'The runner did not report which files it tested.',
    'no-check-needed': '',
    stopped: [
      state === 'verified' || failed ? checkResult + '.' : reportLabel ? reportLabel + '. Coverage unconfirmed.'
        : commandFailure ? commandFailure + '. Coverage unconfirmed.'
        : outdated ? 'No current check. ' + outdatedNote : partial ? shortCommand(partial.command) + ' passed. Coverage unconfirmed.' : 'No current check recorded.',
      state === 'verified' && scope,
      pendingCheck && shortCommand(pendingCheck) + ' is pending.',
    ].filter(Boolean).join(' '),
  }[verdict];

  return {
    key: `run-${from.id}`,
    verdict,
    headline,
    next,
    files: changes.map((change) => ({ file: change.file, edits: change.edits })),
    checks: checks.map(run => ({
      command: run.command, ok: run.ok,
      ...(!describesCurrentChanges(changes, run) && { stale: true }),
      ...(run.revisionUnknown && { revisionUnknown: true }),
      ...(run.reportedPasses !== undefined && { reportedPasses: run.reportedPasses }),
    })),
  };
}
