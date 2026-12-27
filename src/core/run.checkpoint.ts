import { findingText, type Finding } from './check.invariants';
import { validCliReview, type CliReview } from '../protocol/cli.review';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { resolvePath } from '../tools/path.util';
import { redactForLedger } from './execution.ledger';
import {
  approvedRepairTestPasses, awaitVerification, checkpointVerificationCommand, clearVerification, javascriptRepairCheck, normalizeVerificationCommand, syncCheckpointDirectory,
  verificationFromPreviousBoot, verificationWasStopped, type VerificationJob,
} from './run.verification';
import { compareCheck, type CheckBaseline } from './check.comparison';
import { commandOutput, testReportProblem, testTotals } from '../utils/test.report';
import { reportedNodeTests } from '../mind/outcome.sensor';
import { isEvidenceCommand, isPythonUnittestCommand } from '../mind/epistemic.ledger';
import { isReplayActive } from './replay.scope';
import { MAX_RUN_STEPS, stageFiles, validRepairStages, type RepairStage } from './run.stages';
import type { RunTokenPhase } from '../governor/token.ledger';
import { generalRepairOutputMatches, type GeneralRepairCheck } from './general.repair.check';
import { reviewGeneration } from '../review/review.generation';
import { captureWorkspaceRevision, captureWorkspaceRevisions } from '../review/workspace.revision';
import { acceptsCheck, confirmedChecks, requestedChecks, validRequestedChecks } from './run.requirements';
import { normalizePatchArguments } from '../tools/edit.arguments';

export type RunOutcome = 'running' | 'completed' | 'failed' | 'interrupted' | 'needs-review' | 'recovering';
type StepKind = 'read' | 'edit' | 'command' | 'other';
export interface RunStep {
  id: string;
  tool: string;
  label: string;
  kind: StepKind;
  state: 'started' | 'finished' | 'failed' | 'interrupted';
  path?: string;
  hash?: string;
  edits?: Array<{ path: string; hash: string }>;
  before?: Array<{ path: string; hash?: string }>;
  rejectedEdits?: Array<{ path: string; fingerprint: string }>;
  /** Matching before/after fingerprints for an edit that failed validation before writing. */
  rejectedEditFingerprint?: string;
  exitCode?: number;
  passedTests?: number;
  /** Edited files with unexecuted code, scoped to this exact command and revision. */
  executionGaps?: string[];
  checkConfirmed?: true;
  checkEntries?: string;
  checkExtendedFrom?: string;
  failedBaseline?: CheckBaseline;
  repairedCases?: CheckBaseline;
  verificationProblem?: 'failed' | 'empty' | 'missing' | 'changed';
  workspaceRevision?: string | null;
  /** A successful supplemental check can preserve an existing project receipt, never create one. */
  supplementalTo?: string;
  verificationGeneration?: number;
  job?: VerificationJob;
  retryTimeout?: number;
  retryOf?: string;
  background?: true;
  /** Proven by the tool factory before entering the tool implementation. */
  notStarted?: true;
}
export interface RunVerification {
  step: string;
  command: string;
  passes?: number;
  files?: string[];
}
export interface RunOwner { thread: string; directory: string; instruction: string }

export function runOwner(thread: string, root: string, instruction: string): RunOwner {
  const stat = fs.statSync(root, { bigint: true });
  if (!stat.isDirectory() || !ID.test(thread)) throw new Error('Invalid Thread folder or identity.');
  return { thread, directory: `${stat.dev}:${stat.ino}`, instruction: createHash('sha256').update(instruction).digest('hex') };
}

function validateBinding(file: string, value: RunCheckpoint): void {
  const owner = value.owner;
  if (owner === undefined) return; // Existing v1 snapshots remain readable.
  if (!owner || !HASH.test(owner.instruction) || path.basename(file) !== owner.thread + '.json'
    || runOwner(owner.thread, value.root, '').directory !== owner.directory) {
    throw new RunReplayRefusal('The saved run belongs to a different Thread or folder. Inspect the project before continuing.');
  }
}

export interface RunCheckpoint {
  owner?: RunOwner;
  version: 1;
  id: string;
  root: string;
  title: string;
  status: RunOutcome;
  repair: boolean;
  verify: boolean;
  /** The first check stays readable by version 1 clients. */
  verificationCommand?: string;
  verificationCommands?: string[];
  stages?: RepairStage[];
  planApproval?: 'pending' | 'approved';
  planRevision?: { approved: string; current: string; plan: string };
  steps: RunStep[];
  verification?: RunVerification;
  behaviorGap?: Finding;
  cliReview?: CliReview;
  // Older checkpoints may have stopped mid-repair. Retain the blocker on
  // recovery, but never create or dispatch a repair from saved state.
  obligation?: { status: 'open' | 'passed' | 'blocked' | 'exhausted'; reason?: string };
  pendingCheck?: string;
  recovery?: string;
}
export type RunTimeline = Pick<RunCheckpoint, 'id' | 'title' | 'status' | 'recovery' | 'verification' | 'pendingCheck'> & {
  verificationStale?: boolean;
  verificationUnknown?: boolean;
  approvedStages?: RepairStage[];
  usage?: RunTokenPhase[];
  steps: (Pick<RunStep, 'id' | 'label' | 'kind' | 'state' | 'exitCode' | 'passedTests' | 'checkConfirmed' | 'retryOf'> & { verifying?: boolean })[];
  canResume: boolean;
  canStop: boolean;
};

const MAX_BYTES = 256 * 1024;
const MAX_HASH_BYTES = 8 * 1024 * 1024;
const ID = /^[\w-]{1,80}$/;
const HASH = /^[a-f0-9]{64}$/;
const planDigest = (stages: RepairStage[]) => createHash('sha256').update(JSON.stringify(stages)).digest('hex');
const READS = new Set(['ReadFileTool', 'ToolSearchTool', 'GrepTool', 'GlobTool', 'ListDirectoryTool', 'CodeSearchTool', 'SearchCodeTool',
  'GraphQueryTool', 'GraphContextTool', 'ComposerSearchTool']);
export const checkpointRead = (tool: string, declared = false) => declared || READS.has(tool);
import { FILE_WRITERS as EDITS, writesFile, isNotebookRead } from '../tools/edit.capabilities';
const context = new AsyncLocalStorage<RunRecorder>();
// Nested replay has its own async scope but still inherits the caller's
// AsyncLocalStorage. Never lend the live recorder to a recorded tool.
export const currentRun = () => isReplayActive() ? undefined : context.getStore();
export const runCheckpointFile = (directory: string, threadId: string) => {
  if (!ID.test(threadId)) throw new Error('Invalid conversation ID');
  return path.join(directory, `${threadId}.json`);
};

