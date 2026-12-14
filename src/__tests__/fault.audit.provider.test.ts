import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LlmAdapter } from '../core/llm.adapter';
import { ApiKeyManager } from '../credits/api.key.manager';
import { MemoryKeyUsageStore } from '../credits/key.usage.ledger';
import { createRunBudget, inRunBudget, reserveRun } from '../core/run.budget';
import { SubAgentManager } from '../core/subagent.manager';

import { BudgetVeto } from '../governor/budget.veto';

afterEach(() => jest.restoreAllMocks());

function fixture() {
  const adapter = new LlmAdapter(new ApiKeyManager([
    { keyStr: 'synthetic-audit-key', provider: 'deepseek', model: 'deepseek-flash' },
  ], { store: new MemoryKeyUsageStore() }));
  adapter.applyConfig({ model: 'deepseek-flash' });
  // Mock the wire below the adapter's dispatch observer. A mocked SDK
  // client bypasses dispatch and correctly cancels the reservation.
  const usage = { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 500 } };
  const create = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    if (!JSON.parse(String(init?.body)).stream) return Response.json({ choices: [{ message: { content: 'ok' } }], usage });
    const chunk = { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }], usage };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const budget = new BudgetVeto();
  const receipt = { dispatch: jest.fn(), finish: jest.fn() };
  const reserve = jest.spyOn(budget, 'reserveProviderSpend').mockReturnValue(receipt);
  adapter.setBudgetVeto(budget);
  return { adapter, create, receipt, reserve };
}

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
