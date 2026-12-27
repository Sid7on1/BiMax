// The Bimax engine's one and only entry point.
//
// THERE IS NO CLI ANY MORE. This file used to be two front doors in one: the engine the desktop
// boots, and a `commander` program with flags (-p print mode, --acp, `bimax mcp`, terminal themes)
// left over from the Go/Bubble Tea TUI that was archived on 2026-09-06. The TUI was the CLI; once it
// left, the flags were parsing arguments no front-end ever passed, and print mode, the ACP agent and
// the MCP graph server were reachable only through them. All of it now lives in
// ~/Developer/bimax-archive at its repo path, cmp-verified, not deleted.
//
// What boots this module, and nothing else does:
//   • the desktop app — a worker thread inside the app's process, handed a MessagePort to speak on (the monolith,
//     record 64). Since M4 (2026-09-30) that is the only way: the separate engine process that spoke NDJSON on
//     stdin/stdout is gone, and an engine started without the app's port stops at once and says why.
//   • itself — a one-shot sub-agent carrying BIMAX_SUBAGENT_CONFIG, or an offline evaluation
//     worker with no app transport, credentials, or live run state.
// Modes are selected by the host through worker data or environment, never argv.

// FIRST, before any other module runs: an engine hosted as a worker thread in the app's process (the monolith,
// record 64) gets a working folder of its own. Does nothing on the main thread (a sub-agent re-exec, a test).
import './engine/worker.folder';
import { isMainThread, workerData } from 'node:worker_threads';

// Buffer boot logs so they don't fight the front-end for stdout during boot
const bootLogs: string[] = [];
const originalConsoleLog = console.log;
const originalConsoleWarn = console.warn;
const originalConsoleError = console.error;

function startBootCapture() {
  console.log = (...args: any[]) => { bootLogs.push(args.join(' ')); };
  console.warn = (...args: any[]) => { bootLogs.push(`[WARN] ${args.join(' ')}`); };
  console.error = (...args: any[]) => { bootLogs.push(`[ERROR] ${args.join(' ')}`); };
}

// Start capturing IMMEDIATELY before imports trigger prints
startBootCapture();

