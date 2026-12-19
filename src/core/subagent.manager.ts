import { activeRunBudget } from './run.budget';
import { activeTokenRun } from './token.usage';
import { Worker } from 'worker_threads';
import * as path from 'path';
import { createHash, randomUUID } from 'node:crypto';
import { stateDir } from '../utils/state.dir';
import { FileClaims } from './file.claims';
import { reconcileWorker, recordWorker, retireWorker, workerMarker } from './worker.recovery';
import { existsSync, rmSync } from 'fs';
import { Logger } from '../utils/logger';
import { workerApprovals } from './worker.approval';
import { engineEvents } from '../engine/events';
import { FLOOR_ENV } from '../sandbox/exec.sandbox';
import { globalSubAgentBlackboard } from './subagent.blackboard';
import { getTracer } from '../telemetry/trace';
import { isolatedGitEnvironment, createWorktree, snapshotWorktree, settleWorktree, validateWorktree, WorktreeInfo, type WorktreeSnapshot } from './worktree.manager';

import { journalSubagent } from './subagent.journal';
import {
  resolveCapacityContext,
  runtimeConcurrentSubagentLimit,
  SubAgentCapacityCoordinator,
  SubAgentCapacityLease,
} from './subagent.capacity';
import { formatSubAgentResult, SubAgentResultEnvelope } from './subagent.result';
import { peerContext, teamText, type SubAgentTeam } from './subagent.context';
import { buildKeyPool } from '../engine/provider';
import { keyId } from '../credits/key.usage.ledger';

// Line-delimited sentinels the sub-agent SUBPROCESS (bun-compiled binary re-execing itself) writes to
// stdout, and the parent parses back into the same {type} messages a worker_thread posts. Shared with
// worker.entry.ts's runAsSubprocess so the two ends can never drift.
export const SUB_RESULT = '\x00BIMAX_SUB_RESULT\x00';
export const SUB_ERROR = '\x00BIMAX_SUB_ERROR\x00';
export const SUB_EVENT = '\x00BIMAX_SUB_EVENT\x00';
export const SUB_READY = '\x00BIMAX_SUB_READY\x00';
export const SUB_MEMORY = '\x00BIMAX_SUB_MEMORY\x00';

// The uniform surface both a Worker (Node dev/dist) and a child-process handle (bun binary) expose,
// so the spawn/timeout/settle logic below is identical for both transports.
interface WorkerHandle {
  on(event: 'message' | 'error' | 'exit', listener: (arg: any) => void): void;
  terminate(): void | Promise<number>;
  shareContext?(context: string): void;
  requestReport?(): void;
  postMessage?(message: unknown): void;
}

export interface SubAgentConfig {
  /** Parent-owned task identity and bounded user request. */
  team?: SubAgentTeam;
  /** Original project memory scope, even when tools run in an isolated worktree. */
  projectMemoryRoot?: string;
  /** Assigned at worker launch only. Kept out of recovery checkpoints. */
  preferredKeyId?: string;
  /** Frozen, host-admitted bot assignment; absent for ordinary sub-agent workers. */
  botRun?: import('../bots/worker.policy').BotAssignment;
  runBudget?: SharedArrayBuffer;
  workerDeadline?: number;
  tokenRunId?: string;
  agentType: string;
  prompt: string;
  cwd: string;
  parentMode: string;
  // What this agent is responsible for (paths/globs/topic) — its claim on the blackboard, used to
  // detect overlap with sibling agents and to show coverage in /subagents and the TUI panel.
  scope?: string;
  dependencies?: string[];
  // Model this sub-agent runs on. Unset = inherit the parent's configured model. Set per-spawn
  // (SpawnSubagentTool's `model` arg) or globally (config.subagentModel).
  model?: string;
  // Sandbox floor (BiMax v2): when set, the worker runs as an isolated autonomous episode —
  // Bash confined by the OS sandbox to this root with network denied, file tools' workspace
  // narrowed to it, net-facing tools not registered. Carried via the worker's own env copy.
  sandboxFloorRoot?: string;
  // Worktree isolation (the Cursor 2.0 / Claude Code pattern): the sub-agent runs in its own git
  // worktree + branch under .bimax/worktrees/, so parallel agents can't clobber each other's
  // edits. Auto-removed when the agent changed nothing; kept (and reported) when it did.
  isolation?: 'worktree';
  /** Coordinated writable assignments fail closed if their requested worktree cannot be created. */
  isolationRequired?: boolean;
  // Nesting depth of this agent in the tree: the main session is 0, its sub-agents are 1, theirs
  // are 2. Workers register SpawnSubagentTool only while depth < MAX_SUBAGENT_DEPTH, giving the
  // 3-level agent trees Claude Code ships (main + two nested layers).
  depth?: number;
  /** Stable link to the engine-owned outcome task this worker is executing. */
  outcomeTaskId?: string;
  /** Outcome session owning the assignment, so a late result cannot settle a different thread. */
  outcomeSessionId?: string;
  /** Shared cross-process capacity context inherited by nested workers and worktrees. */
  workerLimit?: number;
  capacityPath?: string;
  capacityRunId?: string;
  capacityLeaseId?: string;
  capacityParentLeaseId?: string;
  /** Durable identity of an already-created isolated checkout; used to resume crash-surviving edits. */
  recoveryWorktree?: WorktreeInfo;
  /** Previous worker id when this config was reconstructed from a crash checkpoint. */
  recoveryOf?: string;
}

