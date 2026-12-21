import { EventEmitter } from 'events';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { startPortHost, PORT_ACK } from '../protocol/port.host';
import { INBOUND_FIXTURES } from '../protocol/schema/fixtures';

/**
 * The monolith's protocol transport (record 64, M3), the only one since M4: one protocol message per port message, and
 * the bounds the old stdio transport had kept by an acknowledged window. Driven through a real MessageChannel.
 */

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

function open(options: { windowBytes?: number; handlers?: Record<string, unknown>; onClose?: () => void } = {}) {
  const { port1, port2 } = new MessageChannel();
  const emitter = new EventEmitter();
  const received: string[] = [];
  port2.on('message', (value: unknown) => { received.push(value as string); });
  const handle = startPortHost({ emitter, port: port1, windowBytes: options.windowBytes, onClose: options.onClose, ...(options.handlers as object) });
  const parsed = () => received.map((frame) => JSON.parse(frame) as { t: string; [k: string]: unknown });
  return { app: port2 as MessagePort, engine: port1 as MessagePort, emitter, handle, received, parsed, close: () => { handle(); port1.close(); port2.close(); } };
}

test('one protocol message per port message: a ping is answered with a pong, framed by nothing', async () => {
  const c = open();
  c.app.postMessage({ t: 'ping', id: 5 });
  await tick();
  expect(c.parsed().find((m) => m.t === 'pong')).toEqual(expect.objectContaining({ t: 'pong', id: 5 }));
  expect(c.received.every((frame) => typeof frame === 'string' && !frame.endsWith('\n'))).toBe(true);
  c.close();
});

test('each inbound kind reaches its handler through the port host (host.handlers.test.ts checks every kind)', async () => {
  const called = new Set<string>();
  const names = ['onInput', 'onInterrupt', 'onSteer', 'onQuery', 'onMenuSelect', 'onConfigGet', 'onConfigSet', 'onCatalogGet', 'onProviderSet', 'onResume', 'onControls'];
  const handlers = Object.fromEntries(names.map((name) => [name, () => { called.add(name); return name === 'onQuery' ? [] : name === 'onConfigGet' || name === 'onConfigSet' ? {} : undefined; }]));
  const c = open({ handlers });
  for (const frame of INBOUND_FIXTURES) c.app.postMessage(frame);
  await tick(50);
  expect(called.has('onSteer')).toBe(true);
  expect(called.has('onInput')).toBe(true);
  expect(called.size).toBeGreaterThanOrEqual(8);
  c.close();
});

test('output beyond the window waits for the app to acknowledge it, then flows', async () => {
  const c = open({ windowBytes: 600 });
  for (let i = 0; i < 20; i++) c.emitter.emit('status', `line ${i} ${'x'.repeat(80)}`);
  await tick();
  const first = c.received.length;
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(20);                    // the window held the rest back
  expect(c.handle.inFlightBytes()).toBeGreaterThanOrEqual(600);
  expect(c.handle.stats().backpressureEvents).toBeGreaterThan(0);
  const bytes = c.received.reduce((sum, frame) => sum + frame.length, 0);
  c.app.postMessage({ t: PORT_ACK, bytes });
  await tick();
  expect(c.received.length).toBeGreaterThan(first);   // the acknowledgement released more
  c.close();
});

test('an acknowledgement and junk are never taken for protocol messages', async () => {
  const onInput = jest.fn();
  const c = open({ handlers: { onInput } });
  const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  c.app.postMessage({ t: PORT_ACK, bytes: 10 });
  c.app.postMessage('input hello');
  c.app.postMessage({ text: 'no type' });
  c.app.postMessage({ t: 'input', text: 'real' });
  await tick();
  expect(onInput).toHaveBeenCalledTimes(1);
  // The optional input metadata is absent for a plain coding message.
  expect(onInput).toHaveBeenCalledWith('real', undefined, undefined, undefined);
  expect(stderr.mock.calls.map(([line]) => String(line)).filter((l) => l.includes('[port.host]'))).toHaveLength(2);
  stderr.mockRestore();
  c.close();
});

test('the app closing its end of the port is the engine\'s signal to shut down', async () => {
  const onClose = jest.fn();
  const c = open({ onClose });
  c.app.close();
  await tick(50);
  expect(onClose).toHaveBeenCalledTimes(1);
  c.handle();
});

