import { mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { JobScheduler } from '../main/job.scheduler';
import { jobGrowthBytes } from '../main/supervisor/resources';
import { ENGINE_BUDGET_BYTES, RESERVE_BYTES, maxLiveEngines } from '../main/thread.budget';

let root: string;
const clients: ReturnType<JobScheduler['attach']>[] = [];
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'bimax-jobs-')); });
afterEach(() => {
  for (const client of clients.splice(0)) { client.close(); client.port.close(); }
  rmSync(root, { recursive: true, force: true });
});
async function until(condition: () => boolean) {
  for (let i = 0; i < 300 && !condition(); i++) await delay(5);
  expect(condition()).toBe(true);
}
function connect(jobs: JobScheduler, dir = root) {
  const client = jobs.attach(dir);
  clients.push(client);
  const grants: number[] = [], refused: number[] = [];
  client.port.on('message', m => (m.granted ? grants : refused).push(m.id));
  return { ...client, grants, refused, send: (id: number, op = 'ask') => client.port.postMessage({ op, id, kind: 'command' }) };
}

test('ten jobs queue behind memory reservations, then rotate across Threads in FIFO order', async () => {
  let starting = ENGINE_BUDGET_BYTES;
  const available = RESERVE_BYTES + jobGrowthBytes.command;
  const jobs = new JobScheduler(() => available, 3);
  jobs.startingBytes = () => starting;
  const a = connect(jobs), b = connect(jobs);
  for (let id = 1; id <= 5; id++) { a.send(id); b.send(id); }
  await until(() => jobs.snapshot().queued === 10);
  expect(jobs.snapshot().active).toBe(0);
  starting = 0;
  for (let id = 1; id <= 5; id++) {
    for (const owner of [a, b]) {
      await until(() => owner.grants.length === id);
      expect(owner.grants.at(-1)).toBe(id);
      expect(jobs.snapshot().active).toBe(1);
      expect(jobs.reservedBytes).toBe(jobGrowthBytes.command);
      expect(maxLiveEngines(RESERVE_BYTES + ENGINE_BUDGET_BYTES, 1, jobs.reservedBytes)).toBe(1);
      owner.send(id, 'release');
    }
  }
  await until(() => jobs.reservedBytes === 0);
});

test('aliases share the project CPU cap, cancellation and exit affect only their own port', async () => {
  const jobs = new JobScheduler(() => 2 ** 32, 2, 1);
  mkdirSync(join(root, 'one'));
  symlinkSync(join(root, 'one'), join(root, 'alias'));
  const a = connect(jobs, join(root, 'one')), b = connect(jobs, join(root, 'alias')), c = connect(jobs);
  a.send(1);
  await until(() => a.grants.length === 1);
  b.send(1); b.send(2); c.send(1);
  await until(() => c.grants.length === 1 && jobs.snapshot().queued === 2);
  b.send(1, 'withdraw');
  b.send(1); // stale sequence cannot re-enter
  await until(() => jobs.snapshot().queued === 1);
  a.port.close();
  await delay(15);
  expect(jobs.snapshot().active).toBe(2);
  a.close(); a.close();
  await until(() => b.grants.length === 1);
  expect(b.grants).toEqual([2]);
  expect(c.grants).toEqual([1]);
  expect(jobs.snapshot()).toEqual({ active: 2, queued: 0, owners: 2 });
});

test('bounded owner and global queues expire, and replacement folders cannot inherit old work', async () => {
  let now = 0, free = 0;
  const jobs = new JobScheduler(() => free, 1, 1, () => now);
  const owners = Array.from({ length: 4 }, () => connect(jobs));
  expect(() => jobs.attach(root)).toThrow(/connections/);
  for (const owner of owners) for (let i = 1; i <= 17; i++) owner.send(i);
  await until(() => owners.reduce((n, o) => n + o.refused.length, 0) === 20);
  expect(jobs.snapshot().queued).toBe(48);
  now = 31_000;
  owners[0].send(99, 'withdraw');
  await until(() => owners.every(o => o.refused.length === 17));
  const old = join(root, 'old');
  mkdirSync(old);
  owners[0].close();
  const replaced = connect(jobs, old);
  replaced.send(1);
  await until(() => jobs.snapshot().queued === 1);
  renameSync(old, old + '-moved'); mkdirSync(old);
  free = 2 ** 32;
  replaced.send(99, 'release');
  await until(() => replaced.refused.length === 1);
  expect(replaced.grants).toEqual([]);
});

