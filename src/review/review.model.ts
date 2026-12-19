/**
 * The review domain model — one authoritative description of "where does this task's change
 * stand?", derived from recorded FACTS rather than stored as mutable status flags.
 *
 * Facts are appended by the ReviewManager at the engine's existing points of truth:
 *   - approvals      ← ProtocolHost request/reply round-trips (veto, diff, ask)
 *   - changes        ← agent.loop's successful-mutation site (CLAIMING_TOOLS + pathOf; prose/media
 *                      remain reviewable even though they deliberately open no build/test claim)
 *   - verifications  ← agent.loop's evidence site (isEvidenceCommand + real exit codes)
 *   - checkpoints    ← the Time Machine (/checkpoint, /rewind, auto-snapshots)
 *   - todos          ← the live plan (todo_update)
 *
 * The lifecycle STATE is a pure function of those facts plus transient liveness — it can never
 * drift from what actually happened, survives crash/restart by construction (facts persist per
 * thread), and old threads with no facts degrade to 'idle' instead of erroring.
 */

import type { ModuleExportChange } from './module.exports';
import { createHash } from 'node:crypto';
import { currentChecks, describesCurrentChanges, freshTestReport, requiresBuildVerification, verificationState } from './review.verdict';

export type ReviewApprovalKind = 'permission' | 'diff' | 'question';

export interface ReviewApproval {
  id: number;                 // the ProtocolHost request id (wire-visible)
  kind: ReviewApprovalKind;
  question: string;
  requestedAt: number;
  resolution?: {
    value: string;
    approved: boolean;
    at: number;
    /** True when the answer never arrived — process died / host detached / thread rotated. */
    interrupted?: boolean;
  };
}

export interface ReviewChange {
  file: string;
  tools: string[];            // distinct mutating tools that touched this file, in first-seen order
  edits: number;              // successful mutating tool calls attributed to this file
  lastCallId?: string;        // last tool_call id — deep link into the transcript
  lastAt: number;
  generation?: number;
}

export interface ReviewVerification {
  problem?: 'failed' | 'empty' | 'missing' | 'changed';
  /** Full command identity when the display label had to be shortened. */
  commandHash?: string;
  testPasses?: number; // Direct runner count, independent of the files it covered.
  reportedPasses?: number;
  reportedCoverageFiles?: string[];
  command: string;
  ok: boolean;
  settled: number;            // how many open claims this evidence run settled
  coveredFiles: string[];     // exact mutation claims covered by this run
  repoWide: boolean;          // successful command had no path restriction
  at: number;
  generation?: number;
  workspaceRevision?: string;
}

export interface ReviewCheckpointFact {
  id: string;                 // '' when the attempt failed
  label: string;
  ts: number;
  auto: boolean;
  ok: boolean;
}

export interface ReviewTodo { content: string; status: string }

export interface ReviewFacts {
  version: 1;
  sessionId: string;
  approvals: ReviewApproval[];
  changes: ReviewChange[];
  moduleExports?: ModuleExportChange[];
  verifications: ReviewVerification[];
  checkpoints: ReviewCheckpointFact[];
  todos: ReviewTodo[];
  /** Set when this facts file was reloaded with approvals still pending — the resolvers died. */
  interrupted?: boolean;
  updatedAt: number;
}

export type ReviewStateName =
  | 'idle'                 // no plan, no changes
  | 'planning'             // a plan exists, nothing mutated yet
  | 'awaiting_approval'    // an unresolved approval request is blocking the engine
  | 'applying'             // a mutating tool is running right now
  | 'unverified'           // changes exist; no evidence run has covered them since the last edit
  | 'verification_failed'  // a current check failed without a successful retry
  | 'verified'             // evidence since the last edit was green — ready to checkpoint
  | 'checkpointed';        // verified AND a checkpoint was taken after the last edit

/** The wire/persisted snapshot — everything a front-end needs to render the review surface. */
export interface ReviewSnapshot {
  sessionId: string;
  state: ReviewStateName;
  nextAction: string;
  approvals: ReviewApproval[];
  changes: ReviewChange[];
  moduleExports?: ModuleExportChange[];
  verifications: ReviewVerification[];
  /** Recent checkpoint attempts, including failures; lastCheckpoint remains the latest success. */
  checkpoints: ReviewCheckpointFact[];
  lastCheckpoint: ReviewCheckpointFact | null;
  todos: ReviewTodo[];
  interrupted: boolean;
  persistence?: 'pending' | 'unsaved' | 'unreadable';
  updatedAt: number;
}

export function emptyFacts(sessionId: string): ReviewFacts {
  return {
    version: 1, sessionId,
    approvals: [], changes: [], verifications: [], checkpoints: [], todos: [],
    updatedAt: Date.now(),
  };
}

const VERIFICATION_CAP = 50;

// Live and recovered commands must agree on retry identity, even when
// their visible labels are truncated. Never persist the omitted text.
export function appendVerification(facts: ReviewFacts, result: ReviewVerification): void {
  const { changes, verifications } = facts;
  const command = result.command.trim();
  const run = { ...result, command: command.slice(0, 200),
    ...(command.length > 200 && { commandHash: createHash('sha256').update(command).digest('hex') }) };
  verifications.push(run);
  if (verifications.length <= VERIFICATION_CAP) return;

  // Evict history before evidence. A busy test loop must not hide the
  // only failed check or a different command's contribution to coverage.
  const sameRevision = verifications.filter(v => v.workspaceRevision === run.workspaceRevision);
  const current = new Set(currentChecks(changes, sameRevision));
  const history = verifications.findIndex(v => v !== run && (
    !describesCurrentChanges(changes, v) || v.workspaceRevision !== run.workspaceRevision || !current.has(v)));
  const index = history >= 0 ? history : verifications.findIndex(v => v !== run && v.ok);
  verifications.splice(Math.max(0, index), 1);
}

