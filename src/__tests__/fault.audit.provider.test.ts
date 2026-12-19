import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { __resetPerf, providerRounds } from '../telemetry/perf';
import { AgentLoop } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';
import { describeContext } from '../context/inspector';
import { LlmAdapter } from '../core/llm.adapter';
import { ApiKeyManager } from '../credits/api.key.manager';
import { MemoryKeyUsageStore } from '../credits/key.usage.ledger';
import { createRunBudget, inRunBudget, reserveRun } from '../core/run.budget';
import { SubAgentManager } from '../core/subagent.manager';

import { BudgetVeto } from '../governor/budget.veto';

afterEach(() => jest.restoreAllMocks());

function fixture(usage: Record<string, unknown> = { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 500 } },
  provider = 'deepseek', finish = 'stop') {
  const adapter = new LlmAdapter(new ApiKeyManager([
    { keyStr: 'synthetic-audit-key', provider, model: 'deepseek-flash' },
  ], { store: new MemoryKeyUsageStore() }));
  adapter.applyConfig({ model: 'deepseek-flash' });
  // Mock the wire below the adapter's dispatch observer. A mocked SDK
  // client bypasses dispatch and correctly cancels the reservation.
  const create = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    if (!JSON.parse(String(init?.body)).stream) return Response.json({ choices: [{ message: { content: 'ok' } }], usage });
    const chunk = { choices: [{ delta: { content: 'done' }, finish_reason: finish }], usage };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const budget = new BudgetVeto();
  const receipt = { dispatch: jest.fn(), finish: jest.fn() };
  const reserve = jest.spyOn(budget, 'reserveProviderSpend').mockReturnValue(receipt);
  adapter.setBudgetVeto(budget);
  return { adapter, create, receipt, reserve };
}

it('joins usage with the active request and its projection without sending diagnostics to the provider', async () => {
  __resetPerf();
  const { adapter, create } = fixture({ prompt_tokens: 1000, completion_tokens: 19,
    prompt_tokens_details: { cached_tokens: 820 }, cache_creation_input_tokens: 30 });
  const loop = new AgentLoop(adapter, new ToolRegistry(), undefined, 128000);
  const chunks = [];
  for await (const text of loop.execute([{ role: 'user', content: 'Explain this.' }], 'Explain.', { maxIterations: 1 })) chunks.push(text);
  expect(chunks.join('')).toContain('done');
  const manager = (loop as any).contextManager;
  const round = providerRounds()[0];
  expect(manager.lastRequest).toMatchObject({ sent: true, requestId: round.requestId, steps: round.steps,
    reportedInputTokens: 1000, reportedOutputTokens: 19, cachedInputTokens: 820,
    uncachedInputTokens: 180, cacheCreationTokens: 30 });
  expect(round.uncachedInputTokens).toBe(180);
  expect(describeContext(manager)).toContain('820 read from cache, 180 uncached, 30 written to cache');
  const body = JSON.parse(String(create.mock.calls[0][1]?.body));
  expect(body).not.toHaveProperty('projectionSteps');
  expect(body).not.toHaveProperty('requestId');
});

it('attributes cache counts to the dispatched request and its projection, even when streams overlap', async () => {
  __resetPerf();
  const { adapter } = fixture();
  const start = (step: string) => adapter.chat([{ role: 'user', content: 'private source' }], { projectionSteps: [step] });
  const first = start('excerpted earlier reads and listings');
  const second = start('shared identical command output');
  try {
    expect((await first.next()).value.type).toBe('token');
    expect((await second.next()).value.type).toBe('token');
    const [a, b] = providerRounds();
    const usage = (await first.next()).value;
    expect(a.usage.cachedInputTokens).toBe(500);
    expect(b.usage.source).toBe('unavailable');
    expect(a.requestId).toBeTruthy();
    expect(a.requestId).not.toBe(b.requestId);
    expect(a.steps).toEqual(['excerpted earlier reads and listings']);
    expect(b.steps).toEqual(['shared identical command output']);
    expect(usage).toMatchObject({ type: 'usage', requestId: a.requestId,
      prompt: 1000, completion: 200, cachedInputTokens: 500, uncachedInputTokens: 500 });
    expect((await second.next()).value).toMatchObject({ requestId: b.requestId });
    expect(b.usage.cachedInputTokens).toBe(500);
    expect(JSON.stringify(providerRounds())).not.toContain('private source');
  } finally { await first.return(undefined); await second.return(undefined); }
});

