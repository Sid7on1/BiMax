import { desktopJobs } from '../../engine/job.client';
import { workspaceRunner } from '../workspace.runner';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getSessionRecorder } from '../../engine/session.recorder';
import { prepareCheckWorkspace, type CheckWorkspace } from '../../sandbox/check.workspace';
import { needsCheckWorkspace, offlineBrowserIssue, offlineProjectCheck, traceExecutedChecks } from '../shell.checks';
import { compareCheck, entryRevision } from '../../core/check.comparison';
import { hashFileText } from '../../memory/file-state-cache';
import { startCheckCoverage } from '../../core/check.coverage';
import { testFailureDetails, testReportProblem } from '../../utils/test.report';
import { prepareTestLoopback } from '../../sandbox/test.loopback';
import { commandPreview } from '../../utils/command.output';
import { currentRun, RunReplayRefusal, type RunStep } from '../../core/run.checkpoint';
import { checkpointVerificationCommand, javascriptRepairCheck, packageRepairDirectory, runCheckpointVerification, verificationBootId } from '../../core/run.verification';
import type { ChildProcess } from 'child_process';
import { spawnCommand } from '../../core/command.owner';
import * as os from 'os';
import { IGovernor, OFFLINE_CHECK } from '../../core/interfaces';
import { buildTool } from '../tool.factory';
import { commandScratch, checkCache, offlineCheckArgv, sandboxBackend, sandboxArgv, sandboxBin, floorRoot, floorArgv, floorChildEnv, floorBlockedReason, sovereignShellBlockedReason } from '../../sandbox/exec.sandbox';
import { outcomeError, outcomeOk, classifiedError } from '../outcome';
import { guiAutomationRefusal } from '../gui.automation.guard';
import { hasUncertainPipelineExit, isApprovalReadOnlyShellCommand, isOfflineInspection, isReadOnlyShellCommand, scopedInspection } from '../shell.readonly';
import { planShellChange } from '../thread.changes';
import { binLookNote, moveToBin, movedToBinText } from '../thread.bin';
import { recordTrash } from '../thread.journal';
import { generalRepairDirectory } from '../../core/general.repair.check';
import { redactLedgerText } from '../../core/execution.ledger';
import { TOOL_PROGRESS_LIMIT } from '../../protocol/protocol';
import { engineEvents } from '../../engine/events';
import { reviewGeneration } from '../../review/review.generation';
import { captureWorkspaceRevision } from '../../review/workspace.revision';
import { isEvidenceCommand } from '../../mind/epistemic.ledger';
import type { VerificationAttempt } from '../../core/failed.verification';

/**
 * A terminal escape sequence — colour, cursor moves, the lot. Matched with the ESC byte REQUIRED,
 * so it can never touch ordinary text containing brackets.
 */
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/**
 * Ask the child not to colour its output.
 *
 * Nothing did this, so every `npm test`, `eslint`, `cargo`, `git -c color.ui=always` and friend
 * wrote raw SGR escapes straight into the tool result, and from there into the model's context.
 * Two costs, both real: the escapes are tokens that carry no meaning, and the model learns to
 * echo them back — which is what the literal `[0m`/`[1m` fragments in Bimax's own replies were.
 * The ESC byte is invisible in a DOM text node, so `\u001b[1m` renders as the bare letters `[1m`.
 *
 * `NO_COLOR`, `FORCE_COLOR=0` and `CLICOLOR=0` are the conventions tools actually honour, and they
 * also override a `FORCE_COLOR` the parent process had set — which is the common way colour got
 * in, since a piped stdout is not a TTY and most tools are already quiet without one.
 *
 * `TERM` is deliberately left alone: `TERM=dumb` would add almost nothing here and breaks build
 * scripts that call `tput`. stripAnsi() below is the backstop for a tool that ignores all three.
 */
function colourlessEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...base, NO_COLOR: '1', FORCE_COLOR: '0', CLICOLOR: '0', CLICOLOR_FORCE: '0' };
}

/** Remove terminal escapes from output destined for the model, which has no terminal to render them. */
function stripAnsi(text: string): string {
  return text.includes('\u001b') ? text.replace(ANSI_ESCAPE, '') : text;
}