export function readRunCheckpoint(file: string, root: string): RunCheckpoint | null {
  let input: number;
  try { input = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try {
    const stat = fs.fstatSync(input);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) throw new Error('Invalid run checkpoint file');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const length = fs.readSync(input, bytes, offset, bytes.length - offset, offset);
      if (!length) throw new Error('Incomplete run checkpoint');
      offset += length;
    }
    const value = JSON.parse(bytes.toString('utf8')) as RunCheckpoint;
    if (value?.version !== 1 || value.root !== root || !ID.test(value.id) || !Array.isArray(value.steps) || value.steps.length > MAX_RUN_STEPS
      || (value.verificationCommand !== undefined && (typeof value.verificationCommand !== 'string'
        || value.verificationCommand.length > 400 || !checkpointVerificationCommand(value.verificationCommand)))
      || (value.stages !== undefined && (!value.repair || !value.verify || !validRepairStages(value.stages)))
      || (value.planApproval !== undefined && (value.planApproval === 'pending' ? !!value.stages
        : value.planApproval !== 'approved' || !value.stages))
      || (value.planRevision && (!value.stages || value.planApproval !== 'approved'
        || ![value.planRevision.approved, value.planRevision.current, value.planRevision.plan].every(hash => typeof hash === 'string' && HASH.test(hash))
        || value.planRevision.plan !== planDigest(value.stages)))
      || (value.behaviorGap !== undefined && !Object.hasOwn(findingText, value.behaviorGap))
      || (value.cliReview !== undefined && !validCliReview(value.cliReview))
      || !validRequestedChecks(value) || (value.pendingCheck !== undefined && !requestedChecks(value).includes(value.pendingCheck))) {
      throw new Error('Invalid run checkpoint contents');
    }
    validateBinding(file, value);
    if (value.owner) {
      const ids = new Set<string>();
      for (const step of value.steps) {
        if (!step || typeof step.id !== 'string' || !ID.test(step.id) || ids.has(step.id)
          || !['edit', 'command', 'other', 'read'].includes(step.kind)
          || !['started', 'finished', 'failed', 'interrupted'].includes(step.state)
          || step.job && (step.kind !== 'command' || step.job.id !== step.id || !Number.isSafeInteger(step.job.deadline)
            || !['prepared', 'launching'].includes(step.job.phase ?? ''))) throw new Error('Invalid saved operation identity.');
        ids.add(step.id);
      }
    }
    return value;
  } finally { fs.closeSync(input); }
}

export function writeRunCheckpoint(file: string, checkpoint: RunCheckpoint): void {
  validateBinding(file, checkpoint);
  const contents = JSON.stringify(checkpoint);
  if (Buffer.byteLength(contents) > MAX_BYTES) throw new CheckpointLimitError('The run checkpoint reached its storage limit.');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.writeFileSync(fd, contents); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
    syncCheckpointDirectory(file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

function fileHash(root: string, proposed: string): { path: string; hash: string; fingerprint: string; mode: number } | undefined {
  try {
    const target = fs.realpathSync(path.resolve(root, proposed));
    const relative = path.relative(fs.realpathSync(root), target);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return undefined;
    const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.size > MAX_HASH_BYTES) return undefined;
      const bytes = fs.readFileSync(fd);
      const after = fs.fstatSync(fd);
      if (bytes.length !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return undefined;
      const hash = createHash('sha256').update(bytes).digest('hex');
      const fingerprint = createHash('sha256').update(JSON.stringify([
        hash, after.dev, after.ino, after.nlink, after.mode, after.mtimeMs, after.ctimeMs,
      ])).digest('hex');
      return { path: relative, hash, fingerprint, mode: after.mode };
    } finally { fs.closeSync(fd); }
  } catch { return undefined; }
}

export function recordedEdits(step: RunStep): Array<{ path: string; hash: string }> {
  if (step.kind !== 'edit') return [];
  return step.edits ?? (step.path && step.hash ? [{ path: step.path, hash: step.hash }] : []);
}

function rejectedTargets(step: RunStep): Array<{ path: string; fingerprint: string }> {
  if (step.kind !== 'edit' || step.state !== 'failed') return [];
  if (step.tool === 'MultiEditTool') return step.rejectedEdits ?? [];
  return step.tool === 'EditFileTool' && step.path && step.rejectedEditFingerprint
    ? [{ path: step.path, fingerprint: step.rejectedEditFingerprint }] : [];
}

type EditBaseline = NonNullable<ReturnType<typeof fileHash>>;

function collectEditBaselines(root: string, tool: string, args: Record<string, unknown>): EditBaseline[] {
  const inputs = writesFile(tool, args) && tool !== 'MultiEditTool' ? [args] : tool === 'MultiEditTool' && Array.isArray(args.edits) ? args.edits : [];
  const byFile = new Map<string, EditBaseline>();
  if (inputs.length > 100) return [];
  for (const input of inputs) {
    const file = typeof input?.path === 'string' && input.path ? fileHash(root, resolvePath(input.path, root)) : undefined;
    if (!file) return [];
    byFile.set(file.path, file);
  }
  return [...byFile.values()];
}

export class RunReplayRefusal extends Error {}
class CheckpointLimitError extends Error {}

// Do not show raw filesystem errors (paths, temp filenames) in the conversation.
export function checkpointFailure(error: unknown, started: boolean, toolFailure = false): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const kind = (error as { errorClass?: string } | undefined)?.errorClass;
  const reason = error instanceof CheckpointLimitError ? error.message
    : toolFailure && (kind === 'timeout' || code === 'ETIMEDOUT') ? 'The operation timed out.'
    : toolFailure && (code === 'ENOSPC' || code === 'EDQUOT') ? 'The operation ran out of disk space.'
    : toolFailure ? 'Bimax could not confirm the operation’s result.'
    : code === 'ENOSPC' || code === 'EDQUOT' ? 'There is no space to save the run checkpoint.'
    : code === 'EACCES' || code === 'EPERM' || code === 'EROFS' ? 'Bimax cannot write to its checkpoint folder.'
    : started ? 'Bimax could not confirm the operation’s result.' : 'Bimax could not save the run checkpoint.';
  return reason + (started
    ? ' The operation may have changed files. Inspect the changes before retrying.'
    : ' The requested operation did not start.');
}

export interface VerificationRetry { stepId: string; command: string; timeout: number }

/** Replay the ledger against the approved plan. Edits can arrive in any order within one stage. */
function stageProgress(checkpoint: RunCheckpoint, stages: RepairStage[]) {
  const effects: RunStep[] = [];
  const checks: RunStep[] = [];
  const rejectedEdits = new Map<string, string>();
  let pending = new Set(stageFiles(stages[0]));
  for (const step of checkpoint.steps) {
    if (step.kind === 'read') continue;
    const stage = stages[checks.length];
    if (stage && checkpoint.planApproval === 'approved' && step.state === 'failed' && step.kind === 'edit') {
      const rejected = step.rejectedEdits ?? (step.path && step.rejectedEditFingerprint
        ? [{ path: step.path, fingerprint: step.rejectedEditFingerprint }] : []);
      if (!rejected.length || rejected.some(({ path, fingerprint }) => !pending.has(path)
        || !/^[0-9a-f]{64}$/.test(fingerprint)
        || (rejectedEdits.has(path) && rejectedEdits.get(path) !== fingerprint))) return undefined;
      for (const { path, fingerprint } of rejected) rejectedEdits.set(path, fingerprint);
      continue;
    }
    if (!stage || step.state !== 'finished') return undefined;
    effects.push(step);
    if (step.kind === 'edit') {
      const edits = recordedEdits(step);
      if (!['EditFileTool', 'MultiEditTool'].includes(step.tool) || !edits.length) return undefined;
      for (const edit of edits) {
        if (!pending.delete(edit.path)) return undefined;
        rejectedEdits.delete(edit.path);
      }
      continue;
    }
    if (pending.size || step.kind !== 'command' || step.tool !== 'BashTool' || step.exitCode !== 0 || step.verificationProblem || step.background
      || normalizeVerificationCommand(step.label) !== stage.command
      || (checkpoint.planApproval === 'approved' && (stage.generalCheck
        ? step.checkConfirmed !== true : !Number.isSafeInteger(step.passedTests) || (step.passedTests ?? 0) < 1))) return undefined;
    checks.push(step);
    const next = stages[checks.length];
    pending = new Set(next ? stageFiles(next) : []);
  }
  return { effects, checks, pending, rejectedEdits };
}

