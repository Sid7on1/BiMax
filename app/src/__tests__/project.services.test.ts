import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MessagePort, Worker } from 'node:worker_threads';
import { ProjectServices } from '../main/project.services';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-directory-')));
const eligible = { BIMAX_SESSION_CONTEXT: '1', BIMAX_PROJECT_SERVICE: 'compare', BIMAX_THREAD_ROOT: root, BIMAX_THREAD_ORIGIN: 'project' };
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('comparison is a separate opt-in limited to ordinary project Threads', () => {
  const launch = jest.fn();
  const directory = new ProjectServices(launch);
  for (const override of [
    { BIMAX_SESSION_CONTEXT: '0' }, { BIMAX_PROJECT_SERVICE: undefined }, { BIMAX_INDEX_WRITER: '0' },
    { BIMAX_THREAD_ORIGIN: 'quick' }, { BIMAX_STATE_DIR: root }, { BIMAX_THREAD_ROOT: root + '/elsewhere' },
    { BIMAX_CODE_INDEX: '0' }, { BIMAX_CODE_INDEX_REMOTE: '1' }, { BIMAX_ISOLATED_PROJECT: '1' },
    { BIMAX_UNATTENDED: '1' },
  ]) expect(directory.attach(root, { ...eligible, ...override }, 'index.js')).toBeUndefined();
  const link = directory.attach(root, eligible, 'index.js')!;
  expect(launch).not.toHaveBeenCalled();
  link.close();
  link.port.close();
});

test.each([['dist', 'dist/engine'], ['engine', 'engine']])('resolve the %s worker beside its build', async (folder, expected) => {
  const launch = jest.fn(() => { throw Error('missing service'); });
  const link = new ProjectServices(launch).attach(root, eligible, path.join(root, folder, 'index.js'))!;
  try {
    link.port.postMessage('start');
    expect((await once(link.port, 'message'))[0]).toBeNull();
    expect(launch).toHaveBeenCalledWith(path.join(root, expected, 'project.service.worker.js'));
    expect(launch).toHaveBeenCalledTimes(2);
  } finally { link.close(); link.port.close(); }
});

test('two independent channels elect one writer, discard a forged publication, and release peers on disconnect', async () => {
  const launches: Worker[] = [];
  const directory = new ProjectServices(() => {
    const entry = path.resolve(__dirname, '../../../src/engine/project.service.worker.ts');
    const worker = new Worker(
      'require(' + JSON.stringify(require.resolve('tsx/cjs')) + '); require(' + JSON.stringify(entry) + ')',
      { eval: true, env: {}, execArgv: [], stdout: true, stderr: true },
    );
    launches.push(worker);
    return worker;
  });
  const links = [0, 1].map(() => directory.attach(root, eligible, 'index.js')!);
  const channels: MessagePort[] = [];
  try {
    for (const link of links) link.port.postMessage('start');
    channels.push(...await Promise.all(links.map(async l => (await once(l.port, 'message'))[0])));
    expect(launches.length).toBe(1);
    const replies: Record<string, unknown>[][] = [[], []];
    channels.forEach((port,i) => port.on('message', msg => replies[i].push(msg)));
    channels[0].postMessage({ t: 'sync', id: 1, boot: true });
    await once(channels[0], 'message');
    channels[1].postMessage({ t: 'sync', id: 1, boot: true });
    channels[1].postMessage({ t: 'publish', id: 1, revision: 'a'.repeat(64) });
    channels[1].postMessage({ t: 'compare', id: 2, query: 'x'.repeat(2049) });
    await once(channels[1], 'message');
    expect(replies).toEqual([[{ t: 'writer', id: 1 }], [{ t: 'local', id: 2 }]]);
    channels[0].close();
    expect((await once(channels[1], 'message'))[0]).toEqual({ t: 'local', id: 1 });
    links[0].close();
    const replacement = once(links[1].port, 'message');
    await launches[0].terminate();
    const [reconnected] = await replacement;
    channels.push(reconnected);
    expect(launches.length).toBe(2);
    const disabled = once(links[1].port, 'message');
    await launches[1].terminate();
    expect((await disabled)[0]).toBeNull();
    await delay(180);
    expect(launches.length).toBe(2);
  } finally {
    for (const port of channels) port.close();
    for (const link of links) { link.close(); link.port.close(); }
    await Promise.all(launches.map(w => w.terminate()));
  }
}, 15000);

test('only an unchanged in-flight warmup can satisfy the first search', async () => {
  const entry = path.resolve(__dirname, '../../../src/engine/project.service.worker.ts');
  // Deliver watch events at a specific point in the real worker's port
  // protocol. No timing assumption about macOS file notification latency.
  const worker = new Worker(`
    require(${JSON.stringify(require.resolve('tsx/cjs'))});
    const { parentPort } = require('node:worker_threads');
    require('node:fs').watch = (_, options, notify) => {
      const watcher = new (require('node:events').EventEmitter)();
      watcher.close = () => {};
      parentPort.on('message', event => {
        if (event === 'changed' || event === 'lost') {
          if (event === 'lost') watcher.emit('error', new Error('lost'));
          else notify('rename', 'added.ts');
          parentPort.postMessage(event);
        }
      });
      return watcher;
    };
    require(${JSON.stringify(entry)});
  `, { eval: true, env: {}, execArgv: [] });
  const link = new ProjectServices(() => worker).attach(root, eligible, 'index.js')!;
  try {
    link.port.postMessage('start');
    const [port] = await once(link.port, 'message');
    const revision = 'a'.repeat(64);
    const sync = (id: number, boot: boolean) => port.postMessage({ t: 'sync', id, boot });
    const publish = (id: number) => port.postMessage({ t: 'publish', id, revision });
    const reply = async () => (await once(port, 'message'))[0];
    sync(1, true);
    expect(await reply()).toEqual({ t: 'writer', id: 1 });
    sync(2, false);
    publish(1);
    expect(await reply()).toEqual({ t: 'snapshot', id: 1, revision });
    expect(await reply()).toEqual({ t: 'snapshot', id: 2, revision });

    for (const [id, event] of [[3, 'changed'], [6, 'lost'], [9, undefined]] as const) {
      sync(id, true);
      expect(await reply()).toEqual({ t: 'writer', id });
      sync(id + 1, false);
      // A response on this channel proves the search reached the service.
      port.postMessage({ t: 'compare', id: id + 2, query: '' });
      expect(await reply()).toEqual({ t: 'local', id: id + 2 });
      if (event) {
        worker.postMessage(event);
        expect((await once(worker, 'message'))[0]).toBe(event);
      }
      publish(id);
      expect(await reply()).toEqual({ t: 'snapshot', id, revision });
      expect(await reply()).toEqual({ t: 'writer', id: id + 1 });
      publish(id + 1);
      expect(await reply()).toEqual({ t: 'snapshot', id: id + 1, revision });
    }
    port.close();
  } finally { link.close(); link.port.close(); await worker.terminate(); }
}, 15000);
