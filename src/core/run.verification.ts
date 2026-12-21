import { desktopJobs } from '../engine/job.client';
import { MAX_COMMAND_OUTPUT_CHARS } from '../utils/command.output';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isEvidenceCommand, isPythonUnittestCommand } from '../mind/epistemic.ledger';

export interface VerificationJob {
  id: string;
  deadline: number;
  bootId?: string;
  phase?: 'prepared' | 'launching';
}
export interface VerificationExit {
  code: number | null;
  reason?: 'exit' | 'killed' | 'stopped' | 'timeout' | 'spawn-error' | 'unknown';
  stdout: string;
  stderr: string;
  at: number;
}
const RECEIPT_LIMIT = 640_000;
const BOOT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

let bootIdentity: Promise<string | undefined> | undefined;
export function verificationBootId(): Promise<string | undefined> {
  return bootIdentity ??= new Promise(resolve => {
    if (process.platform !== 'darwin') { resolve(undefined); return; }
    execFile('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { timeout: 1000 }, (error, stdout) => {
      const value = stdout.trim();
      resolve(!error && BOOT_ID.test(value) ? value.toLowerCase() : undefined);
    });
  });
}

export function verificationFromPreviousBoot(job: VerificationJob, currentBoot?: string): boolean {
  return !!currentBoot && !!job.bootId && BOOT_ID.test(currentBoot) && BOOT_ID.test(job.bootId)
    && currentBoot.toLowerCase() !== job.bootId.toLowerCase();
}

/** Take the approved foreground verification path only for simple invocations. */
export function checkpointVerificationCommand(command: string): boolean {
  const text = command.trim();
  if (javascriptRepairCheck(text)) return true;
  if (!/^[\w./@+-]+(?: +[\w./@+=:-]+)*$/.test(text)) return false;
  if (isPythonUnittestCommand(text)) return true;
  if (/^node (?:[\w-]+\/)*(?:verify|test|check|lint|build)(?:[.-][\w.-]+)?\.(?:js|cjs|mjs)$/.test(text)) return true;
  return /^(?:npm|npx|yarn|pnpm|node|bun|go|cargo|pytest|tsc|jest|vitest|make)(?: |$)/.test(text)
    && !/^node [^-]/.test(text) && isEvidenceCommand(text);
}

export function normalizeVerificationCommand(command: string): string {
  return command.trim().replace(/ +/g, ' ');
}

export const PACKAGE_REPAIR_RUNNERS = {
  jest: './node_modules/jest/bin/jest.js',
  vitest: './node_modules/vitest/vitest.mjs',
} as const;
export type JavaScriptRepairRunner = 'node' | keyof typeof PACKAGE_REPAIR_RUNNERS;
const JS_REPAIR_COMMANDS: Record<JavaScriptRepairRunner, string> = {
  node: 'node --test --test-reporter=tap ',
  jest: `node ${PACKAGE_REPAIR_RUNNERS.jest} --runInBand --runTestsByPath --json `,
  vitest: `node ${PACKAGE_REPAIR_RUNNERS.vitest} run --reporter=json `,
};

function javascriptRunnerPrefix(runner: JavaScriptRepairRunner, packageDir?: string, hoisted = false): string {
  const prefix = JS_REPAIR_COMMANDS[runner];
  return hoisted && packageDir ? prefix.replace('./node_modules/', '../'.repeat(packageDir.split('/').length) + 'node_modules/') : prefix;
}

export function javascriptRepairCommand(runner: JavaScriptRepairRunner, file: string, packageDir?: string, hoisted = false): string {
  return (packageDir ? `cd ${packageDir} && ` : '') + javascriptRunnerPrefix(runner, packageDir, hoisted) + file;
}

interface JavaScriptRepairCheck {
  runner: JavaScriptRepairRunner;
  file: string;
  packageDir?: string;
  invocation: string;
}

