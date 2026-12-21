// Node 24 · exercise the packaged project worker with the current desktop
// directory and Thread client. The full engine path runs in shared-project.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

const require = createRequire(import.meta.url);
require('tsx/cjs');
const { ProjectServices } = require('../../app/src/main/project.services.ts');
const { ProjectClient } = require('../../src/engine/project.service.client.ts');
const { CodeIndex } = require('../../src/memory/code.index.ts');
const app = resolve(process.argv[2]);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
const dir = join(app, 'Contents/Resources/engine');
const entry = join(dir, 'project.service.worker.js');
const hash = () => createHash('sha256').update(readFileSync(entry)).digest('hex');
const service = hash();
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bimax-project-exit-')));
const launches = [], clients = [];
const directory = new ProjectServices(file => {
  assert.equal(file, entry);
  const worker = new Worker(file, { env: {}, execArgv: [], stdout: true, stderr: true });
  launches.push(worker);
  return worker;
});
const env = { BIMAX_THREAD_ROOT: root, BIMAX_THREAD_ORIGIN: 'project',
  BIMAX_SESSION_CONTEXT: '1', BIMAX_PROJECT_SERVICE: 'compare' };
function attach() {
  const events = [], lifetime = new AbortController();
  const link = directory.attach(root, env, join(dir, 'index.js'));
  const ports = [];
  link.port.on('message', port => { if (port) ports.push(port); });
  const client = new ProjectClient(link.port, lifetime.signal, event => events.push(event));
  const index = new CodeIndex(null, null, { root, coordinateWrites: true });
  const thread = { events, lifetime, client, index, ports, link };
  clients.push(thread);
  return thread;
}
async function until(test, name) {
  const deadline = Date.now() + 8000;
  while (!test()) {
    if (Date.now() > deadline) throw Error('Timeout waiting for ' + name + ' ' + JSON.stringify(clients.map(c => c.events)));
    await delay(5);
  }
}
const query = 'calculate parcel allowance';
const file = join(root, 'parcel.ts');
const source = n => 'export function calculateParcelAllowance() { return ' + n + '; }';
async function search(t, value) {
  const hits = await t.index.search(query, 5);
  assert.equal(hits[0]?.evidence?.text, source(value));
  return hits;
}
const limit = setTimeout(() => { throw Error('Service recovery timed out'); }, 30000);
try {
  writeFileSync(file, source(10));
  const a = attach(), b = attach();
  const [revision, second] = await Promise.all(clients.map(t => t.client.sync(t.index, 200, true)));
  assert(revision && revision === second);
  assert.deepEqual(clients.flatMap(t => t.events).sort(), ['adopted', 'writer']);
  const hits = await search(a, 10);
  b.client.compare(revision, await search(b, 10), query, 5);
  await until(() => b.events.includes('match'), 'initial search');
  // A false positive and a changed file must fail different checks.
  b.client.compare(revision, [], query, 5);
  await until(() => b.events.includes('different'), 'wrong result rejection');
  writeFileSync(file, source(11));
  a.client.compare(revision, hits, query, 5);
  await until(() => a.events.includes('invalidated'), 'stale source rejection');
  const next = await b.client.sync(b.index, 200, false);
  assert(next && next !== revision);
  const current = await search(b, 11);
  const killDuringSearch = async (t, rev, local, generation) => {
    const started = once(t.ports[generation], 'message');
    t.client.compare(rev, local, query, 5);
    const [frame] = await started;
    assert.equal(frame.t, 'searching');
    assert.equal(await launches[generation].terminate(), 1);
    await until(() => t.events.includes('unavailable'), 'detached request');
  };
  await killDuringSearch(b, next, current, 0);
  writeFileSync(file, source(12));
  await a.client.sync(a.index, 200, false);
  await search(a, 12);
  assert(a.events.includes('fallback'));
  await until(() => clients.every(t => t.ports.length === 2), 'fresh connections');
  const restarted = await a.client.sync(a.index, 200, false);
  assert(restarted);
  a.client.compare(restarted, await search(a, 12), query, 5);
  await until(() => a.events.includes('match'), 'restarted reader');
  await killDuringSearch(a, restarted, await search(a, 12), 1);
  await delay(250);
  assert.equal(launches.length, 2);
  writeFileSync(file, source(13));
  await Promise.all(clients.map(async t => {
    assert.equal(await t.client.sync(t.index, 200, false), undefined);
    await search(t, 13);
    assert.equal(t.events.at(-1), 'fallback');
  }));
  assert.equal(hash(), service);
  console.log(JSON.stringify({ service, launches: launches.length, killedDuringSearch: 2, restarted: 1,
    wrongAnswerRejected: true, staleHitRejected: true, updatedLocalReaders: clients.length }));
} finally {
  clearTimeout(limit);
  for (const t of clients) { t.lifetime.abort(); t.link.close(); t.index.close(); }
  await Promise.all(launches.map(w => w.terminate()));
  rmSync(root, { recursive: true, force: true });
}
