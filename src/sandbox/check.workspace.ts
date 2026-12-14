import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { preparePrivateLoopback } from './test.loopback';
import { captureWorkspaceRevisions, hashWorkspaceInput } from '../review/workspace.revision';

const clone = promisify(execFile);

// Copy disjoint package trees concurrently. Preserve symlinks (including
// relative workspace links), never hard-link dependencies back to the project.
async function cloneDependencies(source: string, dest: string, signal?: AbortSignal) {
  const names = await fs.readdir(source);
  if (names.length < 32) {
    await clone('/bin/cp', ['-cRP', source, dest], { signal, timeout: 60_000 });
    return;
  }
  await fs.mkdir(dest);
  const workers = Math.min(4, os.availableParallelism());
  const batch = Math.min(48, Math.ceil(names.length / workers));
  let next = 0;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const copy = async () => {
      while (next < names.length) {
        controller.signal.throwIfAborted();
        const paths = names.slice(next, next + batch).map(name => path.join(source, name));
        next += batch;
        await clone('/bin/cp', ['-cRP', ...paths, dest], { signal: controller.signal, timeout: 60_000 });
      }
    };
    // Wait for every writer to stop before the caller removes scratch space.
    const jobs = Array.from({ length: workers }, copy);
    try { await Promise.all(jobs); }
    catch (error) {
      stop();
      await Promise.allSettled(jobs);
      throw error;
    }
  } finally { signal?.removeEventListener('abort', stop); }
}

/** Build in a disposable snapshot of the same inputs used by Review. Never
 * run project code during preparation, or fall back to writing in the source. */
export async function prepareCheckWorkspace(cwd: string, signal?: AbortSignal) {
  const root = await fs.realpath(cwd);
  const files = new Map<string, { hash: string; mode: number }>();
  const snapshot = await captureWorkspaceRevisions(root, signal, [], files, true);
  signal?.throwIfAborted();
  if (!snapshot) throw new Error('Cannot capture a stable project snapshot. No check ran.');
  const revision = snapshot.review;
  const tmp = await fs.realpath(os.tmpdir());
  if (tmp === root || tmp.startsWith(root + path.sep)) throw new Error('Check scratch space must be outside the project.');
  const dir = await fs.mkdtemp(path.join(tmp, 'bimax-check-'));
  const work = path.join(dir, 'project');
  const home = path.join(dir, 'scratch');
  let loopback: ReturnType<typeof preparePrivateLoopback>;
  const dispose = async () => {
    loopback?.dispose();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
  };
  try {
    await fs.mkdir(work);
    await fs.mkdir(home);
    const packages = new Set([root]);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (const [file, input] of files) {
      signal?.throwIfAborted();
      if (file === root || input.hash === 'missing') continue;
      if (path.basename(file) === 'package.json') packages.add(path.dirname(file));
      const dest = path.join(work, path.relative(root, file));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(file, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      const copy = await fs.open(dest, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await copy.stat();
        if (!stat.isFile() || stat.mode !== input.mode || await hashWorkspaceInput(copy, stat.size, buffer, signal) !== input.hash)
          throw new Error('Project inputs changed while preparing the check. No check ran.');
      } finally { await copy.close(); }
    }
    // APFS clones preserve relative workspace links without sharing writable
    // files with the checkout. Never run an installer or follow external links.
    for (const folder of packages) {
      signal?.throwIfAborted();
      const modules = path.join(folder, 'node_modules');
      const stat = await fs.lstat(modules).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (!stat) continue;
      if (!stat.isDirectory() || await fs.realpath(modules) !== modules) throw new Error('Unresolved dependency directory.');
      await cloneDependencies(modules, path.join(work, path.relative(root, modules)), signal);
    }
    loopback = preparePrivateLoopback(home, true);
    const env = { HOME: home, TMPDIR: home, PWD: work, npm_config_cache: path.join(home, 'npm-cache'),
      ...(loopback && { NODE_OPTIONS: '--require=' + loopback.preload }) };
    const unchanged = async (signal?: AbortSignal) => {
      const after = await captureWorkspaceRevisions(root, signal, [], undefined, true);
      return after?.current === snapshot.current && after.review === revision;
    };
    if (!await unchanged(signal)) throw new Error('Check inputs changed before launch. No check ran.');
    return { dir, work, revision, snapshot: snapshot.current, unchanged, env, ipc: loopback?.dir, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export type CheckWorkspace = Awaited<ReturnType<typeof prepareCheckWorkspace>>;
