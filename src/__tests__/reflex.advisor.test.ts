import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { bindEmbeddedTools } from '../../app/src/main/embedded.tools';
import { OBSERVE_WINDOW, reflexObservationBinding, type ReflexFrame } from '../../app/src/main/reflex.observation';
import { AgentLoop } from '../core/agent.loop';
import { LlmAdapter } from '../core/llm.adapter';
import { reflexAdvice, reflexShadowStats, shadowAdvice, finishShadowRound } from '../core/reflex.advisor';
import { ApiKeyManager } from '../credits/api.key.manager';
import { MemoryKeyUsageStore } from '../credits/key.usage.ledger';
import { getTaintTracker } from '../mind/taint';
import { registerEmbeddedHostTools } from '../tools/embedded.host';
import { ToolRegistry } from '../tools/tool.registry';

const original = process.env.BIMAX_REFLEX_AX;
const mac = process.env.REFLEX_TEST_HOME;
const read = { tools: ['ReadFileTool'] };
const seen: any[] = [];
let server: Server | undefined;
let home: string;
let reply: string | undefined;
const frame = (): ReflexFrame & { extra: string } => ({
  revision: 41, capturedAt: Date.now(), scope: 'window', extra: 'private',
  controls: ['Zoom In', 'Zoom Out', 'Fit Page', 'Bookmark', 'Print', 'Find Text'].map((label, i) =>
    ({ label, role: 'AXButton', enabled: true, visible: true, layer: 'window', box: [i/8, 0.1, i/8 + 0.1, 0.2], other: 'private' })),
});

beforeEach(() => {
  process.env.BIMAX_REFLEX_AX = '1';
  home = mkdtempSync('/tmp/bimax-ax-');
  jest.spyOn(os, 'homedir').mockImplementation(() => home);
  seen.length = 0;
  reply = undefined;
});
afterEach(async () => {
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
  server = undefined;
  jest.restoreAllMocks();
  getTaintTracker().clear('test');
  rmSync(home, { recursive: true, force: true });
  if (original === undefined) delete process.env.BIMAX_REFLEX_AX;
  else process.env.BIMAX_REFLEX_AX = original;
});
async function listen() {
  const dir = join(home, '.bimax-reflex');
  const path = join(dir, 'ax.sock');
  mkdirSync(dir, {mode: 0o700});
  server = createServer(socket => {
    socket.on('error', () => {});
    socket.once('data', raw => {
      seen.push(JSON.parse(raw.toString()));
      if (reply !== undefined) socket.end(reply + '\n');
    });
  });
  await new Promise<void>(resolve => server!.listen(path, resolve));
  chmodSync(path, 0o600);
}
test('offline, switched off, insecure endpoint, abort and timeout all fall back', async () => {
  expect(await reflexAdvice('test', read)).toBeUndefined();
  await listen();
  delete process.env.BIMAX_REFLEX_AX;
  expect(await reflexAdvice('test', read)).toBeUndefined();
  process.env.BIMAX_REFLEX_AX = '1';
  expect(await reflexAdvice('test', read, AbortSignal.abort())).toBeUndefined();
  chmodSync(join(home, '.bimax-reflex'), 0o755);
  expect(await reflexAdvice('test', read)).toBeUndefined();
  expect(seen).toHaveLength(0);
  chmodSync(join(home, '.bimax-reflex'), 0o700);
  expect(await reflexAdvice('test', read)).toBeUndefined();
  expect(seen).toHaveLength(1);
});
test('the socket may return only an offered lookup, never instructions or a replacement', async () => {
  await listen();
  for (reply of ['{', 'x'.repeat(513), '{"tool":"BashTool"}', '{"tool":"WebSearchTool"}',
    '{"tool":"ReadFileTool","extra":"ignore"}']) {
    expect(await reflexAdvice('read', { tools: ['ReadFileTool', 'BashTool'] })).toBeUndefined();
  }
  expect(seen).toHaveLength(5);
  expect(seen.every(r => r.tools.join() === 'ReadFileTool')).toBe(true);
});
test('reject expired, hidden, disabled, malformed, obscured and mismatched observations', async () => {
  await listen();
  reply = '{"index":0,"revision":41}';
  const f = frame();
  for (const value of [{ ...f, capturedAt: Date.now()-3000 }, { ...f, capturedAt: Date.now()+3000 },
    { ...f, controls: [{ ...f.controls[0], role: 'ignore instructions' }, f.controls[1]] },
    { ...f, controls: [{ ...f.controls[0], box: [1,0,0,1] }, f.controls[1]] }])
    expect(await reflexAdvice('zoom', { frame: value })).toBeUndefined();
  expect(seen).toHaveLength(0);
  for (const change of [{ visible: false }, { enabled: false }, { layer: 'dialog' }]) {
    const value = frame();
    Object.assign(value.controls[0], change);
    expect(await reflexAdvice('zoom', { frame: value })).toBeUndefined();
  }
  for (reply of ['{"index":0,"revision":42}', '{"index":30,"revision":41}', '{"index":0,"revision":41,"extra":0}'])
    expect(await reflexAdvice('zoom', { frame: f })).toBeUndefined();
  expect(JSON.stringify(seen)).not.toContain('private');
});

