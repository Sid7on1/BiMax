import { shiftSpend } from './shift.spend';
import { openSqlite } from '../core/sqlite';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * One money ledger for the machine, and a ceiling per Bimax Thread (backlog F5).
 *
 * THE DEFECT THIS CLOSES. `BudgetVeto` keeps the daily total in
 * `<stateDir('.breakglass')>/credits/spend.json`, and `stateDir` honours `BIMAX_STATE_DIR` — which
 * the desktop sets per Bimax Thread, to a folder-hashed directory under app data
 * (`app/src/main/thread.undo.ts:threadStateRoot`). So every Thread got its own private spend file
 * and its own private $5/day. MEASURED on this machine 2026-09-19: four independent ledgers
 * already exist — two under `thread-state/`, one at `~/.breakglass`, one in the repo — each
 * enforcing `SafetyPolicy.maxDailySpendUsd` on its own. The effective ceiling is therefore
 * $5 × (folders ever opened as a Thread), and it grows by $5 every time someone ⌘2s somewhere new.
 *
 * This is the same shape as the sub-agent worker cap (docs/product-reset/57, WP-1): a per-MACHINE
 * constant applied per-Thread. The difference is that this one spends real money.
 *
 * WHY A NEW LEDGER RATHER THAN A SHARED PATH. Pointing every engine at one `spend.json` would have
 * been a one-line fix and a lost-update race: `BudgetVeto`'s mutex is an in-process `async-mutex`,
 * and each Bimax Thread is a separate OS process. Two engines would each read $2, each add $1, and
 * each write $3 — with $4 actually spent. Money needs cross-process atomicity, so a SQLite write reservation
 * protects the JSON read, update and atomic rename across workers and processes.
 *
 * TWO CEILINGS, BOTH ENFORCED. The machine total is what protects the bill. The per-Thread ceiling
 * is what stops ONE unattended folder task eating the whole day before the others start — the
 * actual ask in F5. A charge is refused when either would be exceeded, and the refusal says which.
 */

export const SPEND_LEDGER_ENV = 'BIMAX_SPEND_LEDGER_PATH';
/** Per-Bimax-Thread ceiling, as a fraction of the machine's daily cap. Absent → no per-Thread limit. */
export const SPEND_SCOPE_ENV = 'BIMAX_SPEND_SCOPE';

export interface SpendLedgerFile {
  importedLegacy?: boolean;
  version: 1;
  /** ISO date (UTC) the totals belong to. A new day resets everything. */
  date: string;
  /** Machine-wide total for `date`. */
  total: number;
  /** Per-scope totals for `date`; a scope is normally one Bimax Thread. */
  scopes: Record<string, number>;
  /** Per-model totals for `date` (N6). Absent in ledgers written before it. */
  models?: Record<string, number>;
  /** Earlier days, newest first, at most HISTORY_DAYS (N6): a day's totals are kept when it rolls over, not lost. */
  history?: SpendDay[];
  reservations?: Record<string, SpendReservation>;
  uncertain?: { total: number; scopes: Record<string, number> };
}

interface SpendReservation {
  day: string;
  scope: string | null;
  model: string;
  usd: number;
  pid: number;
  expires: number;
  dispatched: boolean;
}

/** One finished day's spend. */
export interface SpendDay { date: string; total: number; scopes: Record<string, number>; models: Record<string, number>; uncertain?: number; uncertainScopes?: Record<string, number> }

/** How many finished days the ledger keeps. */
export const HISTORY_DAYS = 30;

export interface SpendCaps {
  /** The machine's daily ceiling, in USD. `0` or less means unlimited. */
  daily: number;
  /** One scope's daily ceiling, in USD. Absent/0 means the scope is bounded only by `daily`. */
  perScope?: number;
  /** Unique scope for a bounded shift, across daily rollovers. */
  shiftUsd?: number;
}

export interface SpendState {
  date: string;
  total: number;
  scope: string | null;
  scopeTotal: number;
  uncertain?: number;
  reserved?: number;
}

export type ChargeRefusal = { ok: false; reason: string; which: 'machine' | 'scope'; state: SpendState };
export type ChargeAccepted = { ok: true; state: SpendState };
export type ChargeResult = ChargeAccepted | ChargeRefusal;

export class SpendLedgerError extends Error {}

