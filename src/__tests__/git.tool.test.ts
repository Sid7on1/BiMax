import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, execSync } from 'child_process';
import { createGitTool } from '../tools/implementations/git.tool';
import { engineEvents } from '../engine/events';
import { setGitAutoCommitEnabled, gitAutoCommitHook } from '../tools/git.autocommit';
import { IGovernor } from '../core/interfaces';

const governor = { approveTaskExecution: jest.fn().mockResolvedValue(undefined) } as unknown as IGovernor;

function initRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgw-git-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 't@t.dev'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['commit', '--allow-empty', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}
function lastLog(dir: string): string {
  try { return execFileSync('git', ['log', '--oneline', '-1'], { cwd: dir, encoding: 'utf-8' }).trim(); }
  catch { return ''; }
}

describe('GitTool (B1)', () => {
  let dir: string;
  beforeEach(() => { dir = initRepo(); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('commits with a message and reports status', async () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
    const tool = createGitTool(governor);

    const status = await tool.execute({ action: 'status' }, { cwd: dir });
    expect(status).toMatch(/untracked \?1|modified|On /);

    const res = await tool.execute({ action: 'commit', message: 'feat: add a.txt' }, { cwd: dir });
    expect(res).not.toMatch(/failed|Error/i);
    expect(lastLog(dir)).toContain('feat: add a.txt');
  });

  it('scoped commits leave the previous index entry staged and unchanged', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(dir, 'mine'), 'staged bytes');
    git('add', 'mine');
    fs.writeFileSync(path.join(dir, 'mine'), 'unstaged bytes');
    fs.writeFileSync(path.join(dir, 'wanted'), 'only me');
    await createGitTool(governor).execute({ action: 'commit', paths: 'wanted', message: 'one' }, { cwd: dir });
    expect(git('ls-tree', '--name-only', 'HEAD')).toBe('wanted');
    expect(git('show', ':mine')).toBe('staged bytes');
    expect(fs.readFileSync(path.join(dir, 'mine'), 'utf8')).toBe('unstaged bytes');
  });

  it('rejects commit without a message', async () => {
    const tool = createGitTool(governor);
    const res = await tool.execute({ action: 'commit', message: '  ' }, { cwd: dir });
    expect(res).toMatch(/requires a non-empty/);
  });

  it('reports tracked working-tree changes separately from untracked files', async () => {
    for (const file of ['draft notes.txt', 'to-delete.txt', 'old-name.txt']) {
      fs.writeFileSync(path.join(dir, file), 'original\n');
    }
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'tracked files'], { cwd: dir });
    fs.appendFileSync(path.join(dir, 'draft notes.txt'), 'work in progress\n');
    fs.unlinkSync(path.join(dir, 'to-delete.txt'));
    execFileSync('git', ['mv', 'old-name.txt', 'new name.txt'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'staged.txt'), 'ready\n');
    execFileSync('git', ['add', 'staged.txt'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'untracked notes.txt'), 'local only\n');

    const tool = createGitTool(governor);
    const status = await tool.execute({ action: 'status' }, { cwd: dir });
    expect(status).toMatch(/added \+1 modified ~2 deleted -1 untracked \?1$/);
  });

  it('errors politely outside a git repo', async () => {
    const nonRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'bgw-norepo-'));
    const tool = createGitTool(governor);
    const res = await tool.execute({ action: 'status' }, { cwd: nonRepo });
    expect(res).toMatch(/not a git repository/);
    fs.rmSync(nonRepo, { recursive: true, force: true });
  });
});