/** A bounded, redacted preview. Keep fragmentary lines out of the live stream. */
function watchOutput(child: ChildProcess, publish: (text: string) => void): () => void {
  let pending = '';
  let sent = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const text = pending.slice(0, TOOL_PROGRESS_LIMIT - sent);
    pending = '';
    if (!text) return;
    sent += text.length;
    try { publish(text); } catch { /* A preview cannot change the command result. */ }
  };
  const stop = [child.stdout, child.stderr].map(stream => {
    let tail = '';
    let oversized = false;
    const onData = (chunk: string | Buffer) => {
      if (sent + pending.length >= TOOL_PROGRESS_LIMIT) return;
      const text = tail + String(chunk);
      const end = text.lastIndexOf('\n');
      if (end >= 0) {
        const start = oversized ? text.indexOf('\n') + 1 : 0;
        const lines = text.slice(start, end + 1);
        if (lines.length <= TOOL_PROGRESS_LIMIT) pending += redactLedgerText(stripAnsi(lines));
        oversized = false;
      }
      tail = text.slice(end + 1);
      if (tail.length > TOOL_PROGRESS_LIMIT) { tail = ''; oversized = true; }
      if (pending && !timer) timer = setTimeout(flush, 80);
    };
    stream?.on('data', onData);
    return () => stream?.off('data', onData);
  });
  return () => { stop.forEach(remove => remove()); flush(); };
}

// A foreground shell can start a whole pipeline. Killing just the shell leaves
// its children writing after cancellation and holding the output pipes open.
async function runForeground(command: string, sandbox: string[] | null,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; signal?: AbortSignal },
  progress?: (text: string) => void,
  trace?: ReturnType<typeof traceExecutedChecks>,
): Promise<{ stdout: string; stderr: string }> {
  const { cwd, env, signal, timeout, maxBuffer } = options;
  signal?.throwIfAborted();
  const grouped = process.platform !== 'win32';
  const [bin, ...argv] = sandbox ?? (grouped ? ['/bin/sh', '-c', command] : [command]);
  const child = spawnCommand(bin, argv, { cwd, env, detached: grouped, shell: !grouped && !sandbox, stdio: ['ignore', 'pipe', 'pipe', ...(trace ? ['pipe' as const] : [])] });
  const { stdout: outPipe, stderr: errPipe } = child;
  if (!outPipe || !errPipe) throw new Error('Missing foreground output pipes');
  trace?.attach(child);
  const flush = progress && watchOutput(child, progress);
  let failure: Error | undefined;
  let force: ReturnType<typeof setTimeout> | undefined;
  const send = (name: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      if (grouped) process.kill(-child.pid, name);
      else child.kill(name);
    } catch { /* group already exited */ }
  };
  const stop = (error: Error) => {
    if (failure) return;
    failure = error;
    send('SIGTERM');
    force = setTimeout(() => {
      send('SIGKILL');
      // A process that detached itself can still hold a copy of the pipes.
      outPipe.destroy();
      errPipe.destroy();
    }, 1000);
  };
  const abort = () => stop(new Error('Command interrupted'));
  const timer = timeout ? setTimeout(() => stop(Object.assign(new Error('Command timed out'), { killed: true })), timeout) : undefined;
  signal?.addEventListener('abort', abort, { once: true });
  const collect = (stream: NodeJS.ReadableStream) => {
    let bytes = 0;
    const chunks: string[] = [];
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      if (failure) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBuffer) stop(new Error('Command output exceeded the buffer limit.'));
      else chunks.push(chunk);
    });
    return () => chunks.join('');
  };
  const stdout = collect(outPipe);
  const stderr = collect(errPipe);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (failure) throw failure;
    if (code === null) throw new Error('Command stopped without a confirmed exit.');
    trace?.collect();
    const output = { stdout: stdout(), stderr: stderr() };
    if (code) throw Object.assign(new Error('Command exited with code ' + code), { code, ...output });
    return output;
  } finally {
    clearTimeout(timer);
    clearTimeout(force);
    signal?.removeEventListener('abort', abort);
    if (failure) send('SIGKILL');
    flush?.();
  }
}

const sharedWorker = () => !!process.env.BIMAX_WRITE_OWNER && !process.env.BIMAX_WORKER_ISOLATED;
const offlineEligible = (command: unknown) => typeof command === 'string' &&
  !floorRoot() && sandboxBackend() === 'seatbelt' &&
  (offlineProjectCheck(command) || isOfflineInspection(command) || !!scopedInspection(command));

