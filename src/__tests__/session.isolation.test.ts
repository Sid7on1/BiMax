import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { SessionContext } from '../core/session.context';
import { EngineEvents, type MessageEntry } from '../engine/events';
import { HeadlessSession } from '../protocol/headless.session';
import { ProtocolHost } from '../protocol/host';
import { type Outbound } from '../protocol/protocol';
import { CodeIndex, setActiveCodeIndex } from '../memory/code.index';
import { moduleEvidence } from '../context/report.evidence';
import type { Message } from '../core/llm.provider';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'bimax-session-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function open(id: string) {
  const context = new SessionContext(id, root, new EngineEvents());
  const history: MessageEntry[] = [];
  const frames: Outbound[] = [];
  let begin!: (signal: AbortSignal) => void, release!: () => void;
  const started = new Promise<AbortSignal>(resolve => { begin = resolve; });
  const finished = new Promise<void>(resolve => { release = resolve; });
  const persona = {
    messages: [],
    execute: async (_prompt: string, token: (text: string) => void, options: { signal: AbortSignal; project: unknown }) => {
      if (options.project !== context.project.reader) throw new Error('Wrong project');
      begin(options.signal);
      await new Promise<void>(resolve => {
        options.signal.addEventListener('abort', () => resolve(), { once: true });
        void finished.then(resolve);
      });
      token(id + ' result');
      return '';
    },
  };
  const session = new HeadlessSession({
    context, personas: { bimax: persona as never }, graphStore: {} as never,
    options: { llmAdapter: { userModel: 'fixture', liteModel: 'fixture' }, governor: { mode: 'default' } },
  });
  context.events.on('message', message => history.push(message));
  const host = new ProtocolHost(frame => frames.push(frame), { onInterrupt: () => session.interrupt() });
  host.attach(context.events);
  context.onClose(() => host.detach());
  return { context, host, session, frames, history, started, release };
}

test('identical input and approval IDs on one checkout have independent histories, prompts and cancellation', async () => {
  const a = open('amber');
  const b = open('indigo');
  const start = (thread: ReturnType<typeof open>) =>
    thread.session.dispatch('Inspect ' + thread.context.threadId, { names: ['ReadFileTool'] }, undefined, 'same-id');
  const turns = [start(a), start(b)];
  try {
    const [left, right] = await Promise.all([a.started, b.started]);
    const answerA = jest.fn(), answerB = jest.fn();
    a.context.events.emit('diff_prompt', 'Approve amber?', '', answerA);
    b.context.events.emit('diff_prompt', 'Approve indigo?', '', answerB);
    const requestA = a.frames.find(f => f.t === 'request')!;
    const requestB = b.frames.find(f => f.t === 'request')!;
    expect(requestA.id).toBe(requestB.id);
    a.host.ingest({ t: 'interrupt' });
    expect(left.aborted).toBe(true);
    expect(right.aborted).toBe(false);
    expect(answerA).toHaveBeenCalledWith('');
    expect(answerB).not.toHaveBeenCalled();
    a.host.ingest({ t: 'reply', id: requestA.id, value: 'Approve' });
    expect(answerA).toHaveBeenCalledTimes(1);
    b.host.ingest({ t: 'reply', id: requestB.id, value: 'Approve' });
    expect(answerB).toHaveBeenCalledWith('Approve');
    a.context.events.emit('cost_update', 80);
    expect(a.context.events.tokenEstimate).toBe(20);
    expect(b.context.events.tokenEstimate).toBe(0);
    b.release();
    await Promise.all(turns);
    for (const [own, peer] of [[a, b], [b, a]]) {
      expect(own.history.find(m => m.id === 'input-same-id')?.content).toBe('Inspect ' + own.context.threadId);
      expect(JSON.stringify(own.frames)).not.toContain(peer.context.threadId);
      expect(own.session.isBusy).toBe(false);
    }
    expect(JSON.stringify(a.frames)).not.toContain('amber result');
    expect(JSON.stringify(b.frames)).toContain('indigo result');
  } finally {
    a.release(); b.release();
    await Promise.all(turns);
    await Promise.all([a.context.close(), b.context.close()]);
  }
});

test('shutdown cancels a live turn and detaches handlers once, including on late registration', async () => {
  const t = open('first');
  const turn = t.session.dispatch('Inspect pending changes', { names: ['ReadFileTool'] });
  const signal = await t.started;
  const release = jest.fn();
  t.context.onClose(release);
  const shutdown = t.context.close();
  expect(t.context.close()).toBe(shutdown);
  expect(signal.aborted).toBe(true);
  await Promise.all([shutdown, turn]);
  expect(release).toHaveBeenCalledTimes(1);
  expect(t.context.events.eventNames()).toEqual([]);
  expect(t.context.events.emit('message', { content: 'after shutdown' })).toBe(false);
  await expect(t.session.dispatchAutonomous('Do more work')).resolves.toBe('interrupted');
  const late = jest.fn();
  t.context.onClose(late);
  expect(late).toHaveBeenCalledTimes(1);
});

test('scoped project evidence cannot borrow the legacy index or follow an escaping folder link', async () => {
  const a = new SessionContext('one', root, new EngineEvents());
  const b = new SessionContext('two', root, new EngineEvents());
  mkdirSync(path.join(root, 'lib'));
  writeFileSync(path.join(root, 'lib/api.ts'), 'export * from "./impl";');
  mkdirSync(path.join(root, 'other'));
  writeFileSync(path.join(root, 'other/api.ts'), 'export const price = 3;');
  const history: Message[] = [{ role: 'user', content: 'Explain' }, { role: 'tool', content: 'lib/api.ts\nother/api.ts' }];
  const create = jest.fn((dir: string) => new CodeIndex(null, null, { root: dir }));
  try {
    const index = a.project.indexFor(root, create);
    await index.sync();
    setActiveCodeIndex(index);
    expect((await moduleEvidence(history, root, undefined, undefined, a.project.reader))?.content).toContain('lib/api.ts');
    expect(await moduleEvidence(history, root, undefined, undefined, b.project.reader)).toBeUndefined();
    expect(a.project.indexFor(root, create)).toBe(index);
    symlinkSync(path.dirname(root), path.join(root, 'escape'), 'dir');
    expect(() => a.project.indexFor(path.join(root, 'escape'), create)).toThrow(/outside/);
    expect(create).toHaveBeenCalledTimes(1);
    a.project.indexFor(path.join(root, 'lib'), create);
    expect(a.project.currentIndex(root)).toBeNull();
    await a.close();
    expect(() => a.project.indexFor(root, create)).toThrow(/closed/);
  } finally {
    setActiveCodeIndex(null);
    await Promise.all([a.close(), b.close()]);
  }
});

test('cancellation before host attachment leaves no active tier or turn', async () => {
  const context = new SessionContext('early', root, new EngineEvents());
  context.cancel();
  const session = new HeadlessSession({ context, personas: {}, options: {}, graphStore: {} as never });
  expect(context.events.listenerCount('set_tier')).toBe(0);
  await expect(session.dispatchAutonomous('Resume work')).resolves.toBe('interrupted');
  await context.close();
});
