import { LlmAdapter } from '../core/llm.adapter';
import { ApiKeyManager } from '../credits/api.key.manager';
import { MemoryKeyUsageStore } from '../credits/key.usage.ledger';
import type { ChatEvent } from '../core/llm.provider';

/**
 * What the adapter actually PUTS ON THE WIRE and reads back, driven through `chat()` with a fake
 * provider. Unit tests of tool.wire.ts prove the mapping; these prove the adapter uses it.
 */

function streamOf(chunks: any[]) {
  return { [Symbol.asyncIterator]: async function* () { for (const c of chunks) yield c; } };
}

function adapterFor(provider: string, model: string, respond: (req: any) => any[] | Error, baseURL?: string) {
  const manager = new ApiKeyManager([{ keyStr: 'test-key-abcdefghijk', provider, model, baseURL }], { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(manager);
  adapter.applyConfig({ model });
  const requests: any[] = [];
  const client = {
    chat: {
      completions: {
        create: async (req: any) => {
          requests.push(JSON.parse(JSON.stringify(req)));
          const out = respond(req);
          if (out instanceof Error) throw out;
          return streamOf(out);
        },
      },
    },
  };
  let activeClient = client;
  (adapter as any).createClient = () => activeClient;
  return { adapter, requests, rotateClient: () => { activeClient = { ...client }; } };
}

async function collect(gen: AsyncGenerator<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

const toolCallChunk = (name: string, args: string, extra?: unknown) => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name, arguments: args }, ...(extra ? { extra_content: extra } : {}) }] }, finish_reason: null }],
});
const stop = { choices: [{ delta: {}, finish_reason: 'tool_calls' }] };

it('reserves Super VL output for text only on internal, tool-free review calls', async () => {
  const { adapter, requests } = adapterFor('nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    () => [{ choices: [{ delta: { content: 'note' }, finish_reason: 'stop' }] }]);
  const input = [{ role: 'user' as const, content: 'read' }];
  await collect(adapter.chat(input, { reviewNotes: true }));
  await collect(adapter.chat(input, {}));
  await collect(adapter.chat(input, { reviewNotes: true, tools: [{ name: 'read', input_schema: { type: 'object' } }] }));
  expect(requests[0].chat_template_kwargs).toEqual({ enable_thinking: false });
  expect(requests[1]?.chat_template_kwargs?.enable_thinking).not.toBe(false);
  expect(requests[2]?.chat_template_kwargs?.enable_thinking).not.toBe(false);
  expect(requests).toHaveLength(3);
});

it('recovers a Super VL reasoning cutoff only on the automatic hosted shift retry', async () => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_UNATTENDED: '1',
    BIMAX_SHIFT_BRANCH: 'bimax/night-qa', BIMAX_THREAD_ROOT: process.cwd() });
  try {
    const model = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
    const respond = () => [toolCallChunk('read', '{}'), stop];
    const { adapter, requests } = adapterFor('nvidia', model, respond);
    const input = [{ role: 'user' as const, content: 'read' }];
    const tools = [{ name: 'read', input_schema: { type: 'object' } }];
    const toolTurn = {};
    const retry = { projectReasoning: 'retry' as const, tools, toolTurn };
    await collect(adapter.chat(input, { projectReasoning: 'work', tools }));
    const events = await collect(adapter.chat(input, retry));
    await collect(adapter.chat(input, { ...retry, reasoningEffort: 'high' }));
    await collect(adapter.chat(input, { projectReasoning: 'work', tools, toolTurn }));
    await collect(adapter.chat(input, { projectReasoning: 'work', tools, toolTurn: {} }));
    const other = adapterFor('nvidia', model, respond, 'http://127.0.0.1:1234/v1');
    await collect(other.adapter.chat(input, retry));
    delete process.env.BIMAX_UNATTENDED;
    await collect(adapter.chat(input, retry));
    expect(events.some(e => e.type === 'tool_call')).toBe(true);
    expect(requests.map(r => r.chat_template_kwargs?.enable_thinking)).toEqual([undefined, false, undefined, false, undefined, undefined]);
    expect(other.requests[0].chat_template_kwargs?.enable_thinking).toBeUndefined();
  } finally { env.restore(); }
});