/** Maximum nesting depth of the agent tree (main session = 0, so 3 ⇒ two nested worker layers). */
export const MAX_SUBAGENT_DEPTH = 3;

/**
 * The heap limit of one sub-agent worker, a MEMORY cap. In the monolith (record 64) every isolate in the app's
 * process shares one 4 GB V8 heap, so a sub-agent gets a bounded share: over it, that worker is terminated and its task
 * fails, instead of the whole app hitting the process-wide limit. An engine indexing this whole repository peaked at
 * 128 MB used heap; a sub-agent does less.
 */
export const SUBAGENT_WORKER_HEAP_MB = 384;

/**
 * Read a sub-agent's stdout sentinels and emit the messages a worker_thread would post. Shared by the subprocess and
 * the bundle-worker paths, so the two can never parse differently.
 */
function translateSentinels(stdout: NodeJS.ReadableStream, emitter: import('events').EventEmitter): void {
  let buf = '';
  // StringDecoder, not per-chunk toString(): a multibyte UTF-8 char split across two pipe
  // reads would otherwise decode to U+FFFD and corrupt the sub-agent's result text.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { StringDecoder } = require('string_decoder') as typeof import('string_decoder');
  const utf8 = new StringDecoder('utf8');
  stdout.on('data', (d: Buffer) => {
    buf += utf8.write(d);
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      try {
        if (line.startsWith(SUB_RESULT)) emitter.emit('message', { type: 'success', result: JSON.parse(line.slice(SUB_RESULT.length)).result });
        else if (line.startsWith(SUB_ERROR)) emitter.emit('message', { type: 'error', error: JSON.parse(line.slice(SUB_ERROR.length)).error });
        else if (line.startsWith(SUB_READY)) emitter.emit('message', { type: 'ready' });
        else if (line.startsWith(SUB_MEMORY)) emitter.emit('message', { type: 'memory_note', note: JSON.parse(line.slice(SUB_MEMORY.length)) });
        else if (line.startsWith(SUB_EVENT)) { const e = JSON.parse(line.slice(SUB_EVENT.length)); emitter.emit('message', { type: 'tool_event', subtype: e.subtype, call: e.call }); }
        // any other line is stray stdout — ignore it
      } catch { /* malformed sentinel line — ignore */ }
    }
  });
}

export class SubAgentManager {
  private stopping = new Set<string>();
  private activeWorkers = new Map<string, WorkerHandle>();
  private upstreamContext = '';
  private sentContexts = new Map<string, string>();
  private preferredKeys = new Map<string, string>();
  private workerScriptPath: string;
  // Extra Node args for the worker thread. In dev the engine runs from TypeScript source via `tsx`,
  // so the worker must load the tsx hooks to parse the .ts entry — otherwise `new Worker(...ts)`
  // throws "Cannot find module" / can't parse TS. Empty in prod (compiled .js needs no loader).
  private readonly workerExecArgv: string[];
  // True inside a `bun --compile` single binary (the shipped global install). There is no dist/ or
  // node_modules on disk there, so the worker can't be spawned from a filesystem path — it must be
  // the bun-EMBEDDED worker (see worker.target.bun.ts). Node dev/dist keep the compiled-.js path.
  private readonly isBun: boolean = !!(process as any).versions?.bun;
  // Set when a test passes an explicit worker script — that path always wins over bun-embedding.
  private readonly hasScriptOverride: boolean;
  // A sub-agent that hangs (stalled stream, infinite loop) must not block the parent
  // forever. Configurable; defaults to 10 minutes — generous for slow reasoning models.
  private readonly workerTimeoutMs: number;

