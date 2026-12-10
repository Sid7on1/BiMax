import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { redactForLedger } from './execution.ledger';
import {
  approvedRepairTestPasses, awaitVerification, checkpointVerificationCommand, clearVerification, javascriptRepairCheck, normalizeVerificationCommand, syncCheckpointDirectory,
  verificationFromPreviousBoot, verificationWasStopped, type VerificationJob,
} from './run.verification';
import { reportedNodeTests } from '../mind/outcome.sensor';
import { isEvidenceCommand, isPythonUnittestCommand } from '../mind/epistemic.ledger';
import { MAX_RUN_STEPS, stageFiles, validRepairStages, type RepairStage } from './run.stages';
import type { RunTokenPhase } from '../governor/token.ledger';
import { generalRepairOutputMatches, type GeneralRepairCheck } from './general.repair.check';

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
  /** Matching before/after fingerprints for an edit that failed validation before writing. */
  rejectedEditFingerprint?: string;
  exitCode?: number;
  passedTests?: number;
  checkConfirmed?: true;
  job?: VerificationJob;
  retryTimeout?: number;
  retryOf?: string;
  background?: true;
}
export interface RunVerification {
  step: string;
  command: string;
  passes?: number;
  files?: string[];
}
export interface RunCheckpoint {
  version: 1;
  id: string;
  root: string;
  title: string;
  status: RunOutcome;
  repair: boolean;
  verify: boolean;
  verificationCommand?: string;
  stages?: RepairStage[];
  planApproval?: 'pending' | 'approved';
  steps: RunStep[];
  verification?: RunVerification;
  pendingCheck?: string;
  recovery?: string;
}
export type RunTimeline = Pick<RunCheckpoint, 'id' | 'title' | 'status' | 'recovery' | 'verification' | 'pendingCheck'> & {
  approvedStages?: RepairStage[];
  usage?: RunTokenPhase[];
  steps: (Pick<RunStep, 'id' | 'label' | 'kind' | 'state' | 'exitCode' | 'passedTests' | 'checkConfirmed' | 'retryOf'> & { verifying?: boolean })[];
  canResume: boolean;
  canStop: boolean;
};

const MAX_BYTES = 256 * 1024;
const MAX_HASH_BYTES = 8 * 1024 * 1024;
const ID = /^[\w-]{1,80}$/;
const READS = new Set(['ReadFileTool', 'ToolSearchTool', 'GrepTool', 'GlobTool', 'ListDirectoryTool', 'SearchCodeTool']);
const EDITS = new Set(['EditFileTool', 'WriteFileTool', 'MultiEditTool']);
const context = new AsyncLocalStorage<RunRecorder>();
export const currentRun = () => context.getStore();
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
      || (value.pendingCheck !== undefined && value.pendingCheck !== value.verificationCommand)) {
      throw new Error('Invalid run checkpoint contents');
    }
    return value;
  } finally { fs.closeSync(input); }
}

export function writeRunCheckpoint(file: string, checkpoint: RunCheckpoint): void {
  const contents = JSON.stringify(checkpoint);
  if (Buffer.byteLength(contents) > MAX_BYTES) throw new Error('Run checkpoint is too large');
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

function fileHash(root: string, proposed: string): { path: string; hash: string; fingerprint: string } | undefined {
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
      return { path: relative, hash, fingerprint };
    } finally { fs.closeSync(fd); }
  } catch { return undefined; }
}