describe('Nemotron coding tool continuity', () => {
  const model = 'nvidia/nemotron-3-ultra-550b-a55b';
  const tools = [{ name: 'read', description: 'read', input_schema: { type: 'object' } }];
  const user = { role: 'user', content: 'Keep the existing layout.' } as const;
  const history = [user, {
    role: 'assistant' as const,
    tool_calls: [{ id: 'call_1', type: 'function' as const, function: { name: 'read', arguments: '{}' } }],
  }, { role: 'tool' as const, tool_call_id: 'call_1', content: 'result' }];
  const response = (state: string) => [
    { choices: [{ delta: { reasoning_content: state } }] }, toolCallChunk('read', '{}'), stop,
  ];

  test('continues the exact tool round without appending instructions or mutating saved messages', async () => {
    const { adapter, requests } = adapterFor('nvidia', model, () => response('state-fixture'));
    const options = { tools, toolTurn: {} };
    await collect(adapter.chat([user], options));
    await collect(adapter.chat(history, options));
    expect(requests[0].chat_template_kwargs).toEqual({ enable_thinking: true, force_nonempty_content: true });
    expect(requests[1].messages).toEqual([user, { ...history[1], reasoning_content: 'state-fixture' }, history[2]]);
    expect(JSON.stringify(history)).not.toContain('state-fixture');
    expect(requests[1]).not.toHaveProperty('toolTurn');
  });

  test.each(['new run', 'different call', 'new user', 'different client', 'tight budget'])(
    'omits optional state for %s', async kind => {
      const { adapter, requests, rotateClient } = adapterFor('nvidia', model, () => response('state-fixture '.repeat(kind === 'tight budget' ? 1500 : 1)));
      const options = { tools, toolTurn: {}, maxTokens: 100 };
      await collect(adapter.chat([user], options));
      const next = JSON.parse(JSON.stringify(history));
      if (kind === 'new run') options.toolTurn = {};
      if (kind === 'different call') next[1].tool_calls[0].id = 'other';
      if (kind === 'new user') next.push(user);
      if (kind === 'different client') rotateClient();
      await collect(adapter.chat(next, { ...options, contextLimit: { window: 1024, margin: 32 } }));
      expect(requests[1].messages[1]).toEqual(next[1]);
      expect(JSON.stringify(requests[1])).not.toContain('state-fixture');
    },
  );

  test('does not change tool-free requests, other models or other providers', async () => {
    for (const [provider, id] of [['nvidia', model], ['nvidia', 'other'], ['openrouter', model]]) {
      const { adapter, requests } = adapterFor(provider, id, () => [stop]);
      await collect(adapter.chat([user], { tools: provider === 'nvidia' && id === model ? [] : tools }));
      expect(requests[0]).not.toHaveProperty('chat_template_kwargs');
    }
  });
});