  // opts is a test seam: production callers use the default worker entrypoint and timeout.
  constructor(opts?: { workerScriptPath?: string; timeoutMs?: number }) {
    // ALWAYS prefer a COMPILED worker entry. A worker thread does not reliably inherit a TypeScript
    // loader (tsx/ts-node) via execArgv across Node versions — passing `--import tsx` to the worker
    // fails to register the ESM hooks, which surfaced as "Cannot find package 'minimatch'" /
    // "Unknown file extension '.ts'" and killed EVERY sub-agent whenever the engine ran from source.
    // A plain .js worker under plain node needs no loader and just works.
    // Candidates: the sibling .js when we're already compiled (dist/core → dist/engine), and the dist
    // copy when running from source (src/core → ../../dist/engine). Fall back to the .ts entry + tsx
    // only if no compiled worker exists at all (pure-source checkout with no build).
    const compiledCandidates = [
      path.resolve(__dirname, '../engine/worker.entry.js'),
      path.resolve(__dirname, '../../dist/engine/worker.entry.js'),
    ];
    const compiledJs = compiledCandidates.find(existsSync);
    const tsPath = path.resolve(__dirname, '../engine/worker.entry.ts');
    this.hasScriptOverride = !!opts?.workerScriptPath;
    if (opts?.workerScriptPath) {
      this.workerScriptPath = opts.workerScriptPath;
      this.workerExecArgv = opts.workerScriptPath.endsWith('.ts') ? ['--import', 'tsx'] : [];
    } else if (compiledJs) {
      this.workerScriptPath = compiledJs;
      this.workerExecArgv = [];
    } else {
      this.workerScriptPath = tsPath;
      this.workerExecArgv = ['--import', 'tsx'];
    }
    this.workerTimeoutMs = opts?.timeoutMs ?? parseInt(process.env.BGW_WORKER_TIMEOUT_MS || '600000', 10);
  }

  // Choose the transport. Node dev/dist → a worker_thread (fast, shared address space). The
  // bun-compiled single binary → a CHILD PROCESS that re-execs the binary itself: worker_threads
  // in a bun --compile executable cannot resolve their dependencies (minimatch et al. aren't
  // bundled into the embedded worker), but a re-exec of the whole binary carries every dependency.
  private createHandle(taskId: string, config: SubAgentConfig, workerOpts: any): WorkerHandle {
    if (this.isBun && !this.hasScriptOverride) {
      if (config.runBudget) throw new Error('Shared run budgets require the desktop worker transport.');
      return this.spawnSubprocessHandle(config, workerOpts);
    }
    // The Bimax app names the engine bundle it started (BIMAX_ENGINE_MODULE). Run the sub-agent as that same
    // bundle in a worker thread, in sub-agent mode. Before this, the app's bundle had no worker.entry.js beside it,
    // so the packaged app fell through to the .ts entry (which cannot load there) and a development run picked up
    // whatever stale dist/engine/worker.entry.js was lying around (record 64, M1).
    const bundle = process.env.BIMAX_ENGINE_MODULE;
    if (bundle && !this.hasScriptOverride && existsSync(bundle)) {
      return this.spawnBundleWorkerHandle(bundle, config, workerOpts);
    }
    return new Worker(this.workerScriptPath, { ...workerOpts, execArgv: this.workerExecArgv });
  }

  /**
   * A sub-agent as a worker thread running the engine bundle itself with BIMAX_SUBAGENT_CONFIG: index.ts takes the
   * sub-agent path, gets the sub-agent's folder as its working folder (worker.folder.ts), and reports over the same
   * stdout sentinels the subprocess path uses — translated by the same code.
   */
  private spawnBundleWorkerHandle(bundle: string, config: SubAgentConfig, workerOpts: any): WorkerHandle {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { EventEmitter } = require('events') as typeof import('events');
    const env = { ...(workerOpts.env || process.env), BIMAX_SUBAGENT_CONFIG: JSON.stringify(config) };
    const worker = new Worker(bundle, {
      env, stdout: true, stderr: false,
      workerData: { bimaxEngineRoot: config.cwd || process.cwd(), runBudget: config.runBudget },
      // Bound the young generation too: Node 24 otherwise adds ~192 MiB beyond the old-generation budget.
    resourceLimits: { maxOldGenerationSizeMb: SUBAGENT_WORKER_HEAP_MB, maxYoungGenerationSizeMb: 16 },
    });
    const emitter = new EventEmitter();
    translateSentinels(worker.stdout, emitter);
    worker.on('message', message => {
      if (message?.type === 'worker_approval') emitter.emit('message', message);
    });
    worker.on('error', (e: Error) => emitter.emit('error', e));
    worker.on('exit', (code: number) => emitter.emit('exit', code ?? 0));
    return {
      on: (ev, fn) => { emitter.on(ev, fn); },
      terminate: () => worker.terminate(),
      postMessage: message => worker.postMessage(message),
      shareContext: context => worker.postMessage({ type: 'peer_context', context }),
    };
  }

