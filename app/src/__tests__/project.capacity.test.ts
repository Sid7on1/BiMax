import { ENGINE_BUDGET_BYTES, RESERVE_BYTES } from '../main/thread.budget';
import { ThreadManager, type SavedThread } from '../main/thread.manager';

function fixture(snapshots: SavedThread[] = []) {
  let memory = RESERVE_BYTES + ENGINE_BUDGET_BYTES;
  const disk = new Map<string, SavedThread>();
  const write = (value: SavedThread) => { disk.set(value.summary.id, structuredClone(value)); };
  const engines = new Map<string, { send: jest.Mock; exited: (confirmed: boolean) => void }>();
  const manager = new ThreadManager({
    memory: () => ({ freeBytes: memory }),
    engine: id => {
      let exited!: (confirmed: boolean) => void;
      const exit = new Promise<boolean>(resolve => { exited = resolve; });
      const send = jest.fn();
      engines.set(id, { send, exited });
      return { openProject: jest.fn(), sendFromRenderer: send, dispose: () => exit };
    },
    save: write, saveNow: write, changed: jest.fn(), selected: jest.fn(), message: jest.fn(), approval: jest.fn(),
    timer: () => () => {},
  }, snapshots);
  const ready = (id: string) => manager.receive(id, { t: 'ready', protocol: 3 } as Parameters<ThreadManager['receive']>[1]);
  const finish = (id: string) => manager.receive(id, { t: 'event', name: 'spinner_state', args: ['idle', ''] });
  return { manager, disk, engines, ready, finish, memory: (free: number) => { memory = free; } };
}

test('capacity accepts before launch, reserves boot memory, and waits for an idle engine to exit', async () => {
  const { manager, disk, engines, memory, ready, finish } = fixture();
  const first = manager.create('/fixture/first', '', 'project');
  const second = manager.create('/fixture/second', '', 'project');
  manager.select(second);
  manager.submit(first, 'first task', 'first task', true, undefined, 'one', true);
  manager.submit(second, 'second task', 'second task', true, undefined, 'two', true);
  expect(manager.memoryBudget()).toMatchObject({ resident: 1, starting: 1, queued: 1 });
  expect(manager.summary(second).waiting).toBe('memory');
  expect(disk.get(second)?.inputs).toMatchObject([{ id: 'two', state: 'queued', autoStart: true }]);
  expect(engines.has(second)).toBe(false);

  memory(RESERVE_BYTES);
  ready(first);
  finish(first);
  expect(manager.memoryBudget()).toMatchObject({ resident: 1, draining: 1 });
  expect(engines.has(second)).toBe(false);
  expect(disk.get(first)?.inputs).toEqual([]);
  memory(RESERVE_BYTES + ENGINE_BUDGET_BYTES);
  engines.get(first)!.exited(true);
  await Promise.resolve();
  expect(engines.has(second)).toBe(true);
  ready(second);
  expect(engines.get(second)!.send).toHaveBeenCalledTimes(1);
  expect(engines.get(second)!.send).toHaveBeenCalledWith(expect.objectContaining({ inputId: 'two' }));
});

test('a relaunch resumes capacity-queued input and preserves the interruption of already dispatched work', () => {
  const initial = fixture();
  const a = initial.manager.create('/fixture/a', '', 'project');
  const b = initial.manager.create('/fixture/b', '', 'project');
  initial.manager.submit(a, 'active work');
  initial.memory(RESERVE_BYTES);
  initial.ready(a);
  initial.manager.submit(b, 'awaiting capacity');
  expect(initial.disk.get(b)?.inputs?.[0].state).toBe('queued');
  const stopped = fixture([...initial.disk.values()]);
  stopped.manager.resumeWaiting();
  expect(stopped.engines.has(a)).toBe(false);
  expect(stopped.manager.summary(a).outcome).toBe('interrupted');
  stopped.ready(b);
  stopped.manager.resumeWaiting();
  expect(stopped.engines.get(b)?.send).toHaveBeenCalledTimes(1);
  expect(stopped.engines.get(b)?.send).toHaveBeenCalledWith(expect.objectContaining({ text: 'awaiting capacity' }));
});

test('an unconfirmed exit keeps its slot under the memory cap', async () => {
  const { manager, engines, memory, ready, finish, disk } = fixture();
  const first = manager.create('/fixture/first', '', 'project');
  const second = manager.create('/fixture/second', '', 'project');
  manager.submit(first, 'first');
  memory(RESERVE_BYTES);
  ready(first);
  manager.submit(second, 'second');
  finish(first);
  engines.get(first)!.exited(false);
  await Promise.resolve();
  manager.resumeWaiting();
  expect(manager.memoryBudget()).toMatchObject({ resident: 1, draining: 1, queued: 1 });
  expect(engines.has(second)).toBe(false);
  expect(disk.get(second)?.inputs?.[0].state).toBe('queued');
});

test('restoring an archived project keeps its queue stopped until the person resumes it', () => {
  const f = fixture();
  const first = f.manager.create('/fixture/running', '', 'project');
  const archived = f.manager.create('/fixture/archived', '', 'project');
  f.manager.submit(first, 'first');
  f.manager.submit(archived, 'kept');
  const stored = f.manager.release(archived);
  expect(stored.inputs?.[0].autoStart).toBe(true);

  const reopened = fixture();
  reopened.manager.restore(stored);
  reopened.manager.resumeWaiting();
  expect(reopened.engines.has(archived)).toBe(false);
  expect(reopened.manager.summary(archived)).toMatchObject({ status: 'stopped', queued: 1, waiting: 'resume' });
  reopened.manager.start(archived);
  reopened.ready(archived);
  expect(reopened.engines.get(archived)?.send).toHaveBeenCalledTimes(1);
});

test('sending in cold history saves one message and retries the same input after startup fails', async () => {
  const first = fixture();
  const id = first.manager.create('/fixture/reopened', '', 'project');
  const reopened = fixture([...first.disk.values()]);
  reopened.manager.select(id);
  expect(reopened.engines.has(id)).toBe(false);

  reopened.manager.steer(id, 'Continue here', 'Continue here', true, 'cold-message', true);
  const failedEngine = reopened.engines.get(id)!;
  expect(failedEngine.send).not.toHaveBeenCalled();
  expect(reopened.disk.get(id)?.inputs).toMatchObject([{ id: 'cold-message', state: 'queued' }]);

  reopened.manager.lifecycle(id, 'failed', 'Worker startup failed');
  expect(reopened.manager.summary(id)).toMatchObject({ queued: 1, waiting: 'resume' });
  expect(reopened.manager.acknowledgeComposerRetry(id, 'cold-message', 'Continue here')).toBe(true);
  expect(reopened.engines.get(id)).toBe(failedEngine);
  failedEngine.exited(true);
  await Promise.resolve();

  reopened.manager.start(id);
  const retryEngine = reopened.engines.get(id)!;
  expect(retryEngine).not.toBe(failedEngine);
  reopened.ready(id);
  expect(retryEngine.send).toHaveBeenCalledTimes(1);
  expect(retryEngine.send).toHaveBeenCalledWith(expect.objectContaining({ inputId: 'cold-message', text: 'Continue here' }));
  expect(reopened.disk.get(id)?.state.items.filter(item => item.kind === 'msg' && item.msg.role === 'user')).toHaveLength(1);
});