export function javascriptRepairCheck(command: string): JavaScriptRepairCheck | undefined {
  const normalized = normalizeVerificationCommand(command);
  const scope = /^cd ((?:[a-z0-9_][\w.-]*\/)*[a-z0-9_][\w.-]*) && /i.exec(normalized);
  const packageDir = scope?.[1];
  const invocation = scope ? normalized.slice(scope[0].length) : normalized;
  for (const runner of ['node', 'jest', 'vitest'] as const) {
    for (const prefix of new Set([javascriptRunnerPrefix(runner), javascriptRunnerPrefix(runner, packageDir, true)])) {
      if (!invocation.startsWith(prefix)) continue;
      const file = invocation.slice(prefix.length);
      if (/^(?:[a-z0-9_][\w.-]*\/)*[a-z0-9_][\w.-]*\.[cm]?[jt]sx?$/i.test(file)) {
        return { runner, file: packageDir ? `${packageDir}/${file}` : file, packageDir, invocation };
      }
    }
  }
  return undefined;
}

export function packageRepairDirectory(root: string, check: JavaScriptRepairCheck): string | undefined {
  if (!check.packageDir) return undefined;
  try {
    const canonical = fs.realpathSync(root);
    const directory = path.resolve(canonical, check.packageDir);
    const testFile = path.resolve(canonical, check.file);
    if (fs.realpathSync(directory) === directory && fs.statSync(directory).isDirectory()
      && fs.realpathSync(testFile) === testFile && fs.statSync(testFile).isFile()) return directory;
  } catch { /* The admitted check cannot run if its directory or test disappeared. */ }
  return undefined;
}

/** A successful unittest process can still run zero cases or skip all of them. */
export function pythonUnittestPasses(stderr: unknown): number | undefined {
  if (typeof stderr !== 'string') return undefined;
  const summary = /^Ran (\d+) tests? in [\d.]+s\r?\n\s*\r?\nOK(?: \(([^\r\n]+)\))?\s*$/.exec(stderr.split(/^-{20,}\r?\n/m).at(-1) ?? '');
  if (!summary) return undefined;
  const total = Number(summary[1]);
  const excluded = [...(summary[2] ?? '').matchAll(/(?:skipped|expected failures)=(\d+)/g)]
    .reduce((sum, match) => sum + Number(match[1]), 0);
  const passes = total - excluded;
  if (Number.isSafeInteger(passes) && passes > 0) return passes;
  return undefined;
}

export function approvedRepairTestPasses(command: string, output: { stdout?: unknown; stderr?: unknown }, root?: string): number | undefined {
  if (isPythonUnittestCommand(command)) return pythonUnittestPasses(output.stderr);
  const check = javascriptRepairCheck(command);
  if (!check || typeof output.stdout !== 'string') return undefined;
  if (check.runner !== 'node') {
    if (!root) return undefined;
    try {
      const report = JSON.parse(output.stdout);
      const suite = report?.testResults?.[0];
      if (report?.success !== true || report.numFailedTests !== 0 || report.numFailedTestSuites !== 0
        || !Number.isSafeInteger(report.numPassedTests) || report.numPassedTests < 1
        || !Array.isArray(report.testResults) || report.testResults.length !== 1
        || suite?.name !== path.resolve(root, check.file) || suite.status !== 'passed'
        || !Array.isArray(suite.assertionResults) || suite.assertionResults.length !== report.numTotalTests
        || suite.assertionResults.some((test: { status?: string } | null) => !['passed', 'pending', 'skipped', 'todo', 'disabled'].includes(test?.status ?? ''))
        || suite.assertionResults.filter((test: { status: string }) => test.status === 'passed').length !== report.numPassedTests) return undefined;
      return report.numPassedTests;
    } catch { return undefined; }
  }
  if (!output.stdout.startsWith('TAP version ')) return undefined;
  const result = /^# tests (\d+)\r?\n# suites \d+\r?\n# pass (\d+)\r?\n# fail 0\r?\n# cancelled 0\r?\n# skipped (\d+)\r?\n# todo (\d+)\r?\n# duration_ms [\d.]+\s*$/m
    .exec(output.stdout);
  if (!result || output.stdout.slice(result.index + result[0].length).trim()) return undefined;
  const [total, passed, skipped, todo] = result.slice(1).map(Number);
  if (Number.isSafeInteger(passed) && passed > 0 && total === passed + skipped + todo) return passed;
  return undefined;
}

