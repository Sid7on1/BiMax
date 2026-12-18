import { BreakerOpen } from '../core/circuit-breaker';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApiKeyManager } from '../credits/api.key.manager';
import { MemoryKeyUsageStore, keyId } from '../credits/key.usage.ledger';
import { AgentLoop } from '../core/agent.loop';
import { RunState } from '../core/agent.run.state';
import { capabilitiesFor } from '../core/capabilities';
import type { IGovernor } from '../core/interfaces';
import { LlmAdapter } from '../core/llm.adapter';
import type { LLMProvider, Message } from '../core/llm.provider';
import { SubAgentCapacityCoordinator } from '../core/subagent.capacity';
import * as engineConfig from '../engine/config';
import { createSpawnSubagentTool, workerLimit } from '../tools/implementations/spawn.tool';
import { createReadFileTool } from '../tools/implementations/file.tool';
import { createEditFileTool } from '../tools/implementations/edit.tool';
import { createToolSearchTool } from '../tools/implementations/toolsearch.tool';
import { ToolRegistry } from '../tools/tool.registry';

const governor = { approveTaskExecution: async () => {} } as unknown as IGovernor;
let cwd: string;
beforeEach(() => {
  cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-round-')));
});
afterEach(() => {
  jest.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

function pool() {
  let now = 1_000_000_000;
  const keys = ['a', 'b'].map((name) => ({ keyStr: name.repeat(20), provider: 'nvidia', rpm: 5 }));
  const manager = new ApiKeyManager(keys, { now: () => now, store: new MemoryKeyUsageStore() });
  return {
    manager,
    advance: () => {
      now += 13000;
    },
  };
}

test('a cache hit stays on the same healthy route only for this turn and yields to cooldown', async () => {
  const { manager, advance } = pool();
  const toolTurn = {};
  const first = await manager.acquire({ toolTurn });
  manager.rememberPrefix(toolTurn, first, 20000, 19000);
  advance();
  expect((await manager.acquire({ toolTurn })).idx).toBe(first.idx);
  advance();
  expect((await manager.acquire({ toolTurn: {} })).idx).not.toBe(first.idx);
  manager.reportKeyResult(first.idx!, 429, 30);
  advance();
  expect((await manager.acquire({ toolTurn })).idx).not.toBe(first.idx);
});

test.each(['low hit', 'slower', 'warm', 'removed'])('prefix preference respects %s', async (mode) => {
  const { manager, advance } = pool();
  const toolTurn = {};
  const first = await manager.acquire({ toolTurn });
  manager.rememberPrefix(toolTurn, first, 30000, mode === 'low hit' ? 128 : 25000);
  if (mode === 'slower') {
    manager.reportKeyLatency(first.idx!, 15000);
    manager.reportKeyLatency(1 - first.idx!, 200);
  }
  if (mode === 'removed') manager.setKeys([{ keyStr: 'replacement-123456789', provider: 'nvidia' }]);
  if (mode !== 'warm') advance();
  expect((await manager.acquire({ toolTurn })).keyStr).not.toBe(first.keyStr);
});

test('separate reasoning usage preserves text and output budget without enabling unsupported controls', async () => {
  const { manager } = pool();
  const model = 'minimaxai/minimax-m3.1-flash';
  expect(capabilitiesFor('nvidia', model)).toMatchObject({
    reportsReasoningTokens: true,
    plainContent: true,
    reasoningEffortKnob: false,
  });
  const adapter = new LlmAdapter(manager);
  adapter.applyConfig({ model, reasoningEffort: 'high' });
  const requests: { max_tokens?: number; max_completion_tokens?: number; reasoning_effort?: string }[] = [];
  const client = {
    chat: {
      completions: {
        create: async (req: (typeof requests)[number]) => {
          requests.push(req);
          return (async function* () {
            yield { choices: [{ delta: { content: 'Evidence ' } }] };
            yield { choices: [{ delta: { content: 'retained.' }, finish_reason: 'stop' }] };
            yield {
              choices: [],
              usage: {
                prompt_tokens: 2000,
                prompt_tokens_details: { cached_tokens: 1536 },
                completion_tokens: 100,
                completion_tokens_details: { reasoning_tokens: 95 },
              },
            };
          })();
        },
      },
    },
  };
  jest.spyOn(adapter as unknown as { createClient: () => typeof client }, 'createClient').mockReturnValue(client);
  const events = [];
  const toolTurn = {};
  const observe = jest.spyOn(manager, 'rememberPrefix');
  for await (const e of adapter.chat([{ role: 'user', content: 'Inspect' }], { toolTurn, maxTokens: 4096 }))
    events.push(e);
  expect(
    events
      .filter((e) => e.type === 'token')
      .map((e) => e.text)
      .join(''),
  ).toBe('Evidence retained.');
  expect(observe).toHaveBeenCalledWith(toolTurn, expect.objectContaining({ provider: 'nvidia' }), 2000, 1536);
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toHaveProperty('reasoning_effort');
  expect(requests[0].max_tokens ?? requests[0].max_completion_tokens).toBe(4096);
});

test('a new native definition appears once and never reorders the stable tools or drops a changed contract', async () => {
  const tools = new ToolRegistry();
  const late = { ...createReadFileTool(governor), name: 'ExtraInspectionTool' };
  tools.register(late);
  tools.register(createReadFileTool(governor));
  const search = createToolSearchTool(governor, tools);
  tools.register(search);
  const st = new RunState({} as LLMProvider, 5);
  const schemas = () => {
    const items = tools.getSchemas({ mode: 'smart' });
    st.orderSchemas(items);
    return items;
  };
  const before = schemas();
  const content = await search.execute({ query: 'select:ExtraInspectionTool' });
  const after = schemas();
  expect(after.slice(0, before.length)).toEqual(before);
  const messages: Message[] = [
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'find', type: 'function', function: { name: 'ToolSearchTool', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'find', content },
  ];
  const reduced = st.shareToolDefinitions(messages, after);
  expect(reduced[1].content).toContain(late.name);
  expect(reduced[1].content).not.toContain('input_schema');
  expect(st.shareToolDefinitions(messages, before)).toBe(messages);
  late.description += ' changed';
  expect(st.shareToolDefinitions(messages, schemas())).toBe(messages);
  expect(messages[1].content).toContain('input_schema');
});

test('worker slots reflect the shared ledger, runtime cap and depth without reserving a worker', () => {
  const file = path.join(cwd, 'slots.json');
  jest.replaceProperty(process, 'env', {
    ...process.env,
    BIMAX_AGENT_CAPACITY_PATH: file,
    BIMAX_MAX_CONCURRENT_SUBAGENTS: '1',
    BIMAX_SUBAGENT_DEPTH: '0',
  });
  const ledger = new SubAgentCapacityCoordinator(file);
  const tool = createSpawnSubagentTool(governor, new ToolRegistry(), {} as LlmAdapter);
  expect(tool.availableSlots?.()).toBe(1);
  const lease = ledger.acquire({ taskId: 'other', runId: 'peer' });
  const original = readFileSync(file, 'utf8');
  expect(tool.availableSlots?.()).toBe(0);
  expect(readFileSync(file, 'utf8')).toBe(original);
  ledger.release(lease.id);
  expect(tool.availableSlots?.()).toBe(1);
  process.env.BIMAX_SUBAGENT_DEPTH = '2';
  expect(tool.availableSlots?.()).toBe(0);
  process.env.BIMAX_SUBAGENT_DEPTH = '0';
  writeFileSync(file, 'corrupt');
  expect(tool.availableSlots?.()).toBe(0);
});

type OfferedTool = { name: string; description: string };
async function run(
  tools: ToolRegistry,
  respond: (round: number, messages: Message[], schemas: OfferedTool[]) => [string, object][],
  contextDepth?: import('../context/depth').ContextDepth,
  subAgentTeam?: { id: string; request: string },
) {
  let round = 0;
  const llm = {
    userModel: 'fixture',
    applyConfig() {},
    async *chat(messages: Message[], opts: { tools: OfferedTool[] }) {
      const i = round++;
      const calls = respond(i, messages, opts.tools);
      for (const [j, [name, args]] of calls.entries())
        yield { type: 'tool_call', id: i + '-' + j, name, args: JSON.stringify(args) };
      if (!calls.length) yield { type: 'token', text: 'Finished.' };
      yield { type: 'done' };
    },
  } as unknown as LLMProvider;
  for await (const token of new AgentLoop(llm, tools).execute(
    [{ role: 'user', content: 'Check the project.' }],
    'sys',
    { maxIterations: 6, contextDepth, subAgentTeam },
    { cwd },
  ))
    void token;
  return round;
}

test('same-turn siblings can reach the queue when the first assignment takes the final slot', async () => {
  const tools = new ToolRegistry();
  const spawn = createSpawnSubagentTool(governor, tools, {} as LlmAdapter);
  let free = 1;
  spawn.availableSlots = () => free;
  spawn.canQueue = team => team === 'parent';
  const admissions: unknown[] = [];
  spawn.execute = jest.fn(async (_args, context) => {
    free = 0;
    admissions.push(context.workerQueue);
    return 'TASK_QUEUED';
  });
  tools.register(spawn);
  await run(tools, i => i ? [] : ['a', 'b', 'c'].map(prompt => [spawn.name, { prompt }]),
    undefined, { id: 'parent', request: 'inspect' });
  expect(admissions).toHaveLength(3);
  expect(new Set(admissions).size).toBe(1);
  expect(admissions[0]).toMatchObject({ hasSpace: false });
});

test('one worker can start directly and oversubscribed siblings without a team never enter dispatch', async () => {
  let free = 1;
  const tools = new ToolRegistry();
  const spawn = createSpawnSubagentTool(governor, tools, {} as LlmAdapter);
  spawn.availableSlots = () => free;
  spawn.execute = jest.fn(async () => {
    free--;
    return 'TASK_QUEUED';
  });
  tools.register(spawn);
  tools.register(createReadFileTool(governor));
  const seen: string[][] = [];
  const results: string[] = [];
  const rounds = await run(tools, (i, msgs, schemas) => {
    seen.push(schemas.map((t) => t.name));
    if (!i) {
      expect(schemas.find((t) => t.name === spawn.name)?.description).toContain('slots: 1');
      return ['a', 'b', 'c'].map((prompt) => [spawn.name, { prompt }]);
    }
    if (i === 1) {
      results.push(...msgs.filter((m) => m.role === 'tool').map((m) => String(m.content)));
      free = 1;
      writeFileSync(path.join(cwd, 'next.js'), 'const next = true;');
      return [['ReadFileTool', { path: 'next.js' }]];
    }
    return [];
  });
  expect(rounds).toBe(3);
  expect(seen[2]).toContain(spawn.name);
  expect(spawn.execute).toHaveBeenCalledTimes(1);
  expect(seen[1]).not.toContain(spawn.name);
  expect(results.filter((s) => s.includes('not started'))).toHaveLength(2);
});

test('a short sibling frees space for a long requested excerpt with the same permissions and exact edit checks', async () => {
  const tools = new ToolRegistry();
  const allowed: string[] = [];
  tools.register(
    createReadFileTool({
      approveTaskExecution: async (_t: string, args: { path: string }) => {
        allowed.push(args.path);
      },
    } as unknown as IGovernor),
  );
  tools.register(createEditFileTool(governor));
  const big = 'const line = "some source content here";\n'.repeat(310) + 'const total = 22;';
  writeFileSync(path.join(cwd, 'big.js'), big);
  writeFileSync(path.join(cwd, 'small.js'), 'const other = 1;');
  const replies: string[] = [];
  const rounds = await run(tools, (i, msgs) => {
    if (i) replies.push(String(msgs.at(-1)?.content));
    if (!i) return [['ReadFileTool', { paths: ['big.js', 'small.js'], startLine: 1, endLine: 311 }]];
    if (i === 1)
      return [['EditFileTool', { path: 'big.js', oldString: 'const total = 22;', newString: 'const total = 23;' }]];
    return [];
  });
  expect(rounds).toBe(3);
  expect(allowed.sort()).toEqual(['big.js', 'small.js']);
  expect(replies[0]).toContain('311: const total = 22;');
  expect(replies[0]).toContain('1: const other = 1;');
  expect(readFileSync(path.join(cwd, 'big.js'), 'utf8')).toEqual(big.replace('22;', '23;'));
});

test.each([false, true])(
  'grouped overlap keeps new lines and previous evidence (external edit: %s)',
  async (changed) => {
    const tools = new ToolRegistry();
    tools.register(createReadFileTool(governor));
    const paths = ['one.js', 'two.js'];
    const source = Array.from({ length: 120 }, (_, i) => '// request ' + (i + 1) + ' kept in source').join('\n');
    for (const name of paths) writeFileSync(path.join(cwd, name), source);
    const requests: string[][] = [];
    await run(tools, (i, msgs) => {
      requests.push(msgs.filter((m) => m.role === 'tool').map((m) => String(m.content)));
      if (i === 0) return [['ReadFileTool', { paths, startLine: 1, endLine: 70 }]];
      if (i === 1) {
        if (changed) writeFileSync(path.join(cwd, paths[0]), source.replace('request 52 ', 'updated 52 '));
        return [['ReadFileTool', { paths, startLine: 40, endLine: 110 }]];
      }
      if (i === 2) return [['ReadFileTool', { paths, startLine: 80, endLine: 120 }]];
      return [];
    });
    const [before, after] = requests[2];
    const third = requests[3][2];
    expect(third.match(/Lines 80–110 unchanged/g)).toHaveLength(2);
    expect(third.match(/120: \/\/ request 120/g)).toHaveLength(2);
    expect(before).toBe(requests[1][0]);
    expect(before).toContain('40: // request 40');
    expect(after.match(/110: \/\/ request 110/g)).toHaveLength(2);
    expect(after.match(/Lines 40–70 unchanged/g)).toHaveLength(changed ? 1 : 2);
    if (changed) expect(after).toContain('52: // updated 52');
    else expect(after).not.toContain('52: // request 52');
  },
);

test('smart groups only spend spare space to finish a file, preserving large preview bounds', async () => {
  const read = createReadFileTool(governor);
  const files = ['main.js', 'b.js', 'c.js', 'd.js'];
  for (const file of files) writeFileSync(path.join(cwd, file), 'q'.repeat(4500));
  const snapshot = async (size: number) => {
    writeFileSync(path.join(cwd, files[0]), 'x'.repeat(size));
    return String(await read.execute({ path: files[0], relatedPaths: files.slice(1) }, { cwd, compactReads: true }));
  };
  expect((await snapshot(10200)).match(/x+/)?.[0]).toHaveLength(10200);
  expect((await snapshot(11300)).match(/x+/)?.[0]).toHaveLength(6000);
});

test.each([4, 5, 6, 0])(
  'a five-key request tries distinct keys after 429 without replaying work (success on attempt %s)',
  async (recover) => {
    let now = 1_000_000_000;
    const keys = Array.from({ length: 5 }, (_, i) => ({ provider: 'nvidia', keyStr: 'test-key-' + i, rpm: 40 }));
    const manager = new ApiKeyManager(keys, { store: new MemoryKeyUsageStore(), now: () => now });
    const adapter = new LlmAdapter(manager);
    adapter.applyConfig({ model: 'minimaxai/minimax-m3.1-flash' });
    const tools = new ToolRegistry();
    const read = createReadFileTool(governor);
    tools.register(read);
    const execute = jest.spyOn(read, 'execute');
    writeFileSync(path.join(cwd, 'one.txt'), 'keep this evidence');
    const attempts: number[] = [];
    const waits: number[] = [];
    // After three real throttles the local breaker can refuse dispatch.
    // That cooldown must leave the fourth key available for this exchange.
    if (recover === 4) {
      const breaker = (adapter as unknown as { providerBreaker: { check(): void } }).providerBreaker;
      let paused = false;
      jest.spyOn(breaker, 'check').mockImplementation(() => {
        if (attempts.length === 3 && !paused) { paused = true; throw new BreakerOpen(1000); }
      });
    }
    jest.spyOn(performance, "now").mockImplementation(() => now);
    jest.spyOn(jest.requireActual<typeof import('node:timers/promises')>('node:timers/promises'), 'setTimeout')
      .mockImplementation(async (ms) => { waits.push(Number(ms)); now += Number(ms); });
    const client = (key: { idx: number }) => ({
      chat: {
        completions: {
          create: async (body: { messages: Message[] }) => {
            now += 13000; // all short cooldowns expire before the next selection
            if (!body.messages.some((m) => m.role === 'tool')) {
              manager.reportKeyLatency(key.idx, 1);
              return (async function* () {
                yield {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'read-once',
                            type: 'function',
                            function: { name: 'ReadFileTool', arguments: '{"paths":["one.txt"]}' },
                          },
                        ],
                      },
                      finish_reason: 'tool_calls',
                    },
                  ],
                };
                yield {
                  choices: [],
                  usage: { prompt_tokens: 4000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 3900 } },
                };
              })();
            }
            attempts.push(key.idx);
            if (!recover || attempts.length < recover)
              throw Object.assign(new Error('Too Many Requests'), { status: 429, retryAfterSecs: 0 });
            return (async function* () {
              yield { choices: [{ delta: { content: 'Finished after recovery.' }, finish_reason: 'stop' }] };
            })();
          },
        },
      },
    });
    jest.spyOn(adapter as unknown as { createClient: typeof client }, 'createClient').mockImplementation(client);
    let output = '';
    for await (const token of new AgentLoop(adapter, tools).execute(
      [{ role: 'user', content: 'Inspect the file.' }],
      'sys',
      { maxIterations: 2 },
      { cwd },
    ))
      output += token;
    expect(execute).toHaveBeenCalledTimes(1);
    expect(attempts).toHaveLength(recover || 8);
    expect(waits.filter(ms => ms >= 15000)).toEqual(recover === 4 || recover === 5 ? [] : recover === 6 ? [15000] : [15000, 30000, 60000]);
    expect(new Set(attempts).size).toBe(recover === 4 ? 4 : 5);
    if (recover === 4) expect(waits).toContain(1000);
    if (recover) expect(output).toContain('Finished after recovery.');
    else expect(output).toMatch(/rate limit/i);
  },
);

