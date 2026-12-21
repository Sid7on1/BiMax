import { workspaceRunner } from '../tools/workspace.runner';
import { privateArguments, PRIVATE_REFUSAL } from '../security/outbound.arguments';
import { claimWrite } from './file.claims';
import { isApprovalReadOnlyShellCommand } from '../tools/shell.readonly';
import { redactLedgerText } from './execution.ledger';
import { spawnCommand } from './command.owner';
import { isShellCheck, offlineBrowserIssue, traceExecutedChecks, type ShellCheck } from '../tools/shell.checks';
import { StringDecoder } from 'string_decoder';
import { testReportProblem } from '../utils/test.report';
import { commandScratch, checkCache, offlineCheckArgv, sandboxArgv, sandboxBin, floorArgv, floorRoot, floorChildEnv, floorBlockedReason, sovereignShellBlockedReason } from '../sandbox/exec.sandbox';
import { guiAutomationRefusal } from '../tools/gui.automation.guard';
import type { SpanContext } from '../telemetry/trace';
import { beginBackgroundEvidence } from '../mind/background.evidence';
import { engineEvents } from '../engine/events';
import { getTaskRegistry, WorkspaceTask } from './task.registry';

// ─── Background shell tasks ─────────────────────────────────────────────────────────────────────
// Long-running shell work promoted out of the synchronous BashTool path into a task workspace:
// spawned with its own process group, output captured into the registry's bounded ring buffer,
// lifecycle tracked through the task state machine (and therefore the execution ledger). Pause and
// resume are REAL (SIGSTOP/SIGCONT on the process group) — exactly the honesty rule from
// docs/TASK_WORKSPACES.md. Zellij's resurrection model applies on restart: a dead task is never
// "still running"; it is failed-resumable with the command + cwd recorded so re-running is one action.

export interface ShellTaskResult {
  task: WorkspaceTask;
  summary: string;
  /** Positive evidence that spawn never returned a child. */
  notStarted?: boolean;
}

