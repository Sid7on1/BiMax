import { prepareTestLoopback } from '../../sandbox/test.loopback';
import { commandPreview } from '../../utils/command.output';
import { currentRun, RunReplayRefusal, type RunStep } from '../../core/run.checkpoint';
import { checkpointVerificationCommand, javascriptRepairCheck, packageRepairDirectory, runCheckpointVerification, verificationBootId } from '../../core/run.verification';
import { exec, execFile, type ChildProcess } from 'child_process';
import { promisify } from 'util';
import * as os from 'os';
import { IGovernor } from '../../core/interfaces';
import { buildTool } from '../tool.factory';
import { sandboxArgv, sandboxBin, floorRoot, floorArgv, floorChildEnv, floorBlockedReason, sovereignShellBlockedReason } from '../../sandbox/exec.sandbox';
import { outcomeError, outcomeOk, classifiedError } from '../outcome';
import { guiAutomationRefusal } from '../gui.automation.guard';
import { hasUncertainPipelineExit, isReadOnlyShellCommand } from '../shell.readonly';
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

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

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

export const createBashTool = (governor: IGovernor) => buildTool({
  name: 'BashTool',
  description: `Executes a bash command and returns stdout/stderr.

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
  isConcurrencySafe: (args: any) => args?.background !== true && isReadOnlyShellCommand(args?.command),
  schema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The bash command to execute' },
      timeout: { type: 'number', description: 'Timeout in milliseconds (default: 30000)' },
      background: { type: 'boolean', description: 'Run as a tracked background task (long builds, test suites, servers). Returns a task id immediately.' }
    },
    required: ['command']
  },
  // Shell is not a Computer Use channel: refused before any approval card, so nobody is asked to allow a command that will
  // be refused anyway (measured 2026-10-02: the person allowed `osascript … tell application "Music"` on its card).
  refuseBeforeApproval: (args: { command: string }) => {
    const verdict = guiAutomationRefusal(args?.command);
    return verdict.refused ? `Command blocked: ${verdict.reason}` : undefined;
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
    const rawTimeout = Number(args.timeout);
    const timeoutMs = Number.isFinite(rawTimeout)
      ? Math.min(Math.max(0, Math.floor(rawTimeout)), 600_000)
      : 30_000;
    let loopback: ReturnType<typeof prepareTestLoopback>;
    let verificationGeneration: number | undefined;
    let workspaceRevision: string | null | undefined;
    let revisionRoot: string | undefined;
    const checkedRevision = async () => {
      if (!revisionRoot || !workspaceRevision) return workspaceRevision;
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
      // Background promotion: long-running work becomes a tracked task workspace instead of a
      // blocking foreground exec (task registry + execution ledger; honest pause via SIGSTOP).
      // startShellTask applies the same OS isolation, including direct calls and retries.
      if (args.background) {
        const { startShellTask } = require('../../core/shell.tasks');
        const { task, summary } = startShellTask(cmd, { cwd: currentCwd,
          timeoutMs: args.timeout === undefined ? 0 : timeoutMs, learningOrigin: context?.learningTrace });
        if (task.state === 'failed-resumable') throw classifiedError(summary, 'external');
        return outcomeOk(JSON.stringify({ taskId: task.id, state: task.state, note: summary }, null, 2), { commandRunning: true });
      }
      const flArgv = floorArgv(cmd);
      // When sandboxing is on (B3), run the command under the OS sandbox binary (sandbox-exec on
      // macOS, bwrap on Linux) via execFile so the profile + the command pass as discrete argv (no
      // shell re-quoting). Otherwise run it through the shell exactly as before.
      loopback = prepareTestLoopback(cmd, checkCwd);
      const sbArgv = flArgv ?? sandboxArgv(cmd, checkCwd, loopback?.dir);
      const sbBin = sbArgv ? sandboxBin() : null;
      // signal: when the user hits esc mid-turn, the agent loop aborts it and Node kills this child
      // process immediately instead of waiting out the command / its timeout.
      const execOpts = {
        cwd: checkCwd, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024,
        signal: context?.signal as AbortSignal | undefined,
        // Floored episodes (even soft-bypassed ones) never expose the parent env to children.
        env: colourlessEnv((floorRoot() || process.env.BIMAX_THREAD_ROOT) ? floorChildEnv() : process.env),
      };
      if (loopback && sbBin === 'sandbox-exec') execOpts.env.NODE_OPTIONS = '--require=' + loopback.preload;
      const durable = recorder?.tracksVerification && step && timeoutMs > 0 && (general || checkpointVerificationCommand(command))
        && currentCwd === process.env.BIMAX_THREAD_ROOT;
      if (step?.retryOf && !durable) throw classifiedError('The saved verification no longer meets the conditions for a tracked retry.', 'interrupted');
      if (general && !durable) throw classifiedError('An approved check needs a tracked foreground execution with a positive timeout.', 'invalid_args');
      if (general || checkpointVerificationCommand(command) || isEvidenceCommand(command)
        || /^node (?:[\w./-]+)\.(?:js|cjs|mjs)$/.test(command.trim())) {
        revisionRoot = currentCwd;
        workspaceRevision = await captureWorkspaceRevision(currentCwd, execOpts.signal);
        if (step) step.workspaceRevision = workspaceRevision;
      }
      execOpts.signal?.throwIfAborted();
      const bootId = durable ? await verificationBootId() : undefined;
      if (durable && step.retryOf) await recorder.confirmRetry(step);
      const verificationAttempt: VerificationAttempt | undefined = context?.verificationAttempt;
      const refusal = await verificationAttempt?.beforeLaunch();
      if (refusal) return outcomeError('interrupted', refusal.message);
      await recorder?.assertPlanRevision(execOpts.signal);
      execOpts.signal?.throwIfAborted();
      const started = () => {
        verificationGeneration = reviewGeneration();
        engineEvents.emit('verification_started', { command, generation: verificationGeneration });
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
        const childRun = sbArgv && sbBin ? execFileAsync(sbBin, sbArgv, execOpts) : execAsync(cmd, execOpts);
        const flush = context?.reportProgress ? watchOutput(childRun.child, context.reportProgress) : undefined;
        try { ({ stdout, stderr } = await childRun); }
        finally { flush?.(); }
      }
      const out = stripAnsi(stdout).trim();
      const err = stripAnsi(stderr).trim();
      // Workspace: a successful `git clone` makes the new repo an ask-once registration
      // candidate (multi-repo awareness, workspace.manager.ts). Best-effort, never blocks.
      if (/git\s+clone\s/.test(cmd)) {
        try { require('../../core/workspace.manager').tryGetWorkspace()?.noticeCommand(cmd, currentCwd); } catch { /* best-effort */ }
      }
      const payload = {
        exitCode: 0,
        stdout: commandPreview(out),
        stderr: commandPreview(err),
        ...(binNote ? { note: binNote } : {}),
      };
      // Typed outcome: text matches the old JSON.stringify wire format exactly; exitCode 0 is
      // ground truth for the epistemic ledger's green evidence flag.
      const revision = await checkedRevision();
      if (revision === null) payload.note = 'The check exited, but the workspace changed or its revision could not be confirmed. Run the check again on a stable workspace.';
      if (hasUncertainPipelineExit(command)) {
        payload.note = [payload.note, 'The shell exited 0. An earlier command may have failed. Run checks directly to verify their exit codes.'].filter(Boolean).join(' ');
      }
      execOpts.signal?.throwIfAborted();
      return outcomeOk(JSON.stringify(payload, null, 2), { exitCode: 0, verificationGeneration, workspaceRevision: revision,
        verificationOutput: JSON.stringify({ stdout: out, stderr: err }) });
    } catch (e: any) {
      if (e instanceof RunReplayRefusal) return outcomeError('interrupted', e.message);
      // Interrupted by esc (signal abort) — also sets e.killed, so check it BEFORE the timeout case.
      if (e?.name === 'AbortError' || e?.code === 'ABORT_ERR' || context?.signal?.aborted) {
        throw classifiedError(`Command interrupted: ${args.command}`, 'interrupted');
      }
      if (e.killed) {
        throw classifiedError(`Command timed out after ${timeoutMs}ms: ${args.command}${binNote ? `\n${binNote}` : ''}`, 'timeout');
      }
      // A NON-ZERO exit is normal and useful for many commands — `tsc` with type errors, a failing
      // `npm test`, `grep` with no match. Node's exec rejects in that case but attaches the captured
      // output (e.stdout / e.stderr) and exit code. Return THAT instead of discarding it as a bare
      // "Command failed", so the model sees the actual errors and can act — no more redirecting to a
      // temp file just to read tsc/test output.
      const out = stripAnsi(String(e.stdout || '')).trim();
      const err = stripAnsi(String(e.stderr || '')).trim();
      if (out || err || verificationGeneration !== undefined && typeof e.code === 'number') {
        const tag = e.code != null ? `\n[command exited with code ${e.code}]` : '';
        const payload = {
          ...(typeof e.code === 'number' ? { exitCode: e.code } : {}),
          stdout: commandPreview(out),
          stderr: commandPreview(err + tag),
          ...(binNote ? { note: binNote } : {}),
        };
        // Still status 'ok' — a failing tsc/test run is a useful result, not a tool failure —
        // but the non-zero exitCode makes the ledger's red evidence flag exact.
        return outcomeOk(JSON.stringify(payload, null, 2), { exitCode: typeof e.code === 'number' ? e.code : undefined,
          verificationGeneration, workspaceRevision: await checkedRevision(), verificationOutput: JSON.stringify({ stdout: out, stderr: err }) });
      }
      const wrapped: any = classifiedError(`Bash execution failed: ${e.message}${binNote ? `\n${binNote}` : ''}`, 'external');
      wrapped.cause = e;
      throw wrapped;
    } finally {
      loopback?.dispose();
    }
  }
}, governor);
