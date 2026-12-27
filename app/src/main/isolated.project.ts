import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { prepareIsolatedDependencies } from './isolated.dependencies';

const execute = promisify(execFile);

/** Give isolated edits their own working directory at the source commit.
 * Keep scratch files beside the detached worktree so they stay out of its diff. */
export async function createIsolatedProject(folder: string, profile: string) {
  const source = await realpath(folder);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = async (...args: string[]) => (await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: source, env, timeout: 15_000, maxBuffer: 256 * 1024,
  })).stdout.trimEnd();
  const repo = await git('rev-parse', '--show-toplevel').catch(() => '');
  if (!repo || await realpath(repo) !== source) throw new Error('Choose the root of a Git project to open an isolated copy.');
  const base = await git('rev-parse', '--verify', 'HEAD^{commit}').catch(() => '');
  if (!/^[a-f0-9]{40,64}$/.test(base)) throw new Error('Make an initial Git commit before opening an isolated copy.');
  const copies = path.join(profile, 'isolated-projects');
  await mkdir(copies, { recursive: true, mode: 0o700 });
  const owner = await mkdtemp(path.join(await realpath(copies), 'checkout-'));
  const root = path.join(owner, 'worktree');
  try {
    await mkdir(path.join(owner, 'scratch'), { mode: 0o700 });
    await git('worktree', 'add', '--detach', root, base);
  } catch {
    await git('worktree', 'remove', '--force', root).catch(() => undefined);
    await rm(owner, { recursive: true, force: true }).catch(() => undefined);
    throw new Error('Could not create a Git worktree for this project.');
  }
  const dependencyNote = await prepareIsolatedDependencies(source, root);
  return { root, source, base, dependencyNote };
}