// Wait for a known sibling check, never an unknown writer. This is a
// scheduling hint only. Admission still requires the normal write claim.
const activeChecks = new Map<string, ReturnType<typeof spawnCommand>>();
export async function waitForSiblingCheck(command: string, cwd: string, signal?: AbortSignal): Promise<void> {
  const child = activeChecks.get(process.env.BIMAX_THREAD_ROOT || cwd);
  if (!child || !isShellCheck(command) || signal?.aborted) return;
  await new Promise<void>(resolve => {
    const done = () => {
      child.removeListener('close', done);
      signal?.removeEventListener('abort', done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 15_000);
    signal?.addEventListener('abort', done, { once: true });
    child.once('close', done);
  });
}

// Cancellation gives cooperative cleanup one second, then bounds an ignored SIGTERM.
const CANCEL_GRACE_MS = 1000;

export function startShellTask(command: string, opts: {
  cwd?: string; title?: string; timeoutMs?: number; learningOrigin?: SpanContext;
  offline?: boolean; signal?: AbortSignal;
  onClose?: () => void;
  workspace?: import('../sandbox/check.workspace').CheckWorkspace;
  onChecks?: (checks: ShellCheck[], problem: boolean) => Promise<void>;
} = {}): ShellTaskResult {
  opts.signal?.throwIfAborted();
  const registry = getTaskRegistry();
  if (privateArguments('BashTool',{command})) throw new Error(PRIVATE_REFUSAL);
  const cwd = opts.cwd || process.cwd();
  const title = (opts.title || command).slice(0, 60);
  let evidence: ReturnType<typeof beginBackgroundEvidence>;
  try { evidence = beginBackgroundEvidence(command, cwd, opts.learningOrigin); } catch { /* optional observer */ }

  // A spawn that fails — sync throw (fork EAGAIN, injected fault) or async 'error' — must land
  // the task in failed-resumable with the command recorded, never wedge it or escape the caller.
  let scratch: ReturnType<typeof commandScratch>;
  let cache: ReturnType<typeof checkCache>;
  let release: (() => void) | undefined;
  let child: ReturnType<typeof spawnCommand>;
  let spawned = false;
  let trace: ReturnType<typeof traceExecutedChecks>;
  try {
    require('./fault.injection').faultPoint('shell.spawn');
    // detached → own process group, so signals reach the whole pipeline (`a | b`), not just the shell.
    const gui = guiAutomationRefusal(command);
    const blocked = floorBlockedReason() || sovereignShellBlockedReason() || (gui.refused ? gui.reason : null);
    if (blocked) throw new Error(blocked);
    scratch = commandScratch(opts.offline);
    const floor = floorArgv(command, scratch?.dir);
    if (!floor && (opts.onChecks || opts.offline)) trace = traceExecutedChecks(command, true, opts.offline);
    const launch = trace?.script ?? command;
    const argv = opts.offline ? offlineCheckArgv(launch, undefined, opts.workspace?.dir, opts.workspace?.ipc) : floor ?? sandboxArgv(launch, cwd, undefined, scratch?.dir);
    const bin = opts.offline ? '/usr/bin/sandbox-exec' : argv ? sandboxBin() : '/bin/bash';
    if (!bin) throw new Error('Sandbox executable unavailable.');
    cache = checkCache(command, opts.offline, opts.workspace?.dir ?? scratch?.dir);
    // Disposable/offline jobs cannot write the checkout. Use the stricter
    // inspection classifier here rather than the parallel execution hint.
    if (!opts.offline && !isApprovalReadOnlyShellCommand(command) && !/^sleep +[0-9]+$/.test(command.trim())) {
      if (process.env.BIMAX_WRITE_OWNER) throw new Error('Background writes must run in the parent session.');
      release = claimWrite(process.env.BIMAX_THREAD_ROOT || cwd,['**']);
    }
    child = spawnCommand(bin, argv ?? ['-c', launch], {
      cwd: opts.workspace?.work ?? cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe', ...(trace ? ['pipe' as const] : [])],
      env: { ...((floorRoot() || process.env.BIMAX_THREAD_ROOT) ? floorChildEnv() : process.env),
        ...opts.workspace?.env, ...scratch?.env, ...cache?.env,
        ...(opts.offline && { npm_config_offline: 'true' }),
        NO_COLOR: '1', FORCE_COLOR: '0', CLICOLOR: '0', CLICOLOR_FORCE: '0' },
    });
    if (opts.onClose) child.once('close', opts.onClose);
    spawned = true;
    const root = process.env.BIMAX_THREAD_ROOT || cwd;
    if (release && (trace || isShellCheck(command))) activeChecks.set(root, child);
    child.once('close', () => {
      if (activeChecks.get(root) === child) activeChecks.delete(root);
      try { release?.(); } catch { /* Storage unavailable. Keep the outstanding claim. */ }
      scratch?.dispose(); cache?.dispose(); void opts.workspace?.dispose(); });
    trace?.attach(child);
  } catch (e: any) {
    try { release?.(); } catch { /* leave pinned on disk */ }
    scratch?.dispose(); cache?.dispose();
    void opts.workspace?.dispose();
    const task = registry.create({ kind: 'shell', title, command, cwd });
    registry.transition(task.id, 'starting', 'spawning');
    registry.transition(task.id, 'failed-resumable', `spawn error: ${e?.message || e}`);
    try { evidence?.finish(task.id, null, false); } catch { /* observer */ }
    notifyDone(task.id);
    return { task, notStarted: !spawned, summary: `Background task ${task.id} failed to start: ${e?.message || e}. Retry with /tasks retry ${task.id}.` };
  }

  let closed = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const signalGroup = (signal: NodeJS.Signals) => {
    if (closed || !child.pid) return;
    try { process.kill(-child.pid, signal); }
    catch { try { child.kill(signal); } catch { /* gone */ } }
  };
  const task = registry.create({
    kind: 'shell', title, command, cwd,
    handle: {
      cancel: () => {
        signalGroup('SIGTERM');
        // A stopped process cannot handle a pending SIGTERM until it is resumed.
        signalGroup('SIGCONT');
        if (!closed && !killTimer) {
          killTimer = setTimeout(() => signalGroup('SIGKILL'), CANCEL_GRACE_MS);
          killTimer.unref?.();
        }
      },
      pause: () => { process.kill(-child.pid!, 'SIGSTOP'); },
      resume: () => { process.kill(-child.pid!, 'SIGCONT'); },
    },
  });

  registry.transition(task.id, 'starting', `spawned pid ${child.pid}`);
  registry.transition(task.id, 'running');
  const cancel = () => { if (!closed) registry.cancel(task.id); };
  opts.signal?.addEventListener('abort', cancel, { once: true });
  if (opts.signal?.aborted) cancel();

  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
  const append = (text: string, channel: 'stdout' | 'stderr') => {
    if (!text) return;
    try { evidence?.append(text, channel); } catch { /* optional observer */ }
    registry.appendStreamOutput(task.id, text, channel);
    registry.touch(task.id, { lastEvent: lastLine(text) });
  };
  child.stdout?.on('data', (d: Buffer) => append(decoders.stdout.write(d), 'stdout'));
  child.stderr?.on('data', (d: Buffer) => append(decoders.stderr.write(d), 'stderr'));

  // Optional wall-clock bound — a background task is not licence for a zombie.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutMs = Math.min(opts.timeoutMs || Infinity, trace?.deadlineMs ?? Infinity);
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      const t = registry.get(task.id);
      if (t && (t.state === 'running' || t.state === 'streaming' || t.state === 'paused')) {
        registry.appendOutput(task.id, `\n[bimax] timeout after ${Math.round(timeoutMs / 1000)}s — sending SIGTERM`);
        registry.cancel(task.id);
      }
    }, timeoutMs);
    timer.unref?.();
  }

  let spawnFailed = false;
  child.on('error', (e) => {
    if (closed) return;
    closed = true;
    spawnFailed = true;
    opts.signal?.removeEventListener('abort', cancel);
    try { evidence?.finish(task.id, null, false); } catch { /* observer must not break lifecycle */ }
    if (timer) clearTimeout(timer);
    if (killTimer) clearTimeout(killTimer);
    const t = registry.get(task.id);
    if (t && t.state !== 'failed') registry.transition(task.id, 'failed-resumable', `spawn error: ${e.message}`);
    notifyDone(task.id);
  });

  // 'close' follows drained stdout/stderr; 'exit' alone is not complete evidence.
  child.on('close', async (code, signal) => {
    if (spawnFailed || closed) return;
    opts.signal?.removeEventListener('abort', cancel);
    closed = true;
    if (timer) clearTimeout(timer);
    if (killTimer) clearTimeout(killTimer);
    append(decoders.stdout.end(), 'stdout');
    append(decoders.stderr.end(), 'stderr');
    const t = registry.get(task.id);
    if (!t) return;
    t.exitCode = code ?? undefined;
    const completed = code !== null && signal === null && t.state !== 'cancelling';
    const reportedProblem = () => !!testReportProblem(JSON.stringify({ stdout: registry.output(task.id, 1000) }));
    let problem = completed && code === 0 && isShellCheck(command) && reportedProblem();
    if (trace && completed) {
      trace.collect();
      if (trace.receipts.length) {
        problem = !trace.receipts.some(check => check.exitCode !== 0) && (problem || reportedProblem());
        try { await opts.onChecks?.(trace.receipts, problem); } catch { /* an unavailable revision cannot verify */ }
      }
    }
    const failed = trace?.receipts.find(check => check.exitCode !== 0);
    if (failed && !opts.offline && cwd === process.env.BIMAX_THREAD_ROOT) {
      const location = workspaceRunner(cwd, trace?.receipts, registry.output(task.id, 1000));
      if (location) registry.appendOutput(task.id, '\n[Bimax] ' + location + '\n');
    }
    if (opts.workspace && (failed || problem || code !== 0) && t.state !== 'cancelling') {
      const note = offlineBrowserIssue(registry.output(task.id, 1000));
      if (note) registry.appendOutput(task.id, '\n[Bimax] ' + note + '\n');
    }
    try { evidence?.finish(task.id, failed?.exitCode ?? code, t.state !== 'cancelling' && signal === null && !problem); } catch { /* observer */ }
    if (t.state === 'cancelling') {
      registry.transition(task.id, 'cancelled', signal ? `terminated (${signal})` : `cancelled (exit ${code})`);
    } else if (failed) {
      registry.transition(task.id, 'failed-resumable', `${failed.command} exited ${failed.exitCode} (shell exit ${code})`);
    } else if (problem) {
      registry.transition(task.id, 'failed-resumable', 'The check reported failing or empty tests.');
    } else if (code === 0) {
      registry.transition(task.id, 'completed', 'exit 0');
    } else {
      // Non-zero exit on a re-runnable command: failed but resumable — /tasks retry re-creates it.
      registry.transition(task.id, 'failed-resumable', signal ? `killed by ${signal}` : `exit ${code}`);
    }
    notifyDone(task.id, failed?.exitCode);
  });

  return { task, summary: `Started background task ${task.id} — inspect with /tasks, cancel with /tasks cancel ${task.id}.` };
}