import * as fs from 'fs';
import * as path from 'path';
import dotenv from 'dotenv';
import { stateDir } from './utils/state.dir';
import { redactSecrets } from './security/secret.scan';
import { loadGlobalEnv } from './engine/env.loader';
// Recorded evaluations run in a fresh isolate. They must not load the user's
// environment, the project's .env, the live host port or the provider container.
const offlineLab = !isMainThread && workerData?.bimaxOfflineLab === true;
// The desktop chooses the worker's bindings. A checkout's .env must not
// opt into a different session lifetime or disable index coordination.
const launch = {
  useSession: process.env.BIMAX_SESSION_CONTEXT === '1',
  threadId: process.env.BIMAX_THREAD_ID,
  threadRoot: process.env.BIMAX_THREAD_ROOT,
  coordinateIndex: !!process.env.BIMAX_THREAD_ROOT && process.env.BIMAX_INDEX_WRITER !== '0',
  shareIndex: !!workerData?.bimaxJobsPort && process.env.BIMAX_THREAD_ORIGIN === 'project' &&
    !process.env.BIMAX_STATE_DIR && process.env.BIMAX_ISOLATED_PROJECT !== '1' && process.env.BIMAX_UNATTENDED !== '1',
};
if (!offlineLab) {
  // Approval authority belongs to the desktop launch, never to a checkout's .env.
  const shiftKeys = ['BIMAX_UNATTENDED', 'BIMAX_SHIFT_BRANCH', 'BIMAX_SHIFT_REVIEW', 'BIMAX_SHIFT_CLI_REVIEW',
    'BIMAX_SHIFT_BUDGET_USD', 'BIMAX_SHIFT_UNTIL'];
  const shiftEnv = shiftKeys.map(key => process.env[key]);
  loadGlobalEnv();
  // A checkout cannot choose provider routing or pricing for an unattended run.
  if (shiftEnv[0] !== '1') dotenv.config();
  shiftKeys.forEach((key, i) => {
    const value = shiftEnv[i];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
}
// The egress perimeter goes up the instant the environment is readable and before any other module
// gets a chance to open a socket. It is what makes "nothing leaves the premises" a property of the
// process rather than a promise about sixteen call sites. See security/egress.perimeter.ts.
import { installEgressPerimeter } from './security/egress.perimeter';
installEgressPerimeter();
import { createContainer } from './core/container';
import { loadConfig } from './engine/config';
import { setCustomRoutingRules } from './engine/agentRouter';
import { engineEvents } from './engine/events';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { SessionContext } from './core/session.context';
import { setGlobalPatternStore, GenomePatternStore } from './genome/pattern.store';
import { setGlobalRecipeLoader, RecipeLoader } from './recipes/recipe.loader';
import { setContextManagerGraphStore } from './memory/context.manager';

// Sovereign mode is resolved BEFORE the container boots, so the very first request any subsystem
// makes is already governed. Resolving it later would leave a window in which a start-up probe
// (an update check, a telemetry handshake) leaves the premises before the mode is on — and a
// window is exactly what an air-gap claim cannot have. It reads BIMAX_SOVEREIGN /
// BIMAX_SOVEREIGN_ALLOW, which is where it always resolved from — the old --sovereign flags only
// ever set the same two values one layer higher up.
{
  const { isSovereign, sovereignAllowlist } = require('./security/sovereign');
  if (isSovereign()) {
    const { ledgerPath } = require('./security/egress.ledger');
    const allow = sovereignAllowlist();
    // Printed, not logged: an operator who asked for air-gap mode must be able to SEE that it took
    // effect, and the boot-log buffer is replayed too late to serve as confirmation.
    originalConsoleLog(
      `\n  SOVEREIGN MODE — external egress fails closed.\n` +
      `  Local: loopback + private LAN${allow.length ? ` + allowlist (${allow.join(', ')})` : ' (no allowlist)'}\n` +
      `  Shell: network denied at the kernel; refused outright where the OS cannot enforce it\n` +
      `  Ledger: ${ledgerPath()}   ·   /sovereign report for the audit trail\n`
    );
  }
}

// A crash note goes to Bimax's own log folder, scrubbed of keys. It used to be written to the working directory —
// the person's project folder — as `fatal-crash.log`, where nothing read it and it could land in their git status.
function writeCrashLog(msg: string): void {
  try {
    const dir = path.join(stateDir('.breakglass'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'fatal-crash.log'), new Date().toISOString() + ' ' + redactSecrets(msg) + '\n');
  } catch { /* the process is exiting either way; the message still reaches stderr below */ }
}

// 4. Graceful Boot Error Handling (API-006)
process.on('uncaughtException', (err) => {
  // A broken pipe means our reader — the desktop — closed stdout/stderr, i.e. it exited. That's a
  // normal shutdown, not a crash: leave quietly with no scary fatal-crash.log or CRITICAL CRASH banner.
  if ((err as NodeJS.ErrnoException).code === 'EPIPE') { process.exit(0); }

  const msg = `[FATAL] Uncaught Exception: ${err.message}\n${err.stack}`;
  writeCrashLog(msg);

  if (bootLogs.length > 0) {
    originalConsoleError(msg);
  } else {
    engineEvents.emit('message', { id: `crash-${Date.now()}`, role: 'assistant', content: `❌ **CRITICAL CRASH:** ${err.message}`, timestamp: new Date() });
  }
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  const msg = `[FATAL] Unhandled Rejection at: ${promise}, reason: ${reason}`;
  writeCrashLog(msg);
  if (bootLogs.length > 0) {
    originalConsoleError(msg);
  } else {
    engineEvents.emit('message', { id: `crash-${Date.now()}`, role: 'assistant', content: `❌ **UNHANDLED REJECTION:** ${reason}`, timestamp: new Date() });
  }
});

async function main() {
  if (offlineLab) {
    const { HarnessTuner } = await import('./mind/harness.tuner');
    await new HarnessTuner(workerData.bimaxEngineRoot).labPass();
    process.exit(0);
  }

  // Sub-agent SUBPROCESS mode: the engine re-execs itself with BIMAX_SUBAGENT_CONFIG to run a
  // sub-agent (worker_threads can't carry their deps inside a bundled engine; a full re-exec can).
  // Intercept before ANY engine boot — this process is a one-shot worker, not a front-end's engine.
  if (process.env.BIMAX_SUBAGENT_CONFIG) {
    const { runAsSubprocess } = await import('./engine/worker.entry');
    await runAsSubprocess();
    return;
  }

  // The engine speaks only over the port the app hands its worker (record 64, M4). Checked before config, storage or
  // indexing start: an engine started any other way stops having read no config and opened no store. (Loading the
  // modules above may already have created the empty `.breakglass/logs` folder — measured, nothing else.)
  const { engineWorkerPort } = await import('./protocol/port.host');
  const port = engineWorkerPort();
  if (!port) {
    originalConsoleError('[bimax] The engine runs only as a worker thread inside the Bimax app, which hands it a port to '
      + 'speak on (record 64). It was started without one, so it is stopping. To run it by hand, use '
      + '`npx electron app/scripts/verify-engine.js`.');
    process.exit(2);
  }

  // Honor the front-end's working directory BEFORE anything reads config or the graph. The engine's
  // own cwd is wherever it was spawned; the user's actual PROJECT is passed as BIMAX_CWD. This must
  // run before loadConfig(), or the project config (`<cwd>/.breakglass/config.json`) is read from
  // the wrong directory and cached — e.g. a repo's pinned model overriding the user's default.
  if (process.env.BIMAX_CWD) {
    try { process.chdir(process.env.BIMAX_CWD); } catch { /* keep current cwd on failure */ }
  }

  // The worker bootstrap, never a model argument or a command, supplies the binding.
  const context = launch.useSession
    ? new SessionContext(launch.threadId || randomUUID(), workerData.bimaxEngineRoot, engineEvents)
    : undefined;
  const cancel = () => context?.cancel();
  if (context) port.on('close', cancel);
  try {
    if (context && [process.cwd(), launch.threadRoot].some(root =>
      root && realpathSync(root) !== realpathSync(context.project.root))) {
      throw new Error('Engine and Thread folders disagree');
    }
    await boot(port, context);
  } finally {
    if (context) {
      port.off('close', cancel);
      // The protocol allows 1.5s for settlement. Leave headroom inside the
      // supervisor's 3s stop deadline even if a connector never disconnects.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([context.close(), new Promise<void>(resolve => {
        timer = setTimeout(resolve, 800);
      })]).finally(() => clearTimeout(timer));
    }
  }
  process.exit(0);
}

