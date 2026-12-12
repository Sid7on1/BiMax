import { ThreadManager, IDLE_ENGINE_TTL_MS, type SavedInput } from '../main/thread.manager';
import { engineReducer } from '../renderer/src/engine.state';
import { PROTOCOL_VERSION } from '../renderer/src/protocol';

/**
 * An engine costs 227 MB whether it is working or finished (measured 2026-09-19), and nothing used
 * to reclaim one: `start()` evicted an idle engine only when a NEW task hit the live limit, so
 * finished ⌘2 tasks sat on a quarter of a gigabyte each, indefinitely.
 *
 * These pin the conservative half — WHAT MUST NOT BE REAPED — because a wrong reap costs the user a
 * restart mid-thought, which is far worse than holding memory a little longer.
 */
const engineFor = () => ({ openProject: jest.fn(), sendFromRenderer: jest.fn(), dispose: jest.fn() });

function manager(): { threads: ThreadManager; engines: ReturnType<typeof engineFor>[] } {
  const engines: ReturnType<typeof engineFor>[] = [];
  const threads = new ThreadManager({
    engine: () => { const e = engineFor(); engines.push(e); return e; },
    changed: () => {}, selected: () => {}, message: () => {}, approval: () => {}, save: () => {}, saveNow: () => {},
  } as any);
  return { threads, engines };
}

const stale = (threads: ThreadManager, id: string): void => {
  // Reach past the clock rather than sleeping: the record's own activity stamp is the input.
  (threads as any).records.get(id).summary.updatedAt = Date.now() - IDLE_ENGINE_TTL_MS - 1;
};

test('a cold Night Shift is paused without replaying its queued automation', () => {
  const { threads } = manager();
  const root = '/tmp/isolated-night-shift';
  const id = threads.create(root);
  const record = threads.get(id);
  const userInput: SavedInput = { id: 'user', text: 'Inspect work', display: 'Inspect work', state: 'queued', autoStart: true, at: 10 };
  record.inputs = [{ ...userInput, id: 'night', text: 'Continue the shift' }, userInput];
  const shift = { repo: '/tmp/source', worktree: root, branch: 'bimax/night-test', base: 'test-commit',
    goal: 'Check migration', budgetUsd: 2, startedAt: 1, until: 100, continuations: 1,
    inputId: 'night', state: 'running' as const };
  expect(threads.recordNightShift(id, shift)).toBe(true);
  const cold = manager();
  cold.threads.loadSaved(JSON.parse(JSON.stringify({ summary: record.summary, state: record.state, inputs: record.inputs })));
  cold.threads.resumeWaiting();
  expect(cold.engines).toHaveLength(0);
  const saved = cold.threads.get(id);
  expect(saved.summary.nightShift).toEqual({ ...shift, state: 'paused' });
  expect(saved.inputs).toEqual([{ ...userInput, autoStart: undefined }]);
  expect(saved.state.items).toEqual(expect.arrayContaining([expect.objectContaining({
    msg: expect.objectContaining({ content: expect.stringContaining('Night shift paused') }),
  })]));
});

test('credential revocation disposes every resident engine and does not replay sent input', () => {
  const { threads, engines } = manager();
  const active = threads.create('/tmp/key-active');
  const background = threads.create('/tmp/key-background');
  threads.select(active);
  threads.start(active);
  threads.start(background);
  expect(engines).toHaveLength(2);
  const record = threads.get(background);
  const queued: SavedInput = { id: 'queued', text: 'Later', display: 'Later', state: 'queued', at: 10 };
  record.inputs = [{ ...queued, id: 'sent', state: 'sent', text: 'Already dispatched' }, queued];
  threads.revokeProviderCredentials();
  expect(engines[0].dispose).toHaveBeenCalledTimes(1);
  expect(engines[1].dispose).toHaveBeenCalledTimes(1);
  expect(engines).toHaveLength(3);
  expect(threads.engine(active)).toBe(engines[2]);
  expect(record.inputs).toEqual([queued]);
  expect(engines[2].sendFromRenderer.mock.calls.some(([frame]) => frame.t === 'input')).toBe(false);
});

test('an idle engine nobody is looking at is reclaimed once it goes stale', () => {
  const { threads } = manager();
  const id = threads.create('/tmp/project-a');
  threads.start(id);
  threads.activeId = null;
  (threads as any).records.get(id).summary.status = 'idle';

  expect(threads.reapIdleEngines()).toEqual([]);   // fresh: left alone
  stale(threads, id);
  expect(threads.reapIdleEngines()).toEqual([id]);
  expect((threads as any).records.get(id).engine).toBeUndefined();
  // And it says why, so a reclaimed thread does not read as a crash.
  expect((threads as any).records.get(id).state.engine.detail).toMatch(/free memory/i);
});

test('the thread on screen, a busy one, and one with queued work are all left alone', () => {
  for (const arrange of [
    (t: ThreadManager, id: string) => { t.activeId = id; },
    (t: ThreadManager, id: string) => { (t as any).records.get(id).summary.status = 'working'; },
    (t: ThreadManager, id: string) => { (t as any).records.get(id).inputs.push({ id: 'i', text: 'x', display: 'x', state: 'queued', at: Date.now() }); },
    (t: ThreadManager, id: string) => { (t as any).records.get(id).pending.set(1, { question: 'ok?' }); },
  ]) {
    const { threads } = manager();
    const id = threads.create('/tmp/project-b');
    threads.start(id);
    threads.activeId = null;
    (threads as any).records.get(id).summary.status = 'idle';
    stale(threads, id);
    arrange(threads, id);
    expect(threads.reapIdleEngines()).toEqual([]);
    expect((threads as any).records.get(id).engine).toBeDefined();
  }
});

