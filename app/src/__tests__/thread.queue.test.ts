import { RealEngineAdapter } from '../main/responder/adapter';
import { engineReducer, initialEngineState } from '../renderer/src/engine.state';
import type { Outbound } from '../renderer/src/protocol';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ThreadManager, type SavedThread } from '../main/thread.manager';
import { ThreadStorage } from '../main/thread.storage';

/**
 * Backlog F1 (record 46, T01): a message the user sent is saved before it is accepted, survives a crash, an engine
 * restart, a model switch and a reload, and is dropped only by the user's Stop or interrupt. A message that was being
 * worked on when the engine went away may have partly run, so it is reported and never sent again on its own.
 */

function fixture(saved: SavedThread[] = [], admit?: (value: SavedThread) => void, scheduled = false, uncertain = false) {
  const engines = new Map<string, { sendFromRenderer: jest.Mock; dispose: jest.Mock; openProject: jest.Mock }>();
  /** What is on disk: the last snapshot written, deep-copied as storage would. */
  const disk = new Map<string, SavedThread>();
  let urgentWrites = 0;
  let view = initialEngineState;
  const message = jest.fn((_id: string, msg: Outbound) => {
    view = engineReducer(view, { type: 'outbound', msg });
  });
  const manager = new ThreadManager({
    scheduled, interruptedEffects: () => uncertain,
    engine: (id) => { const e = { sendFromRenderer: jest.fn(), dispose: jest.fn(), openProject: jest.fn() }; engines.set(id, e); return e; },
    save: (value) => { disk.set(value.summary.id, JSON.parse(JSON.stringify(value))); },
    saveNow: (value) => { admit?.(value); urgentWrites++; disk.set(value.summary.id, JSON.parse(JSON.stringify(value))); },
    selected: jest.fn(), message, approval: jest.fn(), changed: jest.fn(),
  }, saved);
  const ready = (id: string) => manager.receive(id, { t: 'ready', protocol: 3 } as any);
  const idle = (id: string) => manager.receive(id, { t: 'event', name: 'spinner_state', args: ['idle', ''] } as any);
  const notes = (id: string) => manager.get(id).state.items
    .filter((item: any) => item.kind === 'msg' && item.msg.role === 'system').map((item: any) => String(item.msg.content)).join('\n');
  return { manager, engines, disk, view: () => view, ready, idle, notes, urgent: () => urgentWrites, message };
}

const inputs = (thread: SavedThread) => (thread.inputs ?? []).map((input) => [input.display, input.state]);

test('removing a project chat waits for its idle engine and refuses pending work or another project', async () => {
  const f = fixture();
  const root = '/fixture/remove-chat';
  const id = f.manager.create(root, '', 'project');
  f.manager.start(id);
  await expect(f.manager.prepareProjectChatRemoval(id, root)).rejects.toThrow('Stop the chat');
  f.ready(id);
  await expect(f.manager.prepareProjectChatRemoval(id, '/fixture/wrong-root')).rejects.toThrow('does not belong');
  let exited!: (confirmed: boolean) => void;
  const engine = f.engines.get(id)!;
  engine.dispose.mockReturnValue(new Promise<boolean>(resolve => { exited = resolve; }));
  const removal = f.manager.prepareProjectChatRemoval(id, root);
  expect(() => f.manager.release(id)).toThrow('Stop this thread first');
  exited(true);
  await removal;
  expect(f.manager.release(id).summary.id).toBe(id);
  f.manager.dispose();
});

test('the latest approval mode reaches a cold conversation before its first input', () => {
  const f = fixture();
  const id = f.manager.create('/fixture/approval-order');
  f.manager.send(id, { t: 'controls', autonomy: 'auto' });
  f.manager.send(id, { t: 'controls', autonomy: 'ask' });
  f.manager.steer(id, 'Apply the edit', 'Apply the edit', true, '79c87815-a841-46a4-9f7b-ccf08936bfde', true);
  f.ready(id);
  expect(f.engines.get(id)?.sendFromRenderer.mock.calls).toEqual([
    [{ t: 'controls', autonomy: 'ask' }],
    [expect.objectContaining({ t: 'input', text: 'Apply the edit' })],
  ]);
  f.manager.dispose();
});