it.each([
  [{}, null, undefined],
  [{ prompt_tokens_details: { cached_tokens: 0 } }, 0, 1000],
  [{ prompt_tokens_details: { cached_tokens: 1001 } }, null, undefined],
  [{ prompt_tokens_details: { cached_tokens: -1 } }, null, undefined],
  [{ cache_read_input_tokens: 50, cache_creation_input_tokens: 7 }, 50, undefined],
] as const)('keeps unknown and non-inclusive cache counts distinct from zero for %j', async (details, cached, uncached) => {
  __resetPerf();
  const { adapter } = fixture({ prompt_tokens: 1000, completion_tokens: 42, ...details });
  const events = [];
  for await (const event of adapter.chat([{ role: 'user', content: 'hello' }], {}))
    if (event.type === 'usage') events.push(event);
  expect(events).toHaveLength(1);
  expect(events[0].uncachedInputTokens).toBe(uncached);
  expect(providerRounds()[0].usage.cachedInputTokens).toBe(cached);
  expect(providerRounds()[0].usage.cacheCreationTokens).toBe('cache_creation_input_tokens' in details ? 7 : null);
});

it('large cumulative token counts never stop a request within the spend budget', async () => {
  const { adapter, create } = fixture();
  const buffer = createRunBudget({ BIMAX_RUN_MAX_TOKENS: '100', BIMAX_RUN_MAX_USD: '5' });
  await expect(inRunBudget(buffer, async () => {
    reserveRun(3_000_000, 0).settle();
    for await (const _ of adapter.chat([{ role: 'user', content: 'x'.repeat(1000) }], { maxTokens: 50 })) { /* Fixture body intentionally performs no work. */ }
  })).resolves.toBeUndefined();
  expect(create).toHaveBeenCalledTimes(1);
});

it('settles split usage and cached input on the actual route, including generator cancellation at usage', async () => {
  const { adapter, receipt, reserve } = fixture();
  const buffer = createRunBudget({ BIMAX_RUN_MAX_USD: '5' });
  await inRunBudget(buffer, async () => {
    for await (const event of adapter.chat([{ role: 'user', content: 'hello' }], { maxTokens: 1000 })) {
      if (event.type === 'usage') break;
    }
  });
  expect(receipt.finish).toHaveBeenCalledTimes(1);
  expect(receipt.finish.mock.calls[0][0]).toBeCloseTo(0.000393, 9);
  expect(reserve.mock.calls[0][2]).toBe('deepseek-flash');
  expect(new BigInt64Array(buffer)[0]).toBe(1200n);
  expect(receipt.dispatch).toHaveBeenCalledTimes(1);
});

