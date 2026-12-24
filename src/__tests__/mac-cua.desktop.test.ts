import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { combineEmbeddedTools } from '../../app/src/main/embedded.tools';
import { CalculatorPreview } from '../../app/src/main/mac-cua.desktop';

const SNAPSHOT = 'f9edaae9-eb39-463f-a5c2-d00c51201605';
const APP = 'com.apple.calculator';
const OBSERVED = { ok: true, app: APP, snapshot: SNAPSHOT, nodes: [{ ref: 'n1', role: 'AXButton', label: '7', actions: ['press'] }], truncated: false };
const invoke = (binding: ReturnType<CalculatorPreview['binding']>, args: unknown) =>
  binding!.execute('MacComputerTool', args, new AbortController().signal);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

function harness(enabled = true) {
  const dir = mkdtempSync(path.join(tmpdir(), 'bimax-cua-host-'));
  const helper = path.join(dir, 'calculator-fixture');
  // A deterministic local child exercises the actual host's JSONL and lifecycle. It never reads the desktop.
  writeFileSync(helper, `#!/bin/sh
while IFS= read -r request; do
  case "$request" in
    *'"op":"observe"'*) printf '%s\\n' '${JSON.stringify(OBSERVED)}' ;;
    *'"op":"press"'*) printf '%s\\n' '{"ok":true,"performed":true}' ;;
    *) exit 2 ;;
  esac
done
`, { mode: 0o700 });
  const window = { isFocused: () => false } as BrowserWindow;
  const target = { thread: 'chosen-conversation', ready: true, running: false, window, inputId: undefined as string | undefined };
  const replies = { ask: async (_window: BrowserWindow, _options: MessageBoxOptions) => ({ response: 1 }) };
  const ask = jest.fn((win: BrowserWindow, options: MessageBoxOptions) => replies.ask(win, options));
  const deps = { enabled, platform: 'darwin' as const, helper, stopKey: () => true, trustedAX: () => true, target: () => target, ask, notice: jest.fn() };
  const preview = new CalculatorPreview(deps);
  const binding = preview.binding(target.thread);
  function begin() {
    const text = preview.attachInput(target.thread, 'human-input', 'Enter 7 in Calculator.');
    target.inputId = 'human-input';
    target.ready = false; target.running = true;
    return text;
  }
  return { preview, binding, target, begin, replies, ask, deps,
    dispose: () => { preview.stop(); binding?.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('native consent + exact next composer input allows observation and one approved press through child stdio', async () => {
  const h = harness();
  try {
    await expect(invoke(h.binding, { action: 'observe' })).resolves.toMatchObject({ ok: false });
    await h.preview.arm();
    expect(h.ask.mock.calls[0][1].detail).toContain('No screenshots');
    expect(h.begin()).toContain('MacComputerTool');
    const observed = await invoke(h.binding, { action: 'observe' });
    expect(observed).toMatchObject({ ok: true, app: APP, snapshot: SNAPSHOT });
    await expect(invoke(h.binding, { action: 'press', snapshot: SNAPSHOT, ref: 'n1' })).resolves.toMatchObject({ ok: true });
    expect(h.ask.mock.calls[1][1].detail).toContain('Button: 7');
    await expect(invoke(h.binding, { action: 'press', snapshot: SNAPSHOT, ref: 'n1' })).resolves.toMatchObject({ ok: false });
    expect(h.ask).toHaveBeenCalledTimes(2);
  } finally { h.dispose(); }
});

test('changing owning conversation or composer input revokes the approved desktop grant', async () => {
  const h = harness();
  try {
    await h.preview.arm(); h.begin();
    h.target.inputId = 'background-input';
    await expect(invoke(h.binding, { action: 'observe' })).resolves.toMatchObject({ ok: false });
    h.preview.select('another-conversation');
    h.target.inputId = 'human-input';
    await expect(invoke(h.binding, { action: 'observe' })).resolves.toMatchObject({ ok: false });
  } finally { h.dispose(); }
});

test('Stop during native approval never uses a late affirmative response', async () => {
  const h = harness();
  const asked = deferred<AbortSignal | undefined>();
  const answer = deferred<{ response: number }>();
  h.replies.ask = async (_window, options) => {
    if (options.message === 'Press this Calculator button?') { asked.resolve(options.signal); return answer.promise; }
    return { response: 1 };
  };
  try {
    await h.preview.arm(); h.begin();
    await expect(invoke(h.binding, { action: 'observe' })).resolves.toMatchObject({ ok: true });
    const action = invoke(h.binding, { action: 'press', snapshot: SNAPSHOT, ref: 'n1' });
    const signal = await asked.promise;
    h.preview.stop();
    expect(signal?.aborted).toBe(true);
    answer.resolve({ response: 1 });
    await expect(action).resolves.toMatchObject({ ok: false });
  } finally { answer.resolve({ response: 0 }); h.dispose(); }
});

test('wrong worker after restart and missing emergency shortcut fail closed', async () => {
  const h = harness();
  try {
    await h.preview.arm(); h.begin();
    const restarted = h.preview.binding(h.target.thread);
    await expect(invoke(h.binding, { action: 'observe' })).resolves.toMatchObject({ ok: false });
    await expect(invoke(restarted, { action: 'observe' })).resolves.toMatchObject({ ok: false });
    h.target.ready = true; h.target.running = false;
    h.deps.stopKey = () => false;
    await h.preview.arm();
    expect(h.ask.mock.calls.at(-1)?.[1].detail).toContain('emergency Stop shortcut');
    expect(h.begin()).not.toContain('MacComputerTool');
    restarted?.close();
  } finally { h.dispose(); }
});

test('unpackaged builds never make the embedded helper or consent available', async () => {
  const h = harness(false);
  try {
    expect(h.binding).toBeUndefined();
    await h.preview.arm();
    expect(h.ask).not.toHaveBeenCalled();
  } finally { h.dispose(); }
});

test('the Calculator transport does not replace the existing output binding', async () => {
  const file = {
    tools: [{ name: 'CreateOutput', description: 'Draft a document', schema: {} }],
    execute: jest.fn(async () => 'file'), close: jest.fn(),
  };
  const calculator = {
    tools: [{ name: 'MacComputerTool', description: 'Calculator', schema: {}, scopeOnly: true }],
    execute: jest.fn(async () => 'calculator'), close: jest.fn(),
  };
  const binding = combineEmbeddedTools(file, calculator);
  const signal = new AbortController().signal;
  expect(binding.tools.map(tool => tool.name)).toEqual(['CreateOutput', 'MacComputerTool']);
  await expect(binding.execute('CreateOutput', { name: 'hello' }, signal)).resolves.toBe('file');
  await expect(binding.execute('MacComputerTool', { action: 'observe' }, signal)).resolves.toBe('calculator');
  expect(file.execute).toHaveBeenCalledWith('CreateOutput', { name: 'hello' }, signal);
  expect(calculator.execute).toHaveBeenCalledWith('MacComputerTool', { action: 'observe' }, signal);
  binding.close();
  expect(file.close).toHaveBeenCalledTimes(1);
  expect(calculator.close).toHaveBeenCalledTimes(1);
});