function rejectedEditDrift(root: string, rejectedEdits: ReadonlyMap<string, string>): boolean {
  return [...rejectedEdits].some(([file, fingerprint]) => {
    const current = fileHash(root, file);
    return current?.path !== file || current.fingerprint !== fingerprint;
  });
}

function savedGeneralCheck(checkpoint: RunCheckpoint, step: RunStep): GeneralRepairCheck | undefined {
  if (checkpoint.planApproval !== 'approved' || step.kind !== 'command' || step.tool !== 'BashTool' || step.background) return undefined;
  const offset = checkpoint.steps.indexOf(step);
  if (offset < 0) return undefined;
  const stage = checkpoint.stages?.[checkpoint.steps.slice(0, offset).filter(entry => entry.kind === 'command').length];
  return stage?.command === step.label ? stage?.generalCheck : undefined;
}

function previousFailure(checkpoint: RunCheckpoint, step: RunStep) {
  const key = normalizeVerificationCommand(step.label);
  const previous = checkpoint.steps.slice(0, checkpoint.steps.indexOf(step)).reverse().find(prior =>
    prior.kind === 'command' && prior.state === 'finished' && !prior.background &&
    normalizeVerificationCommand(prior.label) === key);
  return previous?.failedBaseline ?? (step.checkEntries && previous?.repairedCases?.entries === step.checkEntries
    ? previous.repairedCases : undefined);
}

function recordVerificationOutput(checkpoint: RunCheckpoint, step: RunStep, output: { stdout?: unknown; stderr?: unknown }, code: number): void {
  const raw = JSON.stringify(output);
  const evidence = compareCheck(previousFailure(checkpoint, step), step.checkEntries, commandOutput(raw), step.checkExtendedFrom);
  const problem = testReportProblem(raw) ?? (evidence.missing ? 'missing' : evidence.changed ? 'changed' : undefined);
  if (code || problem) step.failedBaseline = evidence.baseline;
  else if (evidence.baseline.entries && evidence.baseline.required.length) step.repairedCases = evidence.baseline;
  if (code) return;
  if (problem) {
    step.verificationProblem = problem;
    return;
  }
  const general = savedGeneralCheck(checkpoint, step);
  const structured = javascriptRepairCheck(step.label) || isPythonUnittestCommand(step.label);
  if (general && !generalRepairOutputMatches(general, output)) return;
  if (!general || structured) step.passedTests = approvedRepairTestPasses(step.label, output, checkpoint.root);
  if (general && (!structured || step.passedTests)) step.checkConfirmed = true;
}

function retryArgs(step: RunStep): VerificationRetry | undefined {
  const timeout = step.retryTimeout;
  if (step.kind !== 'command' || step.tool !== 'BashTool' || step.background || step.job?.id !== step.id
    || typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout <= 0 || timeout > 600_000
    || step.label.length > 400 || !checkpointVerificationCommand(step.label)) return undefined;
  return { stepId: step.id, command: step.label, timeout };
}

/** A failed check followed solely by proven edits can be offered again on
 * explicit Resume. Never infer a command from the prompt or a file hash. */
function editedSinceFailure(run: RunCheckpoint, steps: RunStep[]) {
  if (run.verificationCommands || !run.verify || !run.repair || run.stages || !run.verificationCommand ||
      (run.status !== 'interrupted' && run.status !== 'running')) return undefined;
  const effects = steps.filter(step => step.kind !== 'read');
  let index = effects.length - 1;
  while (index >= 0 && effects[index].kind === 'edit') {
    const edit = effects[index--];
    if (edit.state !== 'finished' || !edit.workspaceRevision || !HASH.test(edit.workspaceRevision)) return undefined;
  }
  const check = effects[index];
  if (!check || check.state !== 'finished' || check.retryOf || check.verificationProblem ||
      !check.exitCode || check.exitCode < 1 || check.exitCode >= 124 ||
      check.job?.phase !== 'launching' || !check.workspaceRevision || !HASH.test(check.workspaceRevision) ||
      normalizeVerificationCommand(check.label) !== run.verificationCommand) return undefined;
  const retry = retryArgs(check);
  return retry ? { retry, revision: effects.at(-1)!.workspaceRevision!, original: check.workspaceRevision } : undefined;
}

export class RunRecorder {
  private persisted = false;
  private stalePlan = false;
  private blocked = false;
  private stoppedVerification = false;
  private readonly priorChecks = new WeakMap<RunStep, RunVerification>();
  private readonly editStarts = new WeakMap<RunStep, EditBaseline[]>();
  priorVerificationRevision(step: RunStep): string | undefined {
    const prior = this.priorChecks.get(step);
    return prior ? this.value.steps.find(entry => entry.id === prior.step)?.workspaceRevision ?? undefined : undefined;
  }
  previousFailure(step: RunStep) { return previousFailure(this.value, step); }
  // A stable point for summarizing a repeated investigation, never a
  // completion receipt. Final reconciliation still validates every effect.
  get checkedEditRevision(): string | undefined {
    const { steps, verification } = this.value;
    if (!verification || this.staged || this.blocked || this.stoppedVerification) return undefined;
    const check = steps.find(step => step.id === verification.step);
    if (!check?.workspaceRevision || check.background || check.state !== 'finished' ||
        check.exitCode !== 0 || check.verificationProblem || !acceptsCheck(this.value, check.label)) return undefined;
    if (this.requiredChecks.length && confirmedChecks(this.value).size !== this.requiredChecks.length) return undefined;
    if (!steps.some(step => step.kind === 'edit' && step.state === 'finished')) return undefined;
    return check.workspaceRevision;
  }
  get repairBlocker() {
    const state = this.value.obligation;
    return state && state.status !== 'passed'
      ? state.reason || 'An unresolved repair still needs a verified result.' : undefined;
  }
  get behaviorWarning() { return this.value.behaviorGap && findingText[this.value.behaviorGap]; }
  recordCliReview(review: CliReview) {
    if (!validCliReview(review)) throw new Error('Malformed CLI review');
    this.value.cliReview = review;
    this.save();
  }
  recordVariation(kind: Finding, mismatch: boolean) {
    if (!mismatch && this.value.behaviorGap !== kind) return;
    this.value.behaviorGap = mismatch ? kind : undefined;
    this.save();
  }
  get completedSolution(): RunCheckpoint | undefined {
    return this.persisted && this.value.status === 'completed' && this.checkedEditRevision ? this.value : undefined;
  }
  get checkpointFile(): string { return this.file; }
  get id(): string { return this.value.id; }
  get requiredChecks() { return requestedChecks(this.value); }
  get tracksVerification(): boolean { return this.value.verify; }
  get verificationInterrupted(): boolean { return this.stoppedVerification; }
  get staged(): boolean { return !!this.value.stages; }
  get approvedCompactRepair(): boolean {
    return this.value.planApproval === 'approved' && !!this.value.stages?.every(stage => stage.generalCheck || javascriptRepairCheck(stage.command));
  }
  get awaitingPlanApproval(): boolean { return this.value.planApproval === 'pending'; }
  get generalCheckNeedsReview(): boolean {
    const last = this.value.steps.filter(step => step.kind !== 'read').at(-1);
    return !!last && last.state !== 'started' && !last.checkConfirmed && !!savedGeneralCheck(this.value, last);
  }

