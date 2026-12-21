import { isMainThread, workerData, type MessagePort } from 'node:worker_threads';
import type { EngineWorkerData, JobKind } from './api';

type Release = () => void;
/** Per-sync state. Readers receive only a digest and still validate the local database. */
export interface IndexHandoff {
  revision?: string;
  publish?: boolean;
  scanStart?: bigint;
}

/** Only the port transferred by the desktop at launch enables scheduling. */
export class JobClient {
  private id = 0;
  private pending = new Map<number, (error?: Error, grant?: IndexHandoff) => void>();
  private readonly disconnected = new AbortController();
  signal(turn?: AbortSignal): AbortSignal {
    return turn ? AbortSignal.any([turn, this.disconnected.signal]) : this.disconnected.signal;
  }
  constructor(private port: MessagePort, readonly binding?: EngineWorkerData['bimaxJobOwner']) {
    port.on('message', msg => {
      this.pending.get(msg?.id)?.(msg.granted === true ? undefined : new Error(msg.error || 'Job refused.'), msg);
    });
    port.once('close', () => {
      const error = new Error('Lost the desktop job scheduler.');
      this.disconnected.abort(error);
      for (const settle of this.pending.values()) settle(error);
    });
    port.unref();
  }

  async acquire(kind: JobKind, signal?: AbortSignal, handoff?: IndexHandoff): Promise<Release> {
    signal?.throwIfAborted();
    this.disconnected.signal.throwIfAborted();
    if (this.pending.size >= 16) throw new Error('This Thread has too many queued jobs.');
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        this.port.postMessage({ op: 'withdraw', id });
        settle(signal?.aborted ? signal.reason ?? new Error('Cancelled') : new Error('Job scheduler did not respond.'));
      };
      const timer = setTimeout(cancel, 35_000);
      const settle = (error?: Error, grant?: IndexHandoff) => {
        clearTimeout(timer);
        this.pending.delete(id);
        signal?.removeEventListener('abort', cancel);
        if (error) { reject(error); return; }
        if (handoff) {
          handoff.revision = grant?.revision;
          handoff.publish = grant?.publish;
        }
        // From here only actual completion (including child close) returns capacity.
        let released = false;
        resolve(() => {
          if (!released) this.port.postMessage({ op: 'release', id,
            ...(handoff?.publish && handoff.revision ? { revision: handoff.revision, scanStart: handoff.scanStart } : {}) });
          released = true;
        });
      };
      this.pending.set(id, settle);
      signal?.addEventListener('abort', cancel, { once: true });
      this.port.postMessage({ op: 'ask', id, kind, ...(handoff ? { shareIndex: true } : {}) });
    });
  }
}

export const desktopJobs: JobClient | undefined = !isMainThread && workerData?.bimaxJobsPort
  ? new JobClient(workerData.bimaxJobsPort, workerData.bimaxJobOwner) : undefined;

export async function scheduledJob<T>(kind: JobKind, work: () => Promise<T>, signal?: AbortSignal, handoff?: IndexHandoff): Promise<T> {
  if (!desktopJobs) return work();
  signal = desktopJobs.signal(signal);
  const release = await desktopJobs.acquire(kind, signal, handoff);
  try { signal?.throwIfAborted(); return await work(); }
  finally { release?.(); }
}