async function boot(port: import('./protocol/port.host').EnginePortLike, context?: SessionContext) {
  // Supervised launches see real startup phases on stdout instead of silence until `ready`.
  const { reportBootPhase } = await import('./protocol/boot.status');
  reportBootPhase('booting');

  reportBootPhase('loading_storage', context ? 'Thread session initialized' : undefined);
  const config = await loadConfig();
  if (config.customRoutingRules.length > 0) {
    setCustomRoutingRules(config.customRoutingRules);
  }

  if (context?.signal.aborted) return;
  const container = await createContainer(config, {
    session: context, coordinateIndex: launch.coordinateIndex, shareIndex: launch.shareIndex,
    projectControl: workerData.bimaxProjectControl,
  });
  if (context?.signal.aborted) return;
  const { governor, graphStore } = container;
  // A night shift (FL5) runs unattended: set by the Bimax app for that task only, in its isolated checkout.
  governor.mode = process.env.BIMAX_UNATTENDED === '1' ? 'unattended' : config.dangerouslySkipPermissions ? 'bypass' : 'interactive';

  // Wire genome pattern store, recipe loader, and graph store for context injection
  setGlobalPatternStore(new GenomePatternStore(process.cwd()));
  setGlobalRecipeLoader(new RecipeLoader(process.cwd()));
  if (graphStore) setContextManagerGraphStore(graphStore);

  // The import below evaluates the whole command/persona tree — on a cold page cache that is the longest silent
  // stretch of boot, so report it or the front-end shows a hang between the container and `ready`.
  reportBootPhase('loading_interface');
  const { startHeadless } = await import('./protocol/headless.entry');
  // One entry file, one boot, one place a fix lands: a second entry for a second host is how desktop.runtime.ts and
  // the two env builders once drifted, with the copy nobody ran quietly losing features the other had.
  if (!context?.signal.aborted) await startHeadless(container, config, { port, context });
}

main().catch((e) => {
  // Restore console in case of crash
  console.log = originalConsoleLog;
  console.warn = originalConsoleWarn;
  console.error = originalConsoleError;
  console.error('Fatal error:', e);
  process.exit(1);
});