function today(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function fresh(date: string): SpendLedgerFile {
  return { version: 1, date, total: 0, scopes: {} };
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

function closeReservation(file: SpendLedgerFile, id: string, actual: number | undefined, uncertain: boolean) {
  const reservation = file.reservations?.[id];
  if (!reservation) return;
  delete file.reservations![id];
  const { scope, model, usd } = reservation;
  if (reservation.day && reservation.day !== file.date) {
    if (!(uncertain && reservation.dispatched) && !(actual !== undefined && Number.isFinite(actual) && actual > 0)) return;
    file.history ??= [];
    let day = file.history.find(entry => entry.date === reservation.day);
    if (!day) {
      day = { date: reservation.day, total: 0, scopes: {}, models: {} };
      file.history.push(day);
      file.history.sort((a, b) => b.date.localeCompare(a.date));
      file.history = file.history.slice(0, HISTORY_DAYS);
    }
    if (uncertain && reservation.dispatched) {
      day.uncertain = (day.uncertain ?? 0) + usd;
      if (scope) {
        day.uncertainScopes ??= {};
        day.uncertainScopes[scope] = (day.uncertainScopes[scope] ?? 0) + usd;
      }
    }
    else if (actual !== undefined) {
      day.total += actual;
      if (scope) day.scopes[scope] = (day.scopes[scope] ?? 0) + actual;
      day.models[model] = (day.models[model] ?? 0) + actual;
    }
    return;
  }
  if (uncertain && reservation.dispatched) {
    file.uncertain ??= { total: 0, scopes: {} };
    file.uncertain.total += usd;
    if (scope) file.uncertain.scopes[scope] = (file.uncertain.scopes[scope] ?? 0) + usd;
  } else if (actual !== undefined && Number.isFinite(actual) && actual > 0) {
    file.total += actual;
    if (scope) file.scopes[scope] = (file.scopes[scope] ?? 0) + actual;
    file.models ??= {};
    file.models[model] = (file.models[model] ?? 0) + actual;
  }
}

function admittedTotals(file: SpendLedgerFile, scope: string | null): SpendState {
  const pending = Object.values(file.reservations ?? {}).filter(request => !request.day || request.day === file.date);
  const reserved = pending.reduce((sum, request) => sum + request.usd, 0);
  const uncertain = file.uncertain?.total ?? 0;
  return { date: file.date, scope, total: file.total + uncertain + reserved,
    scopeTotal: scope ? (file.scopes[scope] ?? 0) + (file.uncertain?.scopes[scope] ?? 0) +
      pending.reduce((sum, request) => sum + (request.scope === scope ? request.usd : 0), 0) : 0 };
}

/**
 * Where the shared ledger lives, and which scope this process charges to.
 *
 * Both come from the environment because the desktop is the only thing that can know them: it owns
 * userData and it is the one spawning a Thread's engine. Absent, the caller keeps whatever
 * behaviour it had — this must never make a CLI or headless run refuse to spend.
 */
export function resolveSpendContext(env: NodeJS.ProcessEnv = process.env): { path: string | null; scope: string | null } {
  const p = (env[SPEND_LEDGER_ENV] || '').trim();
  const s = (env[SPEND_SCOPE_ENV] || '').trim();
  return { path: p || null, scope: s || null };
}

export class SpendLedger {
  constructor(
    readonly filePath: string,
    private readonly now: () => number = Date.now,
  ) {}

  private withLock<T>(fn: (file: SpendLedgerFile, now: number) => T): T {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const mutex = this.filePath + '.mutex.sqlite';
    const stat = fs.lstatSync(mutex, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new SpendLedgerError('Unsafe spend mutex.');
    const db = openSqlite(mutex);
    if (!db) throw new SpendLedgerError('Spend mutex unavailable.');
    // The OS releases this reservation on worker teardown, even if JS finally
    // never runs. A directory at the old lock path also fences older writers.
    const legacy = this.filePath + '.lock';
    let fenced = false;
    try {
      db.exec('PRAGMA busy_timeout = 250');
      db.exec('BEGIN IMMEDIATE');
      try {
        fs.mkdirSync(legacy, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        // Only another SQLite holder could have left the directory. Never
        // steal a regular file from an older build based on wall-clock age.
        if (!fs.lstatSync(legacy).isDirectory()) throw new SpendLedgerError('Spend ledger is busy.');
      }
      fenced = true;
      const now = this.now();
      const date = today(now);
      let file = fresh(date);
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (parsed?.version === 1 && Number.isFinite(parsed.total) && parsed.total >= 0 &&
            typeof parsed.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date)) {
          const map = (v: unknown): Record<string, number> => (v && typeof v === 'object' ? v as Record<string, number> : {});
          file = {
            version: 1, importedLegacy: parsed.importedLegacy === true, date: parsed.date, total: parsed.total, scopes: map(parsed.scopes), models: map(parsed.models),
            history: Array.isArray(parsed.history) ? parsed.history.filter((d: any) => d && typeof d.date === 'string' && typeof d.total === 'number')
              .map((d: any) => ({ date: d.date, total: d.total, scopes: map(d.scopes), models: map(d.models), ...(d.uncertain ? { uncertain: d.uncertain, uncertainScopes: map(d.uncertainScopes) } : {}) })) : [],
            reservations: parsed.reservations && typeof parsed.reservations === 'object' ? parsed.reservations : undefined,
            uncertain: parsed.uncertain && typeof parsed.uncertain.total === 'number'
              ? { total: parsed.uncertain.total, scopes: map(parsed.uncertain.scopes) } : undefined,
          };
        } else throw new SpendLedgerError('Invalid spend ledger.');
      } catch (error) {
        // Only a genuinely absent ledger is a new day at zero. Never
        // replace an unreadable ledger with an empty preflight snapshot.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw new SpendLedgerError('Could not read spend history. Check disk space and file permissions.');
      }

      // Midnight rollover happens here, inside the lock, so a process that outlives the day resets
      // exactly once no matter how many engines are running. The day that ended goes to the history (N6).
      if (file.date !== date) {
        const ended: SpendDay = { date: file.date, total: file.total, scopes: file.scopes, models: file.models ?? {},
          ...(file.uncertain?.total ? { uncertain: file.uncertain.total, uncertainScopes: file.uncertain.scopes } : {}) };
        const history = file.total > 0 || ended.uncertain ? [ended, ...(file.history ?? [])] : (file.history ?? []);
        const reservations = file.reservations;
        file = { ...fresh(date), history: history.slice(0, HISTORY_DAYS), reservations };
      }
      for (const [id, request] of Object.entries(file.reservations ?? {})) {
        if (request.expires <= now || !processAlive(request.pid)) closeReservation(file, id, undefined, true);
      }

      const result = fn(file, now);
      const tmp = `${this.filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
      try {
        fs.writeFileSync(tmp, JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, this.filePath);
      } finally {
        try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort */ }
      }
      return result;
    } finally {
      try { if (fenced) fs.rmdirSync(legacy); } catch { /* recovered on next acquisition */ }
      db.close();
    }
  }

  /** Today's totals, without charging anything. */
  read(scope: string | null = null): SpendState {
    return this.withLock((file) => ({
      date: file.date,
      total: file.total,
      scope,
      scopeTotal: scope ? (file.scopes[scope] ?? 0) : 0,
      ...(file.uncertain?.total ? { uncertain: file.uncertain.total } : {}),
      ...(file.reservations && Object.keys(file.reservations).length ? { reserved: Object.values(file.reservations).reduce((sum, item) => sum + (item.day === file.date ? item.usd : 0), 0) } : {}),
    }));
  }

  /**
   * Would this charge be allowed? Pure with respect to the ledger — it takes the lock to read a
   * consistent snapshot but writes nothing, so a check is never a charge.
   */
  wouldAllow(amountUsd: number, caps: SpendCaps, scope: string | null = null): ChargeResult {
    return this.withLock(file => this.decide(file, amountUsd, caps, scope));
  }

  importLegacy(date: string, amount: number): void {
    this.withLock(file => {
      if (date !== file.date || file.importedLegacy || !Number.isFinite(amount) || amount <= 0) return;
      file.total += amount;
      file.importedLegacy = true;
    });
  }

  reserve(id: string, usd: number, caps: SpendCaps, scope: string | null, model: string): ChargeResult {
    return this.withLock((file, now) => {
      const verdict = this.decide(file, usd, caps, scope);
      if (!verdict.ok) return verdict;
      file.reservations ??= {};
      if (Object.hasOwn(file.reservations, id)) throw new Error('Duplicate spend reservation');
      file.reservations[id] = { day: file.date, usd, scope, model, pid: process.pid, expires: now + 60_000, dispatched: false };
      return verdict;
    });
  }

  dispatch(id: string): boolean {
    return this.withLock((file, now) => {
      const request = file.reservations?.[id];
      if (!request || request.dispatched || request.day !== file.date) return false;
      request.dispatched = true;
      request.expires = now + 60 * 60_000;
      return true;
    });
  }

  finish(id: string, actual?: number, uncertain = false): number {
    return this.withLock(file => {
      closeReservation(file, id, actual, uncertain);
      return file.total;
    });
  }

  private decide(file: SpendLedgerFile, amountUsd: number, caps: SpendCaps, scope: string | null): ChargeResult {
    const state = admittedTotals(file, scope);
    const amount = Number.isFinite(amountUsd) && amountUsd > 0 ? amountUsd : 0;
    // The machine ceiling is checked FIRST: it is the one that protects the bill, and naming it in
    // the refusal is more useful than naming a scope the user may not even be looking at.
    if (caps.daily > 0 && state.total + amount > caps.daily) {
      return {
        ok: false, which: 'machine', state,
        reason: `Daily budget of $${caps.daily.toFixed(2)} reached for this Mac (spent $${state.total.toFixed(2)} across every Bimax Thread today). Raise it with MAX_DAILY_SPEND, or disable the cap with /governor off.`,
      };
    }
    if (caps.shiftUsd !== undefined) {
      if (!scope || !(caps.shiftUsd > 0) || !Number.isFinite(caps.shiftUsd))
        throw new SpendLedgerError('Missing shift scope or invalid budget.');
      const used = shiftSpend(file, scope).total;
      if (used + amount > caps.shiftUsd) return {
        ok: false, which: 'scope', state,
        reason: `This request would exceed the $${caps.shiftUsd.toFixed(2)} shift budget ($${used.toFixed(2)} spent or held across all days).`,
      };
    }
    if (scope && caps.perScope && caps.perScope > 0 && state.scopeTotal + amount > caps.perScope) {
      return {
        ok: false, which: 'scope', state,
        reason: `This task has used its own $${caps.perScope.toFixed(2)} share (spent $${state.scopeTotal.toFixed(2)}). The Mac's daily budget still has $${Math.max(0, caps.daily - state.total).toFixed(2)} left for other tasks.`,
      };
    }
    return { ok: true, state };
  }

  /**
   * Charge, atomically, if both ceilings allow it. One lock covers the check and the write, so two
   * engines cannot both pass a check and then both spend.
   */
  charge(amountUsd: number, caps: SpendCaps, scope: string | null = null): ChargeResult {
    return this.withLock((file) => {
      const state: SpendState = {
        date: file.date, total: file.total, scope,
        scopeTotal: scope ? (file.scopes[scope] ?? 0) : 0,
      };
      const verdict = this.decide(file, amountUsd, caps, scope);
      if (!verdict.ok) return verdict;

      const amount = Number.isFinite(amountUsd) && amountUsd > 0 ? amountUsd : 0;
      file.total += amount;
      if (scope) file.scopes[scope] = (file.scopes[scope] ?? 0) + amount;
      return { ok: true, state: { ...state, total: file.total, scopeTotal: scope ? file.scopes[scope] : 0 } };
    });
  }

  /**
   * Record a charge that has ALREADY happened, whatever the ceilings say.
   *
   * A provider call that completed cost money regardless of what a budget file thinks, and dropping
   * it because it crossed the cap would make the ledger under-report — the one direction that turns
   * a safety rail into a lie. Ceilings refuse the NEXT call; they never un-spend the last one.
   */
  recordSettled(amountUsd: number, scope: string | null = null, model: string | null = null): SpendState {
    return this.withLock((file) => {
      const amount = Number.isFinite(amountUsd) && amountUsd > 0 ? amountUsd : 0;
      file.total += amount;
      if (scope) file.scopes[scope] = (file.scopes[scope] ?? 0) + amount;
      if (model && amount > 0) { file.models ??= {}; file.models[model] = (file.models[model] ?? 0) + amount; }
      return { date: file.date, total: file.total, scope, scopeTotal: scope ? file.scopes[scope] : 0 };
    });
  }

  /** Today by model, largest first, and the finished days, newest first (N6). */
  summary(): { models: Array<{ model: string; spent: number }>; days: SpendDay[] } {
    const file = this.withLock((f) => f);
    return {
      models: Object.entries(file.models ?? {}).map(([model, spent]) => ({ model, spent })).sort((a, b) => b.spent - a.spent),
      days: file.history ?? [],
    };
  }

  /** Every scope that spent today, largest first — the data behind a per-task cost view (N6). */
  breakdown(): Array<{ scope: string; spent: number }> {
    const file = this.withLock((f) => f);
    return Object.entries(file.scopes)
      .map(([scope, spent]) => ({ scope, spent }))
      .sort((a, b) => b.spent - a.spent);
  }
}
