import { retryAfterSecs } from '../core/llm.errors';
import { LlmAdapter } from '../core/llm.adapter';

// Anti-oscillation contract for key billing: once the provider has ANSWERED a request, the key
// did its job — client-side failures AFTER that point (malformed-but-200 response bodies, budget
// bookkeeping) must never re-bill the key as a server error. The historical failure: a response
// with no `choices` threw at `.choices[0]`, the catch reported 500, the sole key went on a 5s
// cooldown, and the NEXT call slept it out ("All keys cooling down… Sleeping 2.8s") — ~4s of
// self-inflicted first-token latency per turn, measured live against a 120ms mock provider.

function keyManagerSpy() {
  const reports: Array<{ idx: number; status: number }> = [];
  return {
    reports,
    manager: {
      acquire: async function (this: any) { return this.getNextKey(); },
      getNextKey: async () => ({ keyStr: 'k', model: 'mock', baseURL: 'http://127.0.0.1:9', provider: 'test', idx: 0, waitTimeSecs: 0 }),
      reportKeyResult: (idx: number, status: number) => { reports.push({ idx, status }); },
      reportKeyHang: () => {},
      reportKeyLatency: () => {},
      allKeysAuthDead: () => false,
      size: () => 1,
    } as any,
  };
}

function adapterWithResponse(response: any) {
  const { reports, manager } = keyManagerSpy();
  const adapter = new LlmAdapter(manager);
  const fakeClient = { chat: { completions: { create: async () => response } } };
  (adapter as any).createClient = () => fakeClient;
  return { adapter, reports };
}

describe('chatCompletion key billing', () => {
  it('a 200 response with NO choices returns empty content and bills the key 200, never 500', async () => {
    const { adapter, reports } = adapterWithResponse({ usage: undefined }); // no choices at all
    const out = await adapter.chatCompletion([{ role: 'user', content: 'route me' }], 'sys', { lite: true });
    expect(out).toBe('');
    expect(reports).toEqual([{ idx: 0, status: 200 }]);
  });

  it('an empty choices array is handled the same way', async () => {
    const { adapter, reports } = adapterWithResponse({ choices: [] });
    const out = await adapter.chatCompletion([{ role: 'user', content: 'x' }]);
    expect(out).toBe('');
    expect(reports.every(r => r.status === 200)).toBe(true);
  });

  it('a genuine request failure still bills the key with its real status', async () => {
    const { reports, manager } = keyManagerSpy();
    const adapter = new LlmAdapter(manager);
    const err: any = new Error('rate limited');
    err.status = 429;
    (adapter as any).createClient = () => ({ chat: { completions: { create: async () => { throw err; } } } });
    await expect(adapter.chatCompletion([{ role: 'user', content: 'x' }])).rejects.toThrow('rate limited');
    expect(reports).toEqual([{ idx: 0, status: 429 }]);
  });

  it('a normal response still returns its content and a single 200 report', async () => {
    const { adapter, reports } = adapterWithResponse({ choices: [{ message: { content: 'hello' } }] });
    const out = await adapter.chatCompletion([{ role: 'user', content: 'x' }]);
    expect(out).toBe('hello');
    expect(reports).toEqual([{ idx: 0, status: 200 }]);
  });
});

it('does not dispatch or bill an unreserved key after the bounded wait expires', async () => {
  const { reports, manager } = keyManagerSpy();
  manager.acquire = async () => ({ ...await manager.getNextKey(), waitTimeSecs: 10 });
  const adapter = new LlmAdapter(manager);
  const create = jest.fn();
  (adapter as any).createClient = create;
  await expect(adapter.chatCompletion([{ role: 'user', content: 'x' }])).rejects.toThrow('Retry in 10s');
  expect(create).not.toHaveBeenCalled();
  expect(reports).toEqual([]);
});

it.each([undefined, 7])('propagates the pool cooldown to the turn without overriding Retry-After %s', async delay => {
  const { ApiKeyManager } = await import('../credits/api.key.manager');
  const { MemoryKeyUsageStore } = await import('../credits/key.usage.ledger');
  const pool = new ApiKeyManager(['first', 'second'].map(keyStr => ({
    keyStr, provider: 'test', model: 'fixture', rpm: 2, baseURL: 'http://127.0.0.1:9',
  })), { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(pool);
  const error = Object.assign(new Error('rate limit'), {
    status: 429, headers: delay === undefined ? {} : { 'retry-after': String(delay) },
  });
  const create = jest.fn(async () => { throw error; });
  Object.assign(adapter, { createClient: () => ({ chat: { completions: { create } } }) });
  const events = [];
  for await (const event of adapter.chat([{ role: 'user', content: 'test' }], {})) events.push(event);
  expect(events.at(-1)).toMatchObject({ type: 'error', status: 429, retryAfterSecs: delay ?? 30 });
  expect(create).toHaveBeenCalledTimes(1);
});

it('does not spend a slot on model defaults or send a catalog request on a wait estimate', async () => {
  const { ApiKeyManager } = await import('../credits/api.key.manager');
  const { MemoryKeyUsageStore } = await import('../credits/key.usage.ledger');
  const pool = new ApiKeyManager([{ keyStr: 'mock', model: 'fixture', rpm: 1 }], { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(pool);
  const create = jest.fn();
  Object.assign(adapter, { createClient: create });
  expect(pool.servedDefault(new Set(['fixture']))).toBe('fixture');
  expect((await pool.getNextKey()).waitTimeSecs).toBe(0);
  expect(await adapter.listProviderModels()).toEqual([]);
  expect(create).not.toHaveBeenCalled();
});

it('streaming exposes pool contention as a retryable pre-dispatch event, without billing or HTTP', async () => {
  const { reports, manager } = keyManagerSpy();
  manager.acquire = async () => ({ ...await manager.getNextKey(), waitTimeSecs: 15 });
  const create = jest.fn();
  const adapter = new LlmAdapter(manager);
  Object.assign(adapter,{createClient:create});
  const events = [];
  for await (const event of adapter.chat([{role:'user',content:'test'}],{})) events.push(event);
  expect(events).toEqual([expect.objectContaining({type:'error',kind:'transient',recoverable:true,capacityWait:true,retryAfterSecs:15})]);
  expect(reports).toEqual([]);
  expect(create).not.toHaveBeenCalled();
  manager.allKeysAuthDead = () => true;
  await expect(adapter.chat([{role:'user',content:'test'}],{}).next()).rejects.toThrow('unauthorized');
});

test('429 recovery respects millisecond deadlines and the longer of conflicting hints', () => {
  expect(retryAfterSecs({ headers: new Headers({ 'retry-after-ms': '1750' }) })).toBe(1.75);
  expect(retryAfterSecs({ headers: { 'Retry-After-Ms': '3100', 'Retry-After': '2' } })).toBe(3.1);
  expect(retryAfterSecs({ headers: { 'retry-after-ms': '-5', 'retry-after': '8' } })).toBe(8);
  expect(retryAfterSecs({ headers: { 'retry-after-ms': 'unavailable' } })).toBeNull();
});
