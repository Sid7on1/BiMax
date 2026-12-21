import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { once } from 'node:events';
import { CodeIndex } from '../memory/code.index';
import { SqliteCodeVectorStore } from '../memory/sqlite.code.store';
import { openSqlite } from '../core/sqlite';
import { ProjectClient } from '../engine/project.service.client';
import { ProjectContext } from '../core/project.context';

let home: string, root: string;
const indexes: CodeIndex[] = [];
function index(snapshotOnly = false, dir = root) {
  const instance = new CodeIndex(null, null, { root: dir, snapshotOnly, coordinateWrites: !snapshotOnly });
  indexes.push(instance);
  return instance;
}
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'bimax-snapshot-')));
  root = join(home, 'checkout');
  mkdirSync(root);
  writeFileSync(join(root, 'alpha.ts'), 'export const firstLocator = 123;');
  writeFileSync(join(root, 'beta.ts'), 'export const secondLocator = 456;');
});
afterEach(() => {
  for (const item of indexes.splice(0)) item.close();
  rmSync(home, { recursive: true, force: true });
});

test('a search cannot touch usage rows, issue a repair, or reuse a revision from a different checkout', async () => {
  const writer = index(), reader = index(true);
  await writer.sync();
  const revision = (await writer.publishedRevision())!;
  expect(revision).toMatch(/^[0-9a-f]{64}$/);
  const db = openSqlite(join(root, '.breakglass/memory/code-index.db'), true)!;
  try {
    const version = () => db.prepare('PRAGMA data_version').get().data_version;
    const before = version();
    const local = await writer.search('firstLocator');
    expect(local[0].path).toBe('alpha.ts');
    expect(await reader.compareRevision(revision, 'firstLocator', 5)).toEqual(
      local.map(hit => ({ ...hit, evidence: { ...hit.evidence, observedAt: expect.any(String) } })),
    );
    expect(await reader.compareRevision(revision, 'firstLocator', 5, 'beta.ts')).toEqual([]);
    await expect(reader.sync()).rejects.toThrow();
    expect(version()).toBe(before);
    writeFileSync(join(root, 'alpha.ts'), 'export const newLocator = 999;');
    await expect(reader.compareRevision(revision, 'firstLocator', 5)).rejects.toThrow(/Stale/);
    expect(version()).toBe(before);
    await writer.sync();
    expect(await reader.compareRevision(revision, 'newLocator', 5)).toBeNull();
    const next = (await writer.publishedRevision())!;
    expect(next).not.toBe(revision);
    expect((await reader.compareRevision(next, 'newLocator', 5))?.[0].text).toContain('999');
    const other = join(home, 'peer');
    mkdirSync(other);
    writeFileSync(join(other, 'alpha.ts'), 'export const newLocator = 999;');
    await index(false, other).sync();
    expect(await index(true, other).adoptRevision(next)).toBe(false);
  } finally { db.close(); }
});

test('the publishing Thread keeps its connection as waiting searches open the snapshot', async () => {
  const writer = index(), peer = index();
  await writer.sync();
  const revision = (await writer.publishedRevision())!;
  const open = jest.spyOn(SqliteCodeVectorStore.prototype, 'openReader');
  try {
    expect(await Promise.all([writer.adoptRevision(revision), peer.adoptRevision(revision)])).toEqual([true, true]);
    expect(open).toHaveBeenCalledTimes(1);
    expect((await peer.search('firstLocator'))[0].path).toBe('alpha.ts');
  } finally { open.mockRestore(); }
});

test('an incomplete pass is never published and a follower can take over after the previous writer exits', async () => {
  const a = index(), b = index();
  expect((await a.sync(1)).pending).toBe(1);
  expect(await a.publishedRevision()).toBeNull();
  await a.sync();
  const revision = (await a.publishedRevision())!;
  expect(await b.adoptRevision(revision)).toBe(true);
  a.close();
  writeFileSync(join(root, 'added.ts'), 'export const nextGeneration = 123');
  expect((await b.sync()).indexed).toBe(1);
  expect((await b.search('nextGeneration'))[0].path).toBe('added.ts');
  expect(await b.publishedRevision()).not.toBe(revision);
});