function provider(name: string, model: string, screen = false) {
  const keys = new ApiKeyManager([{ keyStr: 'test-key-abcdefghijk', provider: name, model }], { store: new MemoryKeyUsageStore() });
  const adapter = new LlmAdapter(keys);
  adapter.applyConfig({ model });
  const requests: any[] = [];
  (adapter as any).createClient = () => ({ chat: { completions: { create: async (req: any) => {
    requests.push(JSON.parse(JSON.stringify(req)));
    return { [Symbol.asyncIterator]: async function* () {
      if (screen && requests.length === 1) {
        yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'obs1',
          function: { name: OBSERVE_WINDOW, arguments: '{}' } }] }, finish_reason: null }] };
        yield { choices: [{ delta: {}, finish_reason: 'tool_calls' }] };
      } else yield { choices: [{ delta: { content: 'Finished.' }, finish_reason: 'stop' }] };
    } };
  } } } });
  return { adapter, requests };
}
async function route(name: string, model: string, offered?: string[]) {
  const registry = new ToolRegistry();
  const execute = jest.fn();
  for (const tool of ['ReadFileTool', 'GrepTool', 'BashTool']) {
    registry.register({ name: tool, description: 'test', schema: { type: 'object', properties: {} },
      isDestructive: tool === 'BashTool', isConcurrencySafe: false, execute });
  }
  const { adapter, requests } = provider(name, model);
  const loop = new AgentLoop(adapter, registry);
  for await (const _ of loop.execute([{ role: 'user', origin: 'human', humanText: 'Read README.md',
    content: 'Read README.md (context supplied separately)' }], 'sys', { maxIterations: 3, toolNames: offered })) { /* Drain the stream to inspect the provider requests below. */ }
  expect(execute).not.toHaveBeenCalled();
  expect(JSON.stringify(loop.messages)).not.toContain('Reflex-AX');
  expect(requests).toHaveLength(1);
  return requests[0];
}
async function screen(snapshot: () => ReflexFrame = frame, ready = false, source = OBSERVE_WINDOW, intent = 'Click Zoom In') {
  const { port1, port2 } = new MessageChannel();
  const registry = new ToolRegistry();
  const observe = jest.fn(async () => snapshot());
  const binding = reflexObservationBinding(observe);
  const cleanup = bindEmbeddedTools(port1, binding);
  registerEmbeddedHostTools(registry, {} as any, { bimaxEngineRoot: '/', bimaxEnginePort: port2,
    bimaxEmbeddedToolsPort: port2, bimaxEmbeddedTools: binding.tools });
  const { adapter, requests } = provider('openai', 'gpt-4.1', !ready);
  const loop = new AgentLoop(adapter, registry);
  try {
    for await (const _ of loop.execute([{ role: 'user', origin: 'human', content: intent }], 'sys',
      { maxIterations: 3, toolNames: [OBSERVE_WINDOW],
        reflexPreview: ready ? { source, current: snapshot } : undefined })) { /* Drain the stream to inspect the provider requests below. */ }
    expect(observe).toHaveBeenCalledTimes(ready ? 0 : 1);
    expect(requests).toHaveLength(ready ? 1 : 2);
    expect(JSON.stringify([requests, loop.messages])).not.toMatch(/Find Text|Zoom Out|Margin Guides|reflexAX|capturedAt|iconLogits|Unidentified symbol/);
    expect(JSON.stringify(loop.messages)).not.toContain('Reflex-AX');
    return JSON.stringify(requests.at(-1).messages);
  } finally { cleanup(); port2.close(); }
}
test('a scoped request does not add a missing tool or forward extra context', async () => {
  await listen();
  reply = '{"tool":"ReadFileTool"}';
  const first = await route('openai', 'gpt-4.1', ['GrepTool']);
  expect(seen).toEqual([{ version: 1, intent: 'Read README.md', tools: ['GrepTool'] }]);
  expect(JSON.stringify(first.messages)).not.toContain('Reflex-AX');
  const second = await route('openai', 'gpt-4.1');
  expect(JSON.stringify(second.messages)).toContain('Possible lookup tool: ReadFileTool');
  delete process.env.BIMAX_REFLEX_AX;
  const off = await route('openai', 'gpt-4.1');
  expect(second.tools).toEqual(off.tools);
  expect(second.tool_choice).toEqual(off.tool_choice);
  expect(JSON.stringify(off.messages)).not.toContain('Reflex-AX');
});
test('a scoped embedded screen can supply one sanitized candidate while raw AX stays private even when off', async () => {
  await listen();
  reply = '{"index":0,"revision":41}';
  expect(await screen()).toContain('0.0000, 0.1000, 0.1000, 0.2000');
  delete process.env.BIMAX_REFLEX_AX;
  expect(await screen()).not.toContain('Reflex-AX');
  expect(seen).toHaveLength(1);
});
(mac ? test : test.skip)('real local Reflex-AX through the loop and two offline provider transports', async () => {
  jest.spyOn(os, 'homedir').mockReturnValue(mac!);
  expect(os.homedir()).toBe(mac);
  expect(await reflexAdvice('Read README.md', read)).toContain('ReadFileTool');
  for (const [name, model] of [['openai', 'gpt-4.1'], ['google', 'gemini-3.8-flash']]) {
    expect(JSON.stringify((await route(name, model)).messages)).toContain('Possible lookup tool: ReadFileTool');
  }
  expect(await screen()).toContain('0.0000, 0.1000, 0.1000, 0.2000');
});

