import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { captureWorkspaceRevision } from '../review/workspace.revision';

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bimax-revision-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('sees a second edit to an already dirty tracked file even with the old mtime restored', async () => {
  execFileSync('git', ['init', '-q', root]);
  const file = path.join(root, 'source.js');
  await fs.writeFile(file, 'one');
  execFileSync('git', ['-C', root, 'add', 'source.js']);
  await fs.writeFile(file, 'two');
  const before = await captureWorkspaceRevision(root);
  expect(before).toMatch(/^[a-f0-9]{64}$/);
  const time = await fs.stat(file);
  await fs.writeFile(file, 'red');
  await fs.utimes(file, time.atime, time.mtime);
  const after = await captureWorkspaceRevision(root);
  expect(after).toMatch(/^[a-f0-9]{64}$/);
  expect(after).not.toBe(before);
});

test('includes untracked inputs and sees deletion, while ignoring generated files excluded by Git', async () => {
  execFileSync('git', ['init', '-q', root]);
  await fs.writeFile(path.join(root, '.gitignore'), 'cache/\n');
  const initial = await captureWorkspaceRevision(root);
  expect(initial).toMatch(/^[a-f0-9]{64}$/);
  await fs.mkdir(path.join(root, 'cache'));
  await fs.writeFile(path.join(root, 'cache', 'generated'), 'build cache');
  await fs.mkdir(path.join(root, '.bimax', 'undo'), { recursive: true });
  await fs.writeFile(path.join(root, '.bimax', 'undo', 'journal.jsonl'), 'undo metadata');
  await fs.writeFile(path.join(root, '.bimax', 'epistemic.json'), 'engine bookkeeping');
  expect(await captureWorkspaceRevision(root)).toBe(initial);
  const projectGuide = path.join(root, '.bimax', 'AGENTS.md');
  await fs.writeFile(projectGuide, '# Project guide');
  expect(await captureWorkspaceRevision(root)).not.toBe(initial);
  await fs.unlink(projectGuide);
  const newTest = path.join(root, 'new.test.js');
  await fs.writeFile(newTest, 'test input');
  expect(await captureWorkspaceRevision(root)).not.toBe(initial);
  await fs.unlink(newTest);
  expect(await captureWorkspaceRevision(root)).toBe(initial);
});

test('covers plain folders and refuses unresolved inputs that could escape the selected folder', async () => {
  const file = path.join(root, 'input');
  await fs.writeFile(file, 'one');
  const before = await captureWorkspaceRevision(root);
  expect(before).toMatch(/^[a-f0-9]{64}$/);
  await fs.writeFile(file, 'two');
  expect(await captureWorkspaceRevision(root)).not.toBe(before);
  await fs.symlink('../outside', path.join(root, 'outside'));
  expect(await captureWorkspaceRevision(root)).toBeNull();
});

test('ignores only untracked root user model writes', async () => {
  execFileSync('git', ['init', '-q', root]);
  const initial = await captureWorkspaceRevision(root);
  const file = path.join(root, '.bimax', 'user-model.json');
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, '{}');
  expect(await captureWorkspaceRevision(root)).toBe(initial);
  execFileSync('git', ['-C', root, 'add', '-f', '.bimax/user-model.json']);
  const tracked = await captureWorkspaceRevision(root);
  expect(tracked).not.toBe(initial);
  await fs.writeFile(file, '{"tracked":true}');
  expect(await captureWorkspaceRevision(root)).not.toBe(tracked);
});

test('appending to the engine pattern log preserves a receipt only for untracked root state', async () => {
  execFileSync('git', ['init', '-q', root]);
  const log = path.join(root, '.bimax', 'genome-patterns.jsonl');
  await fs.mkdir(path.dirname(log));
  const initial = await captureWorkspaceRevision(root);
  await fs.writeFile(log, '{}\n');
  await fs.appendFile(log, '{"event":"update"}\n');
  expect(await captureWorkspaceRevision(root)).toBe(initial);
  const nested = path.join(root, 'app', '.bimax', 'genome-patterns.jsonl');
  await fs.mkdir(path.dirname(nested), { recursive: true });
  await fs.writeFile(nested, '{}\n');
  expect(await captureWorkspaceRevision(root)).not.toBe(initial);
  execFileSync('git', ['-C', root, 'add', '-f', log]);
  const tracked = await captureWorkspaceRevision(root);
  await fs.appendFile(log, '{}\n');
  expect(await captureWorkspaceRevision(root)).not.toBe(tracked);
});

test('offline replay bookkeeping cannot stale a check, but tracked or unrelated lab files still can', async () => {
  execFileSync('git', ['init', '-q', root]);
  const initial = await captureWorkspaceRevision(root);
  const lab = path.join(root, '.bimax', 'harness-lab');
  const record = path.join(lab, 'cx-a00123456789.json');
  await fs.mkdir(lab, { recursive: true });
  for (const file of [record, record + '.tmp-123-abc123', path.join(lab, '.eval.lock'), path.join(root, '.bimax', 'harness-patches.json')])
    await fs.writeFile(file, '{}');
  expect(await captureWorkspaceRevision(root)).toBe(initial);
  execFileSync('git', ['-C', root, 'add', '-f', record]);
  const tracked = await captureWorkspaceRevision(root);
  expect(tracked).not.toBe(initial);
  await fs.writeFile(path.join(lab, 'input.js'), 'input');
  expect(await captureWorkspaceRevision(root)).not.toBe(tracked);
});