  // Re-exec THIS binary with BIMAX_SUBAGENT_CONFIG set; index.ts detects it and runs the sub-agent
  // instead of the engine, streaming results back over stdout sentinels which we translate into the
  // same {type: 'success'|'error'|'tool_event'} messages a worker_thread would post.
  private spawnSubprocessHandle(config: SubAgentConfig, workerOpts: any): WorkerHandle {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { spawn } = require('child_process') as typeof import('child_process');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { EventEmitter } = require('events') as typeof import('events');
    const env = { ...(workerOpts.env || process.env), BIMAX_SUBAGENT_CONFIG: JSON.stringify(config) };
    const child = spawn(process.execPath, [], { env, stdio: [config.team ? 'pipe' : 'ignore', 'pipe', 'inherit'] });
    const emitter = new EventEmitter();
    if (child.stdout) translateSentinels(child.stdout, emitter);
    child.on('error', (e: Error) => emitter.emit('error', e));
    child.on('exit', (code: number | null) => emitter.emit('exit', code ?? 0));
    child.stdin?.on('error', () => { /* The worker exited before the next update. */ });
    return {
      on: (ev, fn) => { emitter.on(ev, fn); },
      terminate: () => { try { child.kill('SIGKILL'); } catch { /* best-effort */ } },
      requestReport: () => { child.stdin?.write(JSON.stringify({ type: 'report_request' }) + '\n'); },
      shareContext: context => { child.stdin?.write(JSON.stringify(context) + '\n'); },
    };
  }

  // The config each live task was spawned with — the recovery data the checkpoint persists.
  private spawnConfigs = new Map<string, SubAgentConfig>();

  private preferredKey(config: SubAgentConfig): string | undefined {
    if (!config.team || config.botRun || config.sandboxFloorRoot) return undefined;
    const pool = [...new Set(buildKeyPool().map(key => keyId(key.keyStr)))];
    if (pool.length < 2) return undefined;
    const assigned = new Set(this.preferredKeys.values());
    const inherited = config.preferredKeyId;
    return pool.find(id => id !== inherited && !assigned.has(id));
  }

  // Derive the outer bound from the manager's own clock, never a model
  // argument. The claim predates the watchdog so this cannot extend it.
  public reportDeadline(taskId: string, teamId: string): number | undefined {
    const claim = globalSubAgentBlackboard.active().find(c => c.taskId === taskId && c.teamId === teamId);
    return claim && this.activeWorkers.has(taskId) ? claim.startedAt + this.workerTimeoutMs : undefined;
  }

  // A typed control message, separate from untrusted peer text. Never
  // interrupt an isolated edit, a scheduled assignment or another team.
  public requestReport(taskId: string, teamId: string): void {
    const config = this.spawnConfigs.get(taskId);
    const worker = this.activeWorkers.get(taskId);
    if (!worker || !config?.team || config.team.id !== teamId ||
        config.isolation === 'worktree' || config.outcomeTaskId || config.botRun || config.sandboxFloorRoot) return;
    try {
      if (worker.requestReport) worker.requestReport();
      else worker.postMessage?.({ type: 'report_request' });
    } catch { /* worker already exited, its settlement still owns the result */ }
  }

  public updateUpstreamContext(context: string): void {
    if (context === this.upstreamContext) return;
    this.upstreamContext = context;
    this.shareTeamContext();
  }

  private shareTeamContext(): void {
    const claims = globalSubAgentBlackboard.all();
    for (const [id, worker] of this.activeWorkers) {
      const team = this.spawnConfigs.get(id)?.team;
      if (!team) continue;
      const snapshot = peerContext(claims, team.id, id, this.upstreamContext);
      if (this.sentContexts.get(id) === snapshot) continue;
      try {
        if (worker.shareContext) worker.shareContext(snapshot);
        else (worker as Worker).postMessage({ type: 'peer_context', context: snapshot });
        this.sentContexts.set(id, snapshot);
      } catch { /* A later board refresh can retry if this worker is still active. */ }
    }
  }

  /**
   * Snapshot the blackboard onto the event bus (so the /subagents view + TUI panel stay live)
   * AND checkpoint the agent tree to disk (so a crashed parent's swarm is recoverable).
   */
  private emitBoard(changed?: string): void {
    try { engineEvents.emit('subagent_update', globalSubAgentBlackboard.all()); } catch { /* best-effort */ }
    for (const claim of globalSubAgentBlackboard.active()) {
      if (claim.taskId!==changed) continue;
      const config=this.spawnConfigs.get(claim.taskId);
      if (!config || config.botRun) continue;
      try { recordWorker({claim,config}); }
      catch { Logger.warn('[SubAgentManager] Could not refresh the worker checkpoint.'); }
    }
    this.shareTeamContext();
  }

  public spawnWorker(
    taskId: string,
    config: SubAgentConfig,
    signal?: AbortSignal,
    recovery?: { originalPrompt: string; onCheckpointed: () => void },
  ): Promise<SubAgentResultEnvelope> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      // A queued request may lose its last slot when delegation is switched off.
      // Reject before creating a worktree or acquiring a CPU lease.
      if (config.workerLimit !== undefined && (!Number.isInteger(config.workerLimit) || config.workerLimit < 1)) {
        throw new Error('Worker launch disabled by the current limit.');
      }
      if (this.spawnConfigs.has(taskId)) throw new Error('Assignment already running.');
      // A recovery prefix belongs to one attempt, not the durable assignment.
      const prompt = recovery?.originalPrompt ?? config.prompt;
      const assignment = createHash('sha256').update(prompt.trim().replace(/\s+/g,' ')).digest('hex');
      if (config.team && globalSubAgentBlackboard.overlapping(config.scope || '(unscoped)').some(c =>
          c.taskId !== taskId && c.teamId===config.team?.id && c.assignment===assignment))
        throw new Error('An overlapping worker is already handling this assignment.');
      Logger.info(`[SubAgentManager] Spawning worker for task ${taskId} (Agent: ${config.agentType})`);