it('passes the same run counters through the real sub-agent worker transport', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-run-worker-'));
  const script = path.join(dir, 'worker.js');
  fs.writeFileSync(script, `const {parentPort,workerData}=require('worker_threads');
    const counters=new BigInt64Array(workerData.runBudget);
    if(counters.length!==3) throw Error('missing parent budget');
    Atomics.add(counters,0,60n);
    parentPort.postMessage({type:'success',result:'counted'});`);
  const manager = new SubAgentManager({ workerScriptPath: script, timeoutMs: 5000 });
  const buffer = createRunBudget({ BIMAX_RUN_MAX_TOKENS: '100', BIMAX_RUN_MAX_USD: '5' });
  try {
    await inRunBudget(buffer, () => manager.spawnWorker('audit-budget-worker', { agentType: 'BiMax', prompt: 'x', cwd: dir, parentMode: 'interactive' }));
    expect(new BigInt64Array(buffer)[0]).toBe(60n);
    inRunBudget(buffer, () => reserveRun(41, 0).settle());
    expect(new BigInt64Array(buffer)[0]).toBe(101n);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


it('nonstreaming completions reserve input/output before the wire and settle actual cached usage once', async () => {
  const { adapter, create, receipt } = fixture();
  const small = createRunBudget({ BIMAX_RUN_MAX_USD: '0.000001' });
  await expect(inRunBudget(small, () => adapter.chatCompletion([{ role: 'user', content: 'x'.repeat(1000) }])))
    .rejects.toThrow(/spend ceiling/);
  expect(create).not.toHaveBeenCalled();
  const buffer = createRunBudget({ BIMAX_RUN_MAX_USD: '5' });
  expect(await inRunBudget(buffer, () => adapter.chatCompletion([{ role: 'user', content: 'hello' }]))).toBe('ok');
  expect(new BigInt64Array(buffer)[0]).toBe(1200n);
  expect(receipt.finish).toHaveBeenCalledTimes(1);
  expect(receipt.finish.mock.calls[0][0]).toBeCloseTo(0.000393, 9);
  expect(receipt.dispatch).toHaveBeenCalledTimes(1);
});


it('the run-budget generator preserves injected-error cleanup and propagation', async () => {
  const { AgentLoop } = require('../core/agent.loop');
  const { ToolRegistry } = require('../tools/tool.registry');
  const llm = { async *chat() { yield { type: 'token', text: 'a complete sentence with enough text to stream immediately.' }; } };
  const loop = new AgentLoop(llm as any, new ToolRegistry());
  const iterator = loop.execute([{ role: 'user', content: 'reply' }], 'sys');
  await iterator.next();
  const stopped = new Error('audit injected stop');
  await expect(iterator.throw(stopped)).rejects.toBe(stopped);
  expect((await iterator.next()).done).toBe(true);
});

test('reporting forecasts leave admission and the hard spending ceiling intact', async () => {
  const { reportDue, inheritRunBudget } = await import('../core/run.budget');
  const shared = createRunBudget({ BIMAX_RUN_MAX_USD: '1' });
  inRunBudget(shared, () => {
    expect(reportDue(0.1, 500)).toBe(false);
    reserveRun(100, 0.75).settle();
    expect(reportDue(0.1, 500)).toBe(false);
    try {
      inheritRunBudget(shared, Date.now() + 600000);
      expect(reportDue(0.1, 500)).toBe(true);
      inheritRunBudget(shared, Date.now() + 80000);
      expect(reportDue(0, 500)).toBe(true);
    } finally { inheritRunBudget(); }
    reserveRun(100, 0.06).settle();
    expect(reportDue(0.1, 500)).toBe(true);
    expect(() => reserveRun(1, 0.2)).toThrow(/ceiling/);
  });
});

test('worker reserves time for its report even without a shared spend buffer', async () => {
  const { reportDue, inheritRunBudget } = await import('../core/run.budget');
  try {
    inheritRunBudget(undefined, Date.now() + 135000);
    expect(reportDue(0, 75000)).toBe(true);
    expect(reportDue(0, 1000)).toBe(false);
  } finally { inheritRunBudget(); }
  expect(reportDue(0, 75000)).toBe(false);
});

it.each([
  ['default', 'nvidia', 'tool_calls', true],
  ['explicit cap', 'nvidia', 'tool_calls', false],
  ['priced', 'deepseek', 'stop', false],
  ['truncated', 'nvidia', 'length', false],
] as const)('unmetered streaming settlement preserves hard reservations for %s', async (kind, provider, finish, estimated) => {
  const { adapter, receipt, reserve } = fixture({}, provider, finish);
  const buffer = createRunBudget(kind === 'explicit cap' ? { BIMAX_RUN_MAX_USD: '5' } : {});
  const seen: string[] = [];
  await inRunBudget(buffer, async () => {
    for await (const event of adapter.chat([{ role: 'user', content: 'read the file. '.repeat(300) }], { maxTokens: 500 })) {
      seen.push(event.type);
    }
  });
  expect(seen).not.toContain('usage');
  expect(seen).toContain('done');
  expect(receipt.finish).toHaveBeenCalledWith(undefined, true);
  const reserved = Math.ceil(reserve.mock.calls[0][1] * 1e6);
  const settled = Number(new BigInt64Array(buffer)[1]);
  expect(settled).toBeGreaterThan(0);
  if (estimated) expect(settled).toBeLessThan(reserved);
  else expect(settled).toBe(reserved);
});

test('the final complete usage frame wins and settles once even with a partial trailer', async () => {
  const { adapter, create, receipt } = fixture();
  const chunks = [
    {choices:[{delta:{content:'ok'}}],usage:{prompt_tokens:1000,completion_tokens:1}},
    {choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:1000,completion_tokens:200,prompt_cache_hit_tokens:500}},
    {choices:[],usage:{prompt_tokens:1000}},
  ];
  create.mockImplementationOnce(async () => new Response(
    chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n',
    {headers:{'Content-Type':'text/event-stream'}}));
  const events = [];
  for await (const e of adapter.chat([{role:'user',content:'hello'}], {})) if (e.type === 'usage') events.push(e);
  expect(events).toEqual([expect.objectContaining({prompt:1000, completion:200, cachedInputTokens:500})]);
  expect(receipt.finish).toHaveBeenCalledTimes(1);
});
