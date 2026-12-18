import { stateDir } from '../utils/state.dir';
import * as fs from 'fs';
import * as path from 'path';
import { getEventLedger } from '../mind/event.ledger';

import { randomUUID } from 'node:crypto';
import { openSqlite } from './sqlite';

// One durable, project-local registry. SQLite serializes the short JSON transaction
// across isolates and processes. The lease (not the mutex) spans the async write.
export interface Claim {
  id: string;
  agent: string;
  pid: number;
  paths: string[]; // concrete paths or globs (* ? **)
  at: number;
  ttlMs: number;
  owner?: string;
  pinned?: boolean;
  worker?: string;
}

export interface AcquireResult {
  granted: boolean;
  id?: string;
  conflicts: { path: string; holder: string }[];
}

const DEFAULT_TTL_MS = 10 * 60_000;

function globToRegex(glob: string): RegExp {
  const esc = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0001')
    .replace(/\*\*/g, '\u0000') // placeholder so `**` survives the `*` pass
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '.')
    // eslint-disable-next-line no-control-regex -- NUL is our internal `**` placeholder sentinel
    .replace(/\u0000/g, '.*')
    // eslint-disable-next-line no-control-regex -- temporary recursive-directory sentinel
    .replace(/\u0001/g, '(?:.*/)?');
  return new RegExp(`^${esc}$`);
}

function literalPrefix(glob: string): string {
  const i = glob.search(/[*?]/);
  return i === -1 ? glob : glob.slice(0, i);
}

/** Conservative overlap: concrete-vs-glob is exact; glob-vs-glob falls back to prefix containment. */
export function pathsOverlap(a: string, b: string): boolean {
  const normalize = (value: string) =>
    path.posix.normalize(value.replace(/\\/g, '/')).replace(/\/$/, '').normalize('NFC').toLowerCase();
  const an = normalize(a),
    bn = normalize(b);
  const aGlob = /[*?]/.test(an),
    bGlob = /[*?]/.test(bn);
  if (an === bn || an.startsWith(bn + '/') || bn.startsWith(an + '/')) return true;
  if (!aGlob && !bGlob) return false;
  if (aGlob !== bGlob) {
    const [glob, concrete] = aGlob ? [an, bn] : [bn, an];
    if (literalPrefix(glob).startsWith(concrete + '/')) return true;
    const re = globToRegex(glob);
    for (let file = concrete; file !== '.' && file !== '/'; file = path.posix.dirname(file)) {
      if (re.test(file)) return true;
    }
    return false;
  }
  const ap = literalPrefix(an);
  const bp = literalPrefix(bn);
  return ap.startsWith(bp) || bp.startsWith(ap);
}

function pidAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code !== 'ESRCH';
  }
}

export class FileClaims {
  private readonly filePath: string;
  private readonly owner = randomUUID();
  constructor(projectRoot: string = process.cwd(), ledger?: string) {
    this.filePath = ledger ?? path.join(stateDir('.bimax', projectRoot), 'claims.json');
  }

  private withLock<T>(fn: () => T): T {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Unsafe claim directory.');
    const lock = this.filePath + '.sqlite';
    for (const file of [lock, this.filePath]) {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe claim file.');
    }
    const db = openSqlite(lock);
    if (!db) throw new Error('File claims unavailable. No write started.');
    try {
      db.exec('PRAGMA busy_timeout = 250');
      db.exec('BEGIN IMMEDIATE');
      // An older build may still own the former mutex. Age is never proof of death.
      if (fs.lstatSync(this.filePath + '.lock', { throwIfNoEntry: false })) throw new Error('File claims are locked.');
      return fn();
    } finally {
      db.close();
    } // releases the OS reservation even after a throwing write
  }