      // WS2.1 — lifecycle instrumentation. All timestamps are parent-side (message arrival),
      // so the journal adds zero overhead inside the worker. t0 is taken BEFORE worktree
      // creation so isolation cost lands in msToFirstEvent, where it belongs.
      const t0 = Date.now();
      let sawFirstEvent = false;
      let toolCallCount = 0;
      const journalFirstEvent = () => {
        if (sawFirstEvent) return;
        sawFirstEvent = true;
        journalSubagent({ taskId, phase: 'first_event', ms: Date.now() - t0 });
      };
      const journalSettled = (outcome: 'done' | 'failed' | 'timeout') =>
        journalSubagent({ taskId, phase: 'settled', outcome, ms: Date.now() - t0, toolCalls: toolCallCount });

      // Requested isolation is mandatory, including on recovery.
      const capacityRootCwd = config.recoveryWorktree?.repoRoot || config.cwd;
      if (!config.botRun && !config.sandboxFloorRoot) {
        config = { ...config, projectMemoryRoot: config.projectMemoryRoot || capacityRootCwd };
      }
      let worktree: WorktreeInfo | null = null;
      if (config.isolation === 'worktree') {
        if (config.recoveryWorktree) {
          if (!validateWorktree(config.recoveryWorktree) || config.cwd!==config.recoveryWorktree.path) {
            reject(new Error(`Checkpointed worktree for ${taskId} is missing or no longer matches its recorded branch; refusing to discard interrupted work.`));
            return;
          }
          worktree = config.recoveryWorktree;
          config = {
            ...config,
            cwd: worktree.path,
            ...(config.sandboxFloorRoot ? { sandboxFloorRoot: worktree.path } : {}),
          };
        } else {
          worktree = createWorktree(config.cwd, taskId);
        }
        if (!worktree) {
          reject(new Error(`Required worktree isolation could not be created for ${taskId}.`));
          return;
        }
        if (worktree) {
          config = {
            ...config,
            cwd: worktree.path,
            recoveryWorktree: worktree,
            ...(config.sandboxFloorRoot ? { sandboxFloorRoot: worktree.path } : {}),
          };
        }
      }
      const capacityContext = resolveCapacityContext(capacityRootCwd, config.capacityPath, config.capacityRunId);
      const hostLimit = runtimeConcurrentSubagentLimit();
      const selected = config.workerLimit ?? hostLimit;
      const limit = Math.min(hostLimit, selected);
      const capacity = new SubAgentCapacityCoordinator(capacityContext.path, limit);
      let capacityLease: SubAgentCapacityLease;
      try {
        capacityLease = capacity.acquire({
          taskId,
          runId: capacityContext.runId,
          parentLeaseId: config.capacityParentLeaseId,
        });
        config = {
          ...config,
          capacityPath: capacityContext.path,
          capacityRunId: capacityContext.runId,
          capacityLeaseId: capacityLease.id,
        };
      } catch (error: any) {
        const note = worktree && !config.recoveryOf ? settleWorktree(worktree).note : '';
        reject(new Error(`${error?.message || String(error)}${note ? `\n\n${note}` : ''}`));
        return;
      }
      let capacityReleased = false;
      const heartbeat = setInterval(() => {
        try { capacity.heartbeat(capacityLease.id); } catch { /* expiry remains the crash fallback */ }
      }, 10_000);
      heartbeat.unref?.();
      const releaseCapacity = () => {
        if (capacityReleased) return;
        capacityReleased = true;
        clearInterval(heartbeat);
        try { capacity.release(capacityLease.id); } catch { /* TTL reclaims it */ }
      };
      // Settle exactly once on whichever completion path fires first: remove the worktree when
      // the agent changed nothing, keep + describe it when it made edits/commits.
      const settleIsolation = (): string => {
        if (!worktree) return '';
        const info = worktree;
        worktree = null;
        try { return settleWorktree(info).note; } catch { return ''; }
      };
      const outsideOwnedScope = (changed: string[]): string[] => {
        if (!config.outcomeTaskId || changed.length === 0) return [];
        const owned = (config.scope || '').split(/[\s,;]+/)
          .map(value => value.trim().replace(/^\.\//, '').replace(/\/+$/, ''))
          .filter(Boolean);
        if (owned.some(s=>s==='*'||s==='.'||s.toLowerCase()==='repo')) return [];
        if (owned.length === 0) return changed;
        return changed.filter(file => !owned.some(scope => file === scope || file.startsWith(`${scope}/`)));
      };

      globalSubAgentBlackboard.prune();
      globalSubAgentBlackboard.register(taskId, config.agentType, config.scope || '', prompt, config.outcomeTaskId, config.team?.id);
      const { preferredKeyId: _inheritedKey, ...checkpointConfig } = { ...config, prompt };
      const claim=globalSubAgentBlackboard.active().find(c=>c.taskId===taskId)!;
      claim.assignment=assignment;
      claim.dependencies=config.dependencies?.slice(0,12).map(id=>id.slice(0,80));
      try {
        if (!config.botRun) recordWorker({claim,config:checkpointConfig});
        if (config.recoveryOf) {
          // Transfer ownership only after capacity, checkout and durable
          // replacement are secured. Nothing can run before this point.
          try { recovery?.onCheckpointed(); }
          catch (error) {
            retireWorker(taskId);
            throw error;
          }
          retireWorker(config.recoveryOf);
        }
      } catch (error) {
        globalSubAgentBlackboard.markFailed(taskId,'Worker checkpoint unavailable. No worker started.');
        releaseCapacity();
        if (!config.recoveryOf) settleIsolation();
        reject(error);
        return;
      }
      this.spawnConfigs.set(taskId, checkpointConfig);
      this.emitBoard();

      journalSubagent({
        taskId, phase: 'spawned', agentType: config.agentType,
        ...(config.model ? { model: config.model } : {}),
        ...(config.depth ? { depth: config.depth } : {}),
        ...(config.isolation ? { isolation: config.isolation } : {}),
      });

      // Sub-agent lifetime span (OTel GenAI invoke_agent). end() is idempotent, so the
      // timeout / error / exit paths can all settle it without coordination.
      const span = getTracer().startSpan(`invoke_agent ${config.agentType}`, {
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.agent.name': config.agentType,
        'bimax.subagent.task_id': taskId,
        ...(config.scope ? { 'bimax.subagent.scope': config.scope } : {}),
      });

      config.runBudget = activeRunBudget();
      config.workerDeadline = Date.now() + this.workerTimeoutMs;
      config.tokenRunId = activeTokenRun();
      const preferredKeyId = this.preferredKey(config);
      config = { ...config, preferredKeyId };
      const owner=randomUUID();
      const marker=workerMarker(taskId);
      const state = worktree ? path.join(path.dirname(marker),'state',owner) : process.env.BIMAX_STATE_DIR;
      const workerOpts = {
        workerData: config,
        env: {
          ...(worktree ? isolatedGitEnvironment() : process.env),
          BIMAX_WORKER_MEMORY_FILE:worktree && !config.botRun && !config.sandboxFloorRoot
            ? process.env.BIMAX_WORKER_MEMORY_FILE || path.join(stateDir('.breakglass', config.projectMemoryRoot),'memory','vectors.json') : '',
          BIMAX_WRITE_OWNER:owner,
          BIMAX_WRITE_MARKER:config.botRun ? '' : marker,
          BIMAX_WORKER_ISOLATED:worktree ? '1' : '',
          ...(worktree ? { BIMAX_THREAD_ROOT:worktree.path, WORKSPACE_ROOT:worktree.path,
            BIMAX_CWD:worktree.path, BIMAX_STATE_DIR:state } : {}),
          ...(config.sandboxFloorRoot ? { [FLOOR_ENV]:config.sandboxFloorRoot } : {}),
        },
      };
      const checkpointFailure = (error:string) => {
        if (config.botRun) return;
        const agent={claim:{...claim,status:'failed' as const,error,endedAt:Date.now()},config:checkpointConfig};
        try {
          const interruption=reconcileWorker(agent,true);
          if (worktree || interruption.uncertain || interruption.finding) recordWorker({...agent,interruption});
          else retireWorker(taskId);
        } catch { Logger.warn('[SubAgentManager] Interrupted worker checkpoint retained.'); }
      };
      let worker: WorkerHandle;
      try {
        worker = this.createHandle(taskId, config, workerOpts);
      } catch (error) {
        checkpointFailure(error instanceof Error ? error.message : String(error));
        globalSubAgentBlackboard.markFailed(taskId,error instanceof Error ? error.message : String(error));
        this.spawnConfigs.delete(taskId);
        this.emitBoard();
        releaseCapacity();
        reject(error);
        return;
      }

      this.activeWorkers.set(taskId, worker);
      const approvals = workerApprovals(config, decision => {
        if (this.activeWorkers.get(taskId) === worker) worker.postMessage?.(decision);
      });
      if (preferredKeyId) this.preferredKeys.set(taskId, preferredKeyId);
      this.shareTeamContext();

      // Watchdog: terminate and reject if the worker produces no result in time. Cleared
      // the moment the promise settles so a healthy worker never trips it.
      let settled = false;
      let stoppedReason: string | undefined;
      const stop = (reason:string) => {
        if (settled || stoppedReason) return;
        stoppedReason=reason;
        approvals.close();
        this.killWorker(taskId);
      };
      const cancel = () => stop('Sub-agent stopped with the parent turn.');
      const timeout = `Worker for task ${taskId} timed out after ${this.workerTimeoutMs}ms`;
      const timer = setTimeout(() => stop(timeout),this.workerTimeoutMs);

      const finalize = (fn: () => void) => {
        if (settled) return;
        settled = true;
        approvals.close();
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        this.activeWorkers.delete(taskId);
        this.sentContexts.delete(taskId);
        this.preferredKeys.delete(taskId);
        releaseCapacity();
        fn();
      };

      worker.on('message', (message) => {
        // Post-settlement guard: after a timeout (or any earlier terminal event) a late
        // success/error message must NOT re-write the board — it would flip a timed-out agent to
        // "done" or overwrite the real failure reason and fire a spurious board refresh.
        if (settled || stoppedReason || this.stopping.has(taskId) || signal?.aborted) return;
        if (message.type === 'worker_approval') {
          if (this.activeWorkers.get(taskId) === worker) approvals.receive(message);
          return;
        }
        if (message.type === 'memory_note') {
          if (config.team && typeof message.note === 'string') {
            globalSubAgentBlackboard.setMemoryNote(taskId, teamText(message.note, 320));
            this.emitBoard(taskId);
          }
          return;
        }
        // 'ready' = boot finished, about to make the first llm call. It's OUR overhead and precedes
        // any real work, so record it as its own phase and do NOT let it consume first_event.
        if (message.type === 'ready') {
          if (!settled) {
            // The worker now owns lease renewal. Stopping the parent heartbeat is important for
            // subprocesses: otherwise parent/child PIDs would race in the shared lease record.
            clearInterval(heartbeat);
            globalSubAgentBlackboard.setPhase(taskId, 'working');
            this.emitBoard(taskId);
            journalSubagent({ taskId, phase: 'ready', ms: Date.now() - t0 });
          }
          return;
        }
        journalFirstEvent(); // first substantive message — log, tool event, or immediate result
        if (message.type === 'success') {
          let changed: string[];
          let snapshot: WorktreeSnapshot | undefined;
          try {
            snapshot = worktree ? snapshotWorktree(worktree) : undefined;
            changed = snapshot?.files.map(f=>f.path) ?? [];
          } catch (error: any) {
            const detail = `Could not inspect coordinated worktree changes: ${error?.message || error}`;
            checkpointFailure(detail);
            globalSubAgentBlackboard.markFailed(taskId,detail);
            this.spawnConfigs.delete(taskId);
            this.emitBoard(taskId);
            span.end('error', detail);
            journalSettled('failed');
            const note = worktree ? 'Checkout retained for review at '+worktree.path : '';
            finalize(() => reject(new Error(`${detail}${note ? `\n\n${note}` : ''}`)));
            return;
          }
          const outside = outsideOwnedScope(changed);
          if (outside.length > 0) {
            const error = `Assignment changed files outside owned scope ${config.scope}: ${outside.join(', ')}`;
            checkpointFailure(error);
            globalSubAgentBlackboard.markFailed(taskId,error);
            this.spawnConfigs.delete(taskId);
            this.emitBoard(taskId);
            span.end('error', error);
            journalSettled('failed');
            const note = worktree ? 'Checkout retained for review at '+worktree.path : '';
            finalize(() => reject(new Error(`${error}${note ? `\n\n${note}` : ''}`)));
            return;
          }
          const rawResult = typeof message.result === 'string' ? message.result : JSON.stringify(message.result);
          const result: SubAgentResultEnvelope = {
            version: 1,
            taskId,
            outcomeTaskId: config.outcomeTaskId,
            agentType: config.agentType,
            report: rawResult,
            claimedScope: config.scope || '',
            observedChangedFiles: changed,
            startedAt: t0,
            endedAt: Date.now(),
            toolCalls: toolCallCount,
            ...(worktree && changed.length ? {
              isolation: {
                kind: 'worktree' as const,
                repoRoot: worktree.repoRoot,
                path: worktree.path,
                branch: worktree.branch,
                baseCommit: worktree.baseCommit,
                identity: worktree.identity,
                parentRef: worktree.parentRef,
                settled: snapshot,
                state: 'pending_integration' as const,
              },
            } : {}),
          };
          globalSubAgentBlackboard.markDone(taskId, formatSubAgentResult(result));
          if (!config.botRun) {
            try { retireWorker(taskId); } catch { Logger.warn('[SubAgentManager] Could not retire worker checkpoint.'); }
          }
          this.spawnConfigs.delete(taskId); // settled — no longer crash-recoverable
          this.emitBoard();
          span.end('ok');
          journalSettled('done');
          const note = settleIsolation();
          if (note) Logger.info(`[SubAgentManager] ${taskId}: ${note}`);
          finalize(() => resolve(result));
        } else if (message.type === 'error') {
          stop(String(message.error || 'Worker stopped without a report.'));
        } else if (message.type === 'log') {
          Logger.info(`[Worker ${taskId}] ${message.content}`);
        } else if (message.type === 'tool_event' && message.call) {
          // Only explicit public updates. Do not count them as calls or
          // inject them into another worker's context as a finding.
          if (message.subtype==='worker_notice') {
            if (config.team && typeof message.call==='string') {
              globalSubAgentBlackboard.setNotice(taskId,teamText(message.call,300));
              this.shareTeamContext();
            }
            return;
          }
          if (message.subtype === 'worker_progress') {
            if (typeof message.call === 'string') {
              globalSubAgentBlackboard.setProgress(taskId, teamText(message.call, 320));
              this.emitBoard(taskId);
            }
            return;
          }
          if (message.subtype === 'tool_progress') {
            engineEvents.emit('tool_progress', message.call);
            return;
          }
          // T3 — re-emit a sub-agent's tool activity on the main event bus, tagged so the UI nests
          // it under this spawn. Tag-and-forward only; never settles the spawn promise.
          if (message.subtype === 'tool_call') {
            globalSubAgentBlackboard.incTool(taskId);
            const tool = String(message.call.toolName || '').toLowerCase();
            const input = String(message.call.input || '').toLowerCase();
            const phase = /test|jest|vitest|pytest|cargo test|go test|typecheck|lint/.test(`${tool} ${input}`)
              ? 'testing'
              : /edit|write|delete|multiedit|symboledit/.test(tool)
                ? 'editing'
                : /search|grep|glob|read|graph|web|scout/.test(tool)
                  ? 'researching'
                  : 'working';
            globalSubAgentBlackboard.setPhase(taskId, phase);
            this.emitBoard(taskId); // one board refresh per new call, not per result
            toolCallCount++;
            journalSubagent({ taskId, phase: 'tool_call', tool: message.call.toolName, ms: Date.now() - t0 });
          }
          if (config.team && message.subtype==='tool_call_result' && message.call.status==='error') {
            globalSubAgentBlackboard.setNotice(taskId,teamText('Blocked '+message.call.toolName+': '+message.call.output,240));
            this.shareTeamContext();
          }
          const call = { ...message.call, parentId: taskId, agentLabel: config.agentType };
          engineEvents.emit(message.subtype === 'tool_call_result' ? 'tool_call_result' : 'tool_call', call);
        }
      });

      worker.on('error', err => {
        if (!settled) stoppedReason ??= err?.message || String(err);
      });
      worker.on('exit', (code) => {
        const stopped=this.stopping.delete(taskId);
        // Only the exit event proves the isolate can no longer write. Inspect
        // and release after exit, never while terminate() is still pending.
        if (existsSync(marker)) {
          try {
            const claims=state ? path.join(state,'.bimax','claims.json') : path.join(process.env.BIMAX_THREAD_ROOT || config.cwd,'.bimax','claims.json');
            if (existsSync(claims)) new FileClaims(path.dirname(path.dirname(claims)),claims).releaseStoppedWorker(owner);
          } catch { /* Retain rather than release an unverified owner. */ }
        }
        if (settled) {
          // Delete only the scratch state created for this successful isolated
          // worker. The checkout and private project memory have separate owners.
          if (state && config.isolation==='worktree' && claim.status==='done') {
            try { rmSync(state,{recursive:true,force:true}); } catch { /* retain on failure */ }
          }
          return;
        }
        const detail = stoppedReason || (stopped || signal?.aborted ? 'Sub-agent stopped with the parent turn.'
          : code===0 ? 'Worker stopped without returning a report.' : 'Worker stopped with exit code '+code);
        span.end('error',detail);
        checkpointFailure(detail);
        globalSubAgentBlackboard.markFailed(taskId,detail);
        this.spawnConfigs.delete(taskId);
        this.emitBoard();
        journalSettled(detail===timeout ? 'timeout' : 'failed');
        finalize(()=>reject(new Error(detail)));
      });
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
    });
  }

  public activeCount(): number {
    return this.activeWorkers.size;
  }

  public killWorker(taskId: string): void {
    const worker = this.activeWorkers.get(taskId);
    if (worker) {
      this.stopping.add(taskId);
      void worker.terminate();
      Logger.warn(`[SubAgentManager] Terminated worker for task ${taskId}`);
    }
  }

  public killAll(): void {
    for (const taskId of this.activeWorkers.keys()) this.killWorker(taskId);
  }
}

export const globalSubAgentManager = new SubAgentManager();
