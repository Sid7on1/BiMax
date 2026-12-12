import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitBrowse, gitStatus } from '../main/git';

test('Git previews stay in the selected repository and leave both checkouts and indexes intact', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bimax-browse-')));
  const project = join(root, 'source');
  const worktree = join(root, 'sibling');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
  const snapshot = (cwd: string) => {
    const index = git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'index');
    return { index: readFileSync(index), mtime: statSync(index).mtimeMs, file: readFileSync(join(cwd, 'note.txt')),
      head: git(cwd, 'rev-parse', 'HEAD'), branch: git(cwd, 'branch', '--show-current') };
  };
  const start = process.cwd();
  try {
    expect(await gitStatus(root)).toBeNull();
    expect(await gitBrowse(root, { project: root })).toBeNull();
    git(root, 'init', '-qb', 'main', project);
    expect(await gitBrowse(project, { project })).toMatchObject({ log: [], status: { files: [] } });
    git(project, 'config', 'user.name', 'Fixture');
    git(project, 'config', 'user.email', 'test@example.invalid');
    writeFileSync(join(project, 'note.txt'), 'base\n');
    git(project, 'add', '.');
    git(project, 'commit', '-qm', 'base');
    git(project, 'worktree', 'add', '-qb', 'topic', worktree);
    writeFileSync(join(worktree, 'note.txt'), 'topic\n');
    git(worktree, 'commit', '-qam', 'topic change');
    writeFileSync(join(worktree, 'note.txt'), 'pending\n');
    writeFileSync(join(worktree, 'new file.txt'), 'extra\n');
    const before = [snapshot(project), snapshot(worktree)];
    const active = await gitBrowse(project, { project });
    expect(active).toMatchObject({ status: { branch: 'main', files: [] }, worktrees: [{ path: worktree, branch: 'topic' }] });
    const linked = await gitBrowse(project, { project, worktree });
    expect(linked?.status.files.map(f => f.path)).toEqual(['new file.txt', 'note.txt']);
    expect(linked?.log[0].subject).toBe('topic change');
    expect((await gitBrowse(project, { project, worktree, file: 'note.txt' }))?.patch).toContain('+pending');
    expect((await gitBrowse(project, { project, worktree, file: 'new file.txt' }))?.patch).toContain('+extra');
    const commit = linked!.log[0].hash;
    const preview = await gitBrowse(project, { project, branch: 'topic', commit });
    expect(preview?.patch).toContain('+topic');
    expect(preview?.patch).not.toContain('pending');
    expect((await gitBrowse(project, { project, commit: active!.log[0].hash }))?.patch).toContain('+base');
    for (const invalid of [{ worktree: root }, { branch: '--all' }, { commit }, { file: '../note.txt' }, { project: root }]) {
      expect(await gitBrowse(project, { project, ...invalid })).toBeNull();
    }
    expect([snapshot(project), snapshot(worktree)]).toEqual(before);
    expect(process.cwd()).toBe(start);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
