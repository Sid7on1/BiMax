import * as http from 'node:http';
import OpenAI from 'openai';
import { LlmAdapter } from '../core/llm.adapter';
import { ApiKeyManager } from '../credits/api.key.manager';
import { MemoryKeyUsageStore } from '../credits/key.usage.ledger';
import { hedgedRequest } from '../core/hedged.request';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

async function endpoint(mode: 'preamble' | 'headers' | 'stream' | 'success' | 'hedge' |
  'drop-action' | 'drop-trailer' | 'drop-refusal' | 'drop-text-trailer') {
  const started = deferred<void>();
  const closed = deferred<void>();
  const requests: string[] = [];
  let closedCount = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      requests.push(req.url!);
      res.on('close', () => { closedCount += 1; if (closedCount === (mode === 'hedge' ? 2 : 1)) closed.resolve(); });
      started.resolve();
      if (mode === 'headers' || (mode === 'hedge' && req.url!.startsWith('/slow/'))) return;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      if (mode.startsWith('drop-')) {
        const delta = mode === 'drop-text-trailer' ? { content: 'Completed answer.' } : {
          tool_calls: [{ index: 0, id: 'edit1', type: 'function', function: { name: 'edit', arguments: '{"x":1}' } }],
        };
        const finish = mode === 'drop-action' ? null : mode === 'drop-refusal' ? 'content_filter'
          : mode === 'drop-trailer' ? 'tool_calls' : 'stop';
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n');
        // End the connection without a final [DONE] frame or HTTP terminator.
        setTimeout(() => res.destroy(), 60);
        return;
      }
      if (mode === 'preamble') {
        res.flushHeaders();
        setTimeout(() => res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant' } }] }) + '\n\n'), 700);
        return;
      }
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'fixture reply' }, finish_reason: null }] }) + '\n\n');
      if (mode === 'stream') return;
      res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  const manager = new ApiKeyManager([{ keyStr: 'local-fixture-key', provider: 'nvidia', baseURL: `${base}/v1`, model: 'meta/llama-3.3-70b-instruct' }], { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(manager);
  adapter.applyConfig({ model: 'meta/llama-3.3-70b-instruct' });
  (adapter as any).implicitThink = false;
  return { base, adapter, manager, started, closed, requests,
    close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

test.each(['drop-action', 'drop-trailer', 'drop-refusal', 'drop-text-trailer'] as const)(
  'real SDK socket reset preserves the completion boundary for %s', async mode => {
    const f = await endpoint(mode);
    try {
      const events = [];
      for await (const event of f.adapter.chat([], { tools: [{ name: 'edit', input_schema: { type: 'object' } }] }))
        events.push(event);
      const calls = events.filter(e => e.type === 'tool_call');
      expect(calls).toHaveLength(mode === 'drop-trailer' ? 1 : 0);
      if (mode === 'drop-trailer') expect(calls[0]).toMatchObject({ name: 'edit', args: '{"x":1}' });
      if (mode === 'drop-text-trailer') expect(events[0]).toEqual({ type: 'token', text: 'Completed answer.' });
      if (mode === 'drop-action') {
        expect(events.at(-1)).toMatchObject({ type: 'error', status: 0, recoverable: true, streamInterrupted: 'during_generation' });
      } else if (mode === 'drop-refusal') {
        expect(events.at(-1)).toMatchObject({ type: 'error', recoverable: false });
      } else expect(events.at(-1)).toEqual({ type: 'done' });
      expect(events.some(e => e.type === 'usage')).toBe(false);
      expect(f.requests).toHaveLength(1);
      expect(f.manager.getStates()[0].fail).toBe(0);
    } finally { await f.close(); }
  },
);

test('real SDK header Stop reaches the local server and preserves key health and configuration', async () => {
  const f = await endpoint('headers');
  const stop = new AbortController();
  const before = f.adapter.readEffective();
  const events: any[] = [];
  const report = jest.spyOn(f.manager, 'reportKeyResult');
  try {
    const run = (async () => { for await (const event of f.adapter.chat([{ role: 'user', content: 'hello' }], { signal: stop.signal })) events.push(event); })();
    await f.started.promise;
    stop.abort(new Error('local fixture Stop'));
    await run;
    await f.closed.promise;
    expect(events).toEqual([{ type: 'error', message: 'Request cancelled.', recoverable: false }]);
    expect(f.requests).toEqual(['/v1/chat/completions']);
    expect(report).not.toHaveBeenCalled();
    expect(f.adapter.readEffective()).toEqual(before);
  } finally { jest.restoreAllMocks(); await f.close(); }
});

test('real SDK mid-stream Stop closes the response without emitting done or retrying', async () => {
  const f = await endpoint('stream');
  const stop = new AbortController();
  const chat = f.adapter.chat([], { signal: stop.signal });
  try {
    expect((await chat.next()).value).toEqual({ type: 'token', text: 'fixture reply' });
    const pending = chat.next();
    stop.abort(new Error('Stop during response'));
    expect((await pending).value).toMatchObject({ type: 'error', recoverable: false });
    expect((await chat.next()).done).toBe(true);
    await f.closed.promise;
    expect(f.requests).toHaveLength(1);
    expect(f.manager.getStates()[0].fail).toBe(0);
  } finally { await chat.return(undefined); await f.close(); }
});

test('a real successful SSE response still emits exact text and one done', async () => {
  const f = await endpoint('success');
  try {
    const events = [];
    for await (const event of f.adapter.chat([], {})) events.push(event);
    await f.closed.promise;
    expect(events).toEqual([{ type: 'token', text: 'fixture reply' }, { type: 'done' }]);
    expect(f.requests).toHaveLength(1);
    expect(f.manager.getStates()[0].ok).toBe(1);
  } finally { await f.close(); }
});

test('real SDK hedge uses exactly two HTTP requests and closes its held loser', async () => {
  const f = await endpoint('hedge');
  try {
    const result = await hedgedRequest({ first: 'slow', budgetMs: 1500, hedgeAfterMs: 30, nextKey: async () => 'fast',
      start: (key, timeout) => {
        const controller = new AbortController();
        const client = new OpenAI({ apiKey: 'local-fixture-key', baseURL: `${f.base}/${key}/v1`, maxRetries: 0 });
        return { promise: client.chat.completions.create({ model: 'fixture', messages: [], stream: true }, { signal: controller.signal, timeout }), abort: () => controller.abort() };
      },
    });
    let text = '';
    for await (const chunk of result.value) text += chunk.choices[0]?.delta?.content ?? '';
    await f.closed.promise;
    expect(result.key).toBe('fast');
    expect(text).toBe('fixture reply');
    expect(f.requests).toEqual(['/slow/v1/chat/completions', '/fast/v1/chat/completions']);
  } finally { await f.close(); }
});

test('real SDK header deadline closes the held request and reports a stall instead of done', async () => {
  const f = await endpoint('headers');
  f.adapter.firstChunkTimeoutMs = 180000;
  f.adapter.requestTimeout = 80;
  try {
    const events = [];
    for await (const event of f.adapter.chat([], {})) events.push(event);
    await f.closed.promise;
    expect(f.requests).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ type: 'error', recoverable: true, message: expect.stringMatching(/no response headers for [0-9]s/) }));
    expect(events.some(event => event.type === 'done')).toBe(false);
    expect(f.manager.getStates()[0].hangs).toBe(1);
  } finally { await f.close(); }
});