function jobFile(checkpoint: string, job: VerificationJob, suffix: string): string {
  if (!/^[a-f0-9-]{36}$/.test(job.id)) throw new Error('Invalid verification checkpoint identity.');
  return path.join(path.dirname(checkpoint), 'verification', `${job.id}.${suffix}`);
}

export async function awaitVerification(
  checkpoint: string, job: VerificationJob, signal?: AbortSignal, wait = true, helperExited?: () => boolean,
): Promise<VerificationExit | null | undefined> {
  const file = jobFile(checkpoint, job, 'json');
  // Wait for this exact receipt only. A missing receipt cannot authorize a new command.
  for (;;) {
    signal?.throwIfAborted();
    // Snapshot before opening. An exit racing this read always gets one final
    // receipt lookup. A lost supervisor never counts as a successful check.
    const finished = helperExited?.();
    try {
      const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > RECEIPT_LIMIT) return null;
        const payload = JSON.parse(await handle.readFile('utf8')) as VerificationExit & { id: string };
        if (payload.id !== job.id || (payload.code !== null && !Number.isInteger(payload.code))
          || (payload.reason === 'killed' && payload.code !== null)
          || typeof payload.stdout !== 'string' || typeof payload.stderr !== 'string' || !Number.isFinite(payload.at)) return null;
        return payload;
      } finally { await handle.close(); }
    } catch (error) {
      // Undefined means absent. Invalid or unreadable evidence must not justify a retry.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    if (finished || !wait || Date.now() >= job.deadline) return undefined;
    await delay(100, undefined, { signal });
  }
}

export function cancelVerification(checkpoint: string, job: VerificationJob): void {
  const file = jobFile(checkpoint, job, 'stop');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file, fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  syncCheckpointDirectory(file);
}