test.each(['queued', 'steering'] as const)('composer %s refusal stays out of the transcript and can be retried once', mode => {
  const words = 'Keep this exact draft';
  const inputId = '81c1368a-729a-4f43-b6f3-762d9682a50a';
  let reject = true;
  const f = fixture([], value => {
    if (reject && value.inputs?.some(input => input.id === inputId)) throw new Error('fixture storage unavailable');
  });
  const id = f.manager.create('/fixture/admission', mode === 'steering' ? 'In progress' : '');
  f.manager.start(id);
  f.ready(id);
  const engine = f.engines.get(id)!;
  engine.sendFromRenderer.mockClear();
  const send = () => f.manager.steer(id, words, words, true, inputId, true);
  expect(send).toThrow('could not save your message');
  expect(f.manager.get(id).inputs?.some(input => input.id === inputId)).toBe(false);
  expect(f.disk.get(id)!.state.items.some(item => item.kind === 'msg' && item.msg.content === words)).toBe(false);
  expect(f.message.mock.calls.some(([, msg]) => msg.t === 'event' && msg.name === 'thread_user' && msg.args[1] === inputId)).toBe(false);
  expect(engine.sendFromRenderer).not.toHaveBeenCalled();

  reject = false;
  f.message.mockImplementationOnce((_id, msg) => {
    expect(msg).toMatchObject({ name: 'thread_user', args: [words, inputId] });
    expect(f.disk.get(id)!.inputs?.some(input => input.id === inputId)).toBe(true);
  });
  send();
  expect(engine.sendFromRenderer).toHaveBeenCalledTimes(1);
  expect(engine.sendFromRenderer).toHaveBeenCalledWith(expect.objectContaining({ text: words, inputId }));
  f.idle(id);
  expect(f.manager.acknowledgeComposerRetry(id, inputId, words)).toBe(true);
  expect(engine.sendFromRenderer).toHaveBeenCalledTimes(1);
  expect(f.manager.get(id).state.items.filter(item => item.kind === 'msg' && item.msg.id === `input-${inputId}`)).toHaveLength(1);
});

test('a full backend queue refuses the composer draft and admits the same input once a slot opens', () => {
  const f = fixture();
  const id = f.manager.create('/fixture/full-queue');
  for (let index = 0; index < 20; index++) f.manager.submit(id, `Pending ${index}`);
  const inputId = '0833422d-6aa7-4870-99c1-0e09ba80a8cd';
  const words = 'Retry after room opens';
  const send = () => f.manager.steer(id, words, words, true, inputId, true);

  expect(send).toThrow('20 queued messages');
  expect(f.manager.get(id).state.items).toHaveLength(20);
  expect(f.disk.get(id)!.inputs).toHaveLength(20);
  f.ready(id);
  send();

  expect(f.disk.get(id)!.inputs).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: inputId, display: words, state: 'sent' }),
  ]));
  expect(f.manager.acknowledgeComposerRetry(id, inputId, words)).toBe(true);
  expect(f.engines.get(id)!.sendFromRenderer.mock.calls.filter(([message]) => message.inputId === inputId)).toHaveLength(1);
});

test('a queued message is on disk before submit returns, and a reload sends it when the task resumes', () => {
  const first = fixture();
  const id = first.manager.create('/fixture/a', 'first job');
  first.ready(id);
  const before = first.urgent();
  first.manager.submit(id, 'UNIQUE PENDING MESSAGE');
  expect(first.urgent()).toBeGreaterThan(before);
  expect(inputs(first.disk.get(id)!)).toEqual([['first job', 'sent'], ['UNIQUE PENDING MESSAGE', 'queued']]);

  // Bimax closes without warning: a new manager starts from what was on disk.
  const reloaded = fixture([first.disk.get(id)!]);
  expect(reloaded.notes(id)).toContain('when Bimax closed, so it may have partly run. It was not sent again: “first job”');
  expect(reloaded.notes(id)).toContain('Kept 1 message that had not been sent when Bimax closed');
  reloaded.manager.start(id);
  reloaded.ready(id);
  expect(reloaded.engines.get(id)!.sendFromRenderer.mock.calls).toEqual([[{ t: 'input', inputId: expect.any(String), text: 'UNIQUE PENDING MESSAGE' }]]);
});

