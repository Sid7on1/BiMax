import type { WorkerQueue } from '../../core/subagent.queue';
import { ToolDef, buildTool, BuiltTool } from '../tool.factory';
import { IGovernor } from '../../core/interfaces';
import { ToolRegistry } from '../tool.registry';
import { LlmAdapter } from '../../core/llm.adapter';
import { depthPolicy } from '../../context/depth';
import { WorkerReads } from '../../context/background.results';
import { getConfig } from '../../engine/config';
import { PersonaConfigLoader } from '../../engine/persona.config.loader';
import { Logger } from '../../utils/logger';
import { SubAgentManager, globalSubAgentManager, MAX_SUBAGENT_DEPTH } from '../../core/subagent.manager';
import { globalSubAgentBlackboard } from '../../core/subagent.blackboard';
import { engineEvents } from '../../engine/events';
import { MISSING_REPORT, PROVIDER_INTERRUPTED, SOURCE_HANDOFF } from '../../engine/worker.report';
import { createHash, randomUUID } from 'crypto';
import { getOutcomeManager, OutcomeManager } from '../../outcome/outcome.manager';
import {
  CAPACITY_LEASE_ENV,
  CAPACITY_PATH_ENV,
  CAPACITY_RUN_ENV,
  resolveCapacityContext,
  runtimeConcurrentSubagentLimit,
  SubAgentCapacityCoordinator,
} from '../../core/subagent.capacity';
import { formatSubAgentResult } from '../../core/subagent.result';
import { powerThrottleAdvice } from '../../governor/power.monitor';
import { teamText, type SubAgentTeam } from '../../core/subagent.context';

// The user's preference may lower the CPU ceiling, never raise the host's
// limit. Use the same value for discovery, scheduling and lease acquisition.
export function workerLimit(): number {
  try {
    const config = getConfig();
    if (config.subAgentsEnabled !== true) return 0;
    const limit = runtimeConcurrentSubagentLimit();
    const selected = config.maxSubAgents;
    return Number.isInteger(selected) ? Math.max(1, Math.min(limit, selected)) : limit;
  } catch { return 0; }
}