export const createBashTool = (governor: IGovernor) => buildTool({
  name: 'BashTool',
  description: sharedWorker()
    ? 'Shared checkout. Only simple read-only commands and supported offline checks can run here. Use GlobTool for paths, GrepTool for search and grouped ReadFileTool for source. Unrestricted commands need an isolated worktree.'
    : `Run a command or direct check. Output and exit status are captured. For inspection prefer grouped ReadFileTool or GrepTool. Complex shell expressions may require approval.

Runs in the agent's current working directory (changeable via ChangeDirectoryTool).
Prefer dedicated tools over BashTool: ReadFileTool for reading, WriteFileTool for writing.
Use GlobTool for file names and GrepTool for content. Inspect source files instead of dumping generated renderer bundles.
For shell inspection, pass project paths directly to tools like ls and cat. Avoid inline Node or Python for reads.
Reserve BashTool for actual shell operations (installs, builds, git, processes, deleting files or folders with rm, moving files with mv).

# Directory Creation & Verification Rules:
- When asked to create a directory, ALWAYS use \`mkdir -p\`. 
- If \`mkdir\` fails with "File exists", it means a FILE (not a folder) with that name already exists. DO NOT tell the user "the folder already exists". Instead, use \`ls -la\` to inspect the conflicting file, and ask the user if they want to delete/rename it.
- Before creating a deeply nested directory (e.g., \`mkdir -p foo/bar/baz\`), use \`ls\` on the parent to verify you are in the correct location.

- Chain dependent commands with \`&&\`. Each call is a fresh subshell.
- NEVER run interactive commands — they produce no output and hang until the timeout kills them: no \`git rebase -i\`, no editors (vim/nano), no commands that prompt for input. Use non-interactive flags (\`-y\`, \`--no-edit\`, \`CI=1\`).
- LONG-RUNNING work (a build, a full test suite, a dev server, anything over ~30s): set \`background: true\`. The command becomes a tracked background task — you get a task id immediately, the user sees it in the task panel, and its output/result arrive via the task system (inspect with the TasksTool or /tasks). Do NOT run watch modes or servers in the foreground.
- Run checks directly in the current directory. Omit redundant cd, 2>&1 and pipes to head, tail or grep. Both streams are captured and long outputs keep both ends. Pipes can hide a failing exit code.
- Use \`~\` for home directory — it will be resolved.
- Quote paths with spaces using double quotes.
- Git: never force-push or reset --hard unless explicitly asked; never commit unless asked.`,
  isDestructive: true,
  /**
   * Per-call, not per-tool. BashTool as a whole is a barrier, but a turn of `git status`, `rg TODO`,
   * `wc -l` is three read-only lookups with no reason to serialize. Only a strictly read-only
   * FOREGROUND command overlaps; `isReadOnlyShellCommand` fails closed on every ambiguity, and the
   * Governor, sandbox and task guard still run for the call either way.
   */
  canRunOfflineCheck: (args: any) => offlineEligible(args.command),
  isConcurrencySafe: (args: any) => args?.background !== true && isReadOnlyShellCommand(args?.command),
  schema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The bash command to execute' },
      timeout: { type: 'number', description: 'Timeout in milliseconds (default 600000 for sandbox builds and tests, otherwise 30000)' },
      background: { type: 'boolean', description: 'Run as a tracked background task (long builds, test suites, servers). Returns a task id immediately.' }
    },
    required: ['command']
  },
  // Shell is not a Computer Use channel: refused before any approval card, so nobody is asked to allow a command that will
  // be refused anyway (measured 2026-10-02: the person allowed `osascript … tell application "Music"` on its card).
  refuseBeforeApproval: (args: { command: string }) => {
    const verdict = guiAutomationRefusal(args?.command);
    if (verdict.refused) return `Command blocked: ${verdict.reason}`;
    // An approval cannot grant a shared worker an unrestricted write
    // lease. Keep both the real approval and lease checks for eligible calls.
    if (sharedWorker() && !isApprovalReadOnlyShellCommand(args.command) &&
        !(process.env.BIMAX_THREAD_ROOT && offlineEligible(args.command))) {
      return 'This command needs an isolated worktree. Inspect the shared checkout with GlobTool, GrepTool or ReadFileTool.';
    }
    return undefined;
  },
  execute: async (args: { command: string, timeout?: number, background?: boolean }, context?: any) => {
    // Coerce the model-supplied timeout. LLMs frequently emit it as a string,
    // a float, or an out-of-range value, which makes Node's exec throw
    // ERR_OUT_OF_RANGE ("timeout ... must be an unsigned integer") and derails
    // the whole task. Clamp to a finite integer in [0, 600000]ms.
    // Shell is not a Computer Use channel. Refused BEFORE the sandbox, the governor, or any
    // execution, so a GUI-automation command never reaches the window server by this path.
    const guiRefusal = guiAutomationRefusal(args.command);
    if (guiRefusal.refused) {
      throw classifiedError(`Command blocked: ${guiRefusal.reason}`, 'permission', 'blocked');
    }
    // A manual Allow still needs the linked snapshot in isolated projects:
    // the thread sandbox cannot access a sibling desktop tree. Use the same
    // restricted clone as automatic mode, after all normal permission checks.
    const approvedOffline = context?.[OFFLINE_CHECK] !== undefined;
    const root = process.env.BIMAX_THREAD_ROOT;
    const offline = approvedOffline || !!(root && process.env.BIMAX_ISOLATED_PROJECT === '1' &&
      context?.cwd === root && offlineEligible(args.command) && needsCheckWorkspace(args.command) &&
      existsSync(join(root, '.bimax-desktop-link.json')));
    if (approvedOffline && (args.command !== context[OFFLINE_CHECK] || !(offlineProjectCheck(args.command) ||
        isOfflineInspection(args.command) || scopedInspection(args.command))))
      throw classifiedError('The check changed after approval.', 'permission', 'blocked');
    // In a desktop thread a plain `rm`/`rmdir` sends the items to the Bin through the Bimax app instead of deleting
    // them, and records where each one went so the thread can undo it (thread.changes.ts, thread.journal.ts).
    if (process.env.BIMAX_THREAD_ROOT) {
      const change = planShellChange(args.command, context?.cwd || process.cwd());
      if (change?.kind === 'trash') {
        const { moved, error } = await moveToBin(change.trash, context?.signal);
        await recordTrash(change.title, 'BashTool', moved);
        if (error) throw classifiedError(`Moved ${moved.length} of ${change.trash.length} item(s) to the Bin, then stopped: ${error}`, 'external');
        return outcomeOk(movedToBinText(moved.map((m) => m.path)), { exitCode: 0 });
      }
    }
    // A command that looks inside the Bin gets a note in every outcome: Bimax cannot read the Bin, and what the
    // command printed must not be taken as its contents (thread.bin.ts).
    const binNote = binLookNote(args.command);
    const runnerNote = (out: string, err: string) => !floorRoot() && !offline && context?.cwd === process.env.BIMAX_THREAD_ROOT && context?.cwd
      ? workspaceRunner(context.cwd, trace?.receipts, out + '\n' + err) : undefined;
    const timeoutMs = foregroundTimeout(args.timeout, offline && needsCheckWorkspace(args.command));
    let scratch: ReturnType<typeof commandScratch>;
    let cache: ReturnType<typeof checkCache>;
    let releaseJob: (() => void) | undefined;
    let workspace: CheckWorkspace | undefined;
    let coverage: Awaited<ReturnType<typeof startCheckCoverage>>;
    let loopback: ReturnType<typeof prepareTestLoopback>;
    let verificationGeneration: number | undefined;
    let workspaceRevision: string | null | undefined;
    let trace: ReturnType<typeof traceExecutedChecks>;
    let revisionRoot: string | undefined;
    const checkedRevision = async () => {
      if (!revisionRoot || !workspaceRevision) return workspaceRevision;
      if (workspace) return await workspace.unchanged(context?.signal) ? workspaceRevision : null;
      return await captureWorkspaceRevision(revisionRoot, context?.signal) === workspaceRevision ? workspaceRevision : null;
    };
    try {
      const currentCwd = context?.cwd || process.cwd();
      const recorder = currentRun();
      const step = context?.runCheckpointStep as RunStep | undefined;
      const command = args.command.replace(/^~(?=\/|$)/, os.homedir());
      const general = step && recorder?.generalVerification(step);
      const check = !general && step && recorder?.staged ? javascriptRepairCheck(command) : undefined;
      const checkCwd = general ? generalRepairDirectory(currentCwd, general)
        : check?.packageDir ? packageRepairDirectory(currentCwd, check) : currentCwd;
      if (!checkCwd) throw classifiedError('The approved check directory or path changed. Review the project before continuing.', 'invalid_args');
      const cmd = general ? general.argv.join(' ') : check?.packageDir ? check.invocation : command;
      // Sandbox FLOOR (autonomous episodes): mandatory — no toggle lowers it. If the floor
      // can't be enforced on this platform, Bash is blocked rather than run with ambient
      // authority (BIMAX_SANDBOX_FLOOR_SOFT=1 is the explicit opt-out).
      const blocked = floorBlockedReason();
      if (blocked) throw classifiedError(`Command blocked: ${blocked}`, 'permission', 'blocked');
      // Sovereign mode: a subprocess is outside the in-process egress perimeter, so the kernel has
      // to deny it the network. Where the OS cannot, the shell is refused rather than run with
      // isolation we cannot demonstrate.
      const sovereignBlocked = sovereignShellBlockedReason();
      if (sovereignBlocked) throw classifiedError(`Command blocked: ${sovereignBlocked}`, 'permission', 'blocked');
      if (desktopJobs) {
        try {
          context = { ...context, signal: desktopJobs.signal(context?.signal) };
          releaseJob = await desktopJobs.acquire('command', context.signal);
          context?.signal?.throwIfAborted();
          recorder?.validateOwner();
        } catch (error) {
          context?.reportToolNotRun?.();
          throw error;
        }
      }
      // Background promotion: long-running work becomes a tracked task workspace instead of a
      // blocking foreground exec (task registry + execution ledger; honest pause via SIGSTOP).
      // startShellTask applies the same OS isolation, including direct calls and retries.
      // Recursive linters and test discovery can walk sibling agent
      // checkouts. Keep these out of every automatic project check.
      const nestedCheckouts = offline && offlineProjectCheck(cmd) && existsSync(join(currentCwd, '.bimax', 'worktrees'));
      if (offline && (needsCheckWorkspace(cmd) || nestedCheckouts)) {
        if (currentCwd !== process.env.BIMAX_THREAD_ROOT || checkCwd !== currentCwd)
          throw classifiedError('A disposable check needs the original thread folder.', 'permission', 'blocked');
        try {
          workspace = await prepareCheckWorkspace(currentCwd, context?.signal);
        } catch (error) {
          // Only preparation ran. In particular, a dependency copy's stderr
          // and exit code are not a receipt for the requested command.
          context?.reportToolNotRun?.();
          context?.signal?.throwIfAborted();
          const reason = error instanceof Error && error.message.endsWith('No check ran.')
            ? error.message : 'Could not prepare the disposable project copy. No check ran.';
          throw classifiedError(reason, 'external');
        }
      }
      if (args.background) {
        const { startShellTask, waitForSiblingCheck } = require('../../core/shell.tasks') as typeof import('../../core/shell.tasks');
        if (!offline) await waitForSiblingCheck(cmd, currentCwd, context?.signal);
        if (context?.signal?.aborted) {
          context.reportToolNotRun?.();
          context.signal.throwIfAborted();
        }
        // A launch is never verification. A wrapped background check can
        // report its own exit only to the originating, unchanged session.
        const tracked = currentCwd === process.env.BIMAX_THREAD_ROOT && !floorRoot() && traceExecutedChecks(cmd, true);
        const generation = reviewGeneration();
        const session = getSessionRecorder()?.currentId();
        const revision = tracked && (workspace?.revision ?? await captureWorkspaceRevision(currentCwd, context?.signal));
        context?.signal?.throwIfAborted();
        const unchanged = workspace?.unchanged;
        const { task, summary, notStarted } = startShellTask(cmd, { onClose: releaseJob, cwd: currentCwd, offline, workspace, signal: context?.signal,
          onChecks: tracked ? async (checks, problem) => {
            if (!revision || !(unchanged ? await unchanged() : revision === await captureWorkspaceRevision(currentCwd)) || reviewGeneration() !== generation ||
              session !== getSessionRecorder()?.currentId() || currentCwd !== process.env.BIMAX_THREAD_ROOT) return;
            for (const { command, exitCode } of checks) {
              const ok = exitCode === 0 && !problem;
              context?.onProjectCheck?.(command, revision, generation, ok);
              engineEvents.emit('review_evidence', { command, ok, generation, backgroundRunId: recorder?.id,
                workspaceRevision: revision, settled: 0, repoWide: false });
            }
          } : undefined,
          timeoutMs: args.timeout === undefined ? 0 : timeoutMs, learningOrigin: context?.learningTrace });
        if (!notStarted) releaseJob = undefined;
        workspace = undefined; // The background task owns cleanup, including spawn failure.
        if (notStarted) context?.reportToolNotRun?.();
        if (task.state === 'failed-resumable') throw classifiedError(summary, 'external');
        return outcomeOk(JSON.stringify({ taskId: task.id, state: task.state, note: summary }, null, 2), { commandRunning: true });
      }
      scratch = commandScratch(offline);
      const flArgv = floorArgv(cmd, scratch?.dir);
      // When sandboxing is on (B3), run the command under the OS sandbox binary (sandbox-exec on
      // macOS, bwrap on Linux) via spawn so the profile + the command pass as discrete argv (no
      // shell re-quoting). Otherwise run it through the shell exactly as before.
      if (!offline) loopback = prepareTestLoopback(cmd, checkCwd);
      const durable = recorder?.tracksVerification && step && timeoutMs > 0 && (general || checkpointVerificationCommand(command))
        && currentCwd === process.env.BIMAX_THREAD_ROOT;
      if (!durable && !general && !check && !flArgv && !recorder?.staged)
        trace = traceExecutedChecks(cmd, false, offline);
      const launchCommand = trace?.script ?? cmd;
      let sbArgv = offline ? null : flArgv ?? sandboxArgv(launchCommand, checkCwd, loopback, scratch?.dir);
      const sbBin = offline ? '/usr/bin/sandbox-exec' : sbArgv ? sandboxBin() : null;
      // signal: when the user hits esc mid-turn, the agent loop aborts it and Node kills this child
      // process immediately instead of waiting out the command / its timeout.
      const execOpts = {
        cwd: checkCwd, timeout: Math.min(timeoutMs, trace?.deadlineMs ?? Infinity), maxBuffer: 10 * 1024 * 1024,
        signal: context?.signal as AbortSignal | undefined,
        // Floored episodes (even soft-bypassed ones) never expose the parent env to children.
        env: colourlessEnv((floorRoot() || process.env.BIMAX_THREAD_ROOT) ? floorChildEnv() : process.env),
      };
      cache = checkCache(cmd, offline, workspace?.dir ?? scratch?.dir);
      Object.assign(execOpts.env, scratch?.env, cache?.env);
      if (loopback && sbBin === 'sandbox-exec') execOpts.env.NODE_OPTIONS = '--require=' + loopback.preload;
      if (step?.retryOf && !durable) throw classifiedError('The saved verification no longer meets the conditions for a tracked retry.', 'interrupted');
      if (general && !durable) throw classifiedError('An approved check needs a tracked foreground execution with a positive timeout.', 'invalid_args');
      // A model-selected observation can follow a verified check. Bind it to
      // the same before/after revision without turning it into a test.
      const priorRevision = step && recorder?.priorVerificationRevision(step);
      if (priorRevision || trace || context?.probeRevision || general || checkpointVerificationCommand(command) || isEvidenceCommand(command)
        || /^node (?:[\w./-]+)\.(?:js|cjs|mjs)$/.test(command.trim())) {
        revisionRoot = currentCwd;
        workspaceRevision = workspace?.revision ?? await captureWorkspaceRevision(currentCwd, execOpts.signal);
        if (context?.probeRevision && workspaceRevision !== context.probeRevision)
          throw classifiedError('The workspace changed before the independent check.', 'permission', 'blocked');
        if (step) step.workspaceRevision = workspaceRevision;
      }
      execOpts.signal?.throwIfAborted();
      const bootId = durable ? await verificationBootId() : undefined;
      if (durable && step.retryOf) await recorder.confirmRetry(step);
      const verificationAttempt: VerificationAttempt | undefined = context?.verificationAttempt;
      const refusal = await verificationAttempt?.beforeLaunch(workspace?.snapshot, execOpts.env);
      if (refusal) {
        engineEvents.emit('verification_retry_blocked', { command, reason: refusal.message });
        return outcomeError('interrupted', refusal.message);
      }
      const entries = entryRevision(verificationAttempt?.observedInputs?.());
      if (step && entries) step.checkEntries = entries;
      const previous = verificationAttempt?.baseline ?? (step && recorder?.previousFailure(step));
      const edits = verificationAttempt?.editedSources?.();
      if (edits && !floorRoot() && !execOpts.env.NODE_V8_COVERAGE && checkCwd === currentCwd) {
        const tests = new Map<string, string>();
        const inputs = verificationAttempt?.observedInputs?.();
        if (inputs) {
          for (const { file, hash, text } of context?.visibleCheckInputs?.() ?? []) {
            const input = inputs.get(file);
            if (input?.entry && input.hash === hash && hashFileText(text) === hash) tests.set(file, hash);
            if (tests.size === 12) break;
          }
        }
        coverage = await startCheckCoverage(currentCwd, edits, tests, workspace?.work);
        if (coverage) execOpts.env.NODE_V8_COVERAGE = coverage.dir;
      }
      if (offline) {
        execOpts.env.npm_config_offline = 'true';
        if (workspace) {
          execOpts.cwd = workspace.work;
          Object.assign(execOpts.env, workspace.env);
        }
        sbArgv = offlineCheckArgv(launchCommand, coverage?.dir, workspace?.dir, workspace?.ipc);
      }
      await recorder?.assertPlanRevision(execOpts.signal);
      execOpts.signal?.throwIfAborted();
      const started = () => {
        verificationGeneration = reviewGeneration();
        engineEvents.emit('verification_started', { command, generation: verificationGeneration, workspaceRevision });
      };
      let stdout: string, stderr: string;
      if (durable) {
        const job = recorder.armVerification(step, timeoutMs, command, bootId);
        recorder.publishVerificationLaunch(step);
        const [verificationBin, ...verificationArgs] = sbArgv && sbBin ? [sbBin, ...sbArgv] : general?.argv ?? ['/bin/sh', '-c', cmd];
        started();
        const receipt = await runCheckpointVerification(recorder.checkpointFile, job, verificationBin, verificationArgs, execOpts);
        if (receipt?.reason === 'killed') {
          recorder.interruptVerification(step);
          throw classifiedError('The verification process stopped. Choose Resume to retry the saved check.', 'interrupted');
        }
        if (!receipt || receipt.code === null) throw classifiedError('Verification ended without a confirmed exit.', 'interrupted');
        ({stdout, stderr} = receipt);
        if (receipt.code !== 0) throw Object.assign(new Error('Verification exited with errors'), receipt);
      } else {
        started();
        ({ stdout, stderr } = await runForeground(launchCommand, sbArgv && sbBin ? [sbBin, ...sbArgv] : null, execOpts, context?.reportProgress, trace));
      }
      const out = stripAnsi(stdout).trim();
      const err = stripAnsi(stderr).trim();
      // Workspace: a successful `git clone` makes the new repo an ask-once registration
      // candidate (multi-repo awareness, workspace.manager.ts). Best-effort, never blocks.
      if (/git\s+clone\s/.test(cmd)) {
        try { require('../../core/workspace.manager').tryGetWorkspace()?.noticeCommand(cmd, currentCwd); } catch { /* best-effort */ }
      }
      const evidence = previous ? compareCheck(previous, entries, out + '\n' + err) : undefined;
      const verificationOutput = JSON.stringify({ stdout: out, stderr: err,
        ...(evidence?.missing && { missingTestCases: true }), ...(evidence?.changed && { changedCheckEntries: true }) });
      const verificationProblem = trace?.receipts.some(check => check.exitCode !== 0) ? 'failed' : testReportProblem(verificationOutput);
      const revision = await checkedRevision();
      const measured = revision != null ? await coverage?.read() : undefined;
      const payload = {
        exitCode: 0,
        ...(trace && { checks: trace.receipts, runnerLocation: runnerNote(out, err) }),
        ...(evidence?.comparison && { comparedWithFailure: evidence.comparison }),
        ...(workspace && verificationProblem && { sandboxIssue: offlineBrowserIssue(out + '\n' + err) }),
        ...(verificationProblem && { verificationProblem, testFailures: testFailureDetails(out + '\n' + err) }),
        ...(measured?.gaps.length && { executionGaps: measured.gaps }),
        stdout: commandPreview(out),
        stderr: commandPreview(err),
        ...(binNote ? { note: binNote } : {}),
      };
      // Preserve the actual process status even if the nested test runner disagrees.
      if (revision === null) payload.note = 'The check exited, but the workspace changed or its revision could not be confirmed. Run the check again on a stable workspace.';
      if (hasUncertainPipelineExit(command) && !trace?.receipts.length) {
        payload.note = [payload.note, 'The last pipeline stage exited 0. An earlier command may have failed.'].filter(Boolean).join(' ');
      }
      execOpts.signal?.throwIfAborted();
      return outcomeOk(JSON.stringify(payload, null, 2), { exitCode: 0, verificationGeneration, workspaceRevision: revision,
        verificationProblem, shellChecks: trace?.receipts,
        ...(coverage && { checkedFiles: measured?.files ?? [], executionGaps: measured?.gaps.map(gap => gap.file) }), verificationOutput });
    } catch (e: any) {
      if (e instanceof RunReplayRefusal) return outcomeError('interrupted', e.message);
      // Interrupted by esc (signal abort) — also sets e.killed, so check it BEFORE the timeout case.
      if (e?.name === 'AbortError' || e?.code === 'ABORT_ERR' || context?.signal?.aborted) {
        throw classifiedError(`Command interrupted: ${args.command}`, 'interrupted');
      }
      if (e.killed) {
        throw classifiedError(`Command timed out after ${Math.min(timeoutMs, trace?.deadlineMs ?? Infinity)}ms: ${args.command}${binNote ? `\n${binNote}` : ''}`, 'timeout');
      }
      // A NON-ZERO exit is normal and useful for many commands — `tsc` with type errors, a failing
      // `npm test`, `grep` with no match. The runner rejects in that case but attaches the captured
      // output (e.stdout / e.stderr) and exit code. Return THAT instead of discarding it as a bare
      // "Command failed", so the model sees the actual errors and can act — no more redirecting to a
      // temp file just to read tsc/test output.
      const out = stripAnsi(String(e.stdout || '')).trim();
      const err = stripAnsi(String(e.stderr || '')).trim();
      if (out || err || verificationGeneration !== undefined && typeof e.code === 'number') {
        const tag = e.code != null ? `\n[command exited with code ${e.code}]` : '';
        const revision = await checkedRevision();
        const measured = revision != null ? await coverage?.read() : undefined;
        const payload = {
          ...(workspace && { sandboxIssue: offlineBrowserIssue(out + '\n' + err) }),
          ...(revision === null && { revision: 'Unconfirmed. The exit code applies to this run only.' }),
          ...(typeof e.code === 'number' ? { exitCode: e.code } : {}),
          ...(trace && { checks: trace.receipts, runnerLocation: runnerNote(out, err) }),
          testFailures: testFailureDetails(out + '\n' + err),
          ...(measured?.gaps.length && { executionGaps: measured.gaps }),
          stdout: commandPreview(out),
          stderr: commandPreview(err + tag),
          ...(binNote ? { note: binNote } : {}),
        };
        // Still status 'ok' — a failing tsc/test run is a useful result, not a tool failure —
        // but the non-zero exitCode makes the ledger's red evidence flag exact.
        return outcomeOk(JSON.stringify(payload, null, 2), { exitCode: typeof e.code === 'number' ? e.code : undefined,
          shellChecks: trace?.receipts, verificationGeneration, workspaceRevision: revision, verificationOutput: JSON.stringify({ stdout: out, stderr: err }) });
      }
      const wrapped: any = classifiedError(`Bash execution failed: ${e.message}${binNote ? `\n${binNote}` : ''}`, 'external');
      wrapped.cause = e;
      throw wrapped;
    } finally {
      releaseJob?.();
      scratch?.dispose(); cache?.dispose();
      await workspace?.dispose();
      await coverage?.dispose();
      loopback?.dispose();
    }
  }
}, governor);

export function foregroundTimeout(value: unknown, build: boolean): number {
  const ms = Number(value);
  return Number.isFinite(ms) && ms >= 1 ? Math.min(Math.floor(ms), 600_000)
    : build ? 600_000 : 30_000;
}