test('replacing a manifest or checkout at the original spelling invalidates the binding', async () => {
  const project = new ProjectContext(root);
  const a = project.indexFor(root, () => index());
  await a.sync();
  const revision = (await a.publishedRevision())!;
  const file = join(root, '.breakglass/memory/code-index.db.manifest.json');
  const saved = readFileSync(file);
  writeFileSync(file, '{}');
  expect(await index(true).adoptRevision(revision)).toBe(false);
  writeFileSync(file, saved);
  renameSync(root, root + '-old');
  mkdirSync(root);
  symlinkSync(join(root + '-old', '.breakglass'), join(root, '.breakglass'));
  await expect(index(true).adoptRevision(revision)).rejects.toThrow();
  expect(project.currentIndex(root)).toBeNull();
  expect(() => project.indexFor(root, () => index())).toThrow('Primary checkout changed');
  project.close();
});

test('cancel only the requesting waiter and ignore late answers on a retired connection', async () => {
  const control = new MessageChannel(), data = new MessageChannel();
  const lifetime = new AbortController(), turn = new AbortController();
  const client = new ProjectClient(control.port1, lifetime.signal, () => {});
  const local = index();
  try {
    control.port2.postMessage(data.port1, [data.port1]);
    const wait = client.sync(local, 10, false, turn.signal);
    const [request] = await once(data.port2, 'message');
    expect(request.t).toBe('sync');
    turn.abort();
    await expect(wait).rejects.toThrow();
    expect((await once(data.port2, 'message'))[0]).toEqual({ t: 'cancel', id: request.id });
    data.port2.postMessage({ t: 'writer', id: request.id });
    expect(await local.publishedRevision()).toBeNull();
    const fallback = client.sync(local, 10, false);
    await once(data.port2, 'message');
    data.port2.close();
    await fallback;
    expect((await local.search('firstLocator'))[0].path).toBe('alpha.ts');
  } finally {
    lifetime.abort();
    control.port2.close();
    data.port2.close();
  }
});

test('scheduled peers validate the digest, fall back under the writer lock and rediscover new sources', async () => {
  const jobs = require('../engine/job.client') as typeof import('../engine/job.client');
  const handoffs: import('../engine/job.client').IndexHandoff[] = [];
  let offered: string | undefined;
  const schedule = jest.spyOn(jobs, 'scheduledJob').mockImplementation(async (_kind, work, _signal, handoff) => {
    await Promise.resolve(); // admission is asynchronous
    if (handoff) {
      handoffs.push(handoff);
      if (offered) handoff.revision = offered;
      else handoff.publish = true;
    }
    return work();
  });
  const reader = jest.spyOn(SqliteCodeVectorStore.prototype, 'openReader');
  const shared = () => {
    const local = new CodeIndex(null, null, { root, coordinateWrites: true, shareIndex: true });
    indexes.push(local);
    return local;
  };
  try {
    const writer = shared(), peer = shared();
    await writer.sync(1);
    expect(handoffs[0].revision).toBeUndefined();
    await writer.sync();
    offered = handoffs[1].revision;
    expect(offered).toMatch(/^[a-f0-9]{64}$/);
    await peer.sync();
    expect(reader).toHaveBeenCalledTimes(1);
    expect((await peer.search('firstLocator'))[0].path).toBe('alpha.ts');
    offered = '0'.repeat(64);
    writeFileSync(join(root, 'extra.ts'), 'export const addedLocator = 456;');
    expect((await peer.sync()).indexed).toBe(1);
    expect(reader).toHaveBeenCalledTimes(1);
    expect((await peer.search('addedLocator'))[0].path).toBe('extra.ts');
    offered = undefined;
    writeFileSync(join(root, 'alpha.ts'), 'export const changedLocator = 789;');
    await writer.sync();
    expect((await peer.search('firstLocator')).some(hit => hit.text.includes('firstLocator'))).toBe(false);
    await peer.sync();
    expect((await peer.search('changedLocator'))[0].path).toBe('alpha.ts');
  } finally {
    schedule.mockRestore();
    reader.mockRestore();
  }
});