  constructor(private file: string, private value: RunCheckpoint, private continuing = false, private retry?: VerificationRetry,
    private onSaved?: (id: string) => void, deferUntilEffect = false) {
    if (!deferUntilEffect) this.save();
  }
  within<T>(fn: () => T): T { return context.run(this, fn); }
  validateOwner(): void {
    if (this.blocked) throw new Error('The run checkpoint could not be saved. Check available storage before continuing.');
    validateBinding(this.file, this.value);
  }
  private save(): void {
    // A failed publication may have left a started operation on disk.
    // Never flush the uncommitted mutation later from settle() or a callback.
    if (this.blocked && this.value.owner) this.validateOwner();
    try { writeRunCheckpoint(this.file, this.value); }
    catch (error) { this.blocked = true; throw error; }
    this.persisted = true;
    try { this.onSaved?.(this.value.id); } catch { /* A notification failure cannot invalidate a durable write. */ }
  }

  confirmPlanDecision(stages?: RepairStage[], revision?: string): void {
    if (this.blocked || !this.awaitingPlanApproval || this.value.steps.length || (stages && !validRepairStages(stages)))
      throw new RunReplayRefusal('The pending repair plan changed. Submit the repair again.');
    if (revision !== undefined && (!stages || !HASH.test(revision))) throw new RunReplayRefusal('The reviewed workspace revision is unavailable.');
    this.value.planApproval = stages ? 'approved' : undefined;
    this.value.stages = stages ? structuredClone(stages) : undefined;
    if (stages && revision) this.value.planRevision = { approved: revision, current: revision, plan: planDigest(stages) };
    if (stages) this.value.verify = true;
    this.save();
  }

  async assertPlanRevision(signal?: AbortSignal): Promise<void> {
    const approval = this.value.planRevision;
    if (!approval) return;
    if (!this.value.stages || planDigest(this.value.stages) !== approval.plan ||
      await captureWorkspaceRevision(this.value.root, signal) !== approval.current) {
      signal?.throwIfAborted();
      this.stalePlan = true;
      throw new RunReplayRefusal('The workspace changed after plan review. Review a new plan before making more changes.');
    }
  }

  async observePlanEdits(step: RunStep, edits: Array<{ path: string; hash: string }>, signal?: AbortSignal): Promise<string | undefined> {
    const approval = this.value.planRevision;
    const previous = approval?.current ?? (this.value.steps.at(-1) === step
      ? editedSinceFailure(this.value, this.value.steps.slice(0, -1))?.revision : undefined);
    if (!previous) return undefined;
    const root = await fsp.realpath(this.value.root);
    const before = this.editStarts.get(step) ?? [];
    const proofs = before.flatMap(file => {
      const edit = edits.find(change => change.path === path.resolve(root, file.path));
      return edit ? [{ path: file.path, before: file.hash, after: edit.hash, mode: file.mode }] : [];
    });
    const observed = proofs.length === edits.length && proofs.length === before.length && proofs.length
      ? await captureWorkspaceRevisions(root, signal, proofs) : null;
    if (observed?.before === previous) return observed.current;
    if (approval) this.stalePlan = true;
    return undefined;
  }

  requestRepairPlan(): boolean {
    if (this.blocked || this.value.steps.some(step => step.kind !== 'read')) return false;
    this.value.repair = true;
    this.value.verify = true;
    delete this.value.verificationCommand;
    delete this.value.verificationCommands;
    delete this.value.pendingCheck;
    this.value.planApproval = 'pending';
    this.value.steps = [];
    this.save();
    return true;
  }

  /** Begin a durable run when the agent actually attempts an edit or a verifiable command. */
  recordTool(tool: string, args: Record<string, unknown>, readOnly = false): RunStep | undefined {
    if (isReplayActive()) return undefined;
    // Reads already have a transcript. They cannot invalidate a receipt or
    // need duplicate-write protection. Keep plan and resume admission guards.
    if (checkpointRead(tool, readOnly) || isNotebookRead(tool, args)) {
      this.assertReady();
      if (this.retry) throw new RunReplayRefusal('Resume can only retry the interrupted verification once per attempt.');
      return undefined;
    }
    const edit = writesFile(tool, args);
    const command = tool === 'BashTool' && args.background !== true && typeof args.command === 'string'
      ? normalizeVerificationCommand(args.command) : '';
    const check = !!command && (checkpointVerificationCommand(command) || isEvidenceCommand(command));
    if (!this.value.owner && !this.persisted && !this.blocked && !edit && !check) return undefined;
    if (edit) this.value.repair = true;
    if (edit || check) this.value.verify = true;
    return this.begin(tool, args);
  }

  private assertReady(): void {
    if (this.value.owner) this.validateOwner();
    if (this.blocked) throw new Error('The run checkpoint could not be saved. No further tools were started.');
    if (this.stalePlan) throw new RunReplayRefusal('Review a new plan before making more changes.');
    if (this.awaitingPlanApproval) throw new RunReplayRefusal('Approve the repair plan before starting tools.');
    if (this.stoppedVerification) throw new RunReplayRefusal('Verification was interrupted. Choose Resume to retry the saved check.');
  }

  begin(tool: string, args: Record<string, unknown>): RunStep {
    this.assertReady();
    if (this.value.steps.length >= MAX_RUN_STEPS)
      throw new CheckpointLimitError('This run reached its ' + MAX_RUN_STEPS + '-step checkpoint limit.');
    args = normalizePatchArguments(tool, args) as Record<string, unknown>;
    const kind = READS.has(tool) || isNotebookRead(tool, args) ? 'read' : writesFile(tool, args) ? 'edit' : tool === 'BashTool' ? 'command' : 'other';
    const location = typeof args.path === 'string' ? args.path : typeof args.file_path === 'string' ? args.file_path : undefined;
    const retry = this.retry;
    const editStart = collectEditBaselines(this.value.root, tool, args);
    if (this.value.stages && kind !== 'read') {
      const progress = stageProgress(this.value, this.value.stages);
      const stage = progress && this.value.stages[progress.checks.length];
      if (!progress || !stage) throw new RunReplayRefusal('There is no pending staged edit or check. Inspect the recorded results.');
      if (rejectedEditDrift(this.value.root, progress.rejectedEdits))
        throw new RunReplayRefusal('A rejected edit target changed on disk. Inspect the current diff in Git.');
      const { pending } = progress;
      const lastEdits = new Map(progress.effects.flatMap(recordedEdits).map(edit => [edit.path, edit.hash]));
      const allowed = pending.size
        ? editStart.length > 0 && editStart.every(file => pending.has(file.path)
          && (!lastEdits.has(file.path) || lastEdits.get(file.path) === file.hash))
        : tool === 'BashTool' && args.background !== true && typeof args.command === 'string'
          && (stage.generalCheck ? args.command === stage.command : normalizeVerificationCommand(args.command) === stage.command);
      if (!allowed) throw new RunReplayRefusal(pending.size
        ? `The only pending ${pending.size === 1 ? 'edit is' : 'edits are'} ${[...pending].join(', ')}. Finished effects are kept.`
        : `The pending verification is ${stage.command}. Finished effects are kept.`);
    } else if (retry) {
      if (tool !== 'BashTool' || args.command !== retry.command || args.timeout !== retry.timeout || args.background
        || this.value.steps.some(step => step.retryOf === retry.stepId)) {
        throw new RunReplayRefusal('Resume can only retry the interrupted verification once per attempt.');
      }
    } else if (this.continuing && kind !== 'read') {
      const permitsPendingCheck = kind === 'command' && typeof args.command === 'string' && args.background !== true
        && checkpointVerificationCommand(args.command) && acceptsCheck(this.value, args.command)
        && !this.value.steps.some(step => step.kind === 'command' && (!this.value.verificationCommands ||
          normalizeVerificationCommand(step.label) === normalizeVerificationCommand(String(args.command))));
      // Recheck at admission too. A failed validation cannot consume the
      // first write, nor authorize different targets after recovery.
      const permitsFirstEdit = editStart.length > 0 && this.value.steps.every(step => {
        if (step.kind === 'read') return true;
        const targets = rejectedTargets(step);
        return targets.length === editStart.length && editStart.every(file =>
          targets.some(target => target.path === file.path && target.fingerprint === file.fingerprint));
      });
      if (!permitsFirstEdit && !permitsPendingCheck) throw new RunReplayRefusal(
        'Resume preserved the previous effects. This tool call was refused before execution. Use the saved results and do only the remaining verification.');
    }
    const detail = kind === 'command' && typeof args.command === 'string' ? args.command
      : tool === 'MultiEditTool' ? editStart.map(file => file.path).join(', ') : location;
    const step: RunStep = {
      id: randomUUID(), tool, kind, state: 'started',
      label: redactForLedger(detail || tool).slice(0, 400),
      ...(retry ? { retryOf: retry.stepId } : {}),
      ...(kind === 'command' && args.background === true ? { background: true } : {}),
      ...(kind === 'edit' && location ? { path: location.slice(0, 4096) } : {}),
    };
    if (this.value.owner && editStart.length) step.before = editStart.map(({ path, hash }) => ({ path, hash }));
    this.value.steps.push(step);
    if (editStart.length) this.editStarts.set(step, editStart);
    // A new effect can invalidate a check. Even a command with an unknown result may have written files.
    if ((kind === 'command' || kind === 'edit') && this.value.verification && !this.staged) {
      const prior = this.value.verification;
      this.priorChecks.set(step, prior);
      // Preserve a version 1 receipt when the summary pointer moves on.
      if (this.value.verificationCommands) {
        const previous = this.value.steps.find(entry => entry.id === prior.step);
        if (previous?.kind === 'command' && previous.label === prior.command && previous.exitCode === 0 && !previous.verificationProblem) {
          previous.checkConfirmed = true;
          previous.passedTests ??= prior.passes;
        }
      }
    }
    if (kind !== 'read') delete this.value.verification;
    try { this.save(); }
    catch (error) { this.value.steps.pop(); throw error; }
    return step;
  }

