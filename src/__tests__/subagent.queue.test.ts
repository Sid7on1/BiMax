import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerQueue } from '../core/subagent.queue';
import { globalSubAgentBlackboard as board } from '../core/subagent.blackboard';
import { globalSubAgentManager as manager } from '../core/subagent.manager';
import * as config from '../engine/config';
import { createSpawnSubagentTool } from '../tools/implementations/spawn.tool';
import { ToolRegistry } from '../tools/tool.registry';

describe('sub-agent admission within a single parent turn', () => {
  let cwd: string;
  let queue: WorkerQueue;
  let settings: config.EngineConfig;
  const governor = { approveTaskExecution: async () => {}, mode: 'default' };
  function tool() { return createSpawnSubagentTool(governor as any, new ToolRegistry(), {} as any); }
  function submit(scope: string) {
    return tool().execute({ scope, prompt: 'Inspect ' + scope, isolation: 'worktree' },
      { cwd, workerQueue: queue, subAgentTeam: { id: 'team', request: 'inspect' } });
  }
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'bimax-queue-'));
    jest.replaceProperty(process, 'env', { ...process.env, BIMAX_AGENT_CAPACITY_PATH: join(cwd, 'capacity.json'),
      BIMAX_SUBAGENT_DEPTH: '0', BIMAX_MAX_CONCURRENT_SUBAGENTS: '1', BIMAX_POWER_AWARE: 'off' });
    queue = new WorkerQueue();
    settings = { ...config.DEFAULTS, subAgentsEnabled: true, maxSubAgents: 1 };
    jest.spyOn(config, 'getConfig').mockReturnValue(settings);
    jest.spyOn(config, 'loadConfig').mockResolvedValue(settings);
    board.clear();
    board.register('first', 'BiMax', 'one', 'first', undefined, 'team');
    jest.spyOn(manager, 'activeCount').mockReturnValue(1);
    jest.spyOn(manager, 'spawnWorker').mockImplementation(async (id, child) => {
      board.register(id, child.agentType, child.scope!, child.prompt, undefined, child.team?.id);
      board.markDone(id, 'done');
      return { version: 1, taskId: id, agentType: child.agentType, report: 'done', claimedScope: child.scope!,
        observedChangedFiles: [], startedAt: 1, endedAt: 2, toolCalls: 0 };
    });
    governor.mode = 'default';
  });
  afterEach(() => {
    queue.close();
    board.clear();
    jest.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  });

  it('queues two siblings at a one-worker CPU cap and preserves worktree isolation on admission', async () => {
    expect(tool().canQueue?.('team')).toBe(true);
    expect(tool().canQueue?.('another')).toBe(false);
    for (const scope of ['two', 'three']) expect(await submit(scope)).toContain('waiting for a worker slot');
    expect(await submit('two')).toContain('already running or queued');
    expect(board.active().filter(c => c.phase === 'queued').map(c => c.scope)).toEqual(['two', 'three']);
    expect(manager.spawnWorker).not.toHaveBeenCalled();
    board.markDone('first', 'ready');
    jest.mocked(manager.activeCount).mockReturnValue(0);
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(jest.mocked(manager.spawnWorker).mock.calls.map(([, child]) => child.scope)).toEqual(['two', 'three']);
    for (const [, child] of jest.mocked(manager.spawnWorker).mock.calls)
      expect(child).toMatchObject({ isolation: 'worktree', isolationRequired: true, workerLimit: 1, parentMode: 'default' });
    expect(board.active()).toHaveLength(0);
  });

  it.each(['off', 'turn ended', 'permission changed'])('does not launch stale assignments after %s', async reason => {
    expect(await submit('two')).toContain('waiting for a worker slot');
    if (reason === 'off') settings.subAgentsEnabled = false;
    if (reason === 'turn ended') queue.close();
    if (reason === 'permission changed') governor.mode = 'plan';
    jest.mocked(manager.activeCount).mockReturnValue(0);
    await new Promise(resolve => setTimeout(resolve, 650));
    expect(manager.spawnWorker).not.toHaveBeenCalled();
    expect(board.active().map(c => c.scope)).toEqual(['one']);
    if (reason === 'off') {
      expect(tool().availableSlots?.()).toBe(0);
      expect(tool().disabledReason?.()).toContain('Sub-agents are off');
      expect(await submit('three')).toContain('Sub-agents are off');
    }
  });

  it('bounds pending work and drops every waiting ticket on abort', async () => {
    const stop = new AbortController();
    const launch = jest.fn(async () => 'done');
    const pending = Array.from({ length: 4 }, () => queue.admit(stop.signal, () => 0, launch));
    expect(queue.hasSpace).toBe(false);
    await expect(queue.admit(stop.signal, () => 1, launch)).rejects.toThrow('unavailable');
    stop.abort();
    await Promise.allSettled(pending);
    expect(launch).not.toHaveBeenCalled();
    expect(queue.hasSpace).toBe(true);
  });
});