/** Re-run a previously recorded (failed/interrupted) shell task from its ledger record. */
export function rerunShellTask(command: string, cwd: string, title?: string): ShellTaskResult {
  return startShellTask(command, { cwd, title });
}

function lastLine(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed.slice(trimmed.lastIndexOf('\n') + 1, trimmed.lastIndexOf('\n') + 121);
}

function notifyDone(taskId: string, checkExit?: number): void {
  const t = getTaskRegistry().get(taskId);
  if (!t) return;
  const dur = t.endedAt && t.startedAt ? `${Math.round((t.endedAt - t.startedAt) / 1000)}s` : '';
  const text = t.state === 'completed'
    ? `✔ Background task finished (${dur}): ${t.title}`
    : t.state === 'cancelled'
      ? `⏹ Background task cancelled: ${t.title}`
      : `Background command failed: ${t.title}`;
  const diagnostic = t.state === 'failed' || t.state === 'failed-resumable'
    ? redactLedgerText(getTaskRegistry().displayOutput(taskId, 12)).slice(-1800) : undefined;
  try {
    engineEvents.emit('message', {
      id: `task-${taskId}-${Date.now()}`, role: 'system',
      level: t.state === 'completed' ? 'info' : 'warn',
      payload: { shellTask: { id: t.id, state: t.state, exitCode: checkExit ?? t.exitCode, diagnostic } },
      content: text, timestamp: new Date(),
    });
  } catch { /* front-end optional */ }
}