  generalVerification(step: RunStep): GeneralRepairCheck | undefined {
    return step.state === 'started' && this.value.steps.includes(step) ? savedGeneralCheck(this.value, step) : undefined;
  }

  armVerification(step: RunStep, timeout: number, command: string, bootId?: string): VerificationJob {
    if (step.kind !== 'command' || step.background || step.state !== 'started' || step.job) throw new Error('Verification was already admitted.');
    const job: VerificationJob = { id: step.id, deadline: Date.now() + timeout + 3000, bootId, phase: 'prepared' };
    step.job = job;
    step.verificationGeneration = reviewGeneration();
    // The label can serve as exact replay data only when it contains the entire approved invocation.
    if (command.trim() === step.label && checkpointVerificationCommand(command)) step.retryTimeout = timeout;
    this.save();
    return job;
  }

  publishVerificationLaunch(step: RunStep): void {
    if (step.state !== 'started' || step.job?.phase !== 'prepared') throw new Error('The verification attempt is no longer prepared.');
    // Commit this transition before the supervisor can launch anything. A crash after this write is ambiguous without a receipt.
    step.job.phase = 'launching';
    this.save();
  }

  async confirmRetry(step: RunStep): Promise<void> {
    const pending = { ...this.value, steps: this.value.steps.filter(entry => entry !== step) };
    const retry = (await reconcileRun(pending)).retry;
    if (!retry || retry.stepId !== step.retryOf || retry.command !== step.label)
      throw new RunReplayRefusal('The workspace changed before the verification could restart. Review the current diff.');
  }

  interruptVerification(step: RunStep): void {
    this.stoppedVerification = true;
    if (retryArgs(step)) step.state = 'interrupted';
    this.save();
  }

  /** A refusal before dispatch cannot have changed the workspace. Keep the
   * original check, never credit the refusal or repeat it on resume. */
  toolNotStarted(step: RunStep): void {
    if ((step.kind !== 'command' && step.kind !== 'edit') || step.state !== 'started' || this.staged || step.job || step.retryOf
      || this.value.steps.filter(s => s.kind !== 'read').at(-1) !== step) {
      this.finish(step, false);
      return;
    }
    step.state = 'failed';
    this.editStarts.delete(step);
    step.notStarted = true;
    this.value.verification = this.priorChecks.get(step);
    this.save();
  }

  finish(step: RunStep, ok: boolean, exitCode?: number, output?: string, editValidationRejected = false,
    expectedEdits?: Array<{ path: string; hash: string }>, revisedPlan?: string, executionGaps?: string[], supplemental = false): void {
    if (step.state !== 'started') return;
    const before = this.editStarts.get(step) ?? [];
    this.editStarts.delete(step);
    // Tool arguments can be home-relative. Expand only raw input, never
    // paths from a saved proof (a literal project directory can be named ~).
    const editPaths = before.length ? before.map(file => file.path)
      : step.path ? [resolvePath(step.path, this.value.root)] : [];
    const after = (ok || editValidationRejected) && step.kind === 'edit'
      ? editPaths.map(file => fileHash(this.value.root, file)) : [];
    const proofs = after.filter((file): file is EditBaseline => !!file);
    const actualRoot = expectedEdits ? fs.realpathSync(this.value.root) : this.value.root;
    const expectedMatches = !expectedEdits || (expectedEdits.length === proofs.length && proofs.every(file =>
      expectedEdits.some(expected => path.resolve(actualRoot, file.path) === expected.path && file.hash === expected.hash)));
    const recorded = ok && proofs.length === editPaths.length && expectedMatches && (!this.value.planRevision || !!revisedPlan);
    const proof = step.tool !== 'MultiEditTool' && recorded ? proofs[0] : undefined;
    if (step.tool === 'MultiEditTool' && recorded) step.edits = proofs.map(({ path, hash }) => ({ path, hash }));
    if (!ok && editValidationRejected && before.length && before.length === proofs.length &&
      before.every((file, index) => proofs[index].fingerprint === file.fingerprint)) {
      if (step.tool === 'MultiEditTool') {
        step.rejectedEdits = before.map(({ path, fingerprint }) => ({ path, fingerprint }));
      } else {
        step.path = before[0].path;
        step.rejectedEditFingerprint = before[0].fingerprint;
      }
    }
    const settled = ok && (step.kind !== 'command' || (!step.background && Number.isInteger(exitCode)))
      && (step.kind !== 'edit' || recorded);
    if (settled && step.kind === 'command' && exitCode !== undefined && output) {
      if (executionGaps?.length) step.executionGaps = executionGaps.slice(0, 24).map(file => redactForLedger(file).slice(0, 512));
      try { recordVerificationOutput(this.value, step, JSON.parse(output), exitCode); }
      catch { /* An unreadable result cannot supply passing test counts. */ }
    }
    Object.assign(step, { state: settled ? 'finished' : 'failed', exitCode, ...(proof && { path: proof.path, hash: proof.hash }) });
    if ((step.passedTests || step.checkConfirmed) && acceptsCheck(this.value, step.label)) {
      this.value.verification = { step: step.id, command: step.label, passes: step.passedTests };
    }
    // The exit of a separate diagnostic does not change what an earlier
    // test established. Keep both outcomes on the same proven revision.
    if (supplemental && settled && step.kind === 'command' && step.workspaceRevision && !step.verificationProblem &&
        (exitCode === 0 || independentExit(step))) {
      const prior = this.priorChecks.get(step);
      const original = prior && this.value.steps.find(s => s.id === prior.step);
      if (original && original.workspaceRevision === step.workspaceRevision && original.state === 'finished' &&
          original.exitCode === 0 && !original.verificationProblem) {
        step.supplementalTo = original.id;
        this.value.verification = prior;
      }
    }
    const previousRevision = this.value.planRevision?.current;
    if (settled && step.kind === 'edit' && revisedPlan) {
      if (this.value.planRevision) this.value.planRevision.current = revisedPlan;
      else step.workspaceRevision = revisedPlan;
    }
    try { this.save(); }
    catch (error) {
      if (this.value.planRevision && previousRevision) this.value.planRevision.current = previousRevision;
      step.state = 'started';
      delete step.hash;
      delete step.edits;
      delete step.rejectedEdits;
      delete step.rejectedEditFingerprint;
      delete step.exitCode;
      delete step.passedTests;
      delete step.executionGaps;
      delete step.supplementalTo;
      delete step.checkConfirmed;
      delete step.failedBaseline;
      delete step.repairedCases;
      delete step.verificationProblem;
      if (this.value.verification?.step === step.id) delete this.value.verification;
      throw error;
    }
  }

