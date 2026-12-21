import { statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import type { JobKind } from '../../../src/engine/api';
import { availableMemoryBytes, jobGrowthBytes } from './supervisor/resources';
import { MAX_LIVE_ENGINES, RESERVE_BYTES } from './thread.budget';

const MAX_PER_THREAD = 16;
const MAX_TOTAL = 48;
const WAIT_MS = 30_000;

interface Job {
  id: number;
  bytes: number;
  expires: number;
  // Only the primary local lexical index can join a scan. No query or
  // manifest is sent to main. A revision lives only on an overlapping job.
  requestedAt?: bigint;
  revision?: string;
}
interface Owner {
  port: MessagePort;
  thread?: string;
  root: string;
  project: string;
  lastId: number;
  waiting: Job[];
  running: Map<number, Job>;
}

function identity(root: string): string {
  const stat = statSync(root, { bigint: true });
  if (!stat.isDirectory()) throw new Error('The Thread folder is unavailable.');
  return `${stat.dev}:${stat.ino}`;
}

/**
 * One private capability per live engine. The sender supplies neither the
 * project nor the Thread, process IDs, command text, costs or concurrency.
 * Provider rate limits and the sub-agent CPU budget have separate owners.
 */
export class JobScheduler {
  private owners: Owner[] = [];
  private last?: Owner;
  private timer?: NodeJS.Timeout;
  private growth = 0;
  private serviceStarting = 0;
  startingBytes = () => 0;

  constructor(
    private readonly available = availableMemoryBytes,
    private readonly slots = Math.max(1, Math.min(4, availableParallelism() - 1)),
    private readonly projectSlots = 2,
    private readonly now = Date.now,
  ) {}

  get reservedBytes(): number { return this.growth + this.serviceStarting; }

  reserveService(): (() => void) | undefined {
    // Charge startup only. Once online, resident pages are in the OS reading.
    const bytes = 200 * 1024 ** 2;
    if (!(this.available() >= RESERVE_BYTES + this.startingBytes() + this.reservedBytes + bytes)) return;
    this.serviceStarting += bytes;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.serviceStarting -= bytes;
      this.pump();
    };
  }

  snapshot() {
    return {
      active: this.owners.reduce((n, o) => n + o.running.size, 0),
      queued: this.owners.reduce((n, o) => n + o.waiting.length, 0),
      owners: this.owners.length,
    };
  }

  busy(thread: string): boolean {
    return this.owners.some(o => o.thread === thread && (o.running.size > 0 || o.waiting.length > 0));
  }

  attach(root: string, thread?: string) {
    if (this.owners.length >= MAX_LIVE_ENGINES) throw new Error('Too many live Thread connections.');
    const project = identity(root);
    const { port1: port, port2 } = new MessageChannel();
    const owner: Owner = { thread, root, project, port, lastId: 0, waiting: [], running: new Map() };
    this.owners.push(owner);
    port.on('message', (msg: unknown) => this.receive(owner, msg));
    // Only a confirmed exit can release a running job after loss of contact.
    port.once('close', () => { owner.waiting.length = 0; this.pump(); });
    return {
      port: port2, directory: project,
      stop: () => {
        port.removeAllListeners('message');
        owner.waiting.length = 0;
        port.close();
      },
      close: () => {
        if (!this.owners.includes(owner)) return;
        this.owners.splice(this.owners.indexOf(owner), 1);
        if (this.last === owner) this.last = undefined;
        for (const job of owner.running.values()) this.growth -= job.bytes;
        owner.running.clear();
        owner.waiting.length = 0;
        port.removeAllListeners();
        port.close();
        this.pump();
      },
    };
  }

  private receive(owner: Owner, msg: unknown): void {
    if (!msg || typeof msg !== 'object') return;
    const { id, op, kind, shareIndex, revision, scanStart } = msg as {
      id: number; op: string; kind: JobKind; shareIndex?: boolean; revision?: string; scanStart?: bigint;
    };
    if (!Number.isSafeInteger(id) || id < 1) return;
    if (op === 'release' || op === 'withdraw') {
      if (op === 'withdraw') owner.waiting = owner.waiting.filter(job => job.id !== id);
      // A withdrawal can cross a grant in transit. The client never starts that job.
      const job = owner.running.get(id);
      if (op === 'release' && job?.requestedAt !== undefined && !job.revision &&
          typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) &&
          typeof scanStart === 'bigint' && job.requestedAt <= scanStart && scanStart <= process.hrtime.bigint()) {
        // Use the process monotonic clock across worker threads. A search
        // arriving after discovery began needs a fresh listing, even if the
        // writer is still committing. Never cache "current" across searches.
        for (const peer of this.owners) {
          if (peer === owner || peer.project !== owner.project || peer.root !== owner.root) continue;
          for (const waiting of peer.waiting) {
            if (waiting.requestedAt !== undefined && waiting.requestedAt <= scanStart) waiting.revision = revision;
          }
        }
      }
      this.growth -= job?.bytes ?? 0;
      owner.running.delete(id);
    } else if (op === 'ask' && id > owner.lastId) {
      owner.lastId = id;
      const { active, queued } = this.snapshot();
      if (typeof kind !== 'string' || !Object.hasOwn(jobGrowthBytes, kind) ||
          active + queued >= MAX_TOTAL || owner.waiting.length + owner.running.size >= MAX_PER_THREAD) {
        owner.port.postMessage({ id, error: 'Job queue full or invalid. Retry when another job finishes.' });
        return;
      }
      owner.waiting.push({ id, bytes: jobGrowthBytes[kind], expires: this.now() + WAIT_MS,
        requestedAt: kind === 'index' && shareIndex === true ? process.hrtime.bigint() : undefined });
    } else return;
    this.pump();
  }

  private pump(): void {
    clearTimeout(this.timer);
    const now = this.now();
    for (const owner of this.owners) {
      while (owner.waiting.length && owner.waiting[0].expires <= now) {
        owner.port.postMessage({ id: owner.waiting.shift()!.id, error: 'Job admission timed out. Check memory and retry.' });
      }
    }
    if (!this.owners.some(o => o.waiting.length)) return;
    const headroom = this.available() - RESERVE_BYTES - this.startingBytes() - this.serviceStarting;
    let cursor = this.last ? this.owners.indexOf(this.last) + 1 : 0;
    let skipped = 0;
    while (skipped < this.owners.length && this.snapshot().active < this.slots) {
      const owner = this.owners[cursor++ % this.owners.length];
      const job = owner.waiting[0];
      skipped++;
      if (!job || !(this.growth + job.bytes <= headroom)) continue;
      const busy = this.owners.reduce((n, o) => n + (o.project === owner.project ? o.running.size : 0), 0);
      if (busy >= this.projectSlots) continue;
      // Keep followers queued without consuming another CPU or memory slot
      // while the sole writer holds the SQLite reservation.
      const writer = job.requestedAt !== undefined && !job.revision;
      const peers = writer && this.owners.filter(o => o !== owner && o.project === owner.project && o.root === owner.root);
      if (peers && peers.some(o => [...o.running.values()].some(j => j.requestedAt !== undefined && !j.revision))) continue;
      owner.waiting.shift();
      skipped = 0;
      let valid = false;
      try { valid = identity(owner.root) === owner.project; } catch { /* removed or replaced */ }
      if (!valid) {
        owner.port.postMessage({ id: job.id, error: 'The Thread folder changed. Reopen the project.' });
        continue;
      }
      this.last = owner;
      owner.running.set(job.id, job);
      this.growth += job.bytes;
      owner.port.postMessage({ id: job.id, granted: true,
        ...(job.revision ? { revision: job.revision } : peers && peers.length ? { publish: true } : {}) });
    }
    if (this.owners.some(o => o.waiting.length)) this.timer = setTimeout(() => this.pump(), 250).unref();
  }
}

export const desktopJobs = process.env.BIMAX_JOB_SCHEDULER === '1' ? new JobScheduler() : undefined;
