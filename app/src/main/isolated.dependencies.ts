import { execFile } from 'node:child_process';
import { copyFile, lstat, mkdir, readFile, readlink, realpath, rm, stat, statfs } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const inside = (root: string, file: string) => file.startsWith(root + path.sep);
const cap = 16 * 1024 * 1024;

async function localFile(root: string, relative: string) {
  const file = path.resolve(root, relative);
  if (!inside(root, file) || await realpath(file) !== file) throw new Error('Expected a local file');
  const info = await lstat(file);
  if (!info.isFile() || info.size > cap) throw new Error('Unsupported input');
  return file;
}

// A Git worktree has no ignored dependencies. Clone the installed npm tree on the same
// APFS volume, without running package scripts, networking or linking back to the source.
export async function prepareIsolatedDependencies(source: string, root: string): Promise<string | undefined> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const opts = { cwd: root, env, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 };
  const git = async (...args: string[]) => (await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], opts)).stdout;
  const installed: string[] = [];
  if (!await lstat(path.join(root, 'package-lock.json')).catch(() => null)) return undefined;
  try {
    const lock = await localFile(root, 'package-lock.json');
    const snapshot = await localFile(source, 'node_modules/.package-lock.json');
    const expected = JSON.parse(await readFile(lock, 'utf8')).packages;
    const actual = JSON.parse(await readFile(snapshot, 'utf8')).packages;
    if (!expected?.[''] || !actual || !Object.keys(actual).length) throw new Error('No install metadata');
    for (const [name, pkg] of Object.entries(actual) as [string, Record<string, unknown>][]) {
      const target = expected[name];
      if (!target || !pkg || ['integrity', 'version', 'link', 'resolved'].some(k => target[k] !== pkg[k]))
        throw new Error('Different install');
    }
    const manifests = (await git('ls-files', '-z', '--', 'package.json', '*/package.json', 'package-lock.json')).split('\0').filter(Boolean);
    if (manifests.length > 128) throw new Error('Large workspace');
    const folders: string[] = [];
    for (const file of manifests) {
      const [a, b] = await Promise.all([source, root].map(async dir => readFile(await localFile(dir, file))));
      if (!a.equals(b)) throw new Error('Different manifest');
      if (path.basename(file) !== 'package.json') continue;
      const rel = path.join(path.dirname(file), 'node_modules');
      const from = path.join(source, rel);
      const info = await lstat(from).catch(() => null);
      if (!info) continue;
      if (!info.isDirectory() || await realpath(from) !== from || await lstat(path.join(root, rel)).catch(() => null))
        throw new Error('Not a fresh dependency folder');
      await git('check-ignore', '--', rel + '/');
      folders.push(rel);
    }
    if (!folders.includes('node_modules') || process.platform !== 'darwin'
      || (await stat(source)).dev !== (await stat(root)).dev) throw new Error('No local clone available');
    const space = await statfs(root);
    if (space.bavail * space.bsize < 512 * 1024 * 1024) throw new Error('Insufficient space');
    for (const rel of folders) {
      const to = path.join(root, rel);
      installed.push(to);
      await execute('/bin/cp', ['-cRP', path.join(source, rel), to], { ...opts, timeout: 60_000 });
      // Relative .bin and workspace links must resolve within this checkout.
      const links = (await execute('/usr/bin/find', [to, '-type', 'l', '-print0'], opts)).stdout.split('\0').filter(Boolean);
      for (const link of links) {
        const target = await readlink(link);
        if (path.isAbsolute(target) || !inside(root, path.resolve(path.dirname(link), target)) || !inside(root, await realpath(link)))
          throw new Error('External dependency link');
      }
    }
    const generated = await copyGeneratedInputs(source, root);
    return 'Local npm dependencies were copied for offline checks.' +
      (generated ? ' Imported JSON build outputs were also copied.' : '') + ' No install scripts ran.';
  } catch {
    for (const dir of installed) await rm(dir, { recursive: true, force: true });
    return 'Local npm dependencies could not be reused. Checks that need them may be unavailable offline.';
  }
}

// Only bring over small, directly imported, ignored JSON build outputs. Never copy
// entire ignored directories, local environment files or build scripts.
async function copyGeneratedInputs(source: string, root: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = async (...args: string[]) => (await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: root, env, timeout: 3000, maxBuffer: 256 * 1024 })).stdout;
  const matches = await git('grep', '-I', '-F', '--no-textconv', '-e', '/generated/', '--', '*.ts', '*.tsx', '*.js', '*.jsx').catch(() => '');
  let remaining = cap;
  const inputs = new Set<string>();
  for (const row of matches.split('\n')) {
    const match = /^([\w@./()[\]-]+):\s*import\s+[^;]*?\s+from\s+["'](\.{1,2}\/[\w./-]+\.json)["']/.exec(row);
    if (!match) continue;
    const relative = path.join(path.dirname(match[1]), match[2]);
    if (!/^(?:[\w-]+\/)*generated\/[\w-]+\.json$/.test(relative) || inputs.has(relative) || inputs.size >= 12) continue;
    inputs.add(relative);
    try {
      const [a, b] = await Promise.all([source, root].map(async dir => readFile(await localFile(dir, match[1]))));
      if (!a.equals(b)) continue;
      const original = await localFile(source, relative);
      const to = path.join(root, relative);
      const parent = path.dirname(to);
      if (!inside(root, to) || await realpath(path.dirname(parent)) !== path.dirname(parent)) continue;
      await git('check-ignore', '--', relative);
      const size = (await stat(original)).size;
      if (size > remaining) continue;
      await mkdir(parent, { recursive: true });
      if (await realpath(parent) !== parent) continue;
      await copyFile(original, to, constants.COPYFILE_EXCL);
      remaining -= size;
    } catch { /* Missing or locally redirected build output stays absent. */ }
  }
  return remaining < cap;
}