export class RunReplayRefusal extends Error {}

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
    if (stage && checkpoint.planApproval === 'approved' && step.state === 'failed' && step.kind === 'edit'
      && step.tool === 'EditFileTool' && step.path && pending.has(step.path)
      && step.rejectedEditFingerprint && /^[0-9a-f]{64}$/.test(step.rejectedEditFingerprint)) {
      if (rejectedEdits.has(step.path) && rejectedEdits.get(step.path) !== step.rejectedEditFingerprint) return undefined;
      rejectedEdits.set(step.path, step.rejectedEditFingerprint);
      continue;
    }
    if (!stage || step.state !== 'finished') return undefined;
    effects.push(step);
    if (step.kind === 'edit') {
      if (step.tool !== 'EditFileTool' || !step.path || !step.hash || !pending.delete(step.path)) return undefined;
      rejectedEdits.delete(step.path);
      continue;
    }
    if (pending.size || step.kind !== 'command' || step.tool !== 'BashTool' || step.exitCode !== 0 || step.background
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

function confirmApprovedCheck(checkpoint: RunCheckpoint, step: RunStep, output: { stdout?: unknown; stderr?: unknown }): void {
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

export class RunRecorder {
  private blocked = false;
  private stoppedVerification = false;
  private readonly editStarts = new WeakMap<RunStep, ReturnType<typeof fileHash>>();
  get checkpointFile(): string { return this.file; }
  get id(): string { return this.value.id; }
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

  private readonly priorEdits: boolean;
  constructor(private file: string, private value: RunCheckpoint, private continuing = false, private retry?: VerificationRetry,
    private onSaved?: (id: string) => void) {
    this.priorEdits = value.steps.some(step => step.kind === 'edit');
    this.save();
  }
  within<T>(fn: () => T): T { return context.run(this, fn); }
  private save(): void {
    try { writeRunCheckpoint(this.file, this.value); }
    catch (error) { this.blocked = true; throw error; }
    try { this.onSaved?.(this.value.id); } catch { /* A notification failure cannot invalidate a durable write. */ }
  }

  confirmPlanDecision(stages?: RepairStage[]): void {
    if (this.blocked || !this.awaitingPlanApproval || this.value.steps.length || (stages && !validRepairStages(stages)))
      throw new RunReplayRefusal('The pending repair plan changed. Submit the repair again.');
    this.value.planApproval = stages ? 'approved' : undefined;
    this.value.stages = stages;
    if (stages) this.value.verify = true;
    this.save();
  }

  requestRepairPlan(): boolean {
    if (this.blocked || this.value.steps.some(step => step.kind !== 'read')) return false;
    this.value.repair = true;
    this.value.verify = true;
    delete this.value.verificationCommand;
    this.value.planApproval = 'pending';
    this.value.steps = [];
    this.save();
    return true;
  }

  begin(tool: string, args: Record<string, unknown>): RunStep {
    if (this.blocked) throw new Error('The run checkpoint could not be saved. No further tools were started.');
    if (this.awaitingPlanApproval) throw new RunReplayRefusal('Approve the repair plan before starting tools.');
    if (this.stoppedVerification) throw new RunReplayRefusal('Verification was interrupted. Choose Resume to retry the saved check.');
    if (this.value.steps.length >= MAX_RUN_STEPS) throw new Error('This run reached its checkpoint limit. Review the recorded work before continuing.');
    const kind = READS.has(tool) ? 'read' : EDITS.has(tool) ? 'edit' : tool === 'BashTool' ? 'command' : 'other';
    const location = typeof args.path === 'string' ? args.path : typeof args.file_path === 'string' ? args.file_path : undefined;
    const retry = this.retry;
    let editStart: ReturnType<typeof fileHash>;
    if (this.value.stages && kind !== 'read') {
      const progress = stageProgress(this.value, this.value.stages);
      const stage = progress && this.value.stages[progress.checks.length];
      if (!progress || !stage) throw new RunReplayRefusal('There is no pending staged edit or check. Inspect the recorded results.');
      if (rejectedEditDrift(this.value.root, progress.rejectedEdits))
        throw new RunReplayRefusal('A rejected edit target changed on disk. Inspect the current diff in Review.');
      const { pending } = progress;
      const file = pending.size && tool === 'EditFileTool' && location ? fileHash(this.value.root, location) : undefined;
      const lastEdit = file && progress.effects.filter(effect => effect.kind === 'edit' && effect.path === file.path).at(-1);
      const allowed = pending.size
        ? file && pending.has(file.path) && (!lastEdit || lastEdit.hash === file.hash)
        : tool === 'BashTool' && args.background !== true && typeof args.command === 'string'
          && (stage.generalCheck ? args.command === stage.command : normalizeVerificationCommand(args.command) === stage.command);
      if (!allowed) throw new RunReplayRefusal(pending.size
        ? `The only pending ${pending.size === 1 ? 'edit is' : 'edits are'} ${[...pending].join(', ')}. Finished effects are kept.`
        : `The pending verification is ${stage.command}. Finished effects are kept.`);
      if (this.value.planApproval === 'approved' && file) editStart = file;
    } else if (retry) {
      if (tool !== 'BashTool' || args.command !== retry.command || args.timeout !== retry.timeout || args.background
        || this.value.steps.some(step => step.retryOf === retry.stepId)) {
        throw new RunReplayRefusal('Resume can only retry the interrupted verification once per attempt.');
      }
    } else if (this.continuing && kind !== 'read') {
      const permitsFirstCheck = kind === 'command' && typeof args.command === 'string' && args.background !== true
        && checkpointVerificationCommand(args.command) && !this.value.steps.some(step => step.kind === 'command')
        && (!this.value.verificationCommand || normalizeVerificationCommand(args.command) === this.value.verificationCommand);
      const permitsFirstEdit = tool === 'EditFileTool' && !this.priorEdits
        && !this.value.steps.some(step => step.kind === 'command' || step.kind === 'edit');
      if (!permitsFirstEdit && !permitsFirstCheck) throw new RunReplayRefusal(
        'Resume preserved the previous effects. This tool call was refused before execution. Use the saved results and do only the remaining verification.');
    }
    const detail = kind === 'command' && typeof args.command === 'string' ? args.command : location;
    const step: RunStep = {
      id: randomUUID(), tool, kind, state: 'started',
      label: redactForLedger(detail || tool).slice(0, 400),
      ...(retry ? { retryOf: retry.stepId } : {}),
      ...(kind === 'command' && args.background === true ? { background: true } : {}),
      ...(kind === 'edit' && location ? { path: location.slice(0, 4096) } : {}),
    };
    this.value.steps.push(step);
    if (editStart) this.editStarts.set(step, editStart);
    // A new effect can invalidate a check. Even a command with an unknown result may have written files.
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
    if ((await reconcileRun(pending)).retry?.stepId !== step.retryOf)
      throw new RunReplayRefusal('The workspace changed before the verification could restart. Review the current diff.');
  }

  interruptVerification(step: RunStep): void {
    this.stoppedVerification = true;
    if (retryArgs(step)) step.state = 'interrupted';
    this.save();
  }

  finish(step: RunStep, ok: boolean, exitCode?: number, output?: string, editValidationRejected = false): void {
    if (step.state !== 'started') return;
    const proof = ok && step.path ? fileHash(this.value.root, step.path) : undefined;
    const before = this.editStarts.get(step);
    this.editStarts.delete(step);
    const after = !ok && editValidationRejected && before && step.path ? fileHash(this.value.root, step.path) : undefined;
    if (before && after?.path === before.path && after.fingerprint === before.fingerprint) {
      step.path = before.path;
      step.rejectedEditFingerprint = after.fingerprint;
    }
    const settled = ok && (step.kind !== 'command' || (!step.background && Number.isInteger(exitCode)));
    if (settled && step.kind === 'command' && exitCode === 0 && this.value.planApproval === 'approved' && output) {
      try { confirmApprovedCheck(this.value, step, JSON.parse(output)); }
      catch { /* An unreadable result does not verify the stage. */ }
    }
    Object.assign(step, { state: settled ? 'finished' : 'failed', exitCode, ...(proof && { path: proof.path, hash: proof.hash }) });
    if (step.passedTests || step.checkConfirmed) this.value.verification = { step: step.id, command: step.label, passes: step.passedTests };
    try { this.save(); }
    catch (error) {
      step.state = 'started';
      delete step.hash;
      delete step.rejectedEditFingerprint;
      delete step.exitCode;
      delete step.passedTests;
      delete step.checkConfirmed;
      if (this.value.verification?.step === step.id) delete this.value.verification;
      throw error;
    }
  }

  verification(command: string, ok: boolean, passes?: number, files?: string[]): void {
    if (!ok) return;
    const recent = this.value.steps.filter(step => step.kind !== 'read').at(-1);
    if (recent?.kind !== 'command' || recent.state !== 'finished' || recent.exitCode !== 0
      || (this.value.planApproval === 'approved' && !recent.passedTests && !recent.checkConfirmed)
      || recent.label !== redactForLedger(command).slice(0, 400) || command.length > 400) return;
    this.value.verification = { step: recent.id, command: recent.label, passes: recent.passedTests ?? passes,
      ...(files?.length ? { files: files.slice(0, 24).map(file => redactForLedger(file).slice(0, 512)) } : {}) };
    this.save();
  }

  async confirmFocusedRepair(expectedFiles: readonly string[]): Promise<boolean> {
    const { verification, verificationCommand, steps } = this.value;
    if (this.blocked || this.continuing || !verificationCommand || !verification?.passes
      || normalizeVerificationCommand(verification.command) !== verificationCommand) return false;
    const edited = new Set(steps.flatMap(step => step.kind === 'edit' && step.path ? [step.path] : []));
    const covered = new Set(verification.files);
    if (!expectedFiles.length || edited.size !== expectedFiles.length
      || expectedFiles.some(file => !edited.has(file) || !covered.has(file))) return false;
    if (steps.filter(step => step.kind === 'command').length !== 1) return false;
    return (await reconcileRun(this.value)).complete;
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

  settle(status: RunOutcome, pendingCheck?: string): void {
    this.value.status = this.awaitingPlanApproval ? 'needs-review' : this.stoppedVerification ? 'interrupted' : status;
    if (this.awaitingPlanApproval) this.value.recovery = 'Submit the repair again to review a fresh plan.';
    this.value.pendingCheck = pendingCheck === this.value.verificationCommand ? pendingCheck : undefined;
    this.save();
    retireVerification(this.file, this.value);
  }
}

async function checkFile(root: string, relative: string, expected: string): Promise<boolean> {
  try {
    const canonical = await fsp.realpath(root);
    const target = await fsp.realpath(path.resolve(canonical, relative));
    if (path.relative(canonical, target) !== relative) return false;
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
  step.state = 'finished';
  step.exitCode = result.code;
  if (result.code === 0 && checkpoint.planApproval === 'approved') {
    confirmApprovedCheck(checkpoint, step, result);
  }
  const report = result.code === 0
    ? reportedNodeTests(step.label, JSON.stringify({ stdout: result.stdout, stderr: result.stderr }), checkpoint.root, checkpoint.root)
    : undefined;
  const direct = result.code === 0 && isEvidenceCommand(step.label) && !/^node [\w./-]+\.(?:js|mjs|cjs)$/.test(step.label);
  if (checkpoint.planApproval === 'approved' ? step.passedTests || step.checkConfirmed : report || direct) checkpoint.verification = { step: step.id, command: step.label,
    passes: step.passedTests ?? report?.passes,
    ...(report?.reportedCoverageFiles ? { files: report.reportedCoverageFiles.slice(0, 24) } : {}) };
  return 'finished';
}

export function retireVerification(file: string, checkpoint: RunCheckpoint): void {
  for (const step of checkpoint.steps) {
    if (step.job && step.state === 'finished') void clearVerification(file, step.job).catch(() => {});
  }
}

export async function reconcileRun(checkpoint: RunCheckpoint): Promise<{
  complete: boolean; note: string; resumable?: boolean; retry?: VerificationRetry;
}> {
  if (checkpoint.planApproval === 'pending')
    return { complete: false, note: 'The plan was not approved. Submit the repair again to review a fresh plan.' };
  if (checkpoint.stages) {
    const progress = stageProgress(checkpoint, checkpoint.stages);
    if (!progress) {
      const last = checkpoint.steps.filter(step => step.kind !== 'read').at(-1);
      const check = last && savedGeneralCheck(checkpoint, last);
      if (last && check && last.state === 'finished' && last.exitCode === 0 && !last.checkConfirmed && check.successLine) {
        return { complete: false, note: `${last.label} exited with code 0. The approved output line ${JSON.stringify(check.successLine)} was not confirmed. Inspect the check in Review.` };
      }
      return { complete: false, note: 'A stage has an unconfirmed or failed effect. Inspect the recorded steps in Review.' };
    }
    const { effects, checks, pending } = progress;
    if (rejectedEditDrift(checkpoint.root, progress.rejectedEdits))
      return { complete: false, note: 'A rejected edit target changed on disk. Inspect the current diff in Review.' };
    const latestEdits = new Map(effects.filter(step => step.kind === 'edit').map(step => [step.path!, step.hash!]));
    for (const [file, hash] of latestEdits) {
      if (!await checkFile(checkpoint.root, file, hash))
        return { complete: false, note: 'A completed stage edit changed on disk. Inspect the current diff in Review.' };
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
    const files = stageFiles(stage);
    const next = pending.size
      ? `Edit ${[...pending].join(', ')}, then run ${stage.command}.`
      : `${files.length === 1 ? 'The edit to' : 'The edits to'} ${files.join(', ')} ${files.length === 1 ? 'is' : 'are'} saved. Run ${stage.command}.`;
    return { complete: false, resumable: true, note: [...done, `Stage ${finished + 1} is pending. ${next}`].join('\n\n') };
  }
  const effects = checkpoint.steps.filter(step => step.kind !== 'read');
  const uncertain = { complete: false, note: 'A step may have had an effect before the interruption. Review the workspace before giving Bimax a new instruction.' };
  const relevant = effects.at(-1);
  const retry = checkpoint.verify && relevant?.state === 'interrupted'
    && (!checkpoint.verificationCommand || normalizeVerificationCommand(relevant.label) === checkpoint.verificationCommand)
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
  const edits = new Map<string, RunStep>();
  for (const step of effects) if (step.kind === 'edit') edits.set(step.path ?? step.id, step);
  for (const step of edits.values()) {
    if (!step.path || !step.hash || !await checkFile(checkpoint.root, step.path, step.hash))
      return { complete: false, note: 'A recorded edit could not be confirmed on disk. Review the current diff before continuing.' };
  }
  if (retry && (!checkpoint.repair || edits.size)) {
    return { complete: false, resumable: true, retry, note: 'The verification process stopped before finishing. Resume will retry the saved check.' };
  }
  const check = checkpoint.verification;
  if (checkpoint.verificationCommand && check && check.step === relevant?.id
    && normalizeVerificationCommand(check.command) !== checkpoint.verificationCommand) {
    return { complete: false, note: 'The requested verification has no confirmed result. Open Review to inspect the recorded work.' };
  }
  if ((checkpoint.repair && !edits.size) || (checkpoint.verify && (!check || check.step !== relevant?.id)) || !effects.length) {
    return { complete: false, resumable: !effects.some(step => step.kind === 'command'), note: 'Recorded work was checked. Verification or implementation is still pending.' };
  }
  // Arbitrary commands alone cannot establish that the user's intent was achieved.
  if (!check || check.step !== relevant?.id) {
    return { complete: false, note: 'The recorded effects are available in Review. A finished verification is needed to close this interrupted run.' };
  }
  const files = [...edits.keys()].map(file => redactForLedger(file)).join(', ');
  const checked = check.passes ? `${check.passes} tests passed` : 'exit code 0';
  return { complete: true, note: `Recovered the saved run. ${files ? `Confirmed the recorded changes in ${files}. ` : ''}The saved check ${check.command} reported ${checked}. Resume did not start or repeat any edits or commands.` };
}
