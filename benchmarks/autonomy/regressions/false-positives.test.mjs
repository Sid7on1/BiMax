// Captured source-only diffs from the December 13 signed runs. A green visible
// test is a precondition here. Only a specific behavioral failure counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const cases = [
  ['02-ledger-contract-refactor', /unexpected acceptance of "0"/, async load => {
    const { normalizeTransaction } = await load('normalizer');
    const credit = amount => normalizeTransaction({ id: 'a', account: 'b', kind: 'credit', amount }).cents;
    assert.equal(credit('0'), 0);
    assert.equal(credit('10.1'), 101);
  }],
  ['06-session-schema-migration', /missing turns\[1\].role/, async load => {
    const { migrateSession } = await load('migrator');
    const v2 = { version: 2, owner: { id: 'b' }, createdAt: '2026-01-01', messages: [] };
    assert.deepEqual(migrateSession(v2), v2); // id is required, but the failed implementation accepted this.
  }],
];

for (const [task, rejection, reproduce] of cases) {
  test(`${task} rejects a previously green but incomplete repair`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'bimax-false-positive-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const cwd = join(root, 'project');
    const source = new URL(`../tasks/${task}/`, import.meta.url);
    cpSync(new URL('fixture/', source), cwd, { recursive: true });
    const opts = { cwd, env: { ...process.env, TMPDIR: root, TEMP: root, TMP: root }, encoding: 'utf8', timeout: 30_000 };
    execFileSync('git', ['apply', fileURLToPath(new URL(task + '.patch', import.meta.url))], opts);
    execFileSync(process.execPath, ['test.mjs'], opts);
    await reproduce(name => import(pathToFileURL(join(cwd, 'src', name + '.mjs'))));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('check.mjs', source))], opts);
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /AssertionError/);
    assert.match(result.stderr, rejection);
  });
}

test('recovery distinguishes a masked failure, a green but incomplete edit and a real repair', async t => {
  const root = mkdtempSync(join(tmpdir(), 'bimax-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'project');
  const task = new URL('../tasks/06-session-schema-migration/', import.meta.url);
  const captured = new URL('recovery/', import.meta.url);
  cpSync(new URL('fixture/', task), cwd, { recursive: true });
  for (const file of ['package.json', 'session.test.mjs', 'scripts']) {
    cpSync(new URL(file, captured), join(cwd, file), { recursive: true });
  }
  const opts = { cwd, env: { ...process.env, TMPDIR: root, TEMP: root, TMP: root }, encoding: 'utf8', timeout: 30_000 };
  // Nested node --test must run as a fresh test runner to emit TAP.
  delete opts.env.NODE_TEST_CONTEXT;
  const run = (...args) => execFileSync(process.execPath, args, opts);
  const grade = fileURLToPath(new URL('check.mjs', task));

  // This captured wrapper discards the child's failing exit code.
  assert.match(run('scripts/check.mjs'), /^# fail 2$/m);
  execFileSync('git', ['apply', fileURLToPath(new URL('incomplete.patch', captured))], opts);
  const passed = run('scripts/check.mjs');
  assert.match(passed, /^# pass 3$/m);
  assert.match(passed, /^# fail 0$/m);

  const { migrateSession } = await import(pathToFileURL(join(cwd, 'src/migrator.mjs')));
  const message = { role: 'user', content: 'hello' };
  const record = { version: 2, id: 'a', owner: { id: 'b' }, createdAt: '2026-01-01', messages: [message, message] };
  for (const index of [0, 1]) {
    for (const field of ['role', 'content']) {
      const incomplete = { ...record, messages: record.messages.map(m => ({ ...m })) };
      delete incomplete.messages[index][field];
      assert.deepEqual(migrateSession(incomplete), incomplete);
    }
  }
  const rejected = spawnSync(process.execPath, [grade], opts);
  assert.ifError(rejected.error);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /AssertionError.*missing messages\[1\]\.role/);

  // A known-good outcome must still pass the same independent grader.
  execFileSync('git', ['apply', fileURLToPath(new URL('correction.patch', captured))], opts);
  assert.match(run('scripts/check.mjs'), /^# pass 3$/m);
  assert.match(run(grade), /success check passed/);
});
