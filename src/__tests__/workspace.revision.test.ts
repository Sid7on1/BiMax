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

test('a single scan distinguishes ignored generated assets from Review inputs, including membership changes', async () => {
  const { captureWorkspaceRevisions } = await import('../review/workspace.revision');
  execFileSync('git', ['init', '-q', root]);
  const asset = path.join(root, 'generated', 'manifest.json');
  await fs.mkdir(path.dirname(asset));
  await fs.writeFile(path.join(root, '.gitignore'), 'generated/\n');
  const review = await captureWorkspaceRevision(root);
  const scan = () => captureWorkspaceRevisions(root, undefined, [], undefined, true);
  await fs.writeFile(asset, 'one');
  const first = await scan();
  expect(first?.review).toBe(review);
  expect(first?.current).not.toBe(review);
  await fs.writeFile(asset, 'two');
  const second = await scan();
  expect(second?.current).not.toBe(first?.current);
  expect(second?.review).toBe(review);
  execFileSync('git', ['-C', root, 'add', '-f', 'generated/manifest.json']);
  const tracked = await scan();
  expect(tracked?.current).toBe(second?.current);
  expect(tracked?.review).toBe(await captureWorkspaceRevision(root));
  expect(tracked?.review).toBe(tracked?.current);
});

(process.platform === 'darwin' ? test : test.skip)('dependency batches isolate writes and preserve workspace links', async () => {
  const { prepareCheckWorkspace } = await import('../sandbox/check.workspace');
  const modules = path.join(root, 'node_modules');
  await fs.mkdir(modules);
  await fs.mkdir(path.join(root, 'workspace'));
  await fs.writeFile(path.join(root, 'workspace/index.js'), 'original');
  await fs.symlink('../workspace', path.join(modules, 'local'));
  for (let n = 0; n < 64; n++) await fs.writeFile(path.join(modules, 'item ' + n), String(n));
  const work = await prepareCheckWorkspace(root);
  try {
    const copy = path.join(work.work, 'node_modules');
    expect((await fs.readdir(copy)).sort()).toEqual((await fs.readdir(modules)).sort());
    expect(await fs.readlink(path.join(copy, 'local'))).toBe('../workspace');
    await fs.writeFile(path.join(copy, 'local/index.js'), 'inside');
    await fs.writeFile(path.join(copy, 'item 63'), 'changed');
    expect(await fs.readFile(path.join(modules, 'item 63'), 'utf8')).toBe('63');
    expect(await fs.readFile(path.join(root, 'workspace/index.js'), 'utf8')).toBe('original');
    expect(await work.unchanged()).toBe(true);
    await fs.writeFile(path.join(root, 'workspace/index.js'), 'outside');
    expect(await work.unchanged()).toBe(false);
  } finally { await work.dispose(); }
  await expect(fs.stat(work.dir)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('bounded scans hash every byte across short reads and reject size changes and cancellation', async () => {
  const { hashWorkspaceInput } = await import('../review/workspace.revision');
  const { createHash } = await import('node:crypto');
  const file = path.join(root, 'input');
  const bytes = Buffer.from('small blocks with a final partial read');
  await fs.writeFile(file, bytes);
  const handle = await fs.open(file);
  const buffer = Buffer.alloc(7);
  try {
    expect(await hashWorkspaceInput(handle, bytes.length, buffer)).toBe(createHash('sha256').update(bytes).digest('hex'));
    await expect(hashWorkspaceInput(handle, bytes.length - 1, buffer)).rejects.toThrow('grew');
    await expect(hashWorkspaceInput(handle, bytes.length + 1, buffer)).rejects.toThrow('shrank');
    await expect(hashWorkspaceInput(handle, bytes.length, buffer, AbortSignal.abort())).rejects.toThrow();
  } finally { await handle.close(); }
});