test('an untried sibling outranks a throttled worker preference only until success', async () => {
  let now = 1_000_000_000;
  const store = new MemoryKeyUsageStore();
  const keys = ['a', 'b', 'c'].map((name, i) => ({
    keyStr: name.repeat(20),
    provider: 'nvidia',
    model: i === 2 ? 'other' : 'current',
    rpm: 5,
  }));
  const manager = new ApiKeyManager(keys, { now: () => now, store, preferredKeyId: keyId(keys[0].keyStr) });
  const toolTurn = {};
  const first = await manager.acquire({ toolTurn });
  expect(first.idx).toBe(0);
  manager.rememberPrefix(toolTurn, first, 10000, 9900);
  manager.reportKeyResult(0, 429, 2);
  expect(manager.noteThrottle(toolTurn, first)).toBe(1);
  now += 13000;
  const next = await manager.acquire({ toolTurn });
  expect(next.idx).toBe(1);
  manager.rememberPrefix(toolTurn, next, 20000, 0);
  now += 13000;
  expect((await manager.acquire({ toolTurn })).idx).toBe(0);
});

test('a retry of a live assignment attaches to the existing work even if the last slot just filled', async () => {
  const tools = new ToolRegistry();
  const spawn = createSpawnSubagentTool(governor, tools, {} as LlmAdapter);
  const worker = { status: 'running' as 'running' | 'done', scope: 'source' };
  spawn.availableSlots = () => 1;
  spawn.execute = jest.fn(async (_args, ctx) => {
    worker.status = 'running';
    ctx.onWorkerLaunch(worker);
    return 'TASK_QUEUED';
  });
  tools.register(spawn);
  const replies: string[] = [];
  await run(tools, (i, messages) => {
    if (!i) return [[spawn.name, { prompt: 'inspect', scope: 'source' }]];
    if (i === 1) {
      spawn.availableSlots = () => 0;
      return [[spawn.name, { scope: 'source', prompt: 'inspect' }]];
    }
    if (i === 2) {
      replies.push(String(messages.at(-1)?.content));
      worker.status = 'done';
      spawn.availableSlots = () => 1;
      return [[spawn.name, { prompt: 'inspect', scope: 'source' }]];
    }
    return [];
  });
  expect(replies[0]).toContain('already running');
  expect(spawn.execute).toHaveBeenCalledTimes(2);
});