export async function verificationWasStopped(checkpoint: string, job: VerificationJob): Promise<boolean> {
  try { await fsp.lstat(jobFile(checkpoint, job, 'stop')); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

export function syncCheckpointDirectory(file: string): void {
  const fd = fs.openSync(path.dirname(file), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export async function clearVerification(checkpoint: string, job: VerificationJob): Promise<void> {
  await Promise.all(['json', 'stop'].map(suffix => fsp.rm(jobFile(checkpoint, job, suffix), { force: true })));
}

// The caretaker owns the command and file descriptors. It gets the same executable, argv, cwd and
// sanitized environment that BashTool already selected after its policy/approval gates.
const CARETAKER = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const [id, result, stop, timeout, owned, bin, ...args] = process.argv.slice(1);
delete process.env.ELECTRON_RUN_AS_NODE;
const child = spawn(bin, args, {detached:true,stdio:['ignore','pipe','pipe'],env:process.env});
const max = ${MAX_COMMAND_OUTPUT_CHARS};
let cancelled, done = false, killTimer;
const capture = stream => {
  const tailSize = 8192;
  const marker = '\\n...[middle omitted; final output follows]\\n';
  let prefix = '', tail = '', length = 0;
  stream.setEncoding('utf8').on('data', chunk => {
    length += chunk.length;
    if (prefix.length < max) prefix = (prefix + chunk).slice(0, max);
    tail = (tail + chunk).slice(-tailSize);
  });
  return () => length <= max ? prefix : prefix.slice(0, max - tailSize - marker.length) + marker + tail;
};
const stdout = capture(child.stdout), stderr = capture(child.stderr);
function send(signal) {
  if (child.pid && !done) try { process.kill(-child.pid, signal); } catch {}
}
function cancel(reason) {
  if (cancelled || done) return;
  cancelled = reason;
  send('SIGTERM');
  killTimer = setTimeout(() => send('SIGKILL'), 1000);
}
process.on('SIGTERM', () => {
  if (done || cancelled || killTimer) return;
  send('SIGTERM');
  killTimer = setTimeout(() => send('SIGKILL'), 500);
});
if (owned === '1') process.stdin.once('end', () => cancel('stopped')).once('error', () => cancel('stopped')).resume();
const timer = setTimeout(() => cancel('timeout'), Number(timeout));
const watcher = setInterval(() => { if (fs.existsSync(stop)) cancel('stopped'); }, 100);
function groupExited() {
  if (!child.pid) return false;
  try { process.kill(-child.pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}
function complete(code, reason, launchError) {
  if (done) return;
  if (cancelled) send('SIGKILL');
  done = true;
  if (owned === '1') process.stdin.destroy();
  clearTimeout(timer);
  clearTimeout(killTimer);
  clearInterval(watcher);
  const stopReason = cancelled || (fs.existsSync(stop) ? 'stopped' : undefined);
  const payload = JSON.stringify({id,code:stopReason ? null : code,reason:stopReason || reason,at:Date.now(),stdout:stdout(),stderr:launchError || stderr()});
  const temporary = result + '.tmp';
  const fd = fs.openSync(temporary,'wx',0o600);
  try { fs.writeFileSync(fd,payload); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary,result);
  const dir = fs.openSync(path.dirname(result), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}
child.on('error', error => complete(null, 'spawn-error', error.message));
child.on('close', (code, signal) => {
  if (!signal || cancelled) return complete(code, 'exit');
  // A killed command may leave its children briefly visible while the OS reaps them.
  let checks = 10;
  function inspectGroup() {
    if (groupExited()) complete(null, 'killed');
    else if (cancelled || checks-- === 0) complete(null, 'unknown');
    else setTimeout(inspectGroup, 50);
  }
  inspectGroup();
});
`;

export async function runCheckpointVerification(
  checkpoint: string, job: VerificationJob, bin: string, args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; signal?: AbortSignal },
): Promise<VerificationExit | null | undefined> {
  if (job.phase !== 'launching') throw new Error('The verification launch was not saved.');
  const receipt = jobFile(checkpoint, job, 'json');
  const stop = jobFile(checkpoint, job, 'stop');
  fs.mkdirSync(path.dirname(receipt), { recursive: true, mode: 0o700 });
  options.signal?.throwIfAborted();
  const child = spawn(process.execPath, ['-e', CARETAKER, job.id, receipt, stop, String(options.timeout || 30_000), desktopJobs ? '1' : '0', bin, ...args], {
    cwd: options.cwd, detached: true, stdio: desktopJobs ? ['pipe', 'ignore', 'ignore'] : 'ignore', env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  const startupFailure = new AbortController();
  child.once('error', error => startupFailure.abort(error));
  let exited = false;
  child.once('exit', () => { exited = true; });
  child.unref();
  const cancel = () => {
    child.stdin?.end();
    try { cancelVerification(checkpoint, job); } catch { /* the job has a hard deadline */ } };
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await awaitVerification(checkpoint, job, AbortSignal.any([startupFailure.signal, ...(options.signal ? [options.signal] : [])]), true, () => exited);
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    if (desktopJobs && !exited) {
      // Keep the permit through cancellation, including disk-full failures
      // writing the stop file. EOF is independent of storage.
      child.stdin?.end();
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { child.removeListener('exit', done); resolve(); }, 2000);
        function done() { clearTimeout(timer); resolve(); }
        child.once('exit', done);
      });
    }
  }
}
