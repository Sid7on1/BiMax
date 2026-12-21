import { desktopJobs } from './job.scheduler';
import { execFile } from 'node:child_process';
import { MessageChannel, Worker } from 'node:worker_threads';
import { app } from 'electron';
import { existsSync, mkdirSync, createWriteStream, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { EngineHandle, SpawnCallbacks } from './supervisor/supervisor';
import { PORT_ACK, type EngineWorkerData, type PortAck } from '../../../src/engine/api';
import { bindEmbeddedTools, type EmbeddedToolsBinding } from './embedded.tools';
import { extensionWorkerCredentials } from './extension.credentials';
import { ProjectServices } from './project.services';
import { ProcessProvenanceTracker, type ProcessProvenanceRecord } from '../phase9/process.provenance';
import {
  buildEngineChildEnv, EngineArtifactError, PackagedRuntimeError, type Resolution,
} from './coding.runtime.paths';

/**
 * Finder-launched macOS apps inherit launchd's minimal PATH (/usr/bin:/bin:...), not the user's
 * shell PATH — so the engine child can't find npx/node/git-hooks and every node-based MCP server
 * fails with "Executable not found in $PATH". Resolve the real PATH once from the user's login
 * shell and merge in the usual tool dirs as a fallback (shell probe can fail in odd setups).
 */
let resolvedPath: string | undefined;
const projectServices = new ProjectServices();
let shellPathProbe: Promise<string> | undefined;
export function prewarmEnginePath(): Promise<string> {
  if (shellPathProbe) return shellPathProbe;
  shellPathProbe = new Promise<string>(resolve => {
    const parts = new Set((process.env.PATH || '').split(path.delimiter).filter(Boolean));
    const finish = (shellPath = '') => {
      shellPath.trim().split(path.delimiter).filter(Boolean).forEach(dir => parts.add(dir));
      if (process.platform !== 'win32') {
        const home = os.homedir();
        for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`, `${home}/.bun/bin`, `${home}/bin`]) {
          if (existsSync(dir)) parts.add(dir);
        }
      }
      resolvedPath = [...parts].join(path.delimiter);
      resolve(resolvedPath);
    };
    if (process.platform === 'win32') { finish(); return; }
    execFile(process.env.SHELL || '/bin/zsh', ['-ilc', 'echo -n "$PATH"'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' },
      (error, stdout) => finish(error ? '' : stdout));
  });
  return shellPathProbe;
}

// The first engine waits for the same PATH as later ones, without waiting on Electron main.
const WAIT_FOR_ENGINE_PATH = `
  const { parentPort, workerData } = require('node:worker_threads');
  parentPort.once('message', (resolvedPath) => {
    process.env.PATH = resolvedPath;
    const modulePath = workerData.bootstrapModulePath;
    delete workerData.bootstrapModulePath;
    require(modulePath);
  });
`;

/**
 * Engine worker adapter — starts the Bimax engine as a worker thread inside this process, one per Bimax Thread, never
 * on the UI thread: the monolith (record 64). Messages travel over a MessagePort; what the engine prints goes to
 * <userData>/engine.log and is never protocol.
 *
 * Lifecycle policy lives in supervisor/supervisor.ts — this file is deliberately dumb: resolve the engine module,
 * start it, decode messages, report exits. It never restarts anything itself.
 *
 * There is one transport. The separate engine process (Electron `utilityProcess`, the default until 2026-09-29) and the
 * OS child process (`BIMAX_ENGINE_TRANSPORT`, `BIMAX_ENGINE_CMD`) were removed in record 64's M4 (2026-09-30); they are
 * in ~/Developer/bimax-archive and at the git tag `keep/engine-process-fallback`.
 *
 * A PACKAGED app resolves from its own bundle and nowhere else — absent means fail visibly, never fall back to a
 * development engine.
 */

// S28-D starts with the process tree Bimax itself launches. This bounded tracker contains no raw
// argv, environment, project path, or network payload and needs no system-wide entitlement.
const processProvenance = new ProcessProvenanceTracker();

export function engineProcessProvenance(): ProcessProvenanceRecord[] {
  return processProvenance.snapshot();
}

// In dev the app lives at <repo>/app, so the engine repo is one level up from the app package.
// electron-vite bundles main to app/out/main/index.js — walk up to app/, then to the repo.
function devRepoRoot(): string {
  return path.resolve(__dirname, '..', '..', '..');
}

/**
 * The same resolution the spawn path uses, exposed for Trust diagnostics. Reporting must describe
 * exactly what a launch would do, so it deliberately shares one code path rather than re-deriving
 * paths — a diagnostics view that disagrees with the launcher is worse than none.
 */
export function componentResolutions(): Array<{ name: 'engine'; resolution: Resolution }> {
  // A packaged build with no engine throws; for reporting, that is a missing component, not an exception.
  let engine: Resolution;
  try {
    const module = resolveEngineModule();
    engine = { path: module, source: app.isPackaged || module.includes(`${path.sep}engine${path.sep}`) ? 'bundle' : 'artifact' };
  } catch {
    engine = { source: 'missing' };
  }
  return [{ name: 'engine', resolution: engine }];
}

/** Retired compatibility hook for historical diagnostics; no native helper is resolvable. */
export function bimaxDesktopHelperBinary(): undefined {
  return undefined;
}

// Desktop-owned rolling log: the last few hundred engine stderr / lifecycle lines, in memory,
// ACROSS launches — this is the crash journal's evidence when a SIGKILLed child couldn't flush
// anything. The on-disk engine.log keeps the full history (append mode) for deep dives.
const LOG_RING_MAX = 400;
const logRing: string[] = [];
function ringWrite(line: string): void {
  logRing.push(line.length > 500 ? line.slice(0, 500) + '…' : line);
  if (logRing.length > LOG_RING_MAX) logRing.splice(0, logRing.length - LOG_RING_MAX);
}

/** The bounded recent engine log — injected into the supervisor as its `logTail` dependency. */
export function recentEngineLog(maxChars = 6000): string {
  return logRing.join('\n').slice(-maxChars);
}

/**
 * Where V8 keeps the engine bundle's compiled code between launches.
 *
 * Under userData because it is disposable per-user state: deleting it costs one slower boot. See
 * buildEngineChildEnv's `compileCacheDir` for the measurement that justifies it.
 */
function engineCompileCacheDir(): string {
  const dir = path.join(app.getPath('userData'), 'v8-compile-cache');
  try { mkdirSync(dir, { recursive: true }); } catch { /* a cache is best-effort by definition */ }
  return dir;
}

/**
 * Open <userData>/engine.log and the in-memory ring for one engine launch, so a lifecycle line, a crash tail and the
 * Engine log panel read the same.
 *
 * Appends rather than truncates: a terminated engine cannot flush a final message, so retaining the previous boot and
 * the desktop-owned lifecycle lines is essential crash evidence.
 */
function openEngineLog(projectDir: string, command: string): {
  logLine: (line: string) => void;
  closeLog: () => void;
} {
  const logDir = path.join(app.getPath('userData'));
  mkdirSync(logDir, { recursive: true });
  const logStream = createWriteStream(path.join(logDir, 'engine.log'), { flags: 'a' });
  let skipped = 0;
  let failed = false;
  logStream.on('error', () => {
    failed = true;
    ringWrite('[desktop] Could not save engine.log. Check available storage.');
  });
  const logLine = (line: string): void => {
    if (failed) return;
    if (desktopJobs && logStream.writableNeedDrain) { skipped++; return; }
    if (skipped) {
      const notice = `[desktop] Withheld ${skipped} log lines while storage was busy.`;
      ringWrite(notice);
      logStream.write(notice + '\n');
      skipped = 0;
    }
    ringWrite(line);
    logStream.write(line + '\n');
  };
  logStream.on('drain', () => { if (skipped && !logStream.writableEnded) logLine('[desktop] Log resumed.'); });
  logLine(`[desktop] ${new Date().toISOString()} starting engine for ${projectDir}: ${command}`);
  return { logLine, closeLog: () => {
    if (skipped && !failed) {
      const notice = `[desktop] Withheld ${skipped} log lines while storage was busy.`;
      ringWrite(notice);
      logStream.end(notice + '\n');
    } else logStream.end();
  } };
}

/**
 * One line naming the capability plan this launch got.
 *
 * The supervisor sheds optional subsystems by memory profile, and EngineStatusBanner suppresses the
 * `degraded` state on purpose — so when the sensor under that policy was wrong, an 8 GB Mac ran with
 * codebaseMemory, autoIndex and drivesBoot all off, permanently, with nothing anywhere saying so.
 * The reading is fixed (supervisor/resources.ts availableBytes), but a policy that can silently turn
 * the product's features off should leave a record either way.
 */
function logCapabilityPlan(logLine: (line: string) => void, extraEnv: Record<string, string>): void {
  const gates: Array<[string, string]> = [
    ['codebaseMemory', extraEnv.BIMAX_DISABLE_CODEMEM ?? extraEnv.BIMAX_DISABLE_CODEBASE_MEMORY ?? ''],
    ['autoIndex', extraEnv.BIMAX_AUTO_INDEX ?? ''],
    ['drivesBoot', extraEnv.BIMAX_DRIVES_BOOT ?? ''],
    ['headroomProxy', extraEnv.BIMAX_DISABLE_HEADROOM ?? ''],
  ];
  // A "disable" gate is on when it is '0'/absent; an "enable" gate is on when it is '1'.
  const state = gates.map(([id, raw]) => {
    const on = id === 'autoIndex' || id === 'drivesBoot' ? raw !== '0' : raw !== '1';
    return `${id}=${on ? 'on' : 'off'}`;
  });
  // WHY the plan looks like this, not just what it is. A ⌘2 task pins these off at the spawn site —
  // a folder-bound job must not index the folder or boot drives — whereas a project thread declines
  // to override and takes whatever the memory profile allows. Both can print "all off" while meaning
  // completely different things, and reading one as the other is what let this override hide.
  const kind = extraEnv.BIMAX_THREAD_ORIGIN === 'quick' ? '⌘2 task, fixed by design'
    : extraEnv.BIMAX_THREAD_ORIGIN === 'project' ? 'project thread, by memory profile'
      : 'by memory profile';
  logLine(`[desktop] capability plan (${kind}): ${state.join(' ')}`);
}

/**
 * The engine module a worker runs — always built from src/index.ts, never downloaded.
 *
 * PACKAGED: <resources>/engine/index.js, the bun bundle that scripts/prepare-engine.sh produces
 * (23 MB, architecture-independent, deps included). Missing means fail visibly; there is no
 * development fallback inside a shipped app.
 *
 * DEVELOPMENT: the `tsc` output at dist/index.js when it exists, because an unbundled module graph
 * gives real file paths in stack traces and a debugger that can step into src/. It falls back to
 * the same bundle a release ships, so a contributor who has run prepare-engine.sh but not `tsc`
 * still gets an engine. Which one was chosen is written to engine.log on every launch — a silent
 * preference between two artifacts is how "the packaged artifact is untested" happens, so the
 * choice is always on the record.
 */
function resolveEngineModule(): string {
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, 'engine', 'index.js');
    if (!existsSync(bundled)) {
      throw new PackagedRuntimeError(
        `packaged Bimax.app is missing its engine bundle at ${bundled}; refusing a development fallback`,
      );
    }
    return bundled;
  }
  const compiled = path.join(devRepoRoot(), 'dist', 'index.js');
  const bundled = path.join(devRepoRoot(), 'app', 'engine', 'index.js');
  // The NEWER of the two. Preferring dist/ whenever it existed meant a `tsc` output from weeks ago beat a bundle
  // built minutes ago — on this Mac a Sep 21 dist/ without the worker folder fix, which as a worker thread would
  // have run every task in the app's folder (record 64, M2).
  const built = [compiled, bundled].filter((file) => existsSync(file))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (built.length) return built[0]!;

  throw new EngineArtifactError(
    `no engine found: expected the compiled source at ${compiled} (run \`npx tsc\` in the repo root) `
    + `or the shipped bundle at ${bundled} (run \`npm --prefix app run prepare:engine\`)`,
  );
}

/**
 * The environment an engine worker is started with. buildEngineChildEnv owns what is not ours to pass on
 * (native-component stripping, the per-thread model, folder-rule scoping); BIMAX_ENGINE_MODULE tells the
 * engine which bundle it is, so its sub-agents run that same bundle (subagent.manager.ts) instead of looking for a
 * worker entry file the packaged app never had.
 */
function engineModuleEnv(projectDir: string, extraEnv: Record<string, string>, modulePath: string): Record<string, string> {
  const childEnv = buildEngineChildEnv({
    parentEnv: process.env,
    extraEnv: { ...extraEnv, BIMAX_ENGINE_MODULE: modulePath, BIMAX_DESKTOP_ONE_MODEL: '1' },
    path: resolvedPath ?? process.env.PATH ?? '',
    projectDir,
    compileCacheDir: engineCompileCacheDir(),
  });
  // Electron's Env type admits no undefined values, unlike process.env.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(childEnv)) if (v !== undefined) env[k] = v;
  return env;
}

// ─── the engine worker: the monolith (record 64) ───────────────────────────────────────────────

/**
 * The V8 heap limit of one engine worker, a MEMORY cap (named per AGENTS.md: it is not the Bimax Thread cap
 * MAX_LIVE_ENGINES and not a CPU budget). Every isolate in this process shares ONE 4 GB V8 heap (Electron's pointer
 * compression, Chromium's shared cage — record 64 §3), so an engine gets a bounded share: over it, that engine's
 * worker is terminated and its supervisor restarts it, instead of the whole app reaching the process-wide limit.
 *
 * Measured 2026-09-29: one engine indexing this entire repository peaked at 128 MB used heap (163 MB allocated).
 * 768 MB is six times that. MAX_LIVE_ENGINES (4) × 768 = 3 GB, leaving ~1 GB for this thread's own heap and the
 * sub-agent workers (SUBAGENT_WORKER_HEAP_MB each).
 */
export const ENGINE_WORKER_HEAP_MB = 768;

/** How long an engine worker gets to shut down on its own after its input closes, before it is terminated. */
const WORKER_SHUTDOWN_GRACE_MS = 3000;

/** Acknowledge handled engine output once this many bytes have piled up, or at the end of the current tick. */
const ACK_EVERY_BYTES = 64 * 1024;

/**
 * Run the engine as a worker thread inside this process — the monolith (record 64). It fits the supervisor's
 * `deps.spawn` contract, which the separate engine process it replaced also fitted, so the supervisor (phases,
 * heartbeat watchdog, generation fencing, crash journal) did not change with the host.
 *
 *   • The engine module is the same bundle; `workerData.bimaxEngineRoot` gives it its own working folder
 *     (src/engine/worker.folder.ts), because a worker cannot chdir.
 *   • Messages travel over a MessageChannel, one protocol message per port message (M3): the engine posts each
 *     outbound message as one JSON string, this side posts inbound messages as objects. No pipe, no line framing.
 *     This side acknowledges what it has handled; the engine lets at most a window of unacknowledged output out and
 *     queues the rest with its usual bounds (src/protocol/port.host.ts), so a stalled main thread cannot turn engine
 *     output into unbounded memory.
 *   • The worker's stdout and stderr are logs, never protocol, and go to engine.log.
 *   • An uncaught exception inside the engine emits 'error' (logged with its stack, reported like a process error)
 *     and ends only that worker. Closing our end of the port asks the engine to shut down; `kill('SIGTERM')` then
 *     terminates it after a grace period, `kill('SIGKILL')` at once — which interrupts even a busy loop.
 */
export function spawnEngineWorker(
  projectDir: string,
  extraEnv: Record<string, string>,
  cb: SpawnCallbacks,
  modulePath: string = resolveEngineModule(),
  embedded?: EmbeddedToolsBinding,
): EngineHandle {
  const startedAt = Date.now();
  const { logLine, closeLog } = openEngineLog(projectDir, `worker thread ${modulePath}`);
  logCapabilityPlan(logLine, extraEnv);

  const { port1: port, port2: enginePort } = new MessageChannel();
  const embeddedChannel = embedded ? new MessageChannel() : undefined;
  const closeEmbedded = embeddedChannel ? bindEmbeddedTools(embeddedChannel.port1, embedded!) : () => {};
  const shellPath = prewarmEnginePath();
  const waitForPath = resolvedPath === undefined;
  const env = engineModuleEnv(projectDir, extraEnv, modulePath);
  let jobs: ReturnType<NonNullable<typeof desktopJobs>['attach']> | undefined;
  let project: ReturnType<typeof projectServices.attach>;
  try {
    if (env.BIMAX_THREAD_ID && env.BIMAX_THREAD_ROOT === projectDir) jobs = desktopJobs?.attach(projectDir, env.BIMAX_THREAD_ID);
    project = projectServices.attach(projectDir, env, modulePath);
  } catch (error) {
    jobs?.close();
    closeEmbedded();
    port.close();
    closeLog();
    throw error;
  }
  const data: EngineWorkerData & { bimaxExtensionVault: ReturnType<typeof extensionWorkerCredentials> } = {
    bimaxEngineRoot: projectDir, bimaxEnginePort: enginePort, bimaxExtensionVault: extensionWorkerCredentials(),
    ...project?.data,
    ...(jobs ? { bimaxJobsPort: jobs.port, bimaxJobOwner: {
      thread: env.BIMAX_THREAD_ID, directory: jobs.directory, checkpoint: extraEnv.BIMAX_DESKTOP_RUN_CHECKPOINT,
    } } : {}),
    ...(embeddedChannel ? { bimaxEmbeddedTools: embedded!.tools, bimaxEmbeddedToolsPort: embeddedChannel.port2 } : {}) };
  const spawn = () => new Worker(waitForPath ? WAIT_FOR_ENGINE_PATH : modulePath, {
    eval: waitForPath,
    env,
    workerData: waitForPath ? { ...data, bootstrapModulePath: modulePath } : data,
    transferList: [enginePort, ...(jobs ? [jobs.port] : []), ...(embeddedChannel ? [embeddedChannel.port2] : []), ...(project ? [project.port] : [])],
    stdout: true, stderr: true,
    // Bound the young generation too: Node 24 otherwise adds ~192 MiB beyond the old-generation budget.
    resourceLimits: { maxOldGenerationSizeMb: ENGINE_WORKER_HEAP_MB, maxYoungGenerationSizeMb: 16 },
    name: 'Bimax Engine',
  });
  let worker: Worker;
  try { worker = spawn(); }
  catch (error) {
    jobs?.close();
    project?.close();
    closeEmbedded();
    port.close();
    closeLog();
    throw error;
  }
  const command = `worker thread ${worker.threadId} ${modulePath}`;
  const provenanceLaunchId = processProvenance.begin({
    pid: process.pid,
    executableBasename: path.basename(modulePath),
    cwdClass: 'project',
    argumentClasses: ['headless-agent-protocol'],
  });

  // Logs only: anything the engine prints is evidence, never protocol.
  const logStream = (stream: NodeJS.ReadableStream): (() => void) => {
    let buf = '';
    stream.on('data', (chunk: Buffer | string) => {
      buf += chunk.toString();
      // A diagnostic producer may never send a newline. Limit each
      // chunk passed to both destinations even for mixed lines.
      const limit = jobs ? 16_384 : Infinity;
      while (buf.length) {
        const newline = buf.slice(0, limit).indexOf('\n');
        if (newline < 0 && buf.length <= limit) break;
        const size = newline < 0 ? limit : newline;
        logLine(buf.slice(0, size));
        buf = buf.slice(size + (newline < 0 ? 0 : 1));
      }
    });
    return () => { if (buf) { logLine(buf); buf = ''; } };
  };
  const flushStdout = logStream(worker.stdout);
  const flushStderr = logStream(worker.stderr);

  let sequence = 0;
  let unacked = 0;
  let ackScheduled = false;
  let exited = false;
  if (waitForPath) void shellPath.then(value => { if (!exited) worker.postMessage(value); });
  const acknowledge = (): void => {
    ackScheduled = false;
    if (!unacked || exited) return;
    const bytes = unacked;
    unacked = 0;
    try { port.postMessage({ t: PORT_ACK, bytes, ...(jobs ? { sequence } : {}) } satisfies PortAck); } catch { /* the engine is gone */ }
  };
  port.on('message', (frame: unknown) => {
    if (typeof frame !== 'string') {
      logLine(`[app] dropped a non-string engine message (${typeof frame})`);
      cb.onMalformed(String(frame));
      return;
    }
    try {
      const msg = JSON.parse(frame);
      if (msg && typeof msg === 'object') cb.onMessage(msg as Record<string, unknown>);
      else cb.onMalformed(frame);
    } catch {
      logLine(`[app] dropped malformed message (${frame.length} chars)`);
      cb.onMalformed(frame);
    }
    // Handled: tell the engine it may send more — in bulk, not per message.
    sequence++;
    unacked += jobs ? Buffer.byteLength(frame) : frame.length;
    if (unacked >= ACK_EVERY_BYTES) acknowledge();
    else if (!ackScheduled) { ackScheduled = true; setImmediate(acknowledge); }
  });

  let graceTimer: NodeJS.Timeout | null = null;
  worker.on('error', (err: Error) => {
    // An uncaught exception or an out-of-heap: the worker ends after this, and 'exit' settles the launch.
    logLine(`[desktop] engine worker error after ${Date.now() - startedAt}ms: ${err.stack || err.message}`);
    if (!exited) cb.onError(err);
  });
  worker.on('exit', (code: number) => {
    if (exited) return;
    exited = true;
    jobs?.close();
    project?.close();
    closeEmbedded();
    if (graceTimer) clearTimeout(graceTimer);
    processProvenance.finish(provenanceLaunchId, { exitCode: code, signal: null });
    flushStdout();
    flushStderr();
    try { port.close(); } catch { /* already closed */ }
    logLine(`[desktop] engine worker exited after ${Date.now() - startedAt}ms: code ${code}`);
    closeLog();
    cb.onExit(code, null);
  });

  const terminate = (): void => { if (!exited) void worker.terminate().catch(() => undefined); };
  return {
    command,
    send: (msg) => { if (!exited) { try { port.postMessage(msg); } catch { /* the engine is gone */ } } },
    // Closing our end is the engine's signal to shut down (port.host.ts), as the end of stdin was.
    endStdin: () => { jobs?.stop(); closeEmbedded(); try { port.close(); } catch { /* already closed */ } },
    kill: (signal) => {
      jobs?.stop();
      closeEmbedded();
      if (exited) return;
      if (signal === 'SIGKILL') { terminate(); return; }
      // SIGTERM: the port is closed (endStdin, just before), so the engine is shutting itself down; stop waiting after
      // the grace period.
      if (!graceTimer) graceTimer = setTimeout(terminate, WORKER_SHUTDOWN_GRACE_MS);
    },
  };
}

/**
 * Start the engine for `projectDir`: a worker thread in this process, the only transport since record 64's M4.
 * Fits the supervisor's `deps.spawn` contract.
 */
export function spawnEngine(
  projectDir: string,
  extraEnv: Record<string, string>,
  cb: SpawnCallbacks,
  embedded?: EmbeddedToolsBinding,
): EngineHandle {
  return spawnEngineWorker(projectDir, extraEnv, cb, undefined, embedded);
}