test('an engine restart keeps the queue and sends it when the engine is back; the interrupted message is not repeated', () => {
  const f = fixture();
  const id = f.manager.create('/fixture/b', 'long job');
  f.ready(id);
  f.manager.submit(id, 'next one');
  f.manager.lifecycle(id, 'restarting', 'Engine restarting');
  expect(inputs(f.manager.get(id))).toEqual([['next one', 'queued']]);
  expect(f.notes(id)).toContain('when the engine restarted, so it may have partly run. It was not sent again: “long job”');
  f.ready(id);
  expect(f.engines.get(id)!.sendFromRenderer.mock.calls).toEqual([[{ t: 'input', inputId: expect.any(String), text: 'long job' }], [{ t: 'input', inputId: expect.any(String), text: 'next one' }]]);
});

test('a model switch and quitting keep the queue; only the user’s Stop or interrupt drops it', () => {
  const f = fixture();
  const id = f.manager.create('/fixture/c', 'job');
  f.ready(id);
  f.idle(id);
  f.manager.submit(id, 'still wanted');
  f.manager.submit(id, 'also wanted');
  f.manager.setModel(id, 'fixture/other-model');
  expect(inputs(f.manager.get(id)).map(([display]) => display)).toEqual(['also wanted']);
  expect(f.notes(id)).toContain('“still wanted”'); // it had been sent, so the restart reports it instead of repeating it
  f.manager.dispose();
  expect(inputs(f.disk.get(id)!)).toEqual([['also wanted', 'queued']]);

  const g = fixture();
  const stopped = g.manager.create('/fixture/d', 'job');
  g.ready(stopped);
  g.manager.submit(stopped, 'dropped by Stop');
  g.manager.stop(stopped);
  expect(g.manager.get(stopped).inputs).toEqual([]);
  expect(g.notes(stopped)).not.toContain('may have partly run');

  const h = fixture();
  const interrupted = h.manager.create('/fixture/e', 'job');
  h.ready(interrupted);
  h.manager.submit(interrupted, 'dropped by interrupt');
  h.manager.send(interrupted, { t: 'interrupt' });
  expect(h.manager.get(interrupted).inputs).toEqual([]);
});

test('a finished turn leaves nothing open in the saved record', () => {
  const f = fixture();
  const id = f.manager.create('/fixture/f', 'job');
  f.ready(id);
  expect(inputs(f.disk.get(id)!)).toEqual([['job', 'sent']]);
  f.idle(id);
  expect(f.disk.get(id)!.inputs).toEqual([]);
  // Control: an idle heartbeat with no turn running settles nothing that is still queued.
  f.manager.submit(id, 'queued behind nothing');
  f.idle(id);
  expect(f.engines.get(id)!.sendFromRenderer).toHaveBeenLastCalledWith({ t: 'input', inputId: expect.any(String), text: 'queued behind nothing' });
});

