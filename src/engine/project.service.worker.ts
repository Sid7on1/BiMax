import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { MessagePort, parentPort } from 'node:worker_threads';
import { CodeIndex } from '../memory/code.index';
import { watchProjectSources } from './watchers';
import {
  comparisonKey, MAX_PROJECT_LIMIT, MAX_PROJECT_QUERY, MAX_PROJECT_REQUESTS,
  type ProjectReply, type ProjectRequest,
} from './project.service.api';

type Sync = { port: MessagePort; id: number; boot: boolean };
const projects = new Map<string, Checkout>();
const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function identity(root: string): string {
  if (!isAbsolute(root) || realpathSync(root) !== root) throw Error('Unbound project');
  const stat = statSync(root, { bigint: true });
  if (!stat.isDirectory()) throw Error('Invalid project');
  return [root, stat.dev, stat.ino].join('\0');
}

/** Only an attached engine can be elected to run its existing, locked sync.
 * The service itself has no writable database, Git process or provider. */
class Checkout {
  private readonly reader: CodeIndex;
  private stop?: () => void;
  private generation = 0;
  private scanningGeneration = 0;
  private readonly requests = new Map<MessagePort, Set<number>>();
  private queue: Sync[] = [];
  private batch: Sync[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private serial = Promise.resolve();

  constructor(private root: string, private key: string) {
    this.reader = new CodeIndex(null, null, { root, snapshotOnly: true });
    this.stop = watchProjectSources(root, lost => {
      this.generation++;
      if (lost) this.stop = undefined;
    });
  }

  attach(port: MessagePort): void {
    const pending = new Set<number>();
    let lastId = 0;
    let comparisons = 0;
    this.requests.set(port, pending);
    port.on('message', (m: ProjectRequest) => {
      if (!m || !Number.isSafeInteger(m.id) || m.id <= 0) return;
      if (m.t === 'cancel') { this.cancel(port, m.id); return; }
      if (m.t === 'publish') {
        const leader = this.batch[0];
        if (leader?.port === port && leader.id === m.id) this.finish(digest(m.revision) ? m.revision : null);
        return;
      }
      if (m.id <= lastId) return;
      lastId = m.id;
      if (pending.size >= MAX_PROJECT_REQUESTS) { port.postMessage({ t: 'local', id: m.id }); return; }
      pending.add(m.id);
      if (m.t === 'sync') {
        const job = { port, id: m.id, boot: m.boot === true };
        // Match the local index's in-flight warmup reuse. A later search
        // always scans again after publication, even without a watch event.
        if (this.batch[0]?.boot && (job.boot || this.stop && this.generation === this.scanningGeneration)) this.batch.push(job);
        else { this.queue.push(job); this.schedule(); }
      } else if (m.t === 'compare' && comparisons < MAX_PROJECT_REQUESTS && digest(m.revision) && digest(m.digest) &&
          typeof m.query === 'string' && m.query.length <= MAX_PROJECT_QUERY &&
          (m.prefix === undefined || typeof m.prefix === 'string' && m.prefix.length <= MAX_PROJECT_QUERY) &&
          Number.isInteger(m.limit) && m.limit > 0 && m.limit <= MAX_PROJECT_LIMIT) {
        const generation = this.generation;
        comparisons++;
        this.serial = this.serial.then(async () => {
          if (!this.requests.get(port)?.has(m.id)) return;
          try {
            if (generation !== this.generation || identity(this.root) !== this.key) throw Error('Changed checkout');
            port.postMessage({ t: 'searching', id: m.id } satisfies ProjectReply);
            const hits = await this.reader.compareRevision(m.revision, m.query, m.limit, m.prefix);
            if (!hits || generation !== this.generation || identity(this.root) !== this.key) throw Error('Invalidated');
            const match = createHash('sha256').update(comparisonKey(hits)).digest('hex') === m.digest;
            this.send(port, { t: 'comparison', id: m.id, outcome: match ? 'match' : 'different' });
          } catch {
            this.send(port, { t: 'comparison', id: m.id, outcome: 'invalidated' });
          }
        }).finally(() => { comparisons--; });
      } else this.send(port, { t: 'local', id: m.id });
    });
    port.once('close', () => {
      this.requests.delete(port);
      this.cancel(port);
      if (!this.requests.size) {
        projects.delete(this.key);
        clearTimeout(this.timer);
        this.stop?.();
        this.reader.close();
      }
    });
  }

  private send(port: MessagePort, reply: ProjectReply): void {
    if (this.requests.get(port)?.delete(reply.id)) port.postMessage(reply);
  }

  private cancel(port: MessagePort, id?: number): void {
    if (id !== undefined) this.requests.get(port)?.delete(id);
    const keep = (job: Sync) => job.port !== port || id !== undefined && job.id !== id;
    this.queue = this.queue.filter(keep);
    if (this.batch.length && !keep(this.batch[0])) this.finish(null);
    else this.batch = this.batch.filter(keep);
  }

  private schedule(): void {
    if (this.timer || this.batch.length || !this.queue.length) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.queue.length) return;
      this.batch = this.queue;
      this.queue = [];
      this.scanningGeneration = this.generation;
      const { port, id } = this.batch[0];
      port.postMessage({ t: 'writer', id } satisfies ProjectReply);
      this.timer = setTimeout(() => this.finish(null), 5000);
    }, 12);
  }

  private finish(revision: string | null): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const job of this.batch) {
      const { port, id } = job;
      // A file may have arrived after Git returned the warmup inventory.
      // Re-elect for waiting searches before advertising that snapshot.
      if (revision && this.batch[0].boot && !job.boot && this.scanningGeneration !== this.generation) {
        this.queue.push(job);
        continue;
      }
      this.send(port, revision ? { t: 'snapshot', id, revision } : { t: 'local', id });
    }
    this.batch = [];
    this.schedule();
  }
}

// Only Electron main can supply a root. A different checkout gets a separate
// reader even when two worktrees share Git objects.
parentPort?.on('message', ({ root, port }: { root: string; port: MessagePort }) => {
  if (!(port instanceof MessagePort)) return;
  try {
    const key = identity(root);
    let project = projects.get(key);
    if (!project) {
      project = new Checkout(root, key);
      projects.set(key, project);
    }
    project.attach(port);
  } catch { port.close(); }
});
