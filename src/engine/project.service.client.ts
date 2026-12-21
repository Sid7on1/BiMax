import { scheduledJob } from './job.client';
import { createHash } from 'node:crypto';
import { MessagePort } from 'node:worker_threads';
import type { CodeHit, CodeIndex } from '../memory/code.index';
import {
  comparisonKey, MAX_PROJECT_LIMIT, MAX_PROJECT_QUERY, MAX_PROJECT_REQUESTS,
  type ProjectReply, type ProjectRequest,
} from './project.service.api';

/** A private endpoint per Thread, including when two endpoints use the same request ID. */
export class ProjectClient {
  private port?: MessagePort;
  private nextId = 0;
  private readonly pending = new Map<number, (reply: ProjectReply) => void>();
  private readonly ready: Promise<void>;

  constructor(private control: MessagePort, private lifetime: AbortSignal,
    private observe: (event: string) => void = event => process.stderr.write('[ProjectService] ' + event + '\n')) {
    this.ready = new Promise(resolve => {
      const timer = setTimeout(resolve, 1000);
      const finish = () => { clearTimeout(timer); resolve(); };
      control.on('message', (port: MessagePort | null) => {
        this.detach();
        if (port instanceof MessagePort && !lifetime.aborted) {
          this.port = port;
          port.on('message', (reply: ProjectReply) => {
            if (this.port === port && reply.t !== 'searching') this.pending.get(reply.id)?.(reply);
          });
          port.once('close', () => { if (this.port === port) this.detach(); });
        } else port?.close();
        finish();
      });
      control.once('close', () => { this.detach(); finish(); });
      control.postMessage('start');
    });
    lifetime.addEventListener('abort', () => this.close(), { once: true });
    if (lifetime.aborted) this.close();
  }

  private detach(): void {
    const port = this.port;
    this.port = undefined;
    for (const [id, finish] of this.pending) finish({ t: 'local', id });
    port?.close();
  }

  close(): void {
    this.detach();
    this.control.close();
  }

  private ask(port: MessagePort, request: ProjectRequest, signal?: AbortSignal): Promise<ProjectReply> {
    const { id } = request;
    const local = { t: 'local', id } as const;
    if (this.pending.size >= MAX_PROJECT_REQUESTS || signal?.aborted || this.lifetime.aborted) return Promise.resolve(local);
    return new Promise(resolve => {
      const cancel = () => {
        port.postMessage({ t: 'cancel', id } satisfies ProjectRequest);
        finish(local);
      };
      const timer = setTimeout(cancel, request.t === 'sync' ? 5500 : 2000);
      const finish = (reply: ProjectReply) => {
        clearTimeout(timer);
        this.pending.delete(id);
        signal?.removeEventListener('abort', cancel);
        resolve(reply);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      this.pending.set(id, finish);
      try { port.postMessage(request); } catch { finish(local); }
    });
  }

  async sync(index: CodeIndex, budget: number, boot: boolean, signal?: AbortSignal): Promise<string | undefined> {
    await this.ready;
    this.lifetime.throwIfAborted();
    signal?.throwIfAborted();
    const port = this.port;
    const id = ++this.nextId;
    const reply = port && await this.ask(port, { t: 'sync', id, boot }, signal);
    const writer = reply?.t === 'writer';
    let revision: string | undefined;
    try {
      this.lifetime.throwIfAborted();
      signal?.throwIfAborted();
      if (reply?.t === 'snapshot' && this.port === port &&
          await index.adoptRevision(reply.revision).catch(() => false)) {
        this.observe('adopted');
        return reply.revision;
      }
      // Even on disconnect the same SQLite reservation gates every writer.
      // Never start a second sync in response to a lost acknowledgement.
      this.observe(writer ? 'writer' : 'fallback');
      await (signal ? index.sync(budget, signal) : index.sync(budget));
      if (writer && this.port === port) revision = await index.publishedRevision().catch(() => null) ?? undefined;
      return revision;
    } finally {
      if (writer) port?.postMessage({ t: 'publish', id, revision: revision ?? null } satisfies ProjectRequest);
    }
  }

  /** The comparison is asynchronous. Its answer is never returned as a hit or edit authorization. */
  compare(revision: string, hits: CodeHit[], query: string, limit: number, prefix?: string, signal?: AbortSignal): void {
    const { port } = this;
    if (!port || !revision || signal?.aborted || typeof query !== 'string' || query.length > MAX_PROJECT_QUERY ||
        (prefix !== undefined && (typeof prefix !== 'string' || prefix.length > MAX_PROJECT_QUERY)) ||
        !Number.isInteger(limit) || limit < 1 || limit > MAX_PROJECT_LIMIT) return;
    const digest = createHash('sha256').update(comparisonKey(hits)).digest('hex');
    const live = signal ? AbortSignal.any([signal, this.lifetime]) : this.lifetime;
    void scheduledJob('search', () => this.ask(port,
      { t: 'compare', id: ++this.nextId, query, limit, prefix, digest, revision }, live), live)
      .then(reply => {
        if (!signal?.aborted && !this.lifetime.aborted) this.observe(reply.t === 'comparison' ? reply.outcome : 'unavailable');
      }).catch(() => { if (!live.aborted) this.observe('unavailable'); });
  }
}