test('reading an old project renews its idle grace without changing the saved activity order', () => {
  const { threads } = manager();
  const id = threads.create('/tmp/old-project');
  const next = threads.create('/tmp/next-project');
  threads.start(id);
  const record = threads.get(id);
  record.summary.status = 'idle';
  stale(threads, id);
  const updatedAt = record.summary.updatedAt;

  threads.select(id);
  threads.select(next);

  expect(record.summary.updatedAt).toBe(updatedAt);
  expect(threads.reapIdleEngines()).toEqual([]);
  expect(threads.reapIdleEngines(Date.now() + IDLE_ENGINE_TTL_MS)).toEqual([id]);
});

test('warming a reclaimed engine preserves history beyond its replay window and the accepted input', () => {
  const { threads, engines } = manager();
  const id = threads.create('/tmp/long-project');
  threads.start(id);
  const record = threads.get(id);
  record.summary.sessionId = 'saved-session';
  record.summary.status = 'idle';
  const entries = Array.from({ length: 430 }, (_, index) => ({
    id: `reply-${index}`, role: 'assistant', content: `Saved reply ${index}`, timestamp: new Date(0).toISOString(),
  }));
  record.state = engineReducer(record.state, { type: 'outbound', msg: {
    t: 'event', name: 'session_restore', args: [{ id: 'saved-session', entries }],
  } });
  stale(threads, id);
  expect(threads.reapIdleEngines()).toEqual([id]);

  threads.submit(id, 'New question');
  threads.receive(id, { t: 'ready', protocol: PROTOCOL_VERSION });
  expect(engines[1].sendFromRenderer).toHaveBeenCalledWith({ t: 'resume', id: 'saved-session' });
  const before = record.state.items;
  threads.receive(id, { t: 'event', name: 'session_restore', args: [{ id: 'saved-session', entries: entries.slice(-400) }] });

  expect(before).toHaveLength(431);
  expect(record.state.items).toBe(before);
  expect(engines[1].sendFromRenderer.mock.calls.filter(([msg]) => msg.t === 'input')).toHaveLength(1);
});

test('a cold reopen keeps the full saved timeline and merges later engine receipts once', () => {
  const first = manager();
  const id = first.threads.create('/tmp/cold-project');
  const record = first.threads.get(id);
  record.summary.sessionId = 'saved-session';
  const timestamp = new Date(0).toISOString();
  const entries = Array.from({ length: 430 }, (_, sequence) => ({
    id: `reply-${sequence}`, role: 'assistant', content: `Saved update ${sequence}`, segment: 'commentary', timestamp,
  }));
  const firstTool = { id: 'provider-tool', activityId: 'stable-tool', role: 'tool', toolName: 'ReadFileTool',
    input: '{}', output: 'Tool result', status: 'success', startTime: timestamp, endTime: timestamp };
  const restore = (entries: any[]) => ({ t: 'event' as const, name: 'session_restore', args: [{ id: 'saved-session', entries }] });
  record.state = engineReducer(record.state, { type: 'outbound', msg: restore([...entries, firstTool]) });
  const cold = manager();
  cold.threads.loadSaved(JSON.parse(JSON.stringify(record)));
  cold.threads.select(id);
  cold.threads.start(id);
  cold.threads.receive(id, { t: 'ready', protocol: PROTOCOL_VERSION });
  const reply = { id: 'terminal', role: 'assistant', content: 'Confirmed conclusion', segment: 'response', timestamp };
  cold.threads.receive(id, restore([...entries.slice(-397), firstTool, reply, reply]));
  const reopened = cold.threads.get(id).state.items;
  expect(reopened.slice(0, -1)).toEqual(record.state.items);
  expect(reopened.at(-1)).toMatchObject({ msg: reply });
  expect(cold.engines[0].sendFromRenderer.mock.calls).toEqual([[{ t: 'resume', id: 'saved-session' }]]);
});

test('the sweep is not armed by merely constructing a manager', () => {
  // A manager built in a test must not leave a real timer behind — that is how a jest worker ends
  // up force-killed, and it is why startIdleReaper is the app's call to make.
  const { threads } = manager();
  expect((threads as any).reapCancel).toBeUndefined();
});

test('the ⌘2 bar’s thread is protected even though it is not activeId', () => {
  // quickThreadId lives in the host, not the manager. Before onScreen existed, a bar left open on a
  // quiet thread could have its engine reclaimed under it.
  const engines: any[] = [];
  let onScreenId: string | null = null;
  const threads = new ThreadManager({
    engine: () => { const e = engineFor(); engines.push(e); return e; },
    changed: () => {}, selected: () => {}, message: () => {}, approval: () => {}, save: () => {},
    onScreen: () => [onScreenId],
  } as any);
  const id = threads.create('/tmp/project-c');
  threads.start(id);
  threads.activeId = null;
  (threads as any).records.get(id).summary.status = 'idle';
  (threads as any).records.get(id).summary.updatedAt = Date.now() - IDLE_ENGINE_TTL_MS - 1;

  onScreenId = id;
  expect(threads.reapIdleEngines()).toEqual([]);
  onScreenId = null;
  expect(threads.reapIdleEngines()).toEqual([id]);
});
