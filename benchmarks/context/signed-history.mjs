// node benchmarks/context/signed-history.mjs /path/to/Bimax.app
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { performance } from 'node:perf_hooks';

const require = createRequire(new URL('../../app/package.json', import.meta.url));
const asar = require('@electron/asar');
const app = resolve(process.argv[2]);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
const archive = join(app, 'Contents/Resources/app.asar');
const home = mkdtempSync(join(tmpdir(), 'bimax-archive-trial-'));
try {
  // Run the actual signed entry and its shared chunk as plain Node workers.
  // No startup login, installed profile, external endpoint or renderer mock.
  const worker = join(home, 'thread.storage.worker.js');
  const entry = asar.extractFile(archive, 'out/main/thread.storage.worker.js');
  writeFileSync(worker, entry);
  const chunk = entry.toString().match(/chunks\/thread\.storage-[\w-]+\.js/)?.[0];
  assert.ok(chunk, 'Expected a packaged history storage chunk');
  mkdirSync(join(home, 'chunks'));
  writeFileSync(join(home, chunk), asar.extractFile(archive, 'out/main/' + chunk));
  const { ThreadStorage, matchesHistory, historyTerms } = require(join(home, chunk));
  const folder = join(home, 'history');
  const store = new ThreadStorage(folder);
  const project = join(home, 'alpha');
  const scope = { project };
  const make = (id, root = project) => ({
    summary: {
      id,
      title: 'Roadmap',
      root,
      updatedAt: 1,
      lastMessageAt: 1,
      peers: [],
      status: 'stopped',
      origin: 'project',
      sessionId: 's-' + id,
    },
    state: {
      items: [
        { kind: 'msg', msg: { role: 'user', content: 'Cafe\u0301 notes' } },
        ...Array.from({ length: 100 }, () => ({
          kind: 'msg',
          msg: { role: 'assistant', content: 'other' },
          thought: 'hidden',
        })),
        { kind: 'tool', call: { output: 'internal' } },
        { kind: 'msg', msg: { role: 'assistant', content: 'orchards' } },
      ],
    },
  });
  await store.archive(make('target'));
  utimesSync(store.archivedFile('target'), new Date(1), new Date(1));
  for (let i = 0; i < 101; i++) await store.archive(make('neighbor-' + i, project + '-copy'));
  const quick = make('quick');
  quick.summary.origin = 'quick';
  await store.archive(quick);
  const file = store.archivedFile('target');
  const original = readFileSync(file);
  const link = join(folder, 'archive', 'link.json');
  symlinkSync(file, link);
  const ids = (result) => result.archived.map((item) => item.id);
  const search = (q = 'CAFÉ orchards', filter = scope) => store.searchInWorker(worker, q, filter);
  const start = performance.now();
  const found = await search();
  const elapsedMs = Math.round(performance.now() - start);
  assert.deepEqual(ids(found), ['target']);
  assert.deepEqual(found.linked, ['s-target']);
  assert.equal(found.skipped, 1);
  assert.doesNotMatch(JSON.stringify(found), /orchards|hidden|internal|neighbor/);
  assert.deepEqual(readFileSync(file), original);
  assert.deepEqual(ids(await search('orchards', { quick: true })), ['quick']);
  for (const query of ['internal', 'hidden', 'orchards missing']) assert.deepEqual(ids(await search(query)), []);
  const [old, latest] = await Promise.all([search('missing'), search()]);
  assert.equal(old, null);
  assert.deepEqual(ids(latest), ['target']);
  await assert.rejects(store.unarchive('target', { project: project + '-copy' }), /another workspace/);
  // Simulate the filesystem move only. Source tests separately drive Bin and Undo.
  const bin = join(home, 'removed.json');
  renameSync(file, bin);
  assert.deepEqual(ids(await search()), []);
  renameSync(bin, file);
  assert.deepEqual(ids(await search()), ['target']);
  await store.unarchive('target', scope);
  assert.deepEqual(ids(await search()), []);
  const live = new ThreadStorage(folder).load();
  assert.equal(live.length, 1);
  assert.ok(matchesHistory(live[0], historyTerms('CAFÉ orchards'), false));
  assert.equal(live[0].summary.lastMessageAt, 1);
  console.log(
    JSON.stringify({
      workerSha256: createHash('sha256').update(entry).digest('hex'),
      snapshots: 103,
      elapsedMs,
      scoped: true,
      excludedToolAndThought: true,
      refusedSymlink: true,
      latestQueryOnly: true,
      removedAndRestored: true,
      reopened: true,
    }),
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}
