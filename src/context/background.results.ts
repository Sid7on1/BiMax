import { activeHumanMessages, bindLaunch, launchOf } from './history';
import { evidenceLimits as policy } from './evidence.limits';
import { redactLedgerText, TERMINAL_STATES } from '../core/execution.ledger';
import type { Message } from '../core/llm.provider';
import { getTaskRegistry } from '../core/task.registry';
import { fenceUntrusted, markToolTaint } from '../mind/taint';
import { teamText } from '../core/subagent.context';
import { sourceExcerpt } from '../memory/recall';
import { readPaths } from './working.set';
import { hasSteer, onSteer } from '../core/steering';
import { SOURCE_HANDOFF } from '../engine/worker.report';
import type { ToolCallEntry } from '../engine/events';

// Preserve a small sample of first-hand source evidence independently of
// the worker model. Never collect shell output, drafts or failed reads.
export class WorkerReads {
  private readonly samples = new Map<string, string>();
  private observed!: () => void;
  private revision = 0;
  get sampleRevision(): number { return this.revision; }
  readonly firstRead = new Promise<void>(resolve => { this.observed = resolve; });
  get hasEvidence(): boolean { return this.samples.size > 0; }
  constructor(private taskId: string | undefined, private scope: string, readonly isolated = false) {}

  record = (call: ToolCallEntry): void => {
    if (call.parentId !== this.taskId || call.status !== 'success' || call.toolName !== 'ReadFileTool' ||
        !call.output || typeof call.output !== 'string') return;
    const paths = readPaths(call.input);
    if (!paths.length) return;
    const parts = paths.length === 1 ? [call.output] : call.output.split(/\n(?=--- [^\n]+ ---\n)/);
    if (parts.length !== paths.length || (paths.length > 1 &&
        parts.some((part, i) => !part.startsWith('--- ' + paths[i] + ' ---\n')))) return;
    for (const [i, path] of paths.entries()) {
      if (call.listedDirectories?.includes(path)) continue;
      const safe = redactLedgerText(teamText(parts[i], 16000));
      const label = redactLedgerText(teamText(path, 180));
      if (!safe.trim() || !label) continue;
      // Preserve non-overlapping ranges and early entry points. Repeated
      // reads of the same range update their slot without evicting peers.
      const start = safe.match(/^(?:--- [^\n]+ ---\n)?(\d+): /)?.[1];
      const key = start ? label + ':' + start : label;
      const excerpt = sourceExcerpt(safe, this.scope, 1600);
      if (this.samples.get(key) !== excerpt) this.revision++;
      this.samples.set(key, excerpt);
      if (this.samples.size > 12) this.samples.delete([...this.samples.keys()][2]);
    }
    if (this.hasEvidence) this.observed();
  };

  handoff(): string {
    const samples = this.excerpts();
    if (!samples) return '';
    // Pass only already observed, redacted, untrusted text. This is a
    // partial handoff, never a worker verdict or verification receipt.
    return SOURCE_HANDOFF +
      fenceUntrusted('ReadFileTool', '{}', samples);
  }

  excerpts(limit = 4000): string {
    if (!this.samples.size) return '';
    const width = Math.floor(limit / this.samples.size);
    return [...this.samples].map(([path, text]) => path + '\n' +
      sourceExcerpt(text, this.scope, Math.max(0, width - path.length - 4))).join('\n…\n');
  }
}

// Link the actual launch, not a task ID found later in tool output or old chat
// history. A settled process is evidence of execution, never a new check receipt.
export interface WorkerObservation {
  status: 'running' | 'failed' | 'done';
  settled?: Promise<void>;
  requestReport?: () => void;
  reads?: WorkerReads;
  scope: string;
  readonly started?: boolean;
  readonly deadline?: number;
  failure?: 'timeout' | 'provider' | 'interrupted' | 'missing';
  partial?: boolean;
  result?: string;
}

export class BackgroundResults {
  // An actual spawn binds the observation to this turn. Never take a task
  // identifier from model arguments, shell output or a restored transcript.
  private readonly pending = new Map<string, WorkerObservation>();
  private readonly workers = new Map<object, { worker: WorkerObservation; request?: Message }>();
  private readonly inFlight = new Set<WorkerObservation>();
  // Aggregate diagnostic only. Count actual projections, not spawns.
  projectedWorkers = { reports: 0, partial: 0 };

  startWorker(callId: string, worker: WorkerObservation): void {
    this.pending.set(callId, worker);
  }

