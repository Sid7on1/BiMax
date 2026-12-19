import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'node:crypto';
import { claimWrite } from './file.claims';
import { Logger } from '../utils/logger';

// Isolation is explicit. Failed creation must never fall back to writing in the parent.
// Only an unchanged checkout can be cleaned up without an integration decision.
export interface WorktreeInfo {
  /** Absolute path of the worktree checkout the agent should use as cwd. */
  path: string;
  /** The branch created for this worktree (bimax/sub-…). */
  branch: string;
  /** Commit the worktree was created from — the baseline for "did anything change?". */
  baseCommit: string;
  /** The main checkout the worktree belongs to (where `git worktree` bookkeeping lives). */
  repoRoot: string;
  identity?: string;
  parentRef?: string;
  settled?: WorktreeSnapshot;
}

export interface WorktreeSettle {
  /** True when the worktree was deleted (agent changed nothing). */
  removed: boolean;
  /** True when edits or commits were found and the worktree/branch were kept. */
  changed: boolean;
  /** Human-readable note for the sub-agent result ('' when removed cleanly). */
  note: string;
}

export interface WorktreeIntegration {
  commit: string;
  paths: string[];
  integratedAt: number;
  cleanedUp: boolean;
}

export interface WorktreeSnapshot {
  head: string;
  index: string;
  files: Array<{ path: string; digest: string }>;
}

// A host launched from a Git hook may inherit another checkout's index,
// object store or repository. Neither the manager nor its child may use it.
export function isolatedGitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|NAMESPACE|SHALLOW_FILE|GRAFT_FILE|CONFIG|CONFIG_COUNT|CONFIG_PARAMETERS|CONFIG_(KEY|VALUE)_\d+)$/.test(
        key,
      )
    )
      delete env[key];
  }
  return env;
}