describe('the adapter sends provider-safe tools and reads the calls back', () => {
  test('an MCP tool with a dotted name is sent valid and the call comes back under its real name', async () => {
    const { adapter, requests } = adapterFor('openai', 'gpt-4.1', (req) => {
      const wire = req.tools[0].function.name;
      return [toolCallChunk(wire, '{"q":"x"}'), stop];
    });
    const events = await collect(adapter.chat(
      [{ role: 'user', content: 'search' },
        { role: 'assistant', tool_calls: [{ id: 'old', type: 'function', function: { name: 'mcp__docs.site__search', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'old', content: 'r' }],
      { tools: [{ name: 'mcp__docs.site__search', description: 'search', input_schema: { $schema: 'x', type: 'object', properties: { q: { type: 'string' } } } }] },
    ));
    const sent = requests[0];
    expect(sent.tools[0].function.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(sent.tools[0].function.parameters.$schema).toBeUndefined();
    // The earlier call in the history went out under the same valid spelling.
    const past = sent.messages.find((m: any) => m.role === 'assistant');
    expect(past.tool_calls[0].function.name).toBe(sent.tools[0].function.name);
    const call = events.find((e) => e.type === 'tool_call') as any;
    expect(call.name).toBe('mcp__docs.site__search');
  });

  test('GPT-6 tool requests are sent with reasoning off; tool-free requests are not', async () => {
    const { adapter, requests } = adapterFor('openai', 'gpt-6-sol', () => [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]);
    await collect(adapter.chat([{ role: 'user', content: 'hi' }], { tools: [{ name: 'ReadFileTool', input_schema: { type: 'object', properties: {} } }] }));
    await collect(adapter.chat([{ role: 'user', content: 'hi' }], {}));
    expect(requests[0].reasoning_effort).toBe('none');
    expect(requests[1].reasoning_effort).not.toBe('none');
    expect(requests[0].temperature).toBeUndefined();
  });

  test('provider data on a tool call (Gemini thought signature) comes back on the event', async () => {
    const sig = { google: { thought_signature: 'abc123' } };
    const { adapter } = adapterFor('google', 'gemini-3.8-flash', () => [toolCallChunk('ReadFileTool', '{}', sig), stop]);
    const events = await collect(adapter.chat([{ role: 'user', content: 'read' }], { tools: [{ name: 'ReadFileTool', input_schema: { type: 'object', properties: {} } }] }));
    expect((events.find((e) => e.type === 'tool_call') as any).extra).toEqual(sig);
  });

  test('a refused Quick model is retried at once instead of failing the turn', async () => {
    const { adapter, requests } = adapterFor('nvidia', 'moonshotai/kimi-k3', (req) => {
      if (req.model === 'mistralai/mistral-7b-instruct-v0.3') {
        const e: any = new Error("404 Function 'x': Not found for account 'y'. model not found");
        e.status = 404;
        return e;
      }
      return [{ choices: [{ delta: { content: 'hello' }, finish_reason: 'stop' }] }];
    });
    adapter.applyConfig({ liteModel: 'mistralai/mistral-7b-instruct-v0.3' });
    const first = await collect(adapter.chat([{ role: 'user', content: 'hi' }], { lite: true }));
    const err = first.find((e) => e.type === 'error') as any;
    expect(err).toMatchObject({ recoverable: true, kind: 'transient', retryAfterSecs: 0 });
    // The loop's re-ask lands on the work model.
    const second = await collect(adapter.chat([{ role: 'user', content: 'hi' }], { lite: true }));
    expect(requests[requests.length - 1].model).toBe('moonshotai/kimi-k3');
    expect(second.some((e) => e.type === 'token')).toBe(true);
  });

  test('a refused WORK model is still a real error (nothing to fall back to here)', async () => {
    const { adapter } = adapterFor('nvidia', 'dead/model', () => {
      const e: any = new Error('model not found');
      e.status = 404;
      return e;
    });
    const events = await collect(adapter.chat([{ role: 'user', content: 'hi' }], {}));
    expect((events.find((e) => e.type === 'error') as any).recoverable).toBe(false);
  });
});

test('a serialized request that does not fit reports the measured excess without dispatch', async () => {
  const { adapter, requests } = adapterFor('openai', 'gpt-4.1', () => [stop]);
  const events = await collect(adapter.chat([{ role: 'user', content: 'payload '.repeat(3000) }],
    { maxTokens: 100, contextLimit: { window: 1024, margin: 32 } }));
  expect(requests).toHaveLength(0);
  const error = events.find(e => e.type === 'error');
  expect(error).toMatchObject({ kind: 'context', recoverable: true });
  expect(error?.excessTokens).toBeGreaterThan(2000);
});

it('uses direct answers only for hosted Lightning overview synthesis with automatic reasoning', async () => {
  const model = 'nvidia/nemotron-3.5-lightning-30b-a3b';
  const input = [{ role: 'user' as const, content: 'What is this project?' }];
  const respond = () => [{ choices: [{ delta: { content: 'A project overview.' }, finish_reason: 'stop' }] }];
  const { adapter, requests } = adapterFor('nvidia', model, respond);
  adapter.applyConfig({ reasoningEffort: '', temperature: 0.15, maxTokens: 1200 });
  await collect(adapter.chat(input, { directOverview: true }));
  await collect(adapter.chat(input, {}));
  await collect(adapter.chat(input, { directOverview: true, reasoningEffort: 'high' }));
  await collect(adapter.chat(input, { directOverview: true, tools: [{ name: 'read', input_schema: { type: 'object' } }] }));
  adapter.applyConfig({ reasoningEffort: 'medium' });
  await collect(adapter.chat(input, { directOverview: true }));
  expect(requests).toHaveLength(5);
  expect(requests[0].chat_template_kwargs).toEqual({ enable_thinking: false });
  expect(requests[0]).toMatchObject({ max_tokens: 128, temperature: 0.15 });
  for (const request of requests.slice(1)) {
    expect(request).not.toHaveProperty('chat_template_kwargs');
    expect(request.max_tokens).toBe(1200);
  }
  adapter.applyConfig({ reasoningEffort: '' });
  await collect(adapter.chat(input, { directOverview: true, maxTokens: 80, temperature: 0.3 }));
  expect(requests[5]).toMatchObject({ max_tokens: 80, temperature: 0.3 });
  for (const [provider, id, url] of [['openrouter', model], ['nvidia', 'other'], ['nvidia', model, 'http://localhost:1234/v1']]) {
    const other = adapterFor(provider, id, respond, url);
    await collect(other.adapter.chat(input, { directOverview: true }));
    expect(other.requests[0]).not.toHaveProperty('chat_template_kwargs');
    expect(other.requests[0].max_tokens).toBe(other.adapter.maxTokens);
  }
});

it('limits brief conversation only on automatic, tool-free hosted Lightning', async () => {
  const model = 'nvidia/nemotron-3.5-lightning-30b-a3b';
  const input = [{ role: 'user' as const, content: 'Do you perform audits?' }];
  const { adapter, requests } = adapterFor('nvidia', model, () => [stop]);
  const brief = { briefConversation: true };
  adapter.applyConfig({ reasoningEffort: '', maxTokens: 4096 });
  await collect(adapter.chat(input, brief));
  expect(requests[0]).toMatchObject({ max_tokens: 128, chat_template_kwargs: { enable_thinking: false } });
  expect(requests[0]).not.toHaveProperty('briefConversation');
  await collect(adapter.chat(input, { ...brief, reasoningEffort: 'high' }));
  await collect(adapter.chat(input, { ...brief, tools: [{ name: 'edit', input_schema: { type: 'object' } }] }));
  adapter.applyConfig({ reasoningEffort: 'medium' });
  await collect(adapter.chat(input, brief));
  expect(requests).toHaveLength(4);
  for (const request of requests.slice(1)) {
    expect(request).not.toHaveProperty('chat_template_kwargs');
    expect(request.max_tokens).toEqual(4096);
  }
});

it('reserves output for scoped edits only on automatic hosted Lightning and retains reasoning', async () => {
  const model = 'nvidia/nemotron-3.5-lightning-30b-a3b';
  const input = [{ role: 'user' as const, content: 'Update only clock.ts' }];
  const respond = () => [{ choices: [{ delta: { content: 'Changed.' }, finish_reason: 'stop' }] }];
  const options = { fileEditStage: 'edit' as const, tools: [{ name: 'EditFileTool', input_schema: { type: 'object' } }] };
  const { adapter, requests } = adapterFor('nvidia', model, respond);
  adapter.applyConfig({ reasoningEffort: '', maxTokens: 4096 });
  await collect(adapter.chat(input, options));
  await collect(adapter.chat(input, { ...options, fileEditStage: 'review' }));
  await collect(adapter.chat(input, { ...options, maxTokens: 800 }));
  await collect(adapter.chat(input, { ...options, reasoningEffort: 'high' }));
  await collect(adapter.chat(input, { tools: options.tools }));
  await collect(adapter.chat(input, { fileEditStage: 'edit' }));
  await collect(adapter.chat(input, { fileEditStage: 'review' }));
  adapter.applyConfig({ reasoningEffort: 'medium' });
  await collect(adapter.chat(input, options));
  expect(requests[0]).toMatchObject({ reasoning_budget: 768, max_tokens: 4096 });
  expect(requests[1]).toMatchObject({ reasoning_budget: 256, max_tokens: 4096 });
  expect(requests[2]).toMatchObject({ reasoning_budget: 400, max_tokens: 800 });
  for (const req of requests) {
    expect(req.chat_template_kwargs?.enable_thinking).not.toBe(false);
    expect(req).not.toHaveProperty('fileEditStage');
  }
  expect(requests[6].reasoning_budget).toBe(256);
  for (const i of [3, 4, 5, 7]) expect(requests[i]).not.toHaveProperty('reasoning_budget');
  for (const [provider, id, url] of [['openrouter', model], ['nvidia', 'other'], ['nvidia', model, 'http://localhost:1234/v1']]) {
    const other = adapterFor(provider, id, respond, url);
    await collect(other.adapter.chat(input, options));
    expect(other.requests[0]).not.toHaveProperty('reasoning_budget');
  }
});

it('reserves a bounded share for desktop reasoning and signals the cutoff only on supported wires', async () => {
  const model = 'nvidia/nemotron-3.5-lightning-30b-a3b';
  const { adapter, requests } = adapterFor('nvidia', model, () => [
    { choices: [{ delta: { reasoning_content: 'private' }, finish_reason: 'length' }] },
  ]);
  adapter.applyConfig({ reasoningEffort: '', maxTokens: 4096 });
  const input = [{ role: 'user' as const, content: 'Repair the failed checks.' }];
  for (const projectReasoning of ['work', 'review', 'retry'] as const) {
    const events = await collect(adapter.chat(input, { projectReasoning }));
    expect(events).toContainEqual({ type: 'truncated', reasoningBudgeted: true });
  }
  await collect(adapter.chat(input, { projectReasoning: 'work', reasoningEffort: 'high' }));
  expect(requests.map(r => r.reasoning_budget)).toEqual([1536, 1024, 256, undefined]);
  expect(requests.every(r => !r.projectReasoning && !r.chat_template_kwargs)).toBe(true);
});