  bindWorker(message: Message, request?: Message): void {
    const id = message.tool_call_id;
    if (!id) return;
    const worker = this.pending.get(id);
    this.pending.delete(id);
    if (worker) this.workers.set(bindLaunch(message), { worker, request });
  }

  hasAssignments(request?: Message): boolean {
    return !!request && [...this.workers.values()].some(entry => entry.request === request);
  }

  hasWorkers(request?: Message): boolean {
    // "started" is a live queue lookup. A settled worker has left the
    // queue, but its actual report still contributes to synthesis.
    return !!request && [...this.workers.values()].some(({request: bound, worker}) =>
      bound === request && worker.failure !== 'interrupted' &&
        (worker.status === 'running' && worker.started !== false ||
         worker.status === 'done' && !!worker.result || worker.reads?.hasEvidence));
  }

  // Only wait for jobs actually launched by this turn. A timeout ends the
  // wait, never the job or its permission request. Re-project after waiting.
  async collect(request: Message | undefined, ms: number, signal?: AbortSignal): Promise<void> {
    if (!request || ms <= 0 || signal?.aborted || hasSteer()) return;
    const jobs: Promise<void>[] = [];
    const waiting: WorkerObservation[] = [];
    const collectingAt = new Map<WorkerObservation, number>();
    let collecting = true;
    for (const entry of this.workers.values()) {
      if (entry.request !== request || entry.worker.status !== 'running' || !entry.worker.settled) continue;
      const {worker} = entry;
      const reads = worker.reads;
      if (reads) collectingAt.set(worker, reads.sampleRevision);
      // A worker may still be waiting for admission or recovering from
      // a blocked command. Asking it to conclude now yields an empty report.
      if (!reads || reads.hasEvidence) worker.requestReport?.();
      else {
        waiting.push(worker);
        void reads.firstRead.then(() => {
          if (collecting && waiting.includes(worker) && worker.status === 'running' && !signal?.aborted)
            worker.requestReport?.();
        });
      }
      // Bytes read are not a report. Wait concurrently for settlement, with
      // one shared deadline. Samples remain available if the deadline wins.
      jobs.push(entry.worker.settled);
    }
    if (!jobs.length) return;
    await new Promise<void>(resolve => {
      const done = () => {
        collecting = false;
        clearTimeout(timer);
        unsubscribe();
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const unsubscribe = onSteer(done);
      let timer = setTimeout(() => {
        if (ms <= 15_000) { done(); return; }
        // Parent request latency is a poor estimate of sibling lifetime.
        // Once active readers have contributed real sources, let them
        // deliver their reports within their *existing* worker watchdog.
        // Don't keep waiting for queued jobs, future launches or jobs without sources.
        const now = Date.now();
        const readers = [...collectingAt.keys()].filter(w => w.status === 'running' &&
          w.started && w.settled && w.reads?.hasEvidence && (w.deadline ?? 0) > now);
        if (readers.length) {
          const remaining = Math.max(...readers.map(w => (w.deadline ?? now) - now));
          timer = setTimeout(done, remaining);
          void Promise.allSettled(readers.map(w => w.settled)).then(done);
          return;
        }
        // No live watchdog. Allow only one short interval for new evidence.
        const advanced = [...collectingAt].some(([w, at]) => w.status === 'running' &&
          w.reads && w.reads.sampleRevision > at);
        const outstanding = waiting.filter(w => w.status === 'running' && !w.reads?.hasEvidence);
        if (!advanced && !outstanding.length) { done(); return; }
        for (const worker of outstanding) worker.requestReport?.();
        waiting.length = 0;
        timer = setTimeout(done, advanced ? Math.min(ms / 2, 90_000) : Math.min(ms / 4, 15_000));
      }, ms);
      signal?.addEventListener('abort', done, { once: true });
      void Promise.allSettled(jobs).then(done);
    });
  }

  lateFailure(): string {
    const failed = [...this.inFlight].filter(worker => worker.status === 'failed').length;
    return failed ? (failed === 1 ? 'One background worker stopped' : failed + ' background workers stopped') +
      ' without returning a report while this answer was being generated.' : '';
  }

  private readonly launches = new WeakMap<object, () => ((width: number) => string) | undefined>();

  observe(message: Message, raw: string, args: string): void {
    if (!message.commandResult?.running || message.role !== 'tool') return;
    let id: string;
    try { id = JSON.parse(raw).taskId; } catch { return; }
    if (typeof id !== 'string') return;
    const registry = getTaskRegistry();
    const task = registry.get(id);
    if (task?.kind !== 'shell') return;
    this.launches.set(bindLaunch(message), () => {
      if (registry !== getTaskRegistry() || registry.get(id) !== task || !TERMINAL_STATES.has(task.state)) return undefined;
      const output = redactLedgerText(registry.displayOutput(id, 16)).slice(-1600);
      const failure = task.failure && redactLedgerText(task.failure);
      return width => fenceUntrusted('BashTool', args, JSON.stringify({
        taskId: id, state: task.state, shellExitCode: task.exitCode,
        failure: width && failure ? failure.slice(0, width) : undefined,
        outputTail: width ? output.slice(-width) : undefined,
        truncated: output.length > width || (failure?.length ?? 0) > width || undefined,
      }));
    });
  }

  project(messages: Message[], fits?: (candidate: Message[]) => boolean, reporting = false): Message[] {
    this.inFlight.clear();
    this.projectedWorkers = { reports: 0, partial: 0 };
    let reports = 0, partial = 0;
    const updates: { index?: number; render: (width: number) => Message }[] = [];
    const positions = new Map<object, number>();
    const limit = policy.worker;
    for (const [index, m] of messages.entries()) {
      const key = launchOf(m);
      if (!key) continue;
      positions.set(key, index);
      const render = this.launches.get(key)?.();
      if (render) updates.push({ index, render: width => ({
        ...m, content: render(width), commandResult: { ...m.commandResult, running: false },
      }) });
    }
    const commands = updates.length;
    const active = this.workers.size ? activeHumanMessages(messages)[0] : undefined;
    for (const [key, { worker, request }] of this.workers) {
      if (worker.status === 'running') {
        this.inFlight.add(worker);
        // Replace the launch receipt once actual work starts. Leave the
        // prefix stable between calls and keep live narration UI-only.
        if (!worker.started) continue;
      }
      const index = positions.get(key);
      // If compaction removed the entire tool exchange, only the original
      // live request can receive a detached report. Never invent a tool call.
      if (index === undefined && (!request || request !== active)) continue;
      const source: Message = index === undefined ? { role: 'user', origin: 'engine' } : messages[index];
      const scope = redactLedgerText(worker.scope).slice(0, 320);
      const result = worker.status === 'done' && !worker.partial ? redactLedgerText(worker.result ?? '') : undefined;
      const available = reporting && request && request === active && worker.failure !== 'interrupted'
        ? worker.reads?.excerpts(Math.min(12_000, limit * 2)) : undefined;
      const fallback = worker.status !== 'done' || worker.partial ? available : undefined;
      // A worker opinion is not a source. Supply the parent's reporting
      // view with bounded first-hand excerpts, independently of that opinion.
      const samples = result && !worker.failure ? available : undefined;
      const supporting = samples && !result?.includes(samples) ? samples : undefined;
      const report = result || fallback;
      if (result) reports++;
      else if (fallback) partial++;
      updates.push({ index, render: width => {
        // Preserve conclusions as well as introductions on a tight round.
        const snippet = width && report && report.length > width
          ? report.slice(0, width / 2) + '…' + report.slice(1 - width / 2) : report;
        const text = JSON.stringify({ status: worker.partial ? 'partial' : worker.status, failure: worker.failure, scope: width ? scope : scope.slice(0, 48),
          report: width && result ? snippet : undefined,
          sourceExcerpts: supporting && width >= limit ? supporting : undefined,
          sourceContext: available && width ? (worker.reads?.isolated
            ? 'isolated checkout, may differ from parent' : 'shared checkout') : undefined,
          partialReadExcerpts: width && fallback ? (width === limit ? fallback : snippet) : undefined,
          truncated: !!fallback || (result?.length ?? 0) > width || undefined });
        return { ...source, content: fenceUntrusted('SpawnSubagentTool', '{}', text, 'worker'),
          workerReport: result && width ? 'reported' : 'unconfirmed' };
      } });
    }
    if (!updates.length) return messages;

    // Measure the actual encoded observations together. Reduce the longest
    // ones first, keeping short reports intact down to the status-only view.
    for (const width of [limit, 1024, 256, 64, 0]) {
      const view = messages.slice();
      const detached: Message[] = [];
      for (const update of updates) {
        if (update.index === undefined) detached.push(update.render(width));
        else view[update.index] = update.render(width);
      }
      if (detached.length && active) view.splice(view.indexOf(active), 0, ...detached);
      if (fits && !fits(view)) continue;
      if (width) this.projectedWorkers = { reports, partial };
      if (commands < updates.length) markToolTaint('SpawnSubagentTool', '{}', 'worker result', 'worker');
      return view;
    }
    return messages;
  }
}
