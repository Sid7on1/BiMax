import { setTimeout as delay } from 'node:timers/promises';
import { MAX_CONCURRENT_SUBAGENTS } from './subagent.capacity';

/** Per-turn FIFO. A waiting assignment owns neither a worktree nor a lease.
 * Only admission is serialized. Workers run concurrently within the live cap. */
export class WorkerQueue {
  private readonly waiting: symbol[] = [];
  private readonly end = new AbortController();

  get hasSpace(): boolean {
    return !this.end.signal.aborted && this.waiting.length < MAX_CONCURRENT_SUBAGENTS;
  }

  close(): void { this.end.abort(); }

  async admit<T>(signal: AbortSignal | undefined, capacity: () => number, launch: () => Promise<T>): Promise<T> {
    if (!this.hasSpace) throw new Error('Worker queue unavailable.');
    const stop = signal ? AbortSignal.any([signal, this.end.signal]) : this.end.signal;
    const ticket = Symbol();
    this.waiting.push(ticket);
    try {
      while (!stop.aborted) {
        const slots = capacity();
        if (slots < 0) break;
        if (slots > 0 && this.waiting[0] === ticket) return launch();
        // The shared ledger can also change in another Bimax Thread.
        await delay(500, undefined, { signal: stop });
      }
      throw new Error('Assignment cancelled before it started.');
    } finally {
      this.waiting.splice(this.waiting.indexOf(ticket), 1);
    }
  }
}
