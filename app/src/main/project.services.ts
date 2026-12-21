import { desktopJobs } from './job.scheduler';
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads';
import path from 'node:path';
import type { EngineWorkerData } from '../../../src/engine/api';

interface Attachment {
  root: string;
  control: MessagePort;
  active: boolean;
}

/** One lazy comparison worker per desktop, one attachment per live Bimax Thread.
 * Main routes new ports and observes exit. No queries or file I/O run here. */
export class ProjectServices {
  private readonly connections = new Set<Attachment>();
  private worker?: Worker;
  private retry?: ReturnType<typeof setTimeout>;
  private failures = 0;

  constructor(private readonly launch = (entry: string) => new Worker(entry, {
    name: 'Bimax Project Search',
    env: {}, execArgv: [], stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 8 },
  })) {}

  private entry?: string;

  attach(root: string, env: NodeJS.ProcessEnv, engine: string) {
    if (env.BIMAX_PROJECT_SERVICE !== 'compare' || env.BIMAX_SESSION_CONTEXT !== '1' ||
        env.BIMAX_THREAD_ORIGIN !== 'project' || env.BIMAX_THREAD_ROOT !== root || !path.isAbsolute(root) ||
        env.BIMAX_STATE_DIR || env.BIMAX_ISOLATED_PROJECT === '1' ||
        env.BIMAX_INDEX_WRITER === '0' || env.BIMAX_CODE_INDEX === '0' ||
        env.BIMAX_CODE_INDEX_REMOTE === '1' || env.BIMAX_UNATTENDED === '1' || this.failures > 1) return;
    // tsc preserves the engine/ source folder beneath dist/. The desktop
    // package flattens both entries so they resolve the same lazy compiler.
    const dir = path.dirname(engine);
    const entry = path.join(dir, path.basename(dir) === 'dist' ? 'engine' : '.', 'project.service.worker.js');
    if (this.entry && this.entry !== entry) return;
    this.entry = entry;
    const { port1: control, port2: port } = new MessageChannel();
    const link: Attachment = { root, control, active: false };
    this.connections.add(link);
    const close = () => {
      if (!this.connections.delete(link)) return;
      control.close();
      if ([...this.connections].some(other => other.active)) return;
      clearTimeout(this.retry);
      this.retry = undefined;
      const worker = this.worker;
      this.worker = undefined;
      if (!this.connections.size) this.entry = undefined;
      if (!desktopJobs || this.failures < 2) this.failures = 0;
      if (worker) void worker.terminate().catch(() => undefined);
    };
    control.once('close', close);
    control.once('message', message => {
      if (message !== 'start' || !this.connections.has(link)) return close();
      link.active = true;
      if (this.worker) this.connect(this.worker, link);
      else this.start();
    });
    return { port, close, data: { bimaxProjectControl: port } satisfies Partial<EngineWorkerData> };
  }

  private connect(worker: Worker, link: Attachment): void {
    const { port1, port2 } = new MessageChannel();
    try {
      worker.postMessage({ root: link.root, port: port1 }, [port1]);
      link.control.postMessage(port2, [port2]);
    } catch { port1.close(); port2.close(); }
  }

  private start(): void {
    if (!this.entry || this.worker || this.retry || this.failures > 1) return;
    const release = desktopJobs?.reserveService();
    if (desktopJobs && !release) {
      // Comparison is optional. Keep authoritative reads local under pressure.
      for (const link of this.connections) if (link.active) link.control.postMessage(null);
      return;
    }
    let worker: Worker;
    try { worker = this.launch(this.entry); }
    catch { release?.(); this.failed(); return; }
    if (release) {
      worker.once('online', release);
      worker.once('exit', release);
    }
    this.worker = worker;
    worker.stdout.resume();
    worker.stderr.resume();
    worker.once('error', () => { /* exit handles both throws and hard termination */ });
    worker.once('exit', () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.failed();
    });
    for (const link of this.connections) if (link.active) this.connect(worker, link);
  }

  private failed(): void {
    if (++this.failures > 1) {
      for (const link of this.connections) link.control.postMessage(null);
      return;
    }
    this.retry = setTimeout(() => { this.retry = undefined; this.start(); }, 150);
    this.retry.unref();
  }
}