function gitRaw(cwd: string, ...args: string[]): Buffer {
  return execFileSync(
    'git',
    ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd,
      env: isolatedGitEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
}

function git(cwd: string, ...args: string[]): string {
  return gitRaw(cwd, ...args)
    .toString('utf8')
    .trimEnd();
}

function paths(cwd: string, ...args: string[]): string[] {
  const raw = gitRaw(cwd, ...args);
  const text = raw.toString('utf8');
  if (!Buffer.from(text).equals(raw)) throw new Error('Unrepresentable Git path.');
  return text.split('\0').filter(Boolean);
}

function diff(root: string, base: string, ...rest: string[]) {
  return paths(root, 'diff', '--no-renames', '--name-only', '-z', base, ...rest, '--');
}

// git diff can silently omit files marked assume-unchanged or skip-worktree.
function assertVisibleIndex(root: string) {
  if (paths(root, 'ls-files', '-v', '-z').some((entry) => /^[a-zS] /.test(entry)))
    throw new Error('The index hides tracked paths. Inspect the checkout before continuing.');
}

export function originalParent(info: WorktreeInfo): boolean {
  return (
    git(info.repoRoot, 'rev-parse', 'HEAD') === info.baseCommit &&
    !!info.parentRef &&
    git(info.repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD') === info.parentRef
  );
}

function dirty(root: string) {
  assertVisibleIndex(root);
  return [
    ...diff(root, 'HEAD'),
    ...paths(root, 'ls-files', '--others', '--exclude-standard', '-z'),
    ...paths(root, 'diff', '--cached', '--no-renames', '--name-only', '-z', 'HEAD', '--'),
  ];
}

export function inspectWorktreeChanges(info: WorktreeInfo): string[] {
  return [...new Set([...diff(info.path, info.baseCommit, 'HEAD'), ...dirty(info.path)])].sort();
}

export function worktreeChangedPaths(info: WorktreeInfo): string[] {
  try {
    return inspectWorktreeChanges(info);
  } catch {
    return [];
  }
}

export function validateWorktree(info: WorktreeInfo): boolean {
  try {
    if (!/^[a-f0-9]{40,64}$/.test(info.baseCommit) || !info.branch.startsWith('bimax/sub-')) return false;
    const root = fs.realpathSync(info.repoRoot);
    const actual = fs.realpathSync(info.path);
    if (path.dirname(actual) !== path.join(root, '.bimax', 'worktrees') || fs.lstatSync(info.path).isSymbolicLink())
      return false;
    if (
      fs.realpathSync(git(actual, 'rev-parse', '--show-toplevel')) !== actual ||
      fs.realpathSync(git(root, 'rev-parse', '--show-toplevel')) !== root
    )
      return false;
    const common = (dir: string) =>
      fs.realpathSync(git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
    git(actual, 'merge-base', '--is-ancestor', info.baseCommit, 'HEAD');
    return (
      common(actual) === common(root) &&
      git(actual, 'symbolic-ref', '--short', 'HEAD') === info.branch &&
      (!info.identity || info.identity === identity(actual))
    );
  } catch {
    return false;
  }
}

function identity(dir: string) {
  const metadata = fs.realpathSync(git(dir, 'rev-parse', '--absolute-git-dir'));
  const st = fs.statSync(metadata, { bigint: true });
  return createHash('sha256')
    .update(JSON.stringify([metadata, String(st.dev), String(st.ino), String(st.birthtimeNs)]))
    .digest('hex');
}

function fileDigest(root: string, file: string): string {
  const base = fs.realpathSync(root);
  const target = path.resolve(base, file);
  if (!target.startsWith(base + path.sep) || path.relative(base, target) !== file)
    throw new Error('Invalid worktree path.');
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!st) return 'deleted';
  if (!st.isFile() || fs.realpathSync(target) !== target || st.size > 32 * 1024 * 1024)
    throw new Error('Cannot confirm worktree file: ' + file);
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const hash = createHash('sha256').update(fs.readFileSync(fd)).digest('hex');
    const after = fs.fstatSync(fd);
    if (after.dev !== st.dev || after.ino !== st.ino || st.ctimeMs !== after.ctimeMs)
      throw new Error('Worktree changed during inspection.');
    return hash + ':' + (st.mode & 0o111);
  } finally {
    fs.closeSync(fd);
  }
}

export function snapshotWorktree(info: WorktreeInfo): WorktreeSnapshot {
  if (!validateWorktree(info)) throw new Error('Worktree identity changed or is unavailable.');
  const head = git(info.path, 'rev-parse', 'HEAD');
  const names = inspectWorktreeChanges(info);
  if (names.length > 256 || names.join('').length > 32768)
    throw new Error('Worktree exceeds the review manifest limit.');
  const files = names.map((file) => ({ path: file, digest: fileDigest(info.path, file) }));
  const index = createHash('sha256')
    .update(gitRaw(info.path, 'ls-files', '--stage', '-z'))
    .digest('hex');
  if (head !== git(info.path, 'rev-parse', 'HEAD')) throw new Error('Worktree changed during inspection.');
  return { head, index, files };
}

export function checkSettlement(info: WorktreeInfo, expected: string[]) {
  const snapshot = snapshotWorktree(info);
  if (
    !info.settled ||
    JSON.stringify(info.settled) !== JSON.stringify(snapshot) ||
    JSON.stringify(snapshot.files.map((f) => f.path)) !== JSON.stringify([...expected].sort())
  )
    throw new Error('The worktree changed after settlement or lacks a content receipt. Review it again.');
  return snapshot;
}

export function parentMismatches(info: WorktreeInfo, snapshot: WorktreeSnapshot) {
  return snapshot.files.filter((f) => fileDigest(info.repoRoot, f.path) !== f.digest).map((f) => f.path);
}

function scopeTokens(scope = ''): string[] {
  return scope
    .split(/[\s,;]+/)
    .map((value) => value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter(Boolean);
}

function pathAllowed(relative: string, scope = ''): boolean {
  const tokens = scopeTokens(scope);
  if (tokens.some((token) => token === '*' || token === '.' || token.toLowerCase() === 'repo')) return true;
  return tokens.some((token) => relative === token || relative.startsWith(`${token}/`));
}

export function integrateWorktree(
  info: WorktreeInfo,
  expectedPaths: string[],
  scope: string,
  taskId: string,
): WorktreeIntegration {
  const expected = [...expectedPaths].sort();
  if (!expected.length) throw new Error('No changes to integrate.');
  const release = claimWrite(info.repoRoot, ['**']);
  try {
    const reviewed = checkSettlement(info, expected);
    const outside = expected.filter((file) => !pathAllowed(file, scope));
    if (outside.length) throw new Error('Files outside assignment scope: ' + outside.join(', '));
    const parent = info.repoRoot;
    const parentHead = git(parent, 'rev-parse', 'HEAD');
    const mergePath = git(parent, 'rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD');
    const checkParent = () => {
      if (fs.existsSync(mergePath)) throw new Error('Finish the current parent merge first.');
      if (
        git(parent, 'rev-parse', 'HEAD') !== parentHead ||
        (info.parentRef && git(parent, 'rev-parse', '--abbrev-ref', 'HEAD') !== info.parentRef)
      )
        throw new Error('Parent revision or branch changed.');
      git(parent, 'merge-base', '--is-ancestor', info.baseCommit, 'HEAD');
      const overlaps = (file: string) =>
        expected.some((e) => e === file || e.startsWith(file + '/') || file.startsWith(e + '/'));
      if (dirty(parent).some(overlaps))
        throw new Error('Parent checkout has uncommitted changes overlapping this task.');
      if (diff(parent, info.baseCommit, 'HEAD').some(overlaps))
        throw new Error('Parent branch changed the assigned files.');
      if (git(parent, 'diff', '--cached', '--name-only', 'HEAD'))
        throw new Error('Parent index has staged changes. Review before integration.');
      if (git(parent, 'rev-parse', '--verify', '--quiet', 'HEAD') !== parentHead) throw new Error('Parent changed.');
    };
    checkParent();
    if (dirty(info.path).length) {
      git(info.path, 'add', '--all', '--', ...expected);
      git(
        info.path,
        '-c',
        'user.name=Bimax',
        '-c',
        'user.email=bimax@local',
        'commit',
        '-m',
        'bimax: integrate ' + taskId,
      );
    }
    const final = snapshotWorktree(info);
    if (
      JSON.stringify(final.files) !== JSON.stringify(reviewed.files) ||
      dirty(info.path).length ||
      (final.head !== reviewed.head && git(info.path, 'rev-parse', 'HEAD^') !== reviewed.head)
    )
      throw new Error('Worktree changed after settlement. Parent was left untouched.');
    checkParent();
    // Use the immutable object, never a branch name that could move during admission.
    try {
      git(
        parent,
        '-c',
        'user.name=Bimax',
        '-c',
        'user.email=bimax@local',
        'merge',
        '--no-ff',
        '--no-edit',
        '--no-overwrite-ignore',
        final.head,
      );
    } catch (error) {
      if (
        fs.existsSync(mergePath) &&
        fs.readFileSync(mergePath, 'utf8').trim() === final.head &&
        git(parent, 'rev-parse', 'HEAD') === parentHead
      )
        git(parent, 'merge', '--abort');
      throw error;
    }
    if (parentMismatches(info, reviewed).length)
      throw new Error('Merged files differ from reviewed content. Inspect both checkouts.');
    const cleanedUp = removeClean(info, final.head);
    return { commit: final.head, paths: expected, integratedAt: Date.now(), cleanedUp };
  } finally {
    release();
  }
}

// Never force-remove a checkout. A late edit or branch movement must survive cleanup.
function removeClean(info: WorktreeInfo, head: string): boolean {
  try {
    if (!validateWorktree(info) || git(info.path, 'rev-parse', 'HEAD') !== head || dirty(info.path).length)
      return false;
    if (paths(info.path, 'ls-files', '--others', '--ignored', '--exclude-standard', '-z').length) return false;
    git(info.repoRoot, 'worktree', 'remove', info.path);
    git(info.repoRoot, 'update-ref', '-d', 'refs/heads/' + info.branch, head);
    return true;
  } catch {
    return false;
  }
}

export function createWorktree(cwd: string, taskId: string): WorktreeInfo | null {
  try {
    const repoRoot = git(cwd, 'rev-parse', '--show-toplevel');
    const baseCommit = git(repoRoot, 'rev-parse', 'HEAD');
    // taskId is "subagent-<uuid>" — the uuid tail keeps branch/dir names short but unique.
    const shortId = taskId.replace(/^subagent-/, '').slice(0, 8) || taskId;
    if (!/^[a-zA-Z0-9_-]+$/.test(shortId) || fs.realpathSync(cwd) !== fs.realpathSync(repoRoot)) return null;
    const dir = path.join(repoRoot, '.bimax');
    for (const folder of [dir, path.join(dir, 'worktrees')]) {
      if (!fs.existsSync(folder)) fs.mkdirSync(folder, { mode: 0o700 });
      if (!fs.lstatSync(folder).isDirectory()) return null;
    }
    const parentRef = git(repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD');
    const branch = `bimax/sub-${shortId}`;
    const wtPath = path.join(repoRoot, '.bimax', 'worktrees', shortId);
    git(repoRoot, 'worktree', 'add', '-b', branch, wtPath, baseCommit);
    Logger.info(`[Worktree] Created ${wtPath} (branch ${branch}) for ${taskId}`);
    return { path: wtPath, branch, baseCommit, repoRoot, parentRef, identity: identity(wtPath) };
  } catch (e: any) {
    Logger.warn(`[Worktree] Could not create worktree for ${taskId}: ${e?.message?.split('\n')[0]}`);
    return null;
  }
}

/**
 * Settle a worktree after its agent finished: remove it (and its branch) when nothing changed,
 * keep both and describe them when something did.
 */
export function settleWorktree(info: WorktreeInfo): WorktreeSettle {
  try {
    if (removeClean(info, info.baseCommit)) return { removed: true, changed: false, note: '' };
  } catch {
    /* Preserve uncertain changes. */
  }
  return {
    removed: false,
    changed: true,
    note: 'Worktree retained for review at ' + info.path + ' on ' + info.branch + '.',
  };
}