export function pendingApprovals(facts: ReviewFacts): ReviewApproval[] {
  return facts.approvals.filter(a => !a.resolution);
}

function lastChangeAt(facts: ReviewFacts): number {
  return facts.changes.reduce((m, c) => Math.max(m, c.lastAt), 0);
}

function lastFailure(facts: ReviewFacts): ReviewVerification | null {
  return currentChecks(facts.changes, facts.verifications).reverse().find(run => !run.ok) ?? null;
}


function lastGoodCheckpoint(facts: ReviewFacts): ReviewCheckpointFact | null {
  for (let i = facts.checkpoints.length - 1; i >= 0; i--) {
    if (facts.checkpoints[i].ok) return facts.checkpoints[i];
  }
  return null;
}

/**
 * The lifecycle, derived. Precedence (highest wins):
 *   awaiting_approval → applying → (no changes: planning|idle) →
 *   verification_failed | verified | checkpointed | unverified   (ordered by fact timestamps)
 *
 * A verification only counts if it ran AFTER the newest change (retries supersede failures;
 * an edit after a green run makes the task unverified again). 'checkpointed' additionally
 * requires a successful checkpoint after the newest change — a stale snapshot from before this
 * batch of edits is history, not safety.
 */
export function deriveReviewState(facts: ReviewFacts, live?: { applying?: boolean }): ReviewStateName {
  if (pendingApprovals(facts).length > 0) return 'awaiting_approval';
  if (live?.applying) return 'applying';
  const changedAt = lastChangeAt(facts);
  if (facts.changes.length === 0) {
    return facts.todos.some(t => t.status !== 'completed') ? 'planning' : 'idle';
  }
  // The verdict itself is shared with the window's end-of-run summary (./review.verdict).
  const verdict = verificationState(facts.changes, facts.verifications);
  if (verdict !== 'verified') return verdict;
  const cp = lastGoodCheckpoint(facts);
  return cp && cp.ts >= changedAt ? 'checkpointed' : 'verified';
}

/** One calm sentence: current status + the user's next action. */
export function nextActionFor(state: ReviewStateName, facts: ReviewFacts): string {
  switch (state) {
    case 'idle':
      return 'No changes in this task yet.';
    case 'planning': {
      const total = facts.todos.length;
      const done = facts.todos.filter(t => t.status === 'completed').length;
      return `Plan in progress — ${done} of ${total} steps done, nothing changed yet.`;
    }
    case 'awaiting_approval': {
      const p = pendingApprovals(facts)[0];
      const q = (p?.question || '').replace(/\s+/g, ' ').slice(0, 80);
      return `Waiting on you: ${q}`;
    }
    case 'applying':
      return 'Applying changes…';
    case 'unverified':
      if (freshTestReport(facts.changes, facts.verifications) !== undefined) {
        return facts.verifications.at(-1)?.reportedCoverageFiles?.length
          ? 'The wrapper reported passing tests and the files listed below. Run a direct check to verify the edits.'
          : 'The command reported passing tests. Review has no coverage evidence for the changed files.';
      }
      if (!facts.changes.some(change => requiresBuildVerification(change.file))) {
        return `${facts.changes.length} non-code file${facts.changes.length === 1 ? '' : 's'} changed. No current build or test result.`;
      }
      return `${facts.changes.length} file${facts.changes.length === 1 ? '' : 's'} changed. No passing check covers all current edits.`;
    case 'verification_failed': {
      const v = lastFailure(facts);
      return `Check failed (${(v?.command || '').slice(0, 60)}). Inspect the failure before relying on these changes.`;
    }
    case 'verified':
      return 'Passing checks cover the recorded code changes.';
    case 'checkpointed':
      return 'Verified and checkpointed — safe to finish or continue.';
  }
  return 'Review state unavailable.';
}

/** True when the heuristic reply text reads as consent (Approve / Yes / Always / Allow…). */
export function readsAsApproved(kind: ReviewApprovalKind, value: string): boolean {
  if (kind === 'question') return true; // informational — an answer is not a grant/deny
  return /^\s*(a(pprove)?|y(es)?|always|allow|accept|ok)\b/i.test(value || '');
}

export function toSnapshot(facts: ReviewFacts, live?: { applying?: boolean }): ReviewSnapshot {
  const state = deriveReviewState(facts, live);
  return {
    sessionId: facts.sessionId,
    state,
    nextAction: nextActionFor(state, facts),
    approvals: facts.approvals.slice(-30),
    changes: facts.changes,
    ...(facts.moduleExports?.length ? { moduleExports: facts.moduleExports } : {}),
    // The manager already bounds this history. The renderer needs the same
    // evidence as the engine to recompute the verdict after an external edit.
    verifications: facts.verifications.slice(),
    checkpoints: facts.checkpoints.slice(-10),
    lastCheckpoint: lastGoodCheckpoint(facts),
    todos: facts.todos,
    interrupted: !!facts.interrupted,
    updatedAt: facts.updatedAt,
  };
}
