import { app, Notification, powerSaveBlocker } from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ThreadManager } from './thread.manager';
import type { NightShiftRecord } from '../shared/threads';
import { briefing, budgetNote, nightBranch, nightBudget, nightContinue, nightDeadline, nightNext, nightWords, spentBy, worktreeCommand, type BriefingFacts } from './night.shift';

/**
 * Night shift (backlog FL5): the running shifts, their git worktrees, the keep-awake, and the morning briefing. Moved
 * out of main/index.ts (flaw list C13); the decisions themselves (budget, deadline, next step, briefing) are
 * night.shift.ts.
 */
export interface NightRunnerHost {
  threads(): Pick<ThreadManager, 'create' | 'rename' | 'get' | 'send' | 'submit' | 'addNote' | 'recordNightShift' | 'nightShiftVerified'>;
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
export function nightShiftIds(): Set<string> { return new Set(nightShifts.keys()); }

const nightShifts = new Map<string, { record: NightShiftRecord; timer?: NodeJS.Timeout; settling?: boolean }>();
let nightAwake: number | null = null;
const git = (cwd: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile('git', ['-C', cwd, ...args], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || error.message).trim().split('\n')[0])); else resolve(String(stdout));
  });
});
/** The Mac-wide daily cap (N6): Settings wins, then MAX_DAILY_SPEND, then $5; 0 means none. */
export function dailyCapUsd(): number {
  try {
    const value = JSON.parse(readFileSync(path.join(os.homedir(), '.breakglass', 'config.json'), 'utf8')).spendDailyCapUsd;
    if (typeof value === 'number' && value >= 0) return value;
  } catch { /* no config yet */ }
  const env = Number(process.env.MAX_DAILY_SPEND);
  return Number.isFinite(env) && env >= 0 ? env : 5;
}
/** Bimax keeps the Mac awake while any shift runs; the shift cannot work while it sleeps. */
function keepAwake(on: boolean): void {
  if (on && nightAwake === null) nightAwake = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && nightAwake !== null && !nightShifts.size) { powerSaveBlocker.stop(nightAwake); nightAwake = null; }
}
export async function startNightShift(folder: string, goal: string, rawBudget: unknown, untilText: unknown): Promise<{ ok: boolean; error?: string; note?: string }> {
  const budget = nightBudget(rawBudget);
  if (!budget) return { ok: false, error: 'Give a budget between $1 and $100.' };
  const until = nightDeadline(String(untilText ?? ''), Date.now());
  if (!until) return { ok: false, error: 'Give the morning time as HH:MM, within 16 hours.' };
  if (!goal.trim()) return { ok: false, error: 'Say what the shift should work on.' };
  let repo: string;
  let base: string;
  try {
    repo = (await git(folder, ['rev-parse', '--show-toplevel'])).trim();
    base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
  } catch {
    return { ok: false, error: 'A night shift works on its own git branch, and this folder is not in a git repository with a commit.' };
  }
  const branch = nightBranch(new Date(), randomUUID());
  const worktree = path.join(app.getPath('userData'), 'night', branch.replace(/\//g, '-'));
  try { await git(repo, worktreeCommand(worktree, branch)); } catch (error) { return { ok: false, error: `Could not make the isolated checkout: ${(error as Error).message}` }; }
  const id = threads().create(worktree, '', 'quick', host!.quickModel());
  threads().rename(id, `Night shift: ${goal.replace(/\s+/g, ' ').trim().slice(0, 60)}`);
  const record: NightShiftRecord = { repo, worktree, branch, base, goal, budgetUsd: budget, startedAt: Date.now(), until,
    continuations: 0, inputId: randomUUID(), state: 'running' };
  if (!threads().recordNightShift(id, record)) {
    return { ok: false, error: 'Could not save the night shift. The isolated checkout was retained and no work was sent.' };
  }
  const shift: NonNullable<ReturnType<typeof nightShifts.get>> = { record };
  nightShifts.set(id, shift);
  keepAwake(true);
  shift.timer = setTimeout(() => {
    const s = nightShifts.get(id);
    if (!s) return;
    const { status } = threads().get(id).summary;
    if (status === 'working' || status === 'needs-you') threads().send(id, { t: 'interrupt' });
    else void endNightShift(id, 'morning').catch(reportNightFailure);
  }, until - Date.now());
  try { threads().submit(id, nightWords(goal, branch, budget, until), goal, true, record.inputId, true); }
  catch (error) {
    await endNightShift(id, 'failed').catch(reportNightFailure);
    return { ok: false, error: (error as Error).message };
  }
  const morning = new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  threads().addNote(id, `Night shift on ${branch} until ${morning}, at most $${budget}. It works in an isolated checkout, so your working copy is not touched, and Bimax keeps this Mac awake until it is done.`);
  host!.showQuickThread(id);
  return { ok: true, note: budgetNote(budget, dailyCapUsd()) ?? undefined };
}
function readSpendLedger(): unknown {
  try { return JSON.parse(readFileSync(path.join(app.getPath('userData'), 'spend-ledger.json'), 'utf8')); } catch { return null; }
}
const utcDate = (at: number): string => new Date(at).toISOString().slice(0, 10);
/** A shift's turn ended: carry on with the next milestone, or stop and write the briefing. */
const reportNightFailure = (error: unknown): void => { console.warn('[night shift] Could not save briefing:', error); };

export async function afterNightTurn(id: string): Promise<void> {
  const running = nightShifts.get(id);
  if (!running || running.settling) return;
  running.settling = true;
  const shift = running.record;
  const { summary } = threads().get(id);
  const outcome = summary.outcome;
  const verified = outcome === 'completed' && summary.lastInputId === shift.inputId && threads().nightShiftVerified(id)
    && await git(shift.worktree, ['status', '--porcelain']).then(output => !output.trim(), () => false)
    && await git(shift.worktree, ['rev-list', '--count', `${shift.base}..HEAD`]).then(output => Number(output) > 0, () => false);
  if (nightShifts.get(id) !== running) return;
  if (summary.lastInputId !== shift.inputId || summary.status !== 'idle') {
    await endNightShift(id, 'stopped');
    return;
  }
  const spent = spentBy(readSpendLedger(), id, utcDate(shift.startedAt));
  const next = nightNext({ now: Date.now(), until: shift.until, spent, budget: shift.budgetUsd, verified, outcome, continuations: shift.continuations });
  if (next === 'continue') {
    const record = { ...shift, continuations: shift.continuations + 1, inputId: randomUUID() };
    if (!threads().recordNightShift(id, record)) { await endNightShift(id, 'failed'); return; }
    running.record = record;
    running.settling = false;
    try { threads().submit(id, nightContinue((shift.until - Date.now()) / 60_000, shift.budgetUsd - spent), 'Night shift: next milestone', true, record.inputId, true); }
    catch { await endNightShift(id, 'failed'); }
    return;
  }
  await endNightShift(id, next);
}
async function endNightShift(id: string, stoppedBy: BriefingFacts['stoppedBy']): Promise<void> {
  const running = nightShifts.get(id);
  if (!running) return;
  const shift = running.record;
  nightShifts.delete(id);
  if (running.timer) clearTimeout(running.timer);
  keepAwake(false);
  if (!threads().recordNightShift(id, { ...shift, state: stoppedBy })) {
    threads().addNote(id, 'The night shift stopped, but its final state could not be saved. Review the isolated checkout.');
  }
  const { summary, state } = threads().get(id);
  const last = [...state.items].reverse().find((item) => item.kind === 'msg' && item.msg.role === 'assistant');
  const answer = last && last.kind === 'msg' ? last.msg.content.trim() : '';
  const commits = await git(shift.worktree, ['log', '--oneline', '--no-decorate', `${shift.base}..HEAD`]).then((out) => out.split('\n').filter(Boolean), () => []);
  const diffstat = await git(shift.worktree, ['diff', '--stat', `${shift.base}..HEAD`]).catch(() => '');
  const questions = await fsp.readFile(path.join(shift.worktree, 'NIGHT-QUESTIONS.md'), 'utf8').then((t) => t.slice(0, 4000), () => '');
  const text = briefing({ goal: shift.goal, branch: shift.branch, repo: shift.repo, worktree: shift.worktree, commits, diffstat, spentUsd: spentBy(readSpendLedger(), id, utcDate(shift.startedAt)), budgetUsd: shift.budgetUsd, check: summary.check, stoppedBy, answer, questions });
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