  verification(command: string, ok: boolean, passes?: number, files?: string[]): void {
    if (!ok) return;
    if (!acceptsCheck(this.value, command)) return;
    const recent = this.value.steps.filter(step => step.kind !== 'read').at(-1);
    if (recent?.kind !== 'command' || recent.state !== 'finished' || recent.exitCode !== 0 || recent.verificationProblem
      || (this.value.planApproval === 'approved' && !recent.passedTests && !recent.checkConfirmed)
      || recent.label !== redactForLedger(command).slice(0, 400) || command.length > 400) return;
    if (this.value.verificationCommands) {
      recent.checkConfirmed = true;
      recent.passedTests ??= passes;
    }
    this.value.verification = { step: recent.id, command: recent.label, passes: recent.passedTests ?? passes,
      ...(files?.length ? { files: files.slice(0, 24).map(file => redactForLedger(file).slice(0, 512)) } : {}) };
    this.save();
  }

  pendingCompactRepairReads(): string[] | undefined {
    const stages = this.value.stages;
    if (this.blocked || !this.approvedCompactRepair || !stages) return undefined;
    const progress = stageProgress(this.value, stages);
    const stage = progress && stages[progress.checks.length];
    if (!stage || !progress) return undefined;
    if (stage.generalCheck) return [...progress.pending];
    const check = javascriptRepairCheck(stage.command);
    if (check) return progress.pending.size ? [...progress.pending, check.file] : [];
    return undefined;
  }

  async confirmedCompactRepairReceipt(): Promise<string | undefined> {
    if (this.blocked || this.stoppedVerification || !this.approvedCompactRepair) return undefined;
    const last = this.value.steps.filter(step => step.kind !== 'read').at(-1);
    if (last?.kind !== 'command' || (!last.passedTests && !last.checkConfirmed)
      || normalizeVerificationCommand(last.label) !== this.value.stages?.at(-1)?.command) return undefined;
    const result = await reconcileRun(this.value);
    if (result.complete && !this.blocked && !this.stoppedVerification) return result.note;
    return undefined;
  }

  stagedResult() {
    return reconcileRun(this.value);
  }

  markInterrupted(): void {
    if (!this.persisted || this.blocked || this.value.status !== 'running') return;
    this.value.status = 'interrupted';
    // Keep pending jobs intact until their supervisor reports a result.
    this.save();
  }

  settle(status: RunOutcome, pendingCheck?: string): void {
    if (!this.persisted && (!pendingCheck || !this.requiredChecks.includes(pendingCheck))) return;
    if ((this.value.behaviorGap || this.repairBlocker || this.value.cliReview?.failed.length) && status === 'completed') status = 'needs-review';
    this.value.status = this.awaitingPlanApproval || this.stalePlan ? 'needs-review' : this.stoppedVerification ? 'interrupted' : status;
    if (this.awaitingPlanApproval) this.value.recovery = 'Submit the repair again to review a fresh plan.';
    if (this.stalePlan) this.value.recovery = 'The workspace changed after plan review. Review a new plan before resuming.';
    this.value.pendingCheck = pendingCheck && this.requiredChecks.includes(pendingCheck) ? pendingCheck : undefined;
    this.save();
    retireVerification(this.file, this.value);
  }
}

export async function checkFile(root: string, relative: string, expected: string): Promise<boolean> {
  try {
    const canonical = await fsp.realpath(root);
    const target = await fsp.realpath(path.resolve(canonical, relative));
    if (!target.startsWith(canonical + path.sep) || path.relative(canonical, target) !== relative) return false;
    const handle = await fsp.open(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const initial = await handle.stat();
      if (!initial.isFile() || initial.size > MAX_HASH_BYTES) return false;
      const bytes = Buffer.alloc(initial.size);
      let offset = 0;
      while (offset < bytes.length) {
        const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return false;
        offset += bytesRead;
      }
      const final = await handle.stat();
      return initial.mtimeMs === final.mtimeMs && initial.ctimeMs === final.ctimeMs && initial.size === final.size
        && createHash('sha256').update(bytes).digest('hex') === expected;
    } finally { await handle.close(); }
  } catch { return false; }
}

export async function recoverVerification(file: string, checkpoint: RunCheckpoint, bootId?: string): Promise<
  'finished' | 'interrupted' | 'unconfirmed-after-restart' | undefined
> {
  validateBinding(file, checkpoint);
  const step = checkpoint.steps.filter(step => step.kind !== 'read').at(-1);
  if (!step?.job || step.state !== 'started' || step.kind !== 'command' || step.job.id !== step.id) return undefined;
  const general = savedGeneralCheck(checkpoint, step);
  if (!general && !checkpointVerificationCommand(step.label)) return undefined;
  const restarted = verificationFromPreviousBoot(step.job, bootId);
  const result = await awaitVerification(file, step.job, undefined, !restarted);
  if (result?.reason === 'killed' && retryArgs(step)) {
    step.state = 'interrupted';
    return 'interrupted';
  }
  if (restarted && result === undefined && step.job.phase === 'prepared' && retryArgs(step)
    && !await verificationWasStopped(file, step.job)) {
    step.state = 'interrupted';
    return 'interrupted';
  }
  if (!result || result.code === null) return restarted ? 'unconfirmed-after-restart' : undefined;
  if (result.code === 0 && step.workspaceRevision !== undefined
    && (!step.workspaceRevision || await captureWorkspaceRevision(checkpoint.root) !== step.workspaceRevision)) {
    step.state = 'failed';
    step.exitCode = result.code;
    return 'finished';
  }
  step.state = 'finished';
  step.exitCode = result.code;
  recordVerificationOutput(checkpoint, step, result, result.code);
  if (step.verificationProblem) return 'finished';
  const report = result.code === 0
    ? reportedNodeTests(step.label, JSON.stringify({ stdout: result.stdout, stderr: result.stderr }), checkpoint.root, checkpoint.root)
    : undefined;
  const direct = result.code === 0 && isEvidenceCommand(step.label) && !/^node [\w./-]+\.(?:js|mjs|cjs)$/.test(step.label);
  // Recovery has no live outcome observer. Retain runner counts under
  // the same direct-command gate without relaxing staged approval proof.
  if (direct && checkpoint.planApproval !== 'approved') {
    step.passedTests ??= testTotals(result.stdout + '\n' + result.stderr)?.passes;
  }
  const confirmed = checkpoint.planApproval === 'approved' ? step.passedTests || step.checkConfirmed : step.passedTests || report || direct;
  if (confirmed && acceptsCheck(checkpoint, step.label)) {
    if (checkpoint.verificationCommands) {
      step.checkConfirmed = true;
      step.passedTests ??= report?.passes;
    }
    checkpoint.verification = { step: step.id, command: step.label, passes: step.passedTests ?? report?.passes,
      ...(report?.reportedCoverageFiles ? { files: report.reportedCoverageFiles.slice(0, 24) } : {}) };
  }
  return 'finished';
}

