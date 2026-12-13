import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { openSqlite, type SqliteDB } from '../core/sqlite';
import { GovernorVetoError } from '../core/errors';

export type TokenActivity = 'conversation' | 'support' | 'worker' | 'embeddings' | 'rerank';
export type TokenPhase = 'planning' | 'repair' | 'resume';
export interface TokenLimits { daily: number; perRun: number }
export interface TokenCounts { input: number; output: number; cached?: number; reasoning?: number }
export interface TokenTotal {
  input: number;
  output: number;
  cached: number;
  reasoning: number;
  estimated: number;
  pending: number;
  requests: number;
}
export interface TokenRow extends TokenTotal { key: string; provider?: string }
export interface RunTokenPhase extends TokenTotal { phase: TokenPhase }
export interface TokenDashboard {
  day: string;
  limits: TokenLimits;
  total: TokenTotal;
  activities: TokenRow[];
  models: TokenRow[];
  chats: TokenRow[];
  runs: (TokenRow & { startedAt: number })[];
}
export interface TokenRequest {
  provider: string; model: string; activity: TokenActivity; scope: string; run: string;
  phase?: TokenPhase;
  estimate: TokenCounts;
  requestId?: string;
}

const TOTALS = `
  coalesce(sum(CASE WHEN state = 'reported' THEN input END), 0) AS input,
  coalesce(sum(CASE WHEN state = 'reported' THEN output END), 0) AS output,
  coalesce(sum(cached), 0) AS cached,
  coalesce(sum(reasoning), 0) AS reasoning,
  coalesce(sum(CASE WHEN state = 'estimated' THEN input + output END), 0) AS estimated,
  coalesce(sum(CASE WHEN state IN ('pending', 'admitted', 'dispatched') THEN input + output END), 0) AS pending,
  count(CASE WHEN state <> 'admitted' THEN 1 END) AS requests`;

const count = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

export function validTokenLimits(value: unknown): value is TokenLimits {
  const v = value as Partial<TokenLimits> | null;
  return !!v && typeof v.daily === 'number' && count(v.daily) && typeof v.perRun === 'number' && count(v.perRun);
}

/** One SQLite ledger per Mac profile. Admission and reservation are a single write transaction. */
export class TokenLedger {
  private readonly db: SqliteDB;