describe('gitAutoCommitHook (B1)', () => {
  let dir: string;
  beforeEach(() => { dir = initRepo(); });
  it('uses the typed outcome even when a diff contains misleading status words', async () => {
    setGitAutoCommitEnabled(true);
    fs.writeFileSync(path.join(dir, 'f.txt'), 'Error handling');
    const original = lastLog(dir);
    await gitAutoCommitHook('EditFileTool', { path: 'f.txt' }, 'No match', { cwd: dir }, 'error');
    expect(lastLog(dir)).toBe(original);
    await gitAutoCommitHook('EditFileTool', { path: 'f.txt' }, 'Added Error handling', { cwd: dir }, 'ok');
    expect(lastLog(dir)).not.toBe(original);
  });

  afterEach(() => { setGitAutoCommitEnabled(false); fs.rmSync(dir, { recursive: true, force: true }); });

  it('commits after an edit when enabled', async () => {
    fs.writeFileSync(path.join(dir, 'f.txt'), 'x\n');
    setGitAutoCommitEnabled(true);
    await gitAutoCommitHook('EditFileTool', { path: 'f.txt' }, 'Edited f.txt (1 replacement)', { cwd: dir }, 'ok');
    expect(lastLog(dir)).toContain('bimax auto: EditFileTool');
  });

  it('does nothing when disabled', async () => {
    fs.writeFileSync(path.join(dir, 'f.txt'), 'x\n');
    setGitAutoCommitEnabled(false);
    await gitAutoCommitHook('EditFileTool', { path: 'f.txt' }, 'Edited f.txt', { cwd: dir }, 'ok');
    expect(lastLog(dir)).not.toContain('bimax auto');
  });

  it('commits only the file the edit wrote, never the user\'s other uncommitted work', async () => {
    // It was `git add -A`: whatever the user was halfway through went into a "bimax auto" commit.
    fs.writeFileSync(path.join(dir, 'f.txt'), 'x\n');
    fs.writeFileSync(path.join(dir, 'mine.txt'), 'my own work in progress\n');
    setGitAutoCommitEnabled(true);
    await gitAutoCommitHook('EditFileTool', { path: 'f.txt' }, 'Edited f.txt (1 replacement)', { cwd: dir }, 'ok');
    expect(lastLog(dir)).toContain('bimax auto: EditFileTool f.txt');
    const committed = execSync('git show --name-only --format= HEAD', { cwd: dir }).toString().split('\n').filter(Boolean);
    expect(committed).toEqual(['f.txt']);
    // Untouched: not committed, and not even staged — the user's index is theirs.
    expect(execSync('git status --porcelain', { cwd: dir }).toString()).toContain('?? mine.txt');
  });

  it('leaves what the user had already staged staged, not committed', async () => {
    fs.writeFileSync(path.join(dir, 'staged.txt'), 'ready for my own commit\n');
    execSync('git add staged.txt', { cwd: dir });
    fs.writeFileSync(path.join(dir, 'f.txt'), 'x\n');
    setGitAutoCommitEnabled(true);
    await gitAutoCommitHook('EditFileTool', { path: 'f.txt' }, 'Edited f.txt', { cwd: dir }, 'ok');
    const committed = execSync('git show --name-only --format= HEAD', { cwd: dir }).toString().split('\n').filter(Boolean);
    expect(committed).toEqual(['f.txt']);
    expect(execSync('git status --porcelain', { cwd: dir }).toString()).toContain('A  staged.txt');
  });

  it('commits every file a multi-file edit wrote', async () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
    setGitAutoCommitEnabled(true);
    await gitAutoCommitHook('MultiEditTool', { edits: [{ path: 'a.txt' }, { path: 'b.txt' }, { path: 'a.txt' }] }, 'Applied 3 edits', { cwd: dir }, 'ok');
    const committed = execSync('git show --name-only --format= HEAD', { cwd: dir }).toString().split('\n').filter(Boolean).sort();
    expect(committed).toEqual(['a.txt', 'b.txt']);
  });

  it('skips when the edit result indicates failure', async () => {
    fs.writeFileSync(path.join(dir, 'f.txt'), 'x\n');
    setGitAutoCommitEnabled(true);
    await gitAutoCommitHook('EditFileTool', { path: 'f.txt' }, 'Edit to f.txt rejected by user. No changes were made.', { cwd: dir }, 'rejected');
    expect(lastLog(dir)).not.toContain('bimax auto');
  });
});