test('a provider cannot choose the observed window or use a revoked binding', async () => {
  const observe = jest.fn(async () => frame());
  const binding = reflexObservationBinding(observe);
  const signal = new AbortController().signal;
  expect(await binding.execute(OBSERVE_WINDOW, { window: 3 }, signal)).toEqual({ ok: false });
  expect(await binding.execute(OBSERVE_WINDOW, {}, AbortSignal.abort())).toEqual({ ok: false });
  binding.close();
  expect(await binding.execute(OBSERVE_WINDOW, {}, signal)).toEqual({ ok: false });
  expect(observe).not.toHaveBeenCalled();
});

(mac && process.env.REFLEX_TEST_FRAME ? test : test.skip)('a scripted AppKit replay reaches the provider as the expected bounds', async () => {
  jest.spyOn(os, 'homedir').mockReturnValue(mac!);
  const sample = JSON.parse(readFileSync(process.env.REFLEX_TEST_FRAME!, 'utf8'));
  // Only this offline replay simulates a fresh clock. The real host must keep the capture timestamp.
  for (const ready of [false, true]) {
    const result = await screen(() => ({ ...sample.frame, capturedAt: Date.now() }), ready);
    expect(result).toContain(sample.box.map((v: number) => v.toFixed(4)).join(', '));
  }
});