test.each([
  ['nvidia', 'nvidia/nemotron-3-ultra-550b-a55b'],
  ['openai', 'gpt-4o'],
  ['openrouter', 'meta-llama/llama-3.3-70b-instruct'],
])('%s adapter reconstructs identical fragmented multi-file arguments over loopback', async (provider, model) => {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    let payload = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { payload += chunk; });
    req.on('end', () => {
      requests.push(JSON.parse(payload).model);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const delta = (value: object, finish: string | null = null) =>
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: value, finish_reason: finish }] }) + '\n\n');
      delta({ tool_calls: [{ index: 0, id: 'r1', type: 'function', function: {
        name: 'ReadFileTool', arguments: '{"path":"main.ts","rel' } }] });
      delta({ tool_calls: [{ index: 0, function: { arguments: 'atedPaths":["a.ts","b.ts"]}' } }] });
      delta({}, 'tool_calls');
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseURL = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port + '/v1';
    const manager = new ApiKeyManager([{ keyStr: 'local-fixture-key', provider, baseURL, model }], { store: new MemoryKeyUsageStore() });
    const adapter = new LlmAdapter(manager);
    adapter.applyConfig({ model });
    const calls = [];
    for await (const event of adapter.chat([{ role: 'user', content: 'Inspect the three files.' }], {
      signal: AbortSignal.timeout(5000),
      tools: [{ type: 'function', function: { name: 'ReadFileTool', parameters: { type: 'object', properties: {
        path: { type: 'string' }, relatedPaths: { type: 'array', items: { type: 'string' } },
      } } } }],
    })) {
      if (event.type === 'tool_call') calls.push([event.name, JSON.parse(event.args)]);
    }
    expect(requests).toEqual([model]);
    expect(calls).toEqual([['ReadFileTool', { path: 'main.ts', relatedPaths: ['a.ts', 'b.ts'] }]]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 10000);

test('a late empty preamble does not shorten the reported first-token wait', async () => {
  const f = await endpoint('preamble');
  f.adapter.firstChunkTimeoutMs = 1000;
  try {
    const events = [];
    for await (const event of f.adapter.chat([], {})) events.push(event);
    await f.closed.promise;
    expect(events).toContainEqual(expect.objectContaining({ type: 'error', message: expect.stringContaining('no first token for 1s') }));
    expect(f.requests).toHaveLength(1);
  } finally { await f.close(); }
});