test('congested and interrupted: queued display output for the cancelled turn is dropped, and the stop is acknowledged', async () => {
  const onInterrupt = jest.fn();
  const c = open({ windowBytes: 100, handlers: { onInterrupt } });
  // Never acknowledged: the window stays shut and the queue fills with display output.
  for (let i = 0; i < 400; i++) c.emitter.emit('stream_token', 'y'.repeat(20_000));
  await tick();
  expect(c.handle.stats().queuedBytes).toBeGreaterThan(1_000_000);
  c.app.postMessage({ t: 'interrupt' });
  await tick();
  expect(onInterrupt).toHaveBeenCalledTimes(1);
  expect(c.handle.stats().droppedBulkOnCancel).toBeGreaterThan(0);
  c.close();
});

// ─── the engine's own lifecycle messages (record 64, M3 follow-up) ──────────────────────────────────────────────────
// The heartbeat and the boot phases used to be written straight to stdout. Over the port stdout is only a log, so the
// supervisor never saw a heartbeat — and its hang detection only arms on the first one — nor a single boot phase.

test('the heartbeat goes out on the port, through the queue, like every other message', async () => {
  const c = open();
  c.handle.send({ t: 'health', uptimeMs: 1, rssMb: 2, heapMb: 3, eventLoopDelayMs: 4, activeTurn: false, phase: 'ready' });
  await tick();
  expect(c.parsed().find((m) => m.t === 'health')).toEqual(expect.objectContaining({ t: 'health', heapMb: 3, activeTurn: false }));
  expect(c.handle.stats().enqueuedCritical).toBeGreaterThan(0);
  c.close();
});

test('boot phases posted before the host exists are counted, so acknowledging them opens no room the window never gave', async () => {
  const { postLifecycle } = await import('../protocol/port.host');
  const { port1, port2 } = new MessageChannel();
  const received: string[] = [];
  port2.on('message', (value: unknown) => { received.push(value as string); });
  postLifecycle(port1, { t: 'boot', phase: 'booting', pid: 1 });
  postLifecycle(port1, { t: 'boot', phase: 'loading_tools', pid: 1, detail: 'container ready' });
  await tick();
  expect(received.map((frame) => JSON.parse(frame).t)).toEqual(['boot', 'boot']);
  const bootBytes = received.reduce((sum, frame) => sum + frame.length, 0);

  const handle = startPortHost({ emitter: new EventEmitter(), port: port1 });
  await tick();
  const hostBytes = received.slice(2).reduce((sum, frame) => sum + frame.length, 0);
  expect(hostBytes).toBeGreaterThan(0);                               // the handshake
  expect(handle.inFlightBytes()).toBe(bootBytes + hostBytes);
  port2.postMessage({ t: PORT_ACK, bytes: bootBytes });              // the app acknowledges the boot frames only
  await tick();
  expect(handle.inFlightBytes()).toBe(hostBytes);                     // exactly what the host itself has in flight
  handle();
  port1.close();
  port2.close();
});

test('a lifecycle message posted once the host is live takes its queue, not a side door', async () => {
  const { postLifecycle } = await import('../protocol/port.host');
  const c = open();
  await tick();
  const before = c.handle.stats().enqueuedCritical;
  postLifecycle(c.engine, { t: 'boot', phase: 'restoring_session', pid: 1 });
  await tick();
  expect(c.handle.stats().enqueuedCritical).toBe(before + 1);
  expect(c.parsed().filter((m) => m.t === 'boot')).toHaveLength(1);
  c.close();
});

test('positioned bursts flush in order before discard, across gaps and at the next event-loop turn', async () => {
  const c = open();
  const token = (text: string, offset: number, itemId = 'a') =>
    c.emitter.emit('stream_token', text, { itemId, turnId: 't', sequence: 0, offset, timestamp: 'now' });
  try {
    const initial = c.handle.inFlightBytes();
    token('A', 0);
    expect(c.handle.inFlightBytes()).toBeGreaterThan(initial);
    token('🌿', 1);
    token('B', 3);
    token('C', 8);
    token('D', 9, 'b');
    c.emitter.emit('stream_discard', { itemId: 'b' });
    token('E', 0, 'c');
    token('F', 1, 'c');
    token('G', 2, 'c');
    await tick();
    expect(c.parsed().filter(m => m.t === 'event').map(m => {
      const [text, at] = m.args as [string, { offset: number }];
      return m.name === 'stream_token' ? [text, at.offset] : m.name;
    })).toEqual([['A', 0], ['🌿B', 1], ['C', 8], ['D', 9], 'stream_discard', ['E', 0], ['FG', 1]]);
  } finally { c.close(); }
});