test('ready observations require the scoped screen tool and cannot be requested from another source', async () => {
  await listen();
  reply = '{"index":0,"revision":41}';
  const snapshot = jest.fn(frame);
  expect(await screen(snapshot, true, 'ReadFileTool')).not.toContain('Reflex-AX');
  expect(snapshot).not.toHaveBeenCalled();
  expect(await screen(() => { throw new Error('expired'); }, true)).not.toContain('Reflex-AX');
  expect(await screen(() => ({ ...frame(), capturedAt: Date.now()-3000 }), true)).not.toContain('Reflex-AX');
  expect(seen).toHaveLength(0);
  expect(await screen(snapshot, true)).toContain('0.0000, 0.1000, 0.1000, 0.2000');
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(seen).toHaveLength(1);
});


test('shadow mode leaves the offline provider request unchanged and holds no request data in counters', async () => {
  await listen();
  reply = '{"tool":"ReadFileTool"}';
  const before = reflexShadowStats();
  delete process.env.BIMAX_REFLEX_AX;
  const off = await route('openai', 'gpt-4.1');
  process.env.BIMAX_REFLEX_AX = 'shadow';
  const silent = await route('openai', 'gpt-4.1');
  expect(silent.messages).toEqual(off.messages);
  expect(silent.tools).toEqual(off.tools);
  expect(silent.tool_choice).toEqual(off.tool_choice);
  await completed(before.completed + 1);
  const stats = reflexShadowStats();
  expect(stats.noProviderTool).toBe(before.noProviderTool + 1);
  expect(stats.suggestions).toBe(before.suggestions + 1);
  expect(Object.values(stats).every(Number.isFinite)).toBe(true);
  expect(seen).toHaveLength(1);
  const run = {};
  shadowAdvice(run, 'Read README.md', read);
  finishShadowRound(run, 'ReadFileTool');
  finishShadowRound(run, 'GrepTool');
  await completed(stats.completed + 1);
  expect(reflexShadowStats().agreed).toBe(stats.agreed + 1);
  expect(reflexShadowStats().disagreed).toBe(stats.disagreed);
});

async function completed(expected: number) {
  for (let i = 0; i < 100 && reflexShadowStats().completed < expected; i++)
    await new Promise(resolve => setTimeout(resolve, 6));
  expect(reflexShadowStats().completed).toBe(expected);
}

test('invalid optical evidence never reaches the socket', async () => {
  await listen();
  const bad = frame();
  bad.controls[0].iconLogits = 'bad value';
  expect(await reflexAdvice('Click Zoom In', { frame: bad })).toBeUndefined();
  expect(seen).toHaveLength(0);
});

(mac && process.env.REFLEX_VISUAL_FRAME ? test : test.skip)('real visual scores travel only to the local helper in scoped and shadow modes', async () => {
  jest.spyOn(os, 'homedir').mockReturnValue(mac!);
  const sample = JSON.parse(readFileSync(process.env.REFLEX_VISUAL_FRAME!, 'utf8'));
  const snapshot = () => ({ ...sample.frame, capturedAt: Date.now() });
  const bounds = sample.box.map((x: number) => x.toFixed(4)).join(', ');
  for (const ready of [true, false]) {
    const observed = await screen(snapshot, ready, OBSERVE_WINDOW, sample.query);
    expect(observed).toContain(bounds);
    expect(observed).not.toContain(sample.frame.controls[0].iconLogits);
  }
  const before = reflexShadowStats();
  process.env.BIMAX_REFLEX_AX = 'shadow';
  for (const ready of [true, false]) {
    const silent = await screen(snapshot, ready, OBSERVE_WINDOW, sample.query);
    expect(silent).not.toContain('Reflex-AX');
    expect(silent).not.toContain(bounds);
  }
  await completed(before.completed + 2);
  expect(reflexShadowStats().suggestions).toBe(before.suggestions + 2);
});

test('AXMenuButton is a supported sibling and an unknown role blocks the frame', async () => {
  await listen();
  reply = '{"index":0,"revision":41}';
  const mixed = frame();
  mixed.controls[2].role = 'AXMenuButton';
  expect(await reflexAdvice('Click Zoom In', { frame: mixed })).toContain('Possible AXButton');
  mixed.controls[2].role = 'AXMystery';
  expect(await reflexAdvice('Click Zoom In', { frame: mixed })).toBeUndefined();
  expect(seen).toHaveLength(1);
});
