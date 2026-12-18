import { activeHumanMessages, bindLaunch, launchOf } from './history';
import { depthPolicy, type ContextDepth } from './depth';
import { redactLedgerText, TERMINAL_STATES } from '../core/execution.ledger';
import type { Message } from '../core/llm.provider';
import { getTaskRegistry } from '../core/task.registry';
import { fenceUntrusted, markToolTaint } from '../mind/taint';

// Link the actual launch, not a task ID found later in tool output or old chat
// history. A settled process is evidence of execution, never a new check receipt.
export interface WorkerObservation {
  status: 'running' | 'failed' | 'done';
  scope: string;
  readonly started?: boolean;
  failure?: 'timeout' | 'provider' | 'interrupted';
  result?: string;
}

export class BackgroundResults {
  // An actual spawn binds the observation to this turn. Never take a task
  // identifier from model arguments, shell output or a restored transcript.
  private readonly pending = new Map<string, WorkerObservation>();
  private readonly workers = new Map<object, { worker: WorkerObservation; request?: Message }>();
  private readonly inFlight = new Set<WorkerObservation>();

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

  project(messages: Message[], depth?: ContextDepth, fits?: (candidate: Message[]) => boolean): Message[] {
    this.inFlight.clear();
    const updates: { index?: number; render: (width: number) => Message }[] = [];
    const positions = new Map<object, number>();
    const limit = depthPolicy(depth).worker;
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
      const result = worker.status === 'done' ? redactLedgerText(worker.result ?? '') : undefined;
      const report = result?.slice(0, limit);
      updates.push({ index, render: width => {
        // Preserve conclusions as well as introductions on a tight round.
        const snippet = width && report && report.length > width
          ? report.slice(0, width / 2) + '…' + report.slice(-width / 2) : report;
        const text = JSON.stringify({ status: worker.status, failure: worker.failure, scope: width ? scope : scope.slice(0, 48),
          report: width ? snippet : undefined, truncated: (result?.length ?? 0) > width || undefined });
        return { ...source, content: fenceUntrusted('SpawnSubagentTool', '{}', text, 'worker') };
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
      if (commands < updates.length) markToolTaint('SpawnSubagentTool', '{}', 'worker result', 'worker');
      return view;
    }
    return messages;
  }
}