export function createSpawnSubagentTool(governor: IGovernor, registry: ToolRegistry, llmAdapter: LlmAdapter): BuiltTool {
  const tool = buildTool({
    name: 'SpawnSubagentTool',
    description: `Delegate independent work. Results arrive asynchronously. Use worktrees for concurrent edits.

Use it when work can genuinely run in parallel (independent sub-tasks across disjoint files) or when a big exploration would flood your own context. Do NOT use it for small sequential steps — doing those yourself is faster than a spawn round-trip.

# How to spawn well
- **Self-contained prompt:** Give the worker a clear assignment, relevant paths, constraints, and verification steps. It also gets the bounded user request, updates from peers on the same task, and access to the project's saved memory. Launch independent assignments before waiting for results.
- **Disjoint scopes:** Give each parallel sibling a \`scope\` that doesn't overlap the others. Coordinated writable overlaps are blocked unless isolated in worktrees; two agents on the same files waste time and require merge validation.
- **Outcome assignment:** When an outcome task graph is active, pass \`outcome_task_id\`. The engine checks dependencies, critical-path capacity, and edit-scope safety, then owns the task↔agent link.
- **Worktree when editing in parallel:** Set \`isolation: "worktree"\` whenever the sub-agent will EDIT files while siblings run — each gets its own git worktree + branch, so they can never clobber each other. Read-only agents don't need it.
- **Model:** By default the sub-agent inherits your model. Pass \`model\` to run it on a different one (e.g. a cheaper/faster model for bulk mechanical work, a heavier one for a gnarly refactor).
- **Asynchronous:** You get \`TASK_QUEUED\` immediately. Continue independent work while it runs. Later requests can include its status and unverified report. A launch or work in progress is not a finding. Don't spin-wait or re-spawn the same task.`,
    isDestructive: false,
    schema: {
      type: 'object',
      properties: {
        agentType: {
          type: 'string',
          enum: ['BiMax', 'Hermes', 'OpenCode', 'OpenClaw', ...Object.keys(PersonaConfigLoader.getAllPersonas())],
          description: 'Defaults to BiMax.'
        },
        prompt: {
          type: 'string',
          description: 'Self-contained task, paths, constraints and checks.'
        },
        scope: {
          type: 'string',
          description: 'Files or topic. Keep parallel scopes disjoint.'
        },
        isolation: {
          type: 'string',
          enum: ['worktree'],
          description: 'Returns changed worktree and branch for review.'
        },
        model: {
          type: 'string',
          description: 'Defaults to configured or parent model.'
        },
        outcome_task_id: {
          type: 'string',
          description: 'Use the ready ID from OutcomeTool(schedule) for coordinated work.'
        },
      },
      required: ['prompt']
    },
    execute: async (args: { agentType?: string, prompt: string, scope?: string, isolation?: 'worktree', model?: string, outcome_task_id?: string }, context?: any) => {
      // Default to a BiMax sub-agent (a copy of ourselves) — never a stray legacy persona.
      const agentType = args.agentType || 'BiMax';
      let runtimeLimit = workerLimit();
      if (runtimeLimit === 0) return 'Error: Sub-agents are off. Continue locally.';
      // Engine-owned cap: models cannot request an arbitrary fan-out.
      let scope = args.scope || '';
      let isolation = args.isolation;
      let outcomeManager: OutcomeManager | null = null;
      let outcomeTask = null;
      if (args.outcome_task_id) {
        try {
          outcomeManager = getOutcomeManager();
          outcomeTask = outcomeManager.task(args.outcome_task_id);
          if (!outcomeTask) return `Error: unknown outcome task ${args.outcome_task_id}. Run OutcomeTool(action:"schedule") for current task ids.`;
          scope = scope || outcomeTask.scope || '';
          // Every coordinated mutation is isolated, even when serial. Without an authoritative
          // worktree manifest the parent cannot prove what the worker changed or whether it was
          // actually integrated before accepting verification.
          isolation = outcomeTask.mutates ? 'worktree' : (isolation || outcomeTask.isolation);
          if (outcomeTask.mutates && !scope && isolation !== 'worktree') {
            return `Error: writable outcome task ${outcomeTask.id} needs a concrete scope or worktree isolation before parallel dispatch.`;
          }
          const schedule = outcomeManager.schedule(runtimeLimit);
          if (outcomeTask.mutates && (schedule?.parallelTasks || 0) > 1 && isolation !== 'worktree') {
            return `Error: ${outcomeTask.id} is part of a ${schedule?.parallelTasks}-way writable dispatch. Parallel edits require worktree isolation.`;
          }
        } catch (error: any) {
          return `Error: cannot bind outcome task: ${error?.message || String(error)}`;
        }
      }
      // Model resolution: per-spawn arg > config.subagentModel > inherit (worker loads config.model).
      const oneModel = process.env.BIMAX_DESKTOP_ONE_MODEL === '1';
      let model = oneModel ? '' : (args.model || '').trim();
      if (!model) {
        try {
          const config = await (await import('../../engine/config')).loadConfig();
          model = (oneModel ? config.model : config.subagentModel).trim();
        }
        catch { /* config optional — inherit */ }
      }
      runtimeLimit = workerLimit();
      if (!runtimeLimit) return 'Error: Sub-agents are off. Continue locally.';
      // Coordination: warn (don't block) if this scope collides with an already-running sibling, so
      // the orchestrator can re-partition instead of two agents grinding the same files.
      const collisions = globalSubAgentBlackboard.overlapping(scope);
      const unsafeCollision = collisions.length > 0 && outcomeTask?.mutates && isolation !== 'worktree';
      if (unsafeCollision) {
        return `Error: writable scope overlaps running sibling(s): ${collisions.map(c => `${c.agentType}[${c.scope}]`).join(', ')}. Repartition the task or use worktree isolation.`;
      }
      const team = context?.subAgentTeam as SubAgentTeam | undefined;
      const assignment = createHash('sha256').update(args.prompt.trim().replace(/\s+/g,' ')).digest('hex');
      const duplicate = team && globalSubAgentBlackboard.active().find(c=>c.teamId===team.id &&
        (outcomeTask ? c.outcomeTaskId===outcomeTask.id : c.assignment===assignment &&
          (collisions.includes(c) || (!scope && c.scope==='(unscoped)'))));
      if (duplicate) return 'Assignment already running or queued as '+duplicate.taskId+'. No second worker started.';
      const queue = context?.workerQueue as WorkerQueue | undefined;
      const waiting = !outcomeTask && queue?.hasSpace && tool.canQueue?.(team?.id) && tool.availableSlots?.() === 0;
      // Hard cap — NOT model-controllable. Keeping this as a constant (not an arg) prevents
      // the model from passing maxSubAgents:100 and spawning 100 worker threads.
      if (!waiting && globalSubAgentManager.activeCount() >= runtimeLimit) {
        return `Error: Concurrent sub-agent limit reached (${runtimeLimit}). Wait for running sub-agents to finish before spawning more.`;
      }

      // Phase 3a power-aware soft backoff: on battery / thermal throttle, serialize fan-out under a
      // reduced effective ceiling (never below 1). This is advisory — it caps *parallel* spawns so a
      // long unattended run doesn't drain the battery or cook the CPU; sequential work still proceeds
      // once a running sub-agent finishes. Reads cached power state (no I/O on this path).
      const powerAdvice = powerThrottleAdvice();
      if (!waiting && powerAdvice.level !== 'none'
        && globalSubAgentManager.activeCount() >= powerAdvice.maxConcurrentSubagents) {
        return `Deferred (power-aware backoff): ${powerAdvice.reason}. Holding parallel sub-agents at ${powerAdvice.maxConcurrentSubagents} while unplugged/throttled — let a running sub-agent finish, or do this work sequentially yourself. Override with BIMAX_POWER_AWARE=off.`;
      }

      const currentCwd = context?.cwd || process.cwd();
      const parentMode = (governor as any).mode; // Pass the permission bridge
      const capacityContext = resolveCapacityContext(currentCwd);
      process.env[CAPACITY_PATH_ENV] = capacityContext.path;
      process.env[CAPACITY_RUN_ENV] = capacityContext.runId;
      try {
        const globalActive = new SubAgentCapacityCoordinator(capacityContext.path).active().length;
        if (!waiting && globalActive >= runtimeLimit) {
          return `Error: Global sub-agent limit reached (${runtimeLimit}) across the nested agent tree. Wait for a running assignment to finish.`;
        }
      } catch (error: any) {
        return `Error: ${error?.message || String(error)}`;
      }

      // Nesting: this process's own depth is 0 in the main session; inside a worker it was set
      // (thread-local env) by worker.entry.ts. The child is one level deeper, hard-capped so a
      // runaway model can't fork-bomb an unbounded tree.
      const myDepth = Number(process.env.BIMAX_SUBAGENT_DEPTH || '0');
      if (myDepth + 1 >= MAX_SUBAGENT_DEPTH) {
        return `Error: Maximum agent-tree depth (${MAX_SUBAGENT_DEPTH} levels) reached — this agent cannot spawn deeper. Do the work directly.`;
      }

      const taskId = `subagent-${randomUUID()}`;
      const outcomeSessionId = outcomeManager?.activeSessionId() || '';

      if (outcomeManager && outcomeTask) {
        try { outcomeManager.assignTask(outcomeTask.id, taskId, runtimeLimit); }
        catch (error: any) { return `Error: scheduler rejected ${outcomeTask.id}: ${error?.message || String(error)}`; }
      }

      const assignmentPrompt = outcomeTask
        ? `${args.prompt}\n\nENGINE ASSIGNMENT\n- Outcome task: ${outcomeTask.id} — ${outcomeTask.title}\n- Owned scope: ${scope || '(read-only/unscoped)'}\n- Acceptance criteria: ${outcomeTask.criterionIds.join(', ') || 'report concrete verification evidence'}\nWork persistently until this bounded assignment is complete. Return exact changed files, commands/checks run, results, gaps, and blockers. Your report is not trusted completion evidence; the parent will verify it independently.`
        : args.prompt;

      // An isolated worker already forwards its tool results to this parent.
      // Use those observations too, but never interrupt an isolated task.
      const reads = team && context?.onWorkerLaunch && !outcomeTask
        ? new WorkerReads(taskId, scope, isolation === 'worktree') : undefined;
      const observation: import('../../context/background.results').WorkerObservation = {
        reads,
        status: 'running', scope,
        get deadline() { return reads && team ? globalSubAgentManager.reportDeadline(taskId, team.id) : undefined; },
        requestReport: reads && !reads.isolated && team
          ? () => globalSubAgentManager.requestReport(taskId, team.id) : undefined,
        get started() { return globalSubAgentBlackboard.active().some(claim => claim.taskId === taskId && claim.toolCalls > 0); },
      };
      context?.onWorkerLaunch?.(observation);
      const launch = () => globalSubAgentManager.spawnWorker(taskId, {
        agentType,
        prompt: assignmentPrompt,
        ...(team ? { team: { id: team.id, request: teamText(team.request, 2200) } } : {}),
        ...(context?.projectMemoryRoot ? { projectMemoryRoot: context.projectMemoryRoot } : {}),
        ...(context?.preferredSubAgentKeyId ? { preferredKeyId: context.preferredSubAgentKeyId } : {}),
        cwd: currentCwd,
        parentMode: parentMode,
        scope,
        depth: myDepth + 1,
        workerLimit: Math.min(runtimeLimit, workerLimit()),
        capacityPath: capacityContext.path,
        capacityRunId: capacityContext.runId,
        ...(process.env[CAPACITY_LEASE_ENV] ? { capacityParentLeaseId: process.env[CAPACITY_LEASE_ENV] } : {}),
        ...(outcomeTask ? { outcomeTaskId: outcomeTask.id, dependencies: outcomeTask.dependsOn } : {}),
        ...(outcomeSessionId ? { outcomeSessionId } : {}),
        ...(model ? { model } : {}),
        ...(isolation === 'worktree' ? { isolation: 'worktree' as const } : {}),
        ...((team || outcomeTask?.mutates) && isolation === 'worktree' ? { isolationRequired: true } : {}),
      }, context?.signal);
      if (waiting) {
        globalSubAgentBlackboard.register(taskId, agentType, scope, args.prompt, undefined, team?.id);
        const ticket=globalSubAgentBlackboard.active().find(c=>c.taskId===taskId);
        if (ticket) ticket.assignment=assignment;
        globalSubAgentBlackboard.setPhase(taskId, 'queued');
        engineEvents.emit('subagent_update', globalSubAgentBlackboard.all());
      }
      // Recheck the live policy before admission. The manager still acquires
      // the shared lease and creates the requested isolated checkout itself.
      const job = waiting && queue ? queue.admit(context?.signal, () => {
        if (workerLimit() === 0 || (governor as any).mode !== parentMode) return -1;
        return tool.availableSlots?.() ?? 0;
      }, launch) : launch();
      if (reads) engineEvents.on('tool_call_result', reads.record);
      observation.settled = job.then(result => {
        Logger.info(`[SpawnSubagentTool] Sub-agent ${taskId} finished successfully.`);
        // Surface the result instead of discarding it (the prior code only logged). Posted as a
        // system message so it's visible to the user and captured in the transcript.
        const text = formatSubAgentResult(result);
        observation.status = 'done';
        observation.partial = result.report.trimStart().startsWith(SOURCE_HANDOFF);
        const limit = depthPolicy(context?.contextDepth).worker;
        observation.result = text.length <= limit ? text : text.slice(0, limit / 2 - 20)
          + '\n[… report excerpt …]\n' + text.slice(-limit / 2 + 20);
        if (outcomeManager && outcomeTask) {
          try { outcomeManager.settleAssignmentForSession(outcomeSessionId, outcomeTask.id, taskId, true, result); } catch { /* surfaced by task state */ }
        }
        engineEvents.emit('message', {
          id: `subagent-result-${taskId}`,
          role: 'system',
          level: observation.partial ? 'info' : 'success',
          content: observation.partial ? 'Sub-agent returned source excerpts without an independent assessment.' :
            `✓ Sub-agent ${agentType} (${taskId}) finished:\n\n${text.slice(0, 4000)}`,
          timestamp: new Date(),
        });
      }).catch(err => {
        const cancelled = waiting && globalSubAgentBlackboard.active().some(c => c.taskId === taskId && c.phase === 'queued');
        if (cancelled) {
          globalSubAgentBlackboard.markFailed(taskId, 'Assignment did not start.');
          engineEvents.emit('subagent_update', globalSubAgentBlackboard.all());
        }
        const timedOut = err.message?.startsWith(`Worker for task ${taskId} timed out after `);
        observation.status = 'failed';
        observation.failure = timedOut ? 'timeout' : err.message === PROVIDER_INTERRUPTED ? 'provider'
          : err.message === MISSING_REPORT ? 'missing' : 'interrupted';
        if (outcomeManager && outcomeTask) {
          try { outcomeManager.settleAssignmentForSession(outcomeSessionId, outcomeTask.id, taskId, false, err.message); } catch { /* surfaced by task state */ }
        }
        if (cancelled) Logger.info(`[SpawnSubagentTool] Queued assignment ${taskId} did not start: ${err.message}`);
        else Logger.error(`[SpawnSubagentTool] Sub-agent ${taskId} failed: ${err.message}`);
        // A worker result belongs to its launch. An error-level chat message
        // would also turn a completed parent answer into a failed turn.
        engineEvents.emit('message', {
          id: `subagent-result-${taskId}`,
          role: 'system',
          level: 'info',
          payload: { workerFailure: { activityId: context?.workerActivityId, notStarted: !!cancelled } },
          content: cancelled ? 'Queued assignment did not start.' : timedOut ? 'Sub-agent timed out before returning a report.'
            : observation.failure === 'provider' ? PROVIDER_INTERRUPTED : 'Sub-agent stopped without returning a report.',
          timestamp: new Date(),
        });
      }).finally(() => {
        if (reads) engineEvents.off('tool_call_result', reads.record);
      });

      const overlapNote = collisions.length > 0
        ? ` ⚠ isolated scope overlaps sibling(s): ${collisions.map(c => `${c.agentType}[${c.scope}]`).join(', ')} — parent merge validation is required.`
        : '';
      if (waiting) return `TASK_QUEUED: Sub-agent ${agentType} is waiting for a worker slot this turn as ${taskId}.`;
      return `TASK_QUEUED: Sub-agent ${agentType} spawned${outcomeTask ? ` for ${outcomeTask.id}` : ''}${scope ? ` (scope: ${scope})` : ''}${model ? ` on ${model}` : ''}${isolation === 'worktree' ? ' in an isolated git worktree' : ''} as ${taskId}.${overlapNote}`;
    }
  }, governor);
  tool.disabledReason = () => workerLimit() === 0 ? 'Sub-agents are off. Continue locally.' : undefined;
  tool.canQueue = teamId => !!teamId && workerLimit() > 0 && !Number(process.env.BIMAX_SUBAGENT_DEPTH || '0') &&
    globalSubAgentBlackboard.active().some(c => c.teamId === teamId && c.phase !== 'queued');
  tool.availableSlots = () => {
    if (Number(process.env.BIMAX_SUBAGENT_DEPTH || '0') + 1 >= MAX_SUBAGENT_DEPTH) return 0;
    const limit = workerLimit();
    const advice = powerThrottleAdvice();
    const local = (advice.level === 'none' ? limit : Math.min(limit, advice.maxConcurrentSubagents))
      - globalSubAgentManager.activeCount();
    if (local <= 0) return 0;
    // Only read a host-supplied ledger during discovery. Never probe an
    // arbitrary project's state files merely to render the tool list.
    const path = process.env[CAPACITY_PATH_ENV];
    return path ? Math.min(local, new SubAgentCapacityCoordinator(path, limit).available()) : local;
  };
  return tool;
}