  private read(): Claim[] {
    if (!fs.lstatSync(this.filePath, { throwIfNoEntry: false })) return [];
    const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (c) =>
          c &&
          typeof c.id === 'string' &&
          typeof c.agent === 'string' &&
          Number.isSafeInteger(c.pid) &&
          c.pid > 0 &&
          c.pid <= 2147483647 &&
          Number.isFinite(c.at) &&
          Number.isFinite(c.ttlMs) &&
          c.ttlMs > 0 &&
          Array.isArray(c.paths) &&
          c.paths.length &&
          c.paths.every((v: unknown) => typeof v === 'string' && v.length),
      )
    )
      throw new Error('Invalid file claims.');
    return parsed;
  }

  private write(claims: Claim[]): void {
    const tmp = this.filePath + '.' + randomUUID() + '.tmp';
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, JSON.stringify(claims));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, this.filePath);
      const directory = fs.openSync(path.dirname(this.filePath), 'r');
      try {
        fs.fsyncSync(directory);
      } finally {
        fs.closeSync(directory);
      }
    } catch (error) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* rename already completed */
      }
      throw error;
    }
  }

  /** Pure prune: drop expired leases and leases whose holder process died. No I/O of its own. */
  private prune(all: Claim[]): Claim[] {
    const now = Date.now();
    return all.filter((c) => (c.pinned || now - c.at <= c.ttlMs) && pidAlive(c.pid));
  }

  /** Live claims only: expired leases and leases whose holder process died are pruned. */
  live(): Claim[] {
    return this.withLock(() => {
      const all = this.read();
      const live = this.prune(all);
      if (live.length !== all.length) this.write(live);
      return live;
    });
  }

  /** Try to lease `paths` for `agent`. Overlap with another holder → not granted, holders named. */
  acquire(agent: string, paths: string[], opts?: { ttlMs?: number; pinned?: boolean }): AcquireResult {
    if (opts?.ttlMs !== undefined && (!Number.isFinite(opts.ttlMs) || opts.ttlMs <= 0))
      throw new Error('Invalid lease duration.');
    const wanted = [...new Set(paths.filter(Boolean))];
    if (wanted.length === 0) return { granted: true, id: undefined, conflicts: [] };
    return this.withLock(() => {
      const live = this.prune(this.read());
      const conflicts: { path: string; holder: string }[] = [];
      for (const c of live) {
        if (!c.pinned && c.owner === this.owner && c.agent === agent) continue; // re-entrant: an agent never conflicts with itself
        for (const mine of wanted) {
          for (const theirs of c.paths) {
            if (pathsOverlap(mine, theirs)) conflicts.push({ path: mine, holder: c.agent });
          }
        }
      }
      if (conflicts.length > 0) {
        try {
          getEventLedger().append('file_claim', {
            agent,
            paths: wanted.slice(0, 20),
            granted: false,
            conflicts: conflicts.slice(0, 5),
          });
        } catch {
          /* best-effort */
        }
        return { granted: false, conflicts };
      }
      const claim: Claim = {
        id: randomUUID(),
        owner: this.owner,
        pinned: opts?.pinned,
        worker: process.env.BIMAX_WRITE_OWNER,
        agent,
        pid: process.pid,
        paths: wanted,
        at: Date.now(),
        ttlMs: opts?.ttlMs ?? DEFAULT_TTL_MS,
      };
      this.write([...live, claim]);
      try {
        getEventLedger().append('file_claim', { agent, paths: wanted.slice(0, 20), granted: true, id: claim.id });
      } catch {
        /* best-effort */
      }
      return { granted: true, id: claim.id, conflicts: [] };
    });
  }

  /** Queue politely: retry acquire until granted or the timeout — the merge-queue verb. */
  async awaitAcquire(
    agent: string,
    paths: string[],
    opts?: { ttlMs?: number; timeoutMs?: number; pollMs?: number },
  ): Promise<AcquireResult> {
    const timeoutMs = opts?.timeoutMs ?? 60_000;
    const pollMs = opts?.pollMs ?? 500;
    const start = Date.now();
    for (;;) {
      const res = this.acquire(agent, paths, opts);
      if (res.granted || Date.now() - start >= timeoutMs) return res;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  release(idOrAgent: string): number {
    return this.remove((c) => c.owner === this.owner && (c.id === idOrAgent || (!c.pinned && c.agent === idOrAgent)));
  }

  releaseStoppedWorker(worker: string): number {
    return this.remove((c) => c.pid === process.pid && c.worker === worker);
  }

  private remove(matches: (claim: Claim) => boolean): number {
    return this.withLock(() => {
      const live = this.prune(this.read());
      const keep = live.filter((c) => !matches(c));
      const released = live.length - keep.length;
      if (released > 0) {
        this.write(keep);
        try {
          getEventLedger().append('file_release', { released });
        } catch {
          /* best-effort */
        }
      }
      return released;
    });
  }
}

export function claimWrite(root: string, paths: string[]): () => void {
  const claims = new FileClaims(root);
  const lease = claims.acquire('operation-' + randomUUID(), paths, { pinned: true });
  if (!lease.granted || !lease.id) throw new Error('Another operation owns this path. No write started.');
  return () => {
    claims.release(lease.id!);
  };
}

let _global: FileClaims | null = null;
export function getFileClaims(): FileClaims {
  if (!_global) _global = new FileClaims(process.cwd());
  return _global;
}
export function __setFileClaims(f: FileClaims | null): void {
  _global = f;
}
