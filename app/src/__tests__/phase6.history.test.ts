import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ThreadStorage } from '../main/thread.storage';
import { ThreadManager, type SavedThread } from '../main/thread.manager';
import { ThreadBinRecovery } from '../main/thread.bin.recovery';
import { threadBinActions } from '../main/thread.bin.actions';
import { recentProjectChats } from '../shared/threads';
import { initialEngineState } from '../renderer/src/engine.state';

const scope = { project: '/work/alpha' };
function sample(id: string, at: number, root = scope.project): SavedThread {
  const message = (role: 'user' | 'assistant' | 'system', content: string) => ({
    kind: 'msg' as const,
    msg: { id: role, role, content, timestamp: new Date(at).toISOString() },
  });
  return {
    summary: {
      id,
      root,
      title: 'Invoices',
      origin: 'project',
      status: 'stopped',
      peers: [],
      lastMessageAt: at,
      updatedAt: at,
      sessionId: 'legacy-' + id,
    },
    state: {
      ...initialEngineState,
      items: [
        message('user', 'Cafe\u0301 mosaic'),
        message('system', 'private-system'),
        ...Array.from({ length: 90 }, (_, i) => ({
          ...message('assistant', 'Page ' + i),
          thought: 'private-thinking',
        })),
        message('assistant', 'Oslo receipt'),
        {
          kind: 'tool',
          call: {
            id: 'tool',
            toolName: 'BashTool',
            input: 'private-input',
            output: 'private-output',
            status: 'success',
            startTime: new Date(at).toISOString(),
          },
        },
      ],
    },
  };
}

let dir: string;
let store: ThreadStorage;
let manager: ThreadManager;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-archive-tests-'));
  store = new ThreadStorage(dir);
  const quick = sample('quick', 3);
  quick.summary.origin = 'quick';
  manager = new ThreadManager(
    {
      engine: () => ({ sendFromRenderer: jest.fn(), dispose: jest.fn(), openProject: jest.fn() }),
      selected: jest.fn(),
      message: jest.fn(),
      approval: jest.fn(),
      save: (value) => store.save(value),
      changed: jest.fn(),
    },
    [sample('old', 100), sample('new', 200), sample('neighbor', 1, scope.project + '-two'), quick],
  );
});
afterEach(async () => {
  manager.dispose();
  await store.flush();
  fs.rmSync(dir, { recursive: true, force: true });
});
test('multi-word project search crosses pages, preserves Unicode and ignores non-chat data', () => {
  expect(manager.search('OSLO CAFÉ invoice', scope)).toEqual(['new', 'old']);
  expect(manager.search('mosaic', { quick: true })).toEqual(['quick']);
  for (const q of [
    'private-thinking',
    'private-output',
    'private-input',
    'private-system',
    'invoice oslo mosaic receipt page 1 2 3 absent',
  ])
    expect(manager.search(q, scope)).toEqual([]);
});
test('selecting or renaming a chat cannot move it above a later message', () => {
  const order = () => recentProjectChats(manager.list().filter((c) => c.root === scope.project)).map((c) => c.id);
  manager.select('old');
  manager.rename('old', 'Old invoices');
  expect(order()).toEqual(['new', 'old']);
  manager.submit('old', 'One more message');
  expect(order()).toEqual(['old', 'new']);
});
test('archive lookup reaches past 100 newer records, hides unrelated sessions and checks scope before restoration', async () => {
  const old = manager.release('old');
  await store.archive(old);
  fs.utimesSync(store.archivedFile('old'), new Date(100), new Date(100));
  for (let n = 0; n < 101; n++)
    fs.writeFileSync(
      path.join(dir, 'archive', n + '.json'),
      JSON.stringify(sample(String(n), 1, scope.project + '-copy')),
    );
  await store.archive(manager.release('quick'));
  const search = () => new ThreadStorage(dir).searchArchive('café oslo', scope);
  const results = await search();
  expect(results.archived.map((c) => c.id)).toEqual(['old']);
  expect(results.linked).toEqual(['legacy-old']);
  expect(JSON.stringify(results)).not.toMatch(/mosaic|private|neighbor/);
  expect((await store.searchArchive('oslo', { quick: true })).archived.map((c) => c.id)).toEqual(['quick']);
  expect((await store.searchArchive('absent', scope)).linked).toEqual(['legacy-old']);
  const reserve = jest.fn();
  await expect(store.unarchive('old', { project: '/work/beta' }, reserve)).rejects.toThrow(/another workspace/);
  expect(reserve).not.toHaveBeenCalled();
  manager.restore(await store.unarchive('old', scope));
  manager.select('old');
  expect((await search()).archived).toEqual([]);
  expect(manager.search('café oslo', scope)).toContain('old');
  expect(recentProjectChats(manager.list())[0].id).toBe('new');
});
test.each([false, true])('Bin and undo update searches after reload (archive %s)', async (archived) => {
  const recovery = new ThreadBinRecovery(dir, {
    moveToBin: async (file) => {
      fs.unlinkSync(file);
      return null;
    },
  });
  const actions = threadBinActions({
    threads: manager,
    storage: store,
    recovery,
    changed: jest.fn(),
    leftBar: jest.fn(),
  });
  const visible = async () =>
    archived
      ? (await new ThreadStorage(dir).searchArchive('oslo', scope)).archived.map((c) => c.id)
      : manager.search('oslo', scope);
  if (archived) await store.archive(manager.release('old'));
  expect(await visible()).toContain('old');
  expect(await actions.move('old', archived)).toEqual({ ok: true });
  expect(await visible()).not.toContain('old');
  expect(actions.undo('old')).toEqual({ ok: true });
  await store.flush();
  expect(await visible()).toContain('old');
  expect(new ThreadStorage(dir).load().some((t) => t.summary.id === 'old')).toBe(!archived);
});