test('a stalled sequenced consumer gets approval, heartbeat and stop during a UTF-8 flood, then one final answer', async () => {
  const onInterrupt = jest.fn();
  const c = open({ windowBytes: 256, handlers: { sequenced: true, maxQueuedBytes: 65536, onInterrupt } });
  try {
    for (let i = 0; i < 1000; i++) c.emitter.emit('stream_token', '界'.repeat(4096));
    c.handle.send({ t: 'request', id: 1, kind: 'prompt', question: 'Proceed?', options: ['Allow'] });
    c.handle.send({ t: 'health', activeTurn: true, phase: 'ready', uptimeMs: 10, heapMb: 1, rssMb: 2, eventLoopDelayMs: 3 });
    c.emitter.emit('message', { id: 'final', role: 'assistant', segment: 'response', content: 'Done' });
    c.emitter.emit('spinner_state', 'idle', 'Ready');
    await tick();
    expect(c.parsed().slice(-2).map(m => m.t)).toEqual(['request', 'health']);
    expect(c.handle.stats().refusedBulk).toBeGreaterThan(900);
    expect(c.handle.stats().peakQueuedBytes).toBeLessThanOrEqual(65536);
    const first = c.received.length;
    const bytes = c.received.reduce((n, frame) => n + Buffer.byteLength(frame), 0);
    expect(c.handle.inFlightBytes()).toBe(bytes);
    c.app.postMessage({ t: PORT_ACK, bytes: bytes + 1, sequence: first });
    c.app.postMessage({ t: PORT_ACK, bytes, sequence: first + 1 });
    c.app.postMessage({ t: 'interrupt' });
    await tick();
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    expect(c.received).toHaveLength(first);
    const ack = { t: PORT_ACK, bytes, sequence: first };
    c.app.postMessage(ack); c.app.postMessage(ack);
    let count = first;
    for (let i = 0; i < 5; i++) {
      await tick();
      const sent = c.received.slice(count).reduce((n, frame) => n + Buffer.byteLength(frame), 0);
      expect(c.handle.inFlightBytes()).toBe(sent);
      if (!sent) break;
      count = c.received.length;
      c.app.postMessage({ t: PORT_ACK, bytes: sent, sequence: count });
    }
    const events = c.parsed().map(m => m.name).filter(name => name === 'message' || name === 'spinner_state');
    expect(events).toEqual(['message', 'spinner_state']);
    expect(c.handle.inFlightBytes()).toBe(0);
  } finally { c.close(); }
});

test('a failed critical channel reports failure once for supervisor recovery', () => {
  const onFailure = jest.fn();
  const c = open({ windowBytes: 10, handlers: { sequenced: true, onFailure, maxQueuedBytes: 1024 } });
  try {
    for (let i = 0; i < 20; i++) c.emitter.emit('message', { role: 'assistant', content: 'x'.repeat(2000) });
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(c.handle.stats().overflowed).toBe(true);
  } finally { c.close(); }
});

test('a large tool result travels by verified archive reference', async () => {
  const { readArchivedOutput } = await import('../context/output.archive');
  const c = open({ handlers: { sequenced: true } });
  try {
    const output = 'one line of evidence\n'.repeat(16000);
    c.emitter.emit('tool_call_result', { id: 'tool', status: 'success', output });
    await tick();
    const frame = c.received.find(chunk => chunk.includes('tool_call_result'))!;
    expect(Buffer.byteLength(frame)).toBeLessThan(1024);
    const handle = frame.match(/archive:[0-9a-f]{32}/)?.[0];
    expect(readArchivedOutput(handle!)).toMatchObject({ ok: true, text: output });
  } finally { c.close(); }
});
