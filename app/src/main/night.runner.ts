import { app, Notification, powerSaveBlocker } from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareIsolatedDependencies } from './isolated.dependencies';
import type { ThreadManager } from './thread.manager';
import { shiftSpend } from '../../../src/engine/api';
import { captureWorkspaceRevision } from '../../../src/engine/desktop.state.api';
import { cliReviewSummary, requiresBuildVerification } from '../../../src/protocol/protocol';
import { MAX_SHIFT_HOURS, shiftTime } from '../shared/shift.time';
import type { NightShiftRecord, QuickShift } from '../shared/threads';
import { briefing, budgetNote, newProjectChecks, nightBranch, nightBudget, nightContinue, nightDeadline, nightNext, nightWords, reconcileCliReview, reviewMilestone, MAX_CONTINUATIONS, worktreeCommand, type BriefingFacts } from './night.shift';

/**
 * Night shift (backlog FL5): the running shifts, their git worktrees, the keep-awake, and the morning briefing. Moved
 * out of main/index.ts (flaw list C13); the decisions themselves (budget, deadline, next step, briefing) are
 * night.shift.ts.
 */
export interface NightRunnerHost {
  threads(): Pick<ThreadManager, 'create' | 'rename' | 'get' | 'submitNightShift' | 'addNote' | 'recordNightShift' | 'nightShiftProof' | 'nightShiftCliFailure' | 'nightShiftNeedsChecks' | 'stop' | 'summary'>;
  quickModel(): string | undefined;
  showQuickThread(id: string): void;
  openThread(id: string): void;
}

let host: NightRunnerHost | null = null;
export function setNightRunnerHost(next: NightRunnerHost): void { host = next; }
const threads = (): ReturnType<NightRunnerHost['threads']> => {
  if (!host) throw new Error('Night shifts are not set up yet.');
  return host.threads();
};

/** The running shift's per-task budget, when this Bimax Thread is one (its engine gets it as the spend share). */
export function nightShiftBudget(id: string): number | undefined { return nightShifts.get(id)?.record.budgetUsd; }
export function isNightShift(id: string): boolean { return nightShifts.has(id); }
export function activeShift(id: string): NightShiftRecord | undefined { return nightShifts.get(id)?.record; }

export function quickShift(record?: NightShiftRecord): QuickShift | undefined {
  if (!record) return;
  const { state, until, budgetUsd, spentUsd, heldUsd, continuations, branch } = record;
  return { state, until, budgetUsd, spentUsd, heldUsd, continuations, branch };
}