test('storage writes a queued message at once, reloads it, and an older save in flight never overwrites it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-thread-queue-'));
  try {
    const storage = new ThreadStorage(dir);
    const summary = { id: 'queue-thread', title: 't', root: '/fixture/g', updatedAt: 1, status: 'idle', peers: [] } as any;
    const state = { items: [] } as any;
    const message = { id: 'input-1', text: 'hello', display: 'hello', state: 'queued' as const, at: 2 };

    storage.save({ summary, state, inputs: [] });
    const inFlight = storage.flush();
    storage.saveNow({ summary, state, inputs: [message] });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'queue-thread.json'), 'utf8')).inputs).toEqual([message]);
    await inFlight;
    expect(storage.load()[0].inputs).toEqual([message]);

    // A coalesced save already writing when saveNow lands must not rename its older file over the newer one.
    const newer = { ...message, id: 'input-2', text: 'newer', display: 'newer' };
    const promises = require('node:fs/promises');
    const realWrite = promises.writeFile;
    const spy = jest.spyOn(promises, 'writeFile').mockImplementation(async (...args: any[]) => {
      spy.mockRestore();
      await realWrite(...args);
      storage.saveNow({ summary, state, inputs: [newer] });
    });
    storage.save({ summary, state, inputs: [] });
    await storage.flush();
    expect(storage.load()[0].inputs).toEqual([newer]);

    // Control: a newer ordinary save still replaces it.
    storage.save({ summary, state, inputs: [] });
    await storage.flush();
    expect(storage.load()[0].inputs).toEqual([]);
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('queued echoes preserve order and identity on Desktop, on disk and in phone history', async () => {
  const f = fixture();
  const id = f.manager.create('/fixture/identity', 'first');
  f.manager.submit(id, 'second');
  f.manager.submit(id, 'first');
  const inputs = f.manager.get(id).inputs!;
  const expected = inputs.map(input => [`input-${input.id}`, input.display]);
  expect(new Set(inputs.map(input => input.id)).size).toBe(3);
  const users = (state: typeof initialEngineState) => state.items.flatMap(item =>
    item.kind === 'msg' && item.msg.role === 'user' ? [[item.msg.id, item.msg.content]] : []);
  f.manager.receive(id, { t: 'event', name: 'session_restore', args: [{ id: 'saved', entries: [] }] });
  expect(users(f.view())).toEqual(expected);
  f.ready(id);
  for (const [index, input] of inputs.entries()) {
    const frame = f.engines.get(id)!.sendFromRenderer.mock.calls[index][0];
    expect(frame.inputId).toBe(input.id);
    const event = { t: 'event' as const, name: 'message', args: [{
      role: 'user', id: `input-${frame.inputId}`, content: input.display, timestamp: new Date().toISOString(),
    }] };
    f.manager.receive(id, event);
    f.manager.receive(id, event);
    expect(users(f.view())).toEqual(expected);
    expect(users(f.manager.get(id).state)).toEqual(expected);
    f.idle(id);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-queue-identity-'));
  try {
    new ThreadStorage(dir).saveNow(f.manager.get(id));
    const reopened = fixture(new ThreadStorage(dir).load());
    expect(users(reopened.manager.get(id).state)).toEqual(expected);
    const phone = await new RealEngineAdapter(reopened.manager).getSessionHistory(id);
    expect(phone.messages.filter(m => m.role === 'user').map(m => [m.id, m.content])).toEqual(expected);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an echo adopts an earlier pending bubble in a snapshot saved before input identities', () => {
  const f = fixture();
  const id = f.manager.create('/fixture/legacy', 'first');
  f.manager.submit(id, 'second');
  const saved = f.disk.get(id)!;
  saved.state.items.forEach((item, index) => {
    if (item.kind === 'msg') item.msg.id = `local-${index}`;
  });
  const reopened = fixture([saved]);
  reopened.manager.start(id);
  reopened.ready(id);
  const inputId = reopened.engines.get(id)!.sendFromRenderer.mock.calls[0][0].inputId;
  reopened.manager.receive(id, { t: 'event', name: 'message', args: [{
    role: 'user', id: `input-${inputId}`, content: 'first', timestamp: '2026-12-06T00:00:00Z',
  }] });
  const users = reopened.manager.get(id).state.items.flatMap(item =>
    item.kind === 'msg' && item.msg.role === 'user' ? [[item.msg.id, item.msg.content]] : []);
  expect(users).toEqual([[`input-${inputId}`, 'first'], ['local-1', 'second']]);
});

test.each(['auto', 'turbo'])('live %s mode can reconsider only the displayed approval with its current token', autonomy => {
  const f = fixture();
  const id = f.manager.create('/fixture/live-controls');
  f.manager.start(id);
  f.ready(id);
  f.manager.receive(id, { t: 'request', id: 3, kind: 'prompt', question: 'Create file?', options: ['Allow', 'Deny'] });
  const approvalToken = (f.manager.get(id).state.request as any).approvalToken;
  const control = { t: 'controls', autonomy, reconsiderId: 3 };
  const send = f.engines.get(id)!.sendFromRenderer;
  f.manager.send(id, { ...control, approvalToken: 'expired' });
  expect(send).toHaveBeenLastCalledWith({ t: 'controls', autonomy });
  f.manager.send(id, { ...control, approvalToken });
  expect(send).toHaveBeenLastCalledWith(control);
  f.manager.receive(id, { t: 'event', name: 'request_closed', args: [{ id: 3 }] });
  expect(f.manager.get(id).state.request).toBeFalsy();
  expect(f.manager.get(id).summary.status).toBe('working');
  expect(() => f.manager.send(id, { t: 'reply', id: 3, approvalToken, value: 'Allow' })).toThrow('expired');
  f.manager.dispose();
});

test('Recents follows accepted messages across navigation and restart, never selection or empty chats', async () => {
  const { recentProjectChats } = await import('../shared/threads');
  const f = fixture();
  const root = '/fixture/recents';
  const first = f.manager.create(root, '', 'project');
  const second = f.manager.create(root, '', 'project');
  const blank = f.manager.create(root, '', 'project');
  const order = (m = f.manager) => recentProjectChats(m.list()).map(t => t.id);
  const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
  try {
    f.manager.submit(first, 'first message');
    now.mockReturnValue(2000);
    f.manager.submit(second, 'second message');
    now.mockReturnValue(3000);
    f.manager.submit(first, 'wake', 'wake', true, undefined, false, 'background');
    f.manager.get(first).summary.updatedAt = 4000;
    expect(order()).toEqual([second, first]);
    expect(order(fixture([...f.disk.values()]).manager)).toEqual([second, first]);
    now.mockReturnValue(5000);
    f.manager.submit(first, 'follow up');
    expect(order()).toEqual([first, second]);
    now.mockReturnValue(6000);
    f.manager.submit(blank, 'now it has a message');
    expect(order()).toEqual([blank, first, second]);
  } finally { now.mockRestore(); }
});

test.each([true, false])('automatic restart holds the queue for the original session, success=%s', success => {
  const f = fixture();
  const id = f.manager.create('/fixture/recover', 'running');
  const event = (name: string, payload: unknown) => f.manager.receive(id, { t: 'event', name, args: [payload] } as any);
  f.ready(id);
  event('ui_snapshot', { sessions: [{ current: true, id: 'saved' }] });
  f.manager.submit(id, 'pending');
  f.manager.lifecycle(id, 'restarting', 'Restart');
  f.ready(id);
  const sent = f.engines.get(id)!.sendFromRenderer.mock.calls;
  expect(sent.at(-1)?.[0]).toMatchObject({ t: 'resume', id: 'saved' });
  event('ui_snapshot', { sessions: [{ current: true, id: 'blank' }] });
  expect(f.manager.get(id).summary.sessionId).toBe('saved');
  expect(sent.filter(([m]) => m.t === 'input')).toHaveLength(1);
  event(success ? 'session_restore' : 'session_restore_failed', { id: 'saved' });
  f.idle(id);
  expect(f.manager.get(id).summary.sessionId).toBe('saved');
  expect(sent.filter(([m]) => m.t === 'input').map(([m]) => m.text)).toEqual(success ? ['running', 'pending'] : ['running']);
  f.manager.dispose();
});

describe('scheduled desktop', () => {
  test('failed sent or settled saves pause the queue and cannot silently dispatch or duplicate work', () => {
    let full = false;
    const f = fixture([], () => { if (full) throw new Error('ENOSPC'); }, true);
    const id = f.manager.create('/fixture/scheduled', 'First', 'project');
    const send = f.engines.get(id)!.sendFromRenderer;
    full = true;
    f.ready(id);
    expect(send).not.toHaveBeenCalled();
    expect(inputs(f.disk.get(id)!)).toEqual([['First', 'queued']]);
    full = false;
    f.manager.submit(id, 'Second', 'Second', true, 'second');
    expect(send).toHaveBeenCalledTimes(1);
    full = true;
    f.idle(id);
    expect(send).toHaveBeenCalledTimes(1);
    expect(f.notes(id)).toContain('Queued messages are paused');
    full = false;
    f.manager.submit(id, 'Third', 'Third', true, 'third');
    f.manager.submit(id, 'Third', 'Third', true, 'third');
    f.idle(id);
    expect(send.mock.calls.map(([msg]) => msg.text)).toEqual(['First', 'Second', 'Third']);
    f.manager.dispose();
  });

  test('an interrupted approval expires and a partial response survives without replaying a dispatched input', () => {
    const f = fixture([], undefined, true);
    const id = f.manager.create('/fixture/interrupted', 'First', 'project');
    f.ready(id);
    const at = { itemId: 'answer', turnId: 'turn', offset: 0, sequence: 0, timestamp: new Date().toISOString() };
    f.manager.receive(id, { t: 'event', name: 'stream_token', args: ['Partial', at] } as any);
    const request: Outbound = { t: 'request', id: 3, kind: 'prompt', question: 'Create file?', options: ['Allow', 'Deny'] };
    f.manager.receive(id, request);
    const approvalToken = f.manager.approvals()[0].token;
    const restarted = fixture([f.disk.get(id)!], undefined, true);
    const record = restarted.manager.get(id);
    expect(record.inputs).toEqual([]);
    expect(record.state.items).toContainEqual(expect.objectContaining({ msg: expect.objectContaining({ content: 'Partial', segment: 'interrupted' }) }));
    expect(record.state.request).toBeNull();
    f.manager.lifecycle(id, 'restarting', 'fixture failure');
    f.ready(id);
    f.manager.receive(id, request);
    expect(() => f.manager.send(id, { t: 'reply', id: 3, value: 'Allow', approvalToken })).toThrow(/expired/);
    expect(f.manager.approvals()[0].token).not.toEqual(approvalToken);
    f.manager.dispose(); restarted.manager.dispose();
  });

  test('queued inputs wait for review after an uncertain write, including a second app restart', () => {
    const f = fixture([], undefined, true, true);
    const id = f.manager.create('/fixture/paused', 'First', 'project');
    f.ready(id);
    f.manager.submit(id, 'Second');
    f.manager.lifecycle(id, 'restarting', 'interrupted');
    f.ready(id);
    expect(f.engines.get(id)!.sendFromRenderer).toHaveBeenCalledTimes(1);
    expect(inputs(f.disk.get(id)!)).toEqual([['Second', 'queued']]);
    const next = fixture([f.disk.get(id)!], undefined, true, true);
    next.manager.start(id); next.ready(id);
    const sends = next.engines.get(id)!.sendFromRenderer;
    expect(sends).not.toHaveBeenCalled();
    next.manager.submit(id, 'Third');
    expect(sends).toHaveBeenCalledWith(expect.objectContaining({ text: 'Second' }));
    f.manager.dispose(); next.manager.dispose();
  });

  test('Resume must be saved before sending, even on an already running engine', () => {
    let full = false;
    const f = fixture([], () => { if (full) throw new Error('ENOSPC'); }, true);
    const id = f.manager.create('/fixture/resume', 'First', 'project');
    f.ready(id); f.idle(id);
    const run = f.manager.get(id).summary.lastInputId!;
    full = true;
    f.manager.continueRecordedRun(id, run);
    expect(f.engines.get(id)!.sendFromRenderer).toHaveBeenCalledTimes(1);
    expect(f.notes(id)).toContain('Could not save Resume');
    full = false;
    f.manager.continueRecordedRun(id, run);
    expect(inputs(f.disk.get(id)!)).toEqual([['First', 'sent']]);
    expect(f.engines.get(id)!.sendFromRenderer).toHaveBeenCalledTimes(2);
    f.manager.dispose();
  });
});