test('service startup consumes launch headroom once, and a live job protects its Thread while draining', async () => {
  let free = RESERVE_BYTES;
  const jobs = new JobScheduler(() => free);
  expect(jobs.reserveService()).toBeUndefined();
  free += 200 * 1024 ** 2;
  const online = jobs.reserveService()!;
  const owner = jobs.attach(root, 'amber');
  clients.push(owner);
  owner.port.on('message', () => {});
  owner.port.postMessage({ op: 'ask', id: 1, kind: 'command' });
  await until(() => jobs.snapshot().queued === 1);
  expect(jobs.busy('amber')).toBe(true);
  expect(jobs.busy('indigo')).toBe(false);
  online(); online();
  await until(() => jobs.snapshot().active === 1);
  owner.stop();
  expect(jobs.busy('amber')).toBe(true);
  owner.close();
  expect(jobs.reservedBytes).toBe(0);
  expect(jobs.busy('amber')).toBe(false);
});

test('only same-folder requests pending before inventory starts may adopt that exact scan', async () => {
  const jobs = new JobScheduler(() => 2 ** 32, 4);
  mkdirSync(join(root, 'other'));
  const writer = connect(jobs), early = connect(jobs), late = connect(jobs), other = connect(jobs, join(root, 'other'));
  const ask = (client: typeof writer, id = 1) => client.port.postMessage({ op: 'ask', kind: 'index', shareIndex: true, id });
  const responses: Record<string, { id: number; publish?: boolean; revision?: string }> = {};
  for (const [name, client] of Object.entries({ writer, early, late, other })) {
    client.port.on('message', m => { responses[name] = m; });
  }
  ask(writer);
  await until(() => responses.writer?.publish === true);
  ask(early);
  await until(() => jobs.snapshot().queued === 1);
  expect(jobs.reservedBytes).toBe(jobGrowthBytes.index);
  const scanStart = process.hrtime.bigint();
  ask(late);
  ask(other);
  await until(() => jobs.snapshot().queued === 2 && !!responses.other);
  expect(responses.other.revision).toBeUndefined();
  const revision = 'a'.repeat(64);
  writer.port.postMessage({ op: 'release', id: 1, revision, scanStart });
  await until(() => !!responses.early && !!responses.late);
  expect(responses.early.revision).toBe(revision);
  expect(responses.late.revision).toBeUndefined();
  early.send(1, 'release');
  late.send(1, 'release');
  ask(early, 2);
  await until(() => responses.early.id === 2);
  expect(responses.early.revision).toBeUndefined();
});

test('cancelled readers stay cancelled and a lost index writer leaves no publication', async () => {
  const jobs = new JobScheduler(() => 2 ** 32);
  const a = connect(jobs), b = connect(jobs), c = connect(jobs);
  const ask = { op: 'ask', id: 1, kind: 'index', shareIndex: true };
  a.port.postMessage(ask);
  await until(() => a.grants.length === 1);
  b.port.postMessage(ask);
  c.port.postMessage(ask);
  await until(() => jobs.snapshot().queued === 2);
  b.send(1, 'withdraw');
  await until(() => jobs.snapshot().queued === 1);
  let grant: { revision?: string } | undefined;
  c.port.once('message', message => { grant = message; });
  a.close();
  await until(() => !!grant);
  expect(grant).toMatchObject({ id: 1, granted: true });
  expect(grant?.revision).toBeUndefined();
  expect(b.grants).toEqual([]);
  c.send(1, 'release');
  await until(() => jobs.reservedBytes === 0);
});