export function retireVerification(file: string, checkpoint: RunCheckpoint): void {
  for (const step of checkpoint.steps) {
    if (step.job && step.state === 'finished') void clearVerification(file, step.job).catch(() => {});
  }
}

function independentExit(step: RunStep): boolean {
  return Number.isInteger(step.exitCode) && step.exitCode! > 0 &&
    !checkpointVerificationCommand(step.label) && !isEvidenceCommand(step.label);
}

export async function reconcileRun(checkpoint: RunCheckpoint): Promise<{
  complete: boolean; note: string; resumable?: boolean; retry?: VerificationRetry; restored?: RunStep[];
}> {
  if (checkpoint.owner) {
    try {
      if (runOwner(checkpoint.owner.thread, checkpoint.root, '').directory !== checkpoint.owner.directory)
        return { complete: false, note: 'The project folder was replaced. Review the files before continuing.' };
    } catch { return { complete: false, note: 'The original project folder is unavailable.' }; }
  }
  if (checkpoint.obligation && checkpoint.obligation.status !== 'passed')
    return {complete:false, note:checkpoint.obligation.reason || 'The repair was interrupted before verification.'};
  if (checkpoint.behaviorGap) return { complete: false, note: findingText[checkpoint.behaviorGap] };
  const neverLaunched = (step: RunStep) => !checkpoint.stages && step.state === 'failed'
    && (step.kind === 'command' || (step.kind === 'edit' && EDITS.has(step.tool) && !step.hash && !step.edits))
    && step.notStarted === true && !step.job && !step.retryOf && step.exitCode === undefined;
  const attempts = checkpoint.steps.filter(step => step.kind !== 'read');
  const supplemental = (step: RunStep) => !checkpoint.stages && step.kind === 'command' && step.state === 'finished'
    && !step.background && (step.exitCode === 0 || independentExit(step)) && !step.verificationProblem && !!step.workspaceRevision && !!step.supplementalTo
    && checkpoint.verification?.step === step.supplementalTo && checkpoint.steps.some(previous =>
      previous.id === step.supplementalTo && previous.kind === 'command' && previous.state === 'finished' &&
      previous.exitCode === 0 && previous.workspaceRevision === step.workspaceRevision && !previous.verificationProblem);
  const lastEffect = attempts.filter(step => !neverLaunched(step) && !supplemental(step)).at(-1);
  const lastAttempt = attempts.filter(step => !supplemental(step)).at(-1);
  const refusedLast = lastAttempt !== lastEffect;
  const refusedAction = lastAttempt?.kind === 'edit' ? 'edit' : 'command';
  if (lastEffect?.kind === 'command' && lastEffect.state === 'finished' && lastEffect.exitCode === 0
    && lastEffect.workspaceRevision !== undefined
    && (!lastEffect.workspaceRevision || await captureWorkspaceRevision(checkpoint.root) !== lastEffect.workspaceRevision)) {
    return { complete: false, note: 'The workspace revision changed after the saved check. Run a fresh check to verify the current files.' };
  }
  if (checkpoint.planApproval === 'pending')
    return { complete: false, note: 'The plan was not approved. Submit the repair again to review a fresh plan.' };
  if (checkpoint.stages) {
    const progress = stageProgress(checkpoint, checkpoint.stages);
    if (!progress) {
      const last = checkpoint.steps.filter(step => step.kind !== 'read').at(-1);
      const check = last && savedGeneralCheck(checkpoint, last);
      if (last && check && last.state === 'finished' && last.exitCode === 0 && !last.checkConfirmed && check.successLine) {
        return { complete: false, note: `${last.label} exited with code 0. The approved output line ${JSON.stringify(check.successLine)} was not confirmed. Inspect the check in Tool calls.` };
      }
      return { complete: false, note: 'A stage has an unconfirmed or failed effect. Inspect the recorded steps in Tool calls.' };
    }
    const { effects, checks, pending } = progress;
    if (rejectedEditDrift(checkpoint.root, progress.rejectedEdits))
      return { complete: false, note: 'A rejected edit target changed on disk. Inspect the current diff in Git.' };
    const latestEdits = new Map(effects.flatMap(recordedEdits).map(edit => [edit.path, edit.hash]));
    for (const [file, hash] of latestEdits) {
      if (!await checkFile(checkpoint.root, file, hash))
        return { complete: false, note: 'A completed stage edit changed on disk. Inspect the current diff in Git.' };
    }
    const finished = checks.length;
    const done = checkpoint.stages.slice(0, finished).map((stage, index) => {
      const passes = checks[index].passedTests ?? (checkpoint.verification?.step === checks[index].id ? checkpoint.verification.passes : undefined);
      const proof = stage.generalCheck?.successLine ? ` and reported ${JSON.stringify(stage.generalCheck.successLine)}`
        : passes ? ` and ${passes} passing ${passes === 1 ? 'test' : 'tests'}` : '';
      return `Edited ${stageFiles(stage).join(', ')}. ${stage.command} finished with exit code 0${proof}.`;
    });
    const stage = checkpoint.stages[finished];
    if (!stage) return { complete: true, note: done.join('\n\n') };
    if (checkpoint.planRevision && await captureWorkspaceRevision(checkpoint.root) !== checkpoint.planRevision.current)
      return { complete: false, note: 'The workspace changed after plan review. Review a new plan before resuming.' };
    const files = stageFiles(stage);
    const next = pending.size
      ? `Edit ${[...pending].join(', ')}, then run ${stage.command}.`
      : `${files.length === 1 ? 'The edit to' : 'The edits to'} ${files.join(', ')} ${files.length === 1 ? 'is' : 'are'} saved. Run ${stage.command}.`;
    return { complete: false, resumable: true, note: [...done, `Stage ${finished + 1} is pending. ${next}`].join('\n\n') };
  }
  const effects: RunStep[] = [];
  const uncertain = { complete: false, note: 'A step may have had an effect before the interruption. Review the workspace before giving Bimax a new instruction.' };
  // A validation refusal proven to precede any write is not an unknown
  // effect. Recheck the fingerprint unless a later confirmed edit supersedes
  // it (the latest postimage is independently checked below).
  const rejected = new Map<string, string>();
  for (const step of attempts) {
    if (neverLaunched(step) || supplemental(step)) continue;
    if (step.kind === 'edit' && step.state === 'failed') {
      const proofs = rejectedTargets(step);
      if (!proofs.length) return uncertain;
      for (const { path, fingerprint } of proofs) {
        if (!/^[0-9a-f]{64}$/.test(fingerprint) || (rejected.has(path) && rejected.get(path) !== fingerprint)) return uncertain;
        rejected.set(path, fingerprint);
      }
      continue;
    }
    if (step.kind === 'edit' && step.state === 'finished') {
      for (const edit of recordedEdits(step)) rejected.delete(edit.path);
    }
    effects.push(step);
  }
  if (rejectedEditDrift(checkpoint.root, rejected)) return uncertain;
  const relevant = effects.at(-1);
  const retry = checkpoint.verify && relevant?.state === 'interrupted'
    && acceptsCheck(checkpoint, relevant.label)
    ? retryArgs(relevant) : undefined;
  const completedCommands = new Set<string>();
  for (const [index, step] of effects.entries()) {
    if (step.state === 'interrupted') {
      const attempt = retryArgs(step);
      const successor = effects[index + 1];
      if (!attempt || completedCommands.has(attempt.command) || (successor
        ? successor.retryOf !== step.id || successor.label !== step.label || !retryArgs(successor)
        : !retry)) return uncertain;
      continue;
    }
    if (step.state !== 'finished' || step.kind === 'other'
      || (step.kind === 'command' && (step.background || !Number.isInteger(step.exitCode)))) return uncertain;
    if (step.kind === 'command') completedCommands.add(step.label.trim());
  }
  const edits = new Map<string, string>();
  for (const step of effects) {
    if (step.kind !== 'edit') continue;
    const proofs = recordedEdits(step);
    if (!proofs.length) return uncertain;
    for (const proof of proofs) edits.set(proof.path, proof.hash);
  }
  for (const [file, hash] of edits) {
    if (!await checkFile(checkpoint.root, file, hash))
      return { complete: false, note: 'A recorded edit could not be confirmed on disk. Review the current diff before continuing.' };
  }
  if (refusedLast && (!lastEffect?.workspaceRevision || lastEffect.id !== checkpoint.verification?.step
    || lastEffect.kind !== 'command' || lastEffect.exitCode !== 0 || lastEffect.verificationProblem)) {
    return { complete: false, note: `The last ${refusedAction} did not start. No current check was confirmed.` };
  }
  const receipts = checkpoint.verificationCommands ? confirmedChecks(checkpoint) : undefined;
  if (retry && (!checkpoint.repair || edits.size)) {
    if (receipts?.size && (!relevant?.workspaceRevision ||
        await captureWorkspaceRevision(checkpoint.root) !== relevant.workspaceRevision)) return uncertain;
    return { complete: false, resumable: true, retry, restored: receipts && [...receipts.values()], note: 'The verification process stopped before finishing. Resume will retry the saved check.' };
  }
  // A later successful command is not a retry of an earlier failed check.
  const pendingChecks = new Set<string>();
  for (const step of effects) {
    if (step.kind !== 'command' || !checkpointVerificationCommand(step.label)) continue;
    const key = normalizeVerificationCommand(step.label);
    if (step.exitCode || step.verificationProblem) pendingChecks.add(key);
    else if (step.exitCode === 0) pendingChecks.delete(key);
  }
  if (pendingChecks.size) {
    const afterEdit = !refusedLast && pendingChecks.size === 1 && relevant?.kind === 'edit'
      ? editedSinceFailure(checkpoint, checkpoint.steps) : undefined;
    if (afterEdit && afterEdit.revision !== afterEdit.original &&
        await captureWorkspaceRevision(checkpoint.root) === afterEdit.revision) {
      return { complete: false, resumable: true, retry: afterEdit.retry,
        note: 'The earlier check failed. Resume will rerun only that check on the saved edits.' };
    }
    const status = relevant?.kind === 'command' && relevant.exitCode ? 'The last command exited with code ' + relevant.exitCode + '. ' : '';
    return { complete: false, note: status + 'No successful retry was recorded for ' + [...pendingChecks].join(', ') + '.' };
  }
  const check = checkpoint.verification;
  if (receipts && checkpoint.verificationCommands) {
    const missing = checkpoint.verificationCommands.filter(key => !receipts.has(key));
    if (missing.length) {
      // Do not retry unconfirmed, denied, background or unrelated effects.
      const safe = !refusedLast && (!checkpoint.repair || !!edits.size || !effects.length) &&
        attempts.every(step => step.kind !== 'command' ||
          receipts.get(normalizeVerificationCommand(step.label)) === step);
      const confirmed = receipts.size ? 'Confirmed on this revision: ' + [...receipts.keys()].join(', ') + '. ' : '';
      return { complete: false, resumable: safe, restored: safe ? [...receipts.values()] : undefined,
        note: confirmed + 'Requested checks without current results: ' + missing.join(', ') + '.' };
    }
  }
  if (checkpoint.verificationCommand && check && check.step === relevant?.id
    && !acceptsCheck(checkpoint, check.command)) {
    return { complete: false, note: 'The requested verification has no confirmed result. Open Tool calls to inspect the recorded work.' };
  }
  if (lastEffect !== relevant || (checkpoint.repair && !edits.size) || (checkpoint.verify && (!check || check.step !== relevant?.id)) || !effects.length) {
    const saved = edits.size ? 'Saved edits match the files on disk.' : 'No completed edit was confirmed.';
    const pending = relevant?.kind === 'command' && relevant.exitCode
      ? 'The last command exited with code ' + relevant.exitCode + '. Review the recorded output before continuing.'
      : checkpoint.verificationCommand ? 'The requested check has no confirmed result.' : 'The run stopped before a final response.';
    return { complete: false, resumable: !effects.some(step => step.kind === 'command'), note: saved + ' ' + pending };
  }
  // Arbitrary commands alone cannot establish that the user's intent was achieved.
  if (!check || check.step !== relevant?.id) {
    return { complete: false, note: 'The recorded effects are available in Tool calls. A finished verification is needed to close this interrupted run.' };
  }
  const files = [...edits.keys()].map(file => redactForLedger(file)).join(', ');
  const checked = check.passes ? `${check.passes} test${check.passes === 1 ? '' : 's'} passed` : 'exit code 0';
  const gaps = relevant.executionGaps;
  const scope = Array.isArray(gaps) && gaps.length
    ? ` The check left code unexercised in ${gaps.slice(0, 5).join(', ')}${gaps.length > 5 ? ' and other edited files' : ''}.` : '';
  const earlier = receipts ? [...receipts.values()].filter(step => step.id !== relevant.id)
    .map(step => ' Confirmed ' + step.label + ' with exit code 0.' +
      (step.executionGaps?.length ? ' Unexercised code in ' + step.executionGaps.join(', ') + '.' : '')).join('') : '';
  const refused = refusedLast ? ` The later ${refusedAction} did not start.` : '';
  // A finished turn can include a declined optional action. Never infer
  // completion for an interrupted turn, a missing check or a denied retry.
  const optionalRefusal = refusedLast && checkpoint.status === 'completed' &&
    attempts.filter(neverLaunched).every(step => step.kind === 'command' && !checkpointVerificationCommand(step.label));
  const otherFailures = attempts.filter(step => supplemental(step) && independentExit(step));
  const diagnostic = otherFailures.length
    ? ' Separate diagnostic exits: ' + otherFailures.map(s => s.exitCode).join(', ') + '. See Tool calls for details.' : '';
  return { complete: (!refusedLast || optionalRefusal) && (!otherFailures.length || checkpoint.status === 'completed'), note: `Recovered the saved run. ${files ? `Confirmed the recorded changes in ${files}. ` : ''}The saved check ${check.command} reported ${checked}.${scope}${earlier}${refused}${diagnostic} Resume did not start or repeat any edits or commands.` };
}

export { pendingRunCheck } from './run.requirements';