test('long runs reject unscoped commits, wrong branches and links, and cannot sweep unrelated staged work into a milestone', async () => {
  const source = initRepo();
  // Keep the checkout within the engine's actual workspace policy.
  const worktree = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), '.shift-git-test-')));
  const branch = 'bimax/night-fixture';
  const git = (...args: string[]) => execFileSync('git', args, { cwd: worktree, encoding: 'utf8' }).trim();
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_UNATTENDED: '1',
    BIMAX_SHIFT_BRANCH: branch, BIMAX_THREAD_ROOT: worktree });
  try {
    execFileSync('git', ['worktree', 'add', '-q', '-b', branch, worktree, 'HEAD'], { cwd: source });
    fs.writeFileSync(path.join(worktree, 'change.ts'), 'export const answer = 42;');
    fs.writeFileSync(path.join(worktree, 'other'), 'untouched');
    fs.symlinkSync('other', path.join(worktree, 'link'));
    git('add', 'other');
    const tool = createGitTool(governor);
    const commit = (paths?: string, message = 'milestone: update') => tool.execute({ action: 'commit', paths, message }, { cwd: worktree });
    await expect(commit()).rejects.toThrow();
    await expect(commit('change.ts', 'unrelated')).rejects.toThrow();
    await expect(commit('../other')).rejects.toThrow();
    await expect(commit('.git')).rejects.toThrow();
    await expect(commit('link')).rejects.toThrow();
    process.env.BIMAX_SHIFT_BRANCH = 'bimax/night-someone-else';
    await expect(commit('change.ts')).rejects.toThrow(/branch/);
    expect(git('rev-list', '--count', 'HEAD')).toBe('1');
    process.env.BIMAX_SHIFT_BRANCH = branch;
    setGitAutoCommitEnabled(true);
    await gitAutoCommitHook('EditFileTool', { path: 'change.ts' }, '', { cwd: worktree }, 'ok');
    expect(git('rev-list', '--count', 'HEAD')).toBe('1');
    const lock = path.resolve(worktree, git('rev-parse', '--git-path', 'index.lock'));
    fs.writeFileSync(lock, 'another writer', { flag: 'wx' });
    await expect(commit('change.ts')).resolves.toContain('Git index is busy');
    expect(fs.readFileSync(lock, 'utf8')).toBe('another writer');
    expect(git('rev-list', '--count', 'HEAD')).toBe('1');
    expect(git('diff', '--cached', '--name-only')).toBe('other');
    const release = setTimeout(() => fs.unlinkSync(lock), 65);
    try { await commit('change.ts', 'milestone: update\n\nA second line.'); }
    finally { clearTimeout(release); }
    expect(git('ls-tree', '--name-only', 'HEAD')).toBe('change.ts');
    expect(git('diff', '--cached', '--name-only')).toBe('other');
    process.env.BIMAX_SHIFT_REVIEW = '1';
    fs.mkdirSync(path.join(worktree, 'src'));
    fs.writeFileSync(path.join(worktree, 'src', 'parse.mjs'), 'export const parse = s => s;');
    fs.writeFileSync(path.join(worktree, 'index.html'), '<script type="module">import {parse} from "./src/parse.mjs";</script>');
    expect(await tool.execute({ action: 'status' }, { cwd: worktree })).toContain('src/parse.mjs');
    const revisionChanged = jest.fn();
    engineEvents.on('night_shift_commit', revisionChanged);
    try {
      await expect(commit('index.html')).resolves.toMatch(/Nothing was staged.*src\/parse.mjs/);
      expect(revisionChanged).not.toHaveBeenCalled();
      expect(git('diff', '--cached', '--name-only')).toBe('other');
      expect(git('rev-list', '--count', 'HEAD')).toBe('2');
      const result = await commit('index.html src/parse.mjs');
      expect(result).toContain('Paths still pending');
      expect(result).toContain('Run the project checks again');
      expect(revisionChanged).toHaveBeenCalledTimes(1);
    } finally { engineEvents.off('night_shift_commit', revisionChanged); }
    expect(git('ls-tree', '-r', '--name-only', 'HEAD')).toContain('src/parse.mjs');
    expect(git('diff', '--cached', '--name-only')).toBe('other');
    const tip = git('rev-parse', 'HEAD');
    const reportToolNotRun = jest.fn();
    const again = (paths: string) => tool.execute({ action: 'commit', paths, message: 'milestone: retry' }, { cwd: worktree, reportToolNotRun });
    await expect(again('index.html src/parse.mjs')).resolves.toContain('No changes in the named paths');
    await expect(again('missing.js')).rejects.toThrow();
    expect(reportToolNotRun).toHaveBeenCalledTimes(1);
    expect(git('rev-parse', 'HEAD')).toBe(tip);
    expect(git('diff', '--cached', '--name-only')).toBe('other');
  } finally {
    setGitAutoCommitEnabled(false);
    env.restore();
    fs.rmSync(worktree, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});