test('an empty read never guesses a file and a corrected path still runs', async () => {
  const tools = new ToolRegistry();
  const reader = createReadFileTool(governor);
  const execute = jest.spyOn(reader, 'execute');
  tools.register(reader);
  writeFileSync(path.join(cwd, 'input.ts'), 'only requested evidence');
  const replies: string[] = [];
  await run(tools, (i, messages) => {
    if (!i) return [[reader.name, {}]];
    replies.push(String(messages.at(-1)?.content));
    if (i === 1) return [[reader.name, { path: 'input.ts' }]];
    return [];
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(replies[0]).toContain('path: required');
  expect(replies[1]).toContain('only requested evidence');
});

test('the selected worker count can only narrow CPU capacity', () => {
  const env = process.env;
  try {
    process.env = { ...env, BIMAX_MAX_CONCURRENT_SUBAGENTS: '3' };
    const get = jest.spyOn(engineConfig, 'getConfig');
    get.mockReturnValue({ ...engineConfig.DEFAULTS, maxSubAgents: 1 });
    expect(workerLimit()).toBe(1);
    get.mockReturnValue({ ...engineConfig.DEFAULTS, maxSubAgents: 20 });
    expect(workerLimit()).toBe(3);
    process.env.BIMAX_MAX_CONCURRENT_SUBAGENTS = '1';
    expect(workerLimit()).toBe(1);
  } finally { process.env = env; }
});

test('the real loop passes the chosen depth to grouped reads and keeps their tails in later requests', async () => {
  const tools = new ToolRegistry();
  tools.register(createReadFileTool(governor));
  for (const pathName of ['first.ts', 'second.ts']) {
    writeFileSync(path.join(cwd, pathName), 'const value = 1;\n'.repeat(1900) + 'last-line-' + pathName);
  }
  writeFileSync(path.join(cwd, 'next.ts'), 'next file');
  for (const mode of ['medium', 'xhigh'] as const) {
    const seen: boolean[] = [];
    await run(tools, (i, history) => {
      if (!i) return [['ReadFileTool', { path: 'first.ts', relatedPaths: ['second.ts'] }]];
      seen.push(['first.ts', 'second.ts'].every(name => history.some(m =>
        m.role === 'tool' && String(m.content).includes('last-line-' + name))));
      if (i === 1) return [['ReadFileTool', { path: 'next.ts' }]];
      return [];
    }, mode);
    expect(seen).toEqual(mode === 'xhigh' ? [true, true] : [false, false]);
  }
});

test('a warm request keeps the original prefix after compaction and tolerates modest latency noise', async () => {
  const { manager, advance } = pool();
  const turn = {};
  manager.bindPrefixScope(turn, {});
  const first = await manager.acquire({ toolTurn: turn });
  manager.reportKeyLatency(first.idx!, 1100);
  manager.reportKeyLatency(1 - first.idx!, 1000);
  manager.rememberPrefix(turn, first, 9000, 0);
  manager.rememberPrefix(turn, first, 24000, 8800);
  manager.rememberPrefix(turn, first, 34000, 23000);
  manager.rememberPrefix(turn, first, 28000, 9000);
  advance();
  expect((await manager.acquire({ toolTurn: turn })).idx).toBe(first.idx);
  manager.reportKeyResult(first.idx!, 429, 30);
  advance();
  expect((await manager.acquire({ toolTurn: turn })).idx).not.toBe(first.idx);
});

test('stable cached tokens retain affinity across growing tool observations until a miss', async () => {
  const { manager, advance } = pool();
  const turn = {};
  manager.bindPrefixScope(turn, {});
  const first = await manager.acquire({ toolTurn: turn });
  for (const [input, hit] of [[4500, 0], [30000, 4300], [32000, 4300]]) {
    manager.rememberPrefix(turn, first, input, hit);
    advance();
    expect((await manager.acquire({ toolTurn: turn })).idx).toBe(first.idx);
  }
  manager.rememberPrefix(turn, first, 33000, 128);
  advance();
  expect((await manager.acquire({ toolTurn: turn })).idx).not.toBe(first.idx);
});

test('a cold first round can warm a follow-up without carrying retry state into it', async () => {
  const { manager, advance } = pool();
  const scope = {};
  const turn = {};
  manager.bindPrefixScope(turn, scope);
  const first = await manager.acquire({ toolTurn: turn });
  manager.rememberPrefix(turn, first, 4500, 0);
  advance();
  const second = await manager.acquire({ toolTurn: turn });
  expect(second.idx).toBe(first.idx);
  // Almost all of the previous prompt hit, despite much larger observations.
  manager.rememberPrefix(turn, second, 30000, 4300);
  advance();
  const next = {};
  manager.bindPrefixScope(next, scope);
  const third = await manager.acquire({ toolTurn: next });
  expect(third.idx).toBe(first.idx);
  manager.rememberPrefix(next, third, 32000, 128);
  advance();
  expect((await manager.acquire({ toolTurn: next })).idx).not.toBe(first.idx);
});

test.each(['other thread', 'expired', 'missing receipt', 'throttle'])('prefix affinity yields to %s', async reason => {
  const { manager, advance } = pool();
  const scope = {};
  const turn = {};
  manager.bindPrefixScope(turn, scope);
  const first = await manager.acquire({ toolTurn: turn });
  manager.rememberPrefix(turn, first, 4500, reason === 'missing receipt' ? undefined : 0);
  if (reason === 'throttle') manager.noteThrottle(turn, first);
  if (reason === 'expired') for (let n = 0; n < 25; n++) advance();
  advance();
  const next = {};
  manager.bindPrefixScope(next, reason === 'other thread' ? {} : scope);
  expect((await manager.acquire({ toolTurn: next })).idx).not.toBe(first.idx);
});
