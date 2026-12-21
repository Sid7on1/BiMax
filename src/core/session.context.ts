import type { EngineEvents } from '../engine/events';
import { ProjectContext } from './project.context';

type Cleanup = () => void | Promise<void>;

/** One lifetime per Bimax Thread worker. A chat clear or a turn interrupt is not a worker close. */
export class SessionContext {
  readonly project: ProjectContext;
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private readonly cleanup: Cleanup[] = [];
  private closing?: Promise<void>;

  constructor(readonly threadId: string, root: string, readonly events: EngineEvents) {
    if (!threadId) throw new Error('Missing Thread identity');
    this.project = new ProjectContext(root);
    this.onClose(() => this.events.close());
    this.onClose(() => this.project.close());
  }

  onClose(release: Cleanup): void {
    if (this.closing) {
      void this.release(release);
    } else {
      this.cleanup.push(release);
    }
  }

  private async release(cleanup: Cleanup): Promise<void> {
    try { await cleanup(); }
    catch { console.warn('[Session] A shutdown handler failed'); }
  }

  cancel(): void { this.lifetime.abort(); }

  close(): Promise<void> {
    if (!this.closing) {
      // Publish before notifying abort listeners. A listener can itself request shutdown.
      this.closing = Promise.resolve().then(async () => {
        const pending = this.cleanup.reverse().map(release => this.release(release));
        this.cleanup.length = 0;
        await Promise.all(pending);
      });
      this.cancel();
    }
    return this.closing;
  }
}