  constructor(file: string, private readonly now = Date.now) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const db = openSqlite(file);
    if (!db) throw new Error('Token usage database could not be opened.');
    this.db = db;
    try {
      db.exec(`
        PRAGMA busy_timeout = 1500;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS token_limits (id INTEGER PRIMARY KEY CHECK (id = 1), daily INTEGER NOT NULL, perRun INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS token_requests (
          id TEXT PRIMARY KEY, day TEXT NOT NULL, startedAt INTEGER NOT NULL, scope TEXT NOT NULL, run TEXT NOT NULL,
          provider TEXT NOT NULL, model TEXT NOT NULL, activity TEXT NOT NULL, state TEXT NOT NULL,
          input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL DEFAULT 0, reasoning INTEGER NOT NULL DEFAULT 0,
          phase TEXT
        );
        CREATE INDEX IF NOT EXISTS token_requests_day ON token_requests(day, scope);
        CREATE INDEX IF NOT EXISTS token_requests_run ON token_requests(scope, run);
      `);
      const columns = () => new Set(this.db.prepare('PRAGMA table_info(token_requests)').all().map(column => column.name));
      if (!columns().has('pid') || !columns().has('phase') || !columns().has('expires')) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
          const present = columns();
          if (!present.has('phase')) this.db.exec('ALTER TABLE token_requests ADD COLUMN phase TEXT');
          if (!present.has('pid')) this.db.exec('ALTER TABLE token_requests ADD COLUMN pid INTEGER');
          if (!present.has('expires')) this.db.exec('ALTER TABLE token_requests ADD COLUMN expires INTEGER');
          this.db.exec('COMMIT');
        } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      }
    } catch (error) { db.close(); throw error; }
  }

  private recover(): void {
    const rows = this.db.prepare("SELECT id, pid, expires, state FROM token_requests WHERE state IN ('admitted', 'dispatched')").all();
    for (const row of rows) {
      let dead = false;
      try { process.kill(row.pid, 0); } catch (error) { dead = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
      if (!dead && row.expires > this.now()) continue;
      if (row.state === 'admitted') this.db.prepare("DELETE FROM token_requests WHERE id = ? AND state = 'admitted'").run(row.id);
      else this.db.prepare("UPDATE token_requests SET state = 'estimated' WHERE id = ? AND state = 'dispatched'").run(row.id);
    }
  }

  close(): void { this.db.close(); }

  limits(): TokenLimits {
    return this.db.prepare('SELECT daily, perRun FROM token_limits WHERE id = 1').get() ?? { daily: 0, perRun: 0 };
  }

  setLimits(limits: TokenLimits): void {
    if (!validTokenLimits(limits)) throw new Error('Token limits must be nonnegative whole numbers.');
    this.db.prepare('INSERT OR REPLACE INTO token_limits (id, daily, perRun) VALUES (1, ?, ?)').run(limits.daily, limits.perRun);
  }

  reserve(request: TokenRequest): string {
    const { estimate, run, scope } = request;
    const tokens = estimate.input + estimate.output;
    if (!count(estimate.input) || !count(estimate.output) || !count(tokens)) throw new Error('Invalid token reservation.');
    const id = request.requestId ?? randomUUID();
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.recover();
      const limits = this.limits();
      const used = (where: string, ...args: string[]) => Number(this.db.prepare(
        `SELECT coalesce(sum(input + output), 0) AS used FROM token_requests WHERE ${where}`,
      ).get(...args).used);
      if (limits.daily && used('day = ?', day) + tokens > limits.daily) {
        throw new GovernorVetoError('The Mac’s daily token limit cannot cover this request. Change it in Settings → Usage & limits.');
      }
      if (limits.perRun && run && used('scope = ? AND run = ?', scope, run) + tokens > limits.perRun) {
        throw new GovernorVetoError('This run’s token limit cannot cover the next request. Change it in Settings → Usage & limits.');
      }
      this.db.prepare(`INSERT INTO token_requests (id, day, startedAt, scope, run, provider, model, activity, state, input, output, phase, pid, expires)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, day, now, scope, run, request.provider.slice(0, 120), request.model.slice(0, 240), request.activity,
          request.requestId ? 'admitted' : 'pending', estimate.input, estimate.output, request.phase ?? null,
          request.requestId ? process.pid : null, request.requestId ? now + 60_000 : null);
      this.db.exec('COMMIT');
      return id;
    } catch (error) {
      // SQLITE_FULL can roll back the transaction itself. Keep the original storage error.
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  dispatch(id: string): boolean {
    const now = this.now();
    return Number(this.db.prepare("UPDATE token_requests SET state = 'dispatched', expires = ? WHERE id = ? AND state = 'admitted' AND expires > ?")
      .run(now + 60 * 60_000, id, now).changes) === 1;
  }

  /** A late or duplicate receipt cannot count a request twice. Missing usage keeps its estimate. */
  settle(id: string, usage?: TokenCounts): void {
    if (usage && count(usage.input) && count(usage.output) && count(usage.input + usage.output)) {
      const subset = (value: number | undefined, total: number) => value !== undefined && count(value) ? Math.min(value, total) : 0;
      this.db.prepare(`UPDATE token_requests SET state = 'reported', input = ?, output = ?, cached = ?, reasoning = ?
        WHERE id = ? AND state IN ('pending', 'dispatched')`).run(usage.input, usage.output, subset(usage.cached, usage.input), subset(usage.reasoning, usage.output), id);
    } else {
      this.db.prepare("UPDATE token_requests SET state = 'estimated' WHERE id = ? AND state IN ('pending', 'dispatched')").run(id);
    }
  }

  cancel(id: string): void {
    this.db.prepare("DELETE FROM token_requests WHERE id = ? AND state IN ('pending', 'admitted', 'dispatched')").run(id);
  }

  reject(id: string): void {
    this.db.prepare("UPDATE token_requests SET state = 'rejected', input = 0, output = 0 WHERE id = ? AND state = 'dispatched'").run(id);
  }

  runPhases(scope: string, run: string): RunTokenPhase[] {
    this.recover();
    return this.db.prepare(`SELECT phase, ${TOTALS} FROM token_requests
      WHERE scope = ? AND run = ? AND phase IN ('planning', 'repair', 'resume')
        AND activity IN ('conversation', 'support', 'worker') GROUP BY phase`).all(scope, run);
  }

  dashboard(scope: string): TokenDashboard {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.recover();
      const group = (column: 'activity' | 'model' | 'scope', provider = false): TokenRow[] => this.db.prepare(`
        SELECT ${column} AS key, ${provider ? 'provider,' : ''} ${TOTALS} FROM token_requests WHERE day = ?
        GROUP BY ${column}${provider ? ', provider' : ''} ORDER BY sum(input + output) DESC LIMIT 20`).all(day);
      const result = {
        day,
        limits: this.limits(),
        total: this.db.prepare(`SELECT ${TOTALS} FROM token_requests WHERE day = ?`).get(day),
        activities: group('activity'), models: group('model', true), chats: group('scope'),
        runs: scope ? this.db.prepare(`SELECT run AS key, min(startedAt) AS startedAt, ${TOTALS} FROM token_requests
          WHERE scope = ? AND run <> '' GROUP BY run ORDER BY max(startedAt) DESC LIMIT 10`).all(scope) : [],
      };
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
