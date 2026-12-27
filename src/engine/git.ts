import { execSync, execFileSync } from 'child_process';

/**
 * True if `cwd` is inside a git work tree. Unlike getGitStatus, this works on a freshly
 * `git init`-ed repo with no commits yet (unborn HEAD), so it's the right repo-existence
 * check for the GitTool / auto-commit.
 */
export function isGitRepo(cwd: string): boolean {
  try {
    return execSync('git rev-parse --is-inside-work-tree', { cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }).trim() === 'true';
  } catch {
    return false;
  }
}

export interface GitStatus {
  branch: string;
  modified: string[];
  added: string[];
  deleted: string[];
  untracked: string[];
  ahead: number;
  behind: number;
}

export function getGitStatus(cwd: string, includeFiles = false): GitStatus | null {
  // Repo detection first: a non-repo directory is a supported, QUIET state. Without this guard the
  // status calls below spill `fatal: not a git repository` to the engine's stderr on every snapshot
  // build (the non-repo launch noise). isGitRepo already silences its own stderr.
  if (!isGitRepo(cwd)) return null;
  try {
    // stderr is silenced ('ignore') so a transient git error (detached HEAD mid-rebase, unborn HEAD)
    // never leaks a `fatal:` line to the terminal — we handle failure via the null return instead.
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    // A status refresh in the background must not contend with a foreground commit.
    const statusOut = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', ...(includeFiles ? ['--untracked-files=all'] : [])], {
      cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'],
    });
    const modified: string[] = [];
    const added: string[] = [];
    const deleted: string[] = [];
    const untracked: string[] = [];
    const entries = statusOut.split('\0');
    for (let index = 0; index < entries.length - 1; index++) {
      const entry = entries[index];
      const status = entry.slice(0, 2);
      const file = entry.slice(3);
      // The two columns describe the index and working tree. A rename or copy has a second path.
      if (/[RC]/.test(status)) index++;
      if (status === '??') untracked.push(file);
      else if (status.includes('D')) deleted.push(file);
      else if (status.includes('A')) added.push(file);
      else modified.push(file);
    }
    // Ahead/behind only exist when the branch has an upstream; a local-only repo has none,
    // so isolate this lookup — its failure must not void the whole status.
    let ahead = 0, behind = 0;
    try {
      const branchOut = execSync('git rev-list --left-right --count HEAD...@{upstream}', { cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
      if (branchOut.includes('\t')) [ahead, behind] = branchOut.split('\t').map(Number);
    } catch { /* no upstream — leave ahead/behind at 0 */ }
    return { branch, modified, added, deleted, untracked, ahead, behind };
  } catch { return null; }
}

export function gitLog(cwd: string, count = 10): string {
  try {
    // execFile (argv array, no shell): a non-integer `count` can't inject shell metacharacters.
    const n = Math.max(1, Math.floor(Number(count) || 10));
    return execFileSync('git', ['log', '--oneline', `-${n}`], { cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] });
  } catch { return '(not a git repo)'; }
}

export function gitDiff(cwd: string, file?: string): string {
  try {
    // execFile with an argv array — NOT a shell string — so a model-supplied `file` (GitTool's
    // `paths` arg) can't break out of the quoting and inject a command (`x"; rm -rf ~ #`). The
    // pathspec is passed as a discrete argv element, shell-metacharacter-safe by construction.
    const args = file ? ['diff', '--', file] : ['diff'];
    return execFileSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] });
  } catch { return '(diff failed)'; }
}