const nightShifts = new Map<string, { record: NightShiftRecord; timer?: NodeJS.Timeout; settling?: boolean }>();
let nightAwake: number | null = null;
const git = (cwd: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  execFile('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { env, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || error.message).trim().split('\n')[0])); else resolve(String(stdout));
  });
});
async function checkGuidance(shift: NightShiftRecord): Promise<string> {
  if (!shift.keepImproving) return '';
  try {
    const files = (await git(shift.worktree, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean);
    // A new project's first commit can add its own package.json. Keep the
    // fixed offline runner only for an unchanged, committed matching script.
    // Never run a manifest's command text or follow a checkout symlink.
    let manifest: string | undefined;
    if (files.includes('package.json') && !(await git(shift.worktree, ['status', '--porcelain', '--', 'package.json']))) {
      manifest = await git(shift.worktree, ['show', 'HEAD:package.json']);
    }
    const hint = newProjectChecks(shift.goal, files, manifest);
    return hint ? '\n' + hint : '';
  } catch { return ''; } // A failed or oversized listing cannot establish the project type.
}

/** The Mac-wide daily cap (N6): Settings wins, then MAX_DAILY_SPEND, then no cap. */
export function dailyCapUsd(): number {
  try {
    const value = JSON.parse(readFileSync(path.join(os.homedir(), '.breakglass', 'config.json'), 'utf8')).spendDailyCapUsd;
    if (typeof value === 'number' && value >= 0) return value;
  } catch { /* no config yet */ }
  const env = Number(process.env.MAX_DAILY_SPEND);
  return Number.isFinite(env) && env >= 0 ? env : 0;
}
/** Bimax keeps the Mac awake while any shift runs; the shift cannot work while it sleeps. */
function keepAwake(on: boolean): void {
  if (on && nightAwake === null) nightAwake = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && nightAwake !== null && !nightShifts.size) { powerSaveBlocker.stop(nightAwake); nightAwake = null; }
}
export async function startNightShift(folder: string, goal: string, rawBudget: unknown, untilText: unknown, project?: { model?: string }, keepImproving = false): Promise<{ ok: boolean; error?: string; note?: string }> {
  const budget = nightBudget(rawBudget);
  if (!budget) return { ok: false, error: 'Give a budget between $1 and $100.' };
  const startedAt = Date.now();
  const until = nightDeadline(String(untilText ?? ''), startedAt);
  if (!until) return { ok: false, error: 'Choose 1–168 hours or a clock time within 16 hours.' };
  if (goal.length > 4000) return { ok: false, error: 'Keep the goal within 4,000 characters.' };
  if (!goal.trim()) return { ok: false, error: 'Say what the shift should work on.' };
  let repo: string;
  let base: string;
  try {
    repo = (await git(folder, ['rev-parse', '--show-toplevel'])).trim();
    base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
    if (repo !== await fsp.realpath(folder)) return { ok: false, error: 'Open the Git repository root to start a long run.' };
  } catch {
    return { ok: false, error: 'A night shift works on its own git branch, and this folder is not in a git repository with a commit.' };
  }
  const branch = nightBranch(new Date(), randomUUID());
  // A new project's declared command may be exercised on synthetic
  // inputs. Never infer this permission from files the worker writes.
  const reviewCli = keepImproving && !!newProjectChecks(goal, []) &&
    await git(repo, ['ls-tree', '--name-only', base]).then(names => !names.trim(), () => false);
  const worktree = path.join(app.getPath('userData'), 'night', branch.replace(/\//g, '-'));
  try { await git(repo, worktreeCommand(worktree, branch, base)); } catch (error) { return { ok: false, error: `Could not make the isolated checkout: ${(error as Error).message}` }; }
  const dependencyNote = await prepareIsolatedDependencies(repo, worktree);
  const id = threads().create(worktree, '', 'quick', project ? project.model : host!.quickModel());
  if (dependencyNote) threads().addNote(id, dependencyNote);
  threads().rename(id, `Night shift: ${goal.replace(/\s+/g, ' ').trim().slice(0, 60)}`);
  const record: NightShiftRecord = { repo, worktree, branch, base, goal, budgetUsd: budget, startedAt, until,
    continuations: 0, inputId: randomUUID(), state: 'running', ...(keepImproving && { keepImproving: true }), ...(reviewCli && { reviewCli: true }) };
  const words = nightWords(goal, branch, budget, until, keepImproving) + await checkGuidance(record);
  return launch(id, record, words.startsWith('/') ? 'Goal: ' + words : words, goal);
}

type StartResult = { ok: boolean; error?: string; note?: string };
async function launch(id: string, record: NightShiftRecord, prompt: string, display: string): Promise<StartResult> {
  if (record.until <= Date.now()) return { ok: false, error: 'The deadline passed before work could start.' };
  if (!threads().recordNightShift(id, record)) {
    return { ok: false, error: 'Could not save the night shift. The isolated checkout was retained and no work was sent.' };
  }
  const running: NonNullable<ReturnType<typeof nightShifts.get>> = { record };
  nightShifts.set(id, running);
  try {
    keepAwake(true);
    const checkTime = () => {
      if (nightShifts.get(id) !== running) return;
      const remaining = record.until - Date.now();
      if (remaining <= 0) void endNightShift(id, 'morning').catch(reportNightFailure);
      else running.timer = setTimeout(checkTime, Math.min(60_000, remaining));
    };
    checkTime();
    if (!nightShifts.has(id)) return { ok: false, error: 'The deadline has passed.' };
    threads().submitNightShift(id, prompt, display, record.inputId);
  } catch (error) {
    await endNightShift(id, 'failed').catch(reportNightFailure);
    return { ok: false, error: (error as Error).message };
  }
  const note = budgetNote(record.budgetUsd, dailyCapUsd());
  threads().addNote(id, [`Working on ${record.branch} until ${shiftTime(record.until)} with a total budget of $${record.budgetUsd}. Bimax keeps the Mac awake while this runs. Quitting pauses the run.`, note].filter(Boolean).join(' '));
  host!.showQuickThread(id);
  return { ok: true, note: note ?? undefined };
}

function spend(id: string) {
  try {
    const ledger = JSON.parse(readFileSync(path.join(app.getPath('userData'), 'spend-ledger.json'), 'utf8'));
    if (ledger?.version !== 1 || !ledger.scopes || !ledger.date) return null;
    return shiftSpend(ledger, id);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { confirmed: 0, held: 0, total: 0 } : null;
  }
}

const reportNightFailure = (error: unknown): void => { console.warn('[night shift] Could not save briefing:', error); };

// A saved checkout can have changed while the app was closed. Verify its
// identity before resuming or crediting any commits to the shift.
async function inspect(shift: NightShiftRecord) {
  const { worktree, branch, repo, base } = shift;
  if (!/^bimax\/night-[a-z0-9-]+$/.test(branch) || !/^[a-f0-9]{40,64}$/.test(base) ||
      worktree !== path.join(app.getPath('userData'), 'night', branch.replace('/', '-')) ||
      await fsp.realpath(worktree) !== worktree) throw new Error('Shift checkout identity changed.');
  const [info, current, common, original] = await Promise.all([
    git(worktree, ['rev-parse', 'HEAD', 'HEAD^{tree}', base + '^{tree}']),
    git(worktree, ['branch', '--show-current']),
    git(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
  ]);
  if (current.trim() !== branch || common !== original) throw new Error('Shift branch or repository changed.');
  const [head, tree, startTree] = info.trim().split('\n');
  await git(worktree, ['merge-base', '--is-ancestor', base, head]);
  return { head, tree, startTree };
}

export async function resumeNightShift(id: string): Promise<StartResult> {
  const prior = threads().summary(id);
  const shift = prior.nightShift;
  if (!shift || shift.state !== 'paused' || prior.root !== shift.worktree || prior.status !== 'stopped' || prior.queued ||
      isNightShift(id) || shift.continuations >= MAX_CONTINUATIONS || nightBudget(shift.budgetUsd) !== shift.budgetUsd ||
      !Number.isSafeInteger(shift.startedAt) || shift.startedAt > Date.now() ||
      !Number.isSafeInteger(shift.until) || !(shift.until - shift.startedAt <= MAX_SHIFT_HOURS * 3600_000))
    return { ok: false, error: 'This run cannot be resumed safely. Review the checkout.' };
  try {
    const { head, tree } = await inspect(shift);
    const guidance = await checkGuidance(shift);
    const current = threads().summary(id);
    const used = spend(id);
    if (!used || used.confirmed < (shift.spentUsd ?? 0) || used.total >= shift.budgetUsd)
      return { ok: false, error: 'No confirmed budget remains. Review spending before starting another run.' };
    if (shift.until <= Date.now()) return { ok: false, error: 'The original deadline has passed.' };
    if (isNightShift(id) || current.status !== 'stopped' || current.queued || current.nightShift?.state !== 'paused' ||
        current.nightShift.inputId !== shift.inputId || current.lastInputId !== prior.lastInputId)
      return { ok: false, error: 'The thread changed. Open it again.' };
    const record: NightShiftRecord = { ...shift, state: 'running', head, lastTree: tree, spentUsd: used.confirmed,
      heldUsd: used.held, inputId: randomUUID(), continuations: shift.continuations + 1 };
    return launch(id, record, nightContinue((shift.until - Date.now()) / 60_000, shift.budgetUsd - used.total,
      shift.goal, 'Resuming after interruption. Inspect uncommitted changes and existing commits. Never replay an operation blindly.') + guidance, 'Resume long run');
  } catch { return { ok: false, error: 'Could not confirm the original branch and checkout. Review them before continuing.' }; }
}

// macOS can suspend relative timers while asleep. Reconcile wall time immediately on wake.
export async function expireNightShifts(now = Date.now()): Promise<void> {
  await Promise.all([...nightShifts].map(([id, { record }]) =>
    record.until <= now ? endNightShift(id, 'morning').catch(reportNightFailure) : undefined));
}

export function interruptNightShift(id: string, inputId: string, reason: 'stopped' | 'failed' | 'morning' | 'budget'): void {
  if (activeShift(id)?.inputId === inputId) void endNightShift(id, reason).catch(reportNightFailure);
}

export async function afterNightTurn(id: string): Promise<void> {
  const running = nightShifts.get(id);
  if (!running || running.settling) return;
  running.settling = true;
  const shift = running.record;
  try {
    const { head, tree, startTree } = await inspect(shift);
    const guidance = await checkGuidance(shift);
    const proof = threads().nightShiftProof(id);
    const pending = (await git(shift.worktree, ['status', '--porcelain'])).trim();
    const revision = shift.keepImproving || (proof && !pending && tree !== startTree)
      ? await captureWorkspaceRevision(shift.worktree) : undefined;
    const currentReview = shift.reviewCli ? threads().nightShiftCliFailure(id) ?? proof?.cliReview : undefined;
    const { lastCliReview, pendingCliChecks } = reconcileCliReview(shift, currentReview, revision);
    let verified = false;
    if (proof && proof.inputId === shift.inputId && !pendingCliChecks && !pending && tree !== startTree) {
      const files = (await git(shift.worktree, ['diff', '--no-renames', '--name-only', '-z', shift.base, head])).split('\0').filter(Boolean);
      const covered = new Set(proof.covered.map(file => path.resolve(shift.worktree, file)));
      const buildFiles = files.filter(requiresBuildVerification);
      const scope = proof.repoWide || buildFiles.length > 0 && buildFiles.every(file => covered.has(path.resolve(shift.worktree, file)));
      verified = scope && files.some(file => file !== 'NIGHT-QUESTIONS.md') && revision === proof.revision;
    }
    if (nightShifts.get(id) !== running) return;
    const summary = threads().summary(id);
    if (summary.lastInputId !== shift.inputId || summary.status !== 'idle' || summary.queued) {
      await endNightShift(id, 'stopped');
      return;
    }
    const used = spend(id);
    if (!used || used.confirmed < (shift.spentUsd ?? 0)) throw new Error('Shift spending could not be confirmed.');
    // A multi-turn implementation may have real edits before a commit.
    // Empty commits and repeated status messages do not count as progress.
    const edited = shift.keepImproving && pending && revision && revision !== shift.lastRevision;
    const stalled = !edited && tree === (shift.lastTree ?? startTree) ? (shift.stalled ?? 0) + 1 : 0;
    const passed = verified && summary.outcome === 'completed' && proof;
    const reviewable = !!shift.keepImproving && tree !== startTree;
    const next = nightNext({ now: Date.now(), until: shift.until, spent: used.total, budget: shift.budgetUsd,
      verified, outcome: summary.outcome, revisitChecks: threads().nightShiftNeedsChecks(id), continuations: shift.continuations,
      keepImproving: shift.keepImproving, reviewable, stalled });
    running.record = { ...shift, lastTree: tree, head, stalled, spentUsd: used.confirmed, heldUsd: used.held, lastCliReview, pendingCliChecks,
      ...(shift.keepImproving && { lastRevision: revision ?? undefined }),
      ...(shift.keepImproving && passed && {
        reviewPasses: (shift.reviewPasses ?? 0) + 1,
        lastVerified: { head, inputId: passed.inputId, commands: passed.commands, revision: passed.revision },
      }),
      verification: next === 'finished' && proof ? { commands: proof.commands, revision: proof.revision } : undefined };
    if (next !== 'continue') return await endNightShift(id, next);
    const record = { ...running.record, continuations: shift.continuations + 1, inputId: randomUUID() };
    if (!threads().recordNightShift(id, record)) throw new Error('Could not save the next milestone.');
    running.record = record;
    running.settling = false;
    const status = pendingCliChecks && lastCliReview
      ? cliReviewSummary(lastCliReview, pendingCliChecks) + ' Reproduce these findings, preserve the public commands, repair the implementation and add regression tests. Check and commit the result before requesting fresh verification.'
      : shift.keepImproving && pending && proof?.inputId === shift.inputId && proof.revision === revision
      ? 'Checks ran on a dirty checkout. Reconcile it before further review. Compare GitTool status and diff with the intended deliverables. For untracked diagnostics, retain useful coverage as focused regression tests with assertions. Never commit temporary logging or discard files. If cleanup needs approval, report the exact remaining paths. Commit only reviewed deliverables with explicit paths and rerun the project check.'
      : passed ? reviewMilestone(shift.continuations)
      : reviewable && shift.until - Date.now() > 12 * 60_000 ? reviewMilestone(shift.continuations, false)
      : threads().nightShiftNeedsChecks(id) ? 'The previous turn did not finish. Inspect the current files, Git status and failed checks. Change approach. Never replay an operation blindly. Resolve the blocker and recheck the result.'
      : pending ? 'Uncommitted work remains. Check it before committing.'
      : tree === startTree ? 'No net change from the starting commit yet.'
      : 'No complete verification on this commit yet. Run a direct project-wide check and finish the outcome.';
    threads().submitNightShift(id, nightContinue((shift.until - Date.now()) / 60_000, shift.budgetUsd - used.total, shift.goal,
      `${status} ${pending && shift.keepImproving ? 'Inspect all uncommitted paths with GitTool status. Resolve unfinished work before starting another feature.' : ''} ${stalled && !passed ? 'No new milestone. Change approach or explain the blocker.' : ''}`) + guidance,
      `Long run · turn ${record.continuations + 1} · $${(shift.budgetUsd - used.total).toFixed(2)} left`, record.inputId, true);
  } catch (error) {
    if (nightShifts.get(id) !== running) return;
    threads().addNote(id, (error as Error).message);
    await endNightShift(id, 'failed');
  }
}
async function endNightShift(id: string, stoppedBy: BriefingFacts['stoppedBy']): Promise<void> {
  const running = nightShifts.get(id);
  if (!running) return;
  const shift = running.record;
  nightShifts.delete(id);
  if (running.timer) clearTimeout(running.timer);
  keepAwake(false);
  const used = spend(id);
  const endedAt = Date.now();
  let final: NightShiftRecord = { ...shift, state: stoppedBy, endedAt, spentUsd: used?.confirmed, heldUsd: used?.held,
    head: stoppedBy === 'finished' ? shift.head : undefined };
  if (!threads().recordNightShift(id, final)) {
    threads().addNote(id, 'The night shift stopped, but its final state could not be saved. Review the isolated checkout.');
  }
  // Retire this worker even on success. Its unattended permissions must
  // never be inherited by a later ordinary message in the same Thread.
  threads().stop(id);
  // Stop first. A deadline or cancellation can arrive in the middle of a
  // turn, after a commit but before afterNightTurn observed its hash.
  if (stoppedBy !== 'finished') {
    const checkout = await inspect(shift).catch(() => undefined);
    const revision = checkout && shift.keepImproving
      ? await captureWorkspaceRevision(shift.worktree).catch(() => undefined) : undefined;
    const saved = threads().summary(id).nightShift;
    if (checkout && saved?.inputId === shift.inputId && saved.state === stoppedBy) {
      final = { ...final, head: checkout.head, lastTree: checkout.tree,
        ...(shift.keepImproving && { lastRevision: revision ?? undefined }) };
      if (!threads().recordNightShift(id, final))
        threads().addNote(id, 'The latest commit could not be saved in the run history. Check the briefing.');
    }
  }
  const { summary, state } = threads().get(id);
  const last = [...state.items].reverse().find((item) => item.kind === 'msg' && item.msg.role === 'assistant');
  const answer = last && last.kind === 'msg' ? last.msg.content.trim() : '';
  const pending = await git(shift.worktree, ['status', '--porcelain']).catch(() => 'Checkout status unavailable.');
  const range = `${shift.base}..${final.head}`;
  const commits = final.head ? await git(shift.worktree, ['log', '--oneline', '--no-decorate', range]).then((out) => out.split('\n').filter(Boolean), () => []) : [];
  const diffstat = final.head ? await git(shift.worktree, ['diff', '--stat', range]).catch(() => '') : '';
  const questions = final.head ? await git(shift.worktree, ['show', final.head + ':NIGHT-QUESTIONS.md']).then(t => t.slice(0, 4000), () => '') : '';
  const text = briefing({ goal: shift.goal, branch: shift.branch, repo: shift.repo, worktree: shift.worktree, commits, diffstat, spentUsd: used?.confirmed ?? null,
    heldUsd: used?.held, budgetUsd: shift.budgetUsd, pending: pending.slice(0, 4000), base: shift.base, head: final.head,
    commands: shift.verification?.commands, previousVerifiedHead: shift.lastVerified?.head,
    cliReview: shift.lastCliReview, pendingCliChecks: shift.pendingCliChecks, revision: final.lastRevision,
    turns: shift.continuations + 1, stalled: shift.stalled, elapsedMs: endedAt - shift.startedAt, remainingMs: shift.until - endedAt,
    check: shift.verification ? (summary.check === 'tests-edited' ? 'tests-edited' : 'passed') : summary.check === 'failed' ? 'failed' : undefined,
    stoppedBy, answer, questions });
  const file = path.join(app.getPath('userData'), 'night', `${shift.branch.replace(/\//g, '-')}-briefing.md`);
  await fsp.writeFile(file, text, { encoding: 'utf8', mode: 0o600 }).catch(error => {
    reportNightFailure(error);
    threads().addNote(id, 'The separate night shift briefing file could not be saved. The briefing follows in this chat.');
  });
  threads().addNote(id, text);
  if (Notification.isSupported()) {
    const note = new Notification({ title: 'Night shift briefing', subtitle: `${commits.length} commit${commits.length === 1 ? '' : 's'} on ${shift.branch}`, body: text.split('\n')[2] ?? '' });
    note.on('click', () => host!.openThread(id));
    note.show();
  }
}
