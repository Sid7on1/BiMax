import { LlmAdapter } from '../core/llm.adapter';
import { ApiKeyManager } from '../credits/api.key.manager';
import { MemoryKeyUsageStore } from '../credits/key.usage.ledger';

test('ending consumption of a chat generator closes its unfinished provider stream', async () => {
  const keys = new ApiKeyManager([{ keyStr: 'fixture-key-abcdefghijkl', provider: 'nvidia' }], { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(keys);
  adapter.applyConfig({ model: 'meta/llama-3.3-70b-instruct' });
  (adapter as any).implicitThink = false;
  const abort = jest.fn();
  const close = jest.fn(async () => ({ done: true as const, value: undefined }));
  const stream = {
    controller: { abort },
    [Symbol.asyncIterator]: () => ({ next: async () => ({ done: false, value: { choices: [{ delta: { content: 'first token' } }] } }), return: close }),
  };
  (adapter as any).createClient = () => ({ chat: { completions: { create: async () => stream } } });
  const chat = adapter.chat([{ role: 'user', content: 'hello' }], {});
  try {
    expect(await chat.next()).toEqual({ done: false, value: { type: 'token', text: 'first token' } });
  } finally {
    await chat.return(undefined);
  }
  expect(abort).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

test('quiet EOF cannot authorize a buffered tool or report successful delivery', async () => {
  const keys = new ApiKeyManager([{ keyStr: 'fixture-key-abcdefghijkl', provider: 'nvidia' }], { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(keys);
  adapter.applyConfig({ model: 'meta/llama-3.3-70b-instruct' });
  const stream = async function* () {
    yield { choices: [{ delta: { content: 'fragment' } }] };
    yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'edit', arguments: '{}' } }] } }] };
  };
  Object.assign(adapter, { implicitThink: false, createClient: () => ({ chat: { completions: { create: async () => stream() } } }) });
  const events = [];
  for await (const e of adapter.chat([{role: 'user', content: 'hello'}], {})) events.push(e);
  // Prove the stream opened. A malformed SDK mock can otherwise pass this
  // test by failing before the reader sees a single frame.
  expect(events).toContainEqual({ type: 'token', text: 'fragment' });
  expect(events.at(-1)).toMatchObject({ type: 'error', status: 502, recoverable: true,
    message: expect.stringContaining('before the completion signal') });
  expect(events.some(e => e.type === 'tool_call' || e.type === 'done')).toBe(false);
});

test('a reasoning-only stop completes once without exposing private text or retrying the stream', async () => {
  const keys = new ApiKeyManager([{ keyStr: 'fixture-key-abcdefghijkl', provider: 'nvidia' }], { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(keys);
  adapter.applyConfig({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b' });
  const stream = async function* () {
    yield { choices: [{ delta: { reasoning_content: 'fixture' } }] };
    yield { choices: [{ delta: {}, finish_reason: 'stop' }] };
  };
  const create = jest.fn(async () => stream());
  Object.assign(adapter, { createClient: () => ({ chat: { completions: { create } } }) });
  const events = [];
  for await (const event of adapter.chat([{ role: 'user', content: 'hello' }], {})) events.push(event.type);
  expect(create).toHaveBeenCalledTimes(1);
  expect(events).toEqual(['thinking', 'done']);
});

test.each(['content_filter', 'refusal'])('never retries a %s or releases the buffered action', async reason => {
  const keys = new ApiKeyManager([{ keyStr: 'fixture-key-abcdefghijkl', provider: 'nvidia' }], { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(keys);
  adapter.applyConfig({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b' });
  const stream = async function* () {
    yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'edit', arguments: '{}' } }] } }] };
    if (reason === 'refusal') yield { choices: [{ delta: { refusal: 'refused' } }] };
    yield { choices: [{ delta: {}, finish_reason: reason === 'refusal' ? 'stop' : reason }] };
  };
  const create = jest.fn(async () => stream());
  Object.assign(adapter, { createClient: () => ({ chat: { completions: { create } } }) });
  const events = [];
  for await (const event of adapter.chat([{ role: 'user', content: 'hello' }], {})) events.push(event);
  expect(create).toHaveBeenCalledTimes(1);
  expect(events.at(-1)).toMatchObject({ type: 'error', recoverable: false });
  expect(events.some(e => e.type === 'tool_call' || e.type === 'done')).toBe(false);
});

test.each([
  { shift: true, limit: undefined, pause: 90_000, complete: true },
  { shift: true, limit: undefined, pause: 181_000, complete: false },
  { shift: true, limit: '60000', pause: 90_000, complete: false },
  { shift: false, limit: undefined, pause: 90_000, complete: false },
])('a buffered edit stays bounded at $pause ms, shift=$shift, limit=$limit', async ({ shift, limit, pause, complete }) => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_UNATTENDED: shift ? '1' : '0',
    BIMAX_SHIFT_BRANCH: 'bimax/night-qa', BIMAX_THREAD_ROOT: process.cwd() });
  delete process.env.BGW_FIRST_CHUNK_TIMEOUT_MS;
  if (limit) process.env.BGW_STREAM_TIMEOUT_MS = limit;
  else delete process.env.BGW_STREAM_TIMEOUT_MS;
  jest.useFakeTimers();
  try {
    const keys = new ApiKeyManager([{ keyStr: 'fixture-key-abcdefghijkl', provider: 'nvidia' }], { store: new MemoryKeyUsageStore() });
    const adapter = new LlmAdapter(keys);
    adapter.applyConfig({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b' });
    const stream = async function* () {
      yield { choices: [{ delta: { content: 'Editing.' } }] };
      await new Promise(resolve => setTimeout(resolve, pause));
      yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'edit-1', function: { name: 'edit', arguments: '{}' } }] } }] };
      yield { choices: [{ delta: {}, finish_reason: 'tool_calls' }] };
    };
    Object.assign(adapter, { createClient: () => ({ chat: { completions: { create: async () => stream() } } }) });
    const events: string[] = [];
    const read = (async () => {
      for await (const event of adapter.chat([{ role: 'user', content: 'test' }], {
        tools: [{ name: 'edit', description: 'edit', input_schema: { type: 'object', properties: {} } }],
      })) events.push(event.type);
    })();
    await jest.advanceTimersByTimeAsync(pause + 1000);
    await read;
    expect(events.includes('tool_call')).toBe(complete);
    expect(events.at(-1)).toBe(complete ? 'done' : 'error');
  } finally {
    jest.useRealTimers();
    env.restore();
  }
});
