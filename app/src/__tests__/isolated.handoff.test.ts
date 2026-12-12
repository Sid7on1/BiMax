import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIsolatedProject } from '../main/isolated.project';
import { prepareHandoff, previewHandoff, publishHandoff, type HandoffTarget } from '../main/isolated.handoff';

let directory: string;
let copy: HandoffTarget;
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const put = (root: string, name: string, data: string) => fs.writeFileSync(path.join(root, name), data);
const get = (root: string, name: string) => fs.readFileSync(path.join(root, name), 'utf8');

beforeEach(async () => {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-handoff-test-')));
  const source = path.join(directory, 'source');
  fs.mkdirSync(source);
  git(source, 'init', '-q');
  for (const name of ['alpha.txt', 'beta.txt', 'README.md']) put(source, name, `base ${name}\n`);
  git(source, 'add', '.');
  git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c',
    'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Seed fixture');
  copy = await createIsolatedProject(source, path.join(directory, 'profile'));
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('previews the full change set and hands it off unstaged while preserving unrelated staged and unstaged work', async () => {
  put(copy.root, 'alpha.txt', 'repaired alpha\n');
  fs.unlinkSync(path.join(copy.root, 'beta.txt'));
  fs.mkdirSync(path.join(copy.root, 'new'));
  put(copy.root, 'new/one.txt', 'added work\n');
  fs.mkdirSync(path.join(copy.root, '.bimax'));
  put(copy.root, '.bimax/receipt.json', '{}');
  put(copy.source, 'README.md', 'staged note\n');
  git(copy.source, 'add', 'README.md');
  put(copy.source, 'README.md', 'external note\n');

  const index = git(copy.source, 'ls-files', '--stage');
  const preview = await prepareHandoff(copy);
  expect(previewHandoff(preview)).toEqual([
    expect.objectContaining({ path: 'alpha.txt', action: 'Modify', diff: expect.stringContaining('+repaired alpha') }),
    expect.objectContaining({ path: 'beta.txt', action: 'Delete', diff: expect.stringContaining('-base beta.txt') }),
    expect.objectContaining({ path: 'new/one.txt', action: 'Add', diff: expect.stringContaining('+added work') }),
  ]);
  expect(get(copy.source, 'alpha.txt')).toBe('base alpha.txt\n');
  expect(fs.existsSync(path.join(copy.source, 'new'))).toBe(false);
  const fresh = await prepareHandoff(copy);
  expect(fresh.revision).toBe(preview.revision);
  expect(publishHandoff(fresh)).toBe(3);
  expect(get(copy.source, 'alpha.txt')).toBe('repaired alpha\n');
  expect(fs.existsSync(path.join(copy.source, 'beta.txt'))).toBe(false);
  expect(get(copy.source, 'new/one.txt')).toBe('added work\n');
  expect(get(copy.source, 'README.md')).toBe('external note\n');
  expect(git(copy.source, 'ls-files', '--stage')).toBe(index);
  expect(git(copy.source, 'rev-parse', 'HEAD').trim()).toBe(copy.base);
  await expect(prepareHandoff(copy)).rejects.toThrow('already in the source');
});

test.each(['source', 'root'] as const)('validates every file before writing if the %s changed after preview', async side => {
  put(copy.root, 'alpha.txt', 'repaired alpha\n');
  put(copy.root, 'beta.txt', 'repaired beta\n');
  const preview = await prepareHandoff(copy);
  put(copy[side], 'beta.txt', 'external change\n');
  expect(() => publishHandoff(preview)).toThrow('beta.txt changed');
  expect(get(copy.source, 'alpha.txt')).toBe('base alpha.txt\n');
  expect(get(copy[side], 'beta.txt')).toBe('external change\n');
  if (side === 'source') await expect(prepareHandoff(copy)).rejects.toThrow('beta.txt has local changes');
  else expect((await prepareHandoff(copy)).revision).not.toBe(preview.revision);
});

test('leaves a conflicting source symlink and its target intact', async () => {
  put(copy.root, 'alpha.txt', 'repaired alpha\n');
  const outside = path.join(directory, 'outside.txt');
  fs.writeFileSync(outside, 'outside\n');
  fs.unlinkSync(path.join(copy.source, 'alpha.txt'));
  fs.symlinkSync(outside, path.join(copy.source, 'alpha.txt'));
  await expect(prepareHandoff(copy)).rejects.toThrow('regular files');
  expect(fs.readFileSync(outside, 'utf8')).toBe('outside\n');
  expect(fs.lstatSync(path.join(copy.source, 'alpha.txt')).isSymbolicLink()).toBe(true);
});

test('reads the isolated diff without executing a configured clean filter', async () => {
  const marker = path.join(directory, 'clean-filter-ran');
  const filter = path.join(directory, 'clean-filter');
  fs.writeFileSync(filter, `#!/bin/sh\n: > "${marker}"\ncat\n`, { mode: 0o700 });
  put(copy.root, '.gitattributes', 'alpha.txt filter=handoff-fixture\n');
  git(copy.root, 'config', 'filter.handoff-fixture.clean', `"${filter}"`);
  put(copy.root, 'alpha.txt', 'repaired alpha\n');
  git(copy.root, 'hash-object', '--path=alpha.txt', 'alpha.txt');
  expect(fs.existsSync(marker)).toBe(true);
  fs.unlinkSync(marker);
  const preview = await prepareHandoff(copy);
  expect(previewHandoff(preview).map(file => file.path)).toContain('alpha.txt');
  expect(fs.existsSync(marker)).toBe(false);
  expect(get(copy.source, 'alpha.txt')).toBe('base alpha.txt\n');
});

test('restores already written files when a later approved write fails', async () => {
  put(copy.root, 'alpha.txt', 'repaired alpha\n');
  put(copy.root, 'beta.txt', 'repaired beta\n');
  const preview = await prepareHandoff(copy);
  const disk = jest.requireActual('node:fs') as typeof fs;
  const renameSync = disk.renameSync;
  const failure = jest.spyOn(disk, 'renameSync').mockImplementation((from, to) => {
    if (to === path.join(copy.source, 'beta.txt')) throw new Error('simulated I/O failure');
    renameSync(from, to);
  });
  try { expect(() => publishHandoff(preview)).toThrow('simulated I/O failure'); }
  finally { failure.mockRestore(); }
  expect(get(copy.source, 'alpha.txt')).toBe('base alpha.txt\n');
  expect(get(copy.source, 'beta.txt')).toBe('base beta.txt\n');
  expect(fs.readdirSync(copy.source).filter(file => file.startsWith('.bimax-handoff-'))).toEqual([]);
});

(process.platform === 'darwin' ? test : test.skip)('offline npm reuse is detached and skips stale installs and escaping links', async () => {
  const { source } = copy;
  const packages = { 'node_modules/pkg': { version: '1.0.0', integrity: 'same' } };
  const modules = path.join(source, 'node_modules');
  fs.mkdirSync(path.join(modules, 'pkg'), { recursive: true });
  put(source, '.gitignore', 'node_modules/\ngenerated/\n');
  put(source, 'package.json', '{"private":true}');
  put(source, 'package-lock.json', JSON.stringify({ packages: { '': {}, ...packages } }));
  put(modules, '.package-lock.json', JSON.stringify({ packages }));
  put(modules, 'pkg/index.js', 'original');
  fs.mkdirSync(path.join(source, 'generated'));
  put(source, 'generated/view.json', '{}');
  put(source, 'generated/other.json', '{}');
  put(source, 'view.ts', 'import view from "./generated/view.json";');
  git(source, 'add', '.');
  git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c',
    'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Add npm fixture');
  const fresh = () => createIsolatedProject(source, path.join(directory, 'profile'));
  // The fixture is only a few bytes. Exercise both space branches independently
  // of the amount of storage on the CI runner.
  const realSpace = await fsPromises.statfs(source);
  const space = jest.spyOn(fsPromises, 'statfs');
  space.mockResolvedValueOnce({ ...realSpace, bavail: 0 } as any);
  const low = await fresh();
  expect(fs.existsSync(path.join(low.root, 'node_modules'))).toBe(false);
  space.mockResolvedValue({ ...realSpace, bsize: 4096, bavail: 262144 } as any);
  const ready = await fresh();
  expect(ready.dependencyNote).toContain('copied');
  expect(get(ready.root, 'generated/view.json')).toBe('{}');
  expect(fs.existsSync(path.join(ready.root, 'generated/other.json'))).toBe(false);
  put(ready.root, 'node_modules/pkg/index.js', 'changed');
  expect(get(source, 'node_modules/pkg/index.js')).toBe('original');
  expect(git(ready.root, 'status', '--porcelain')).toBe('');
  fs.symlinkSync(path.join(source, 'README.md'), path.join(modules, 'external'));
  const unsafe = await fresh();
  expect(fs.existsSync(path.join(unsafe.root, 'node_modules'))).toBe(false);
  fs.unlinkSync(path.join(modules, 'external'));
  put(source, 'package.json', '{"private":false}');
  const stale = await fresh();
  expect(stale.dependencyNote).toContain('could not be reused');
  expect(fs.existsSync(path.join(stale.root, 'node_modules'))).toBe(false);
});
