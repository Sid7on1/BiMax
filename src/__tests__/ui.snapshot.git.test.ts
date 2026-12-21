import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EngineEvents } from '../engine/events';
import { parseSnapshotStatus, readRepository, startUiSnapshot } from '../protocol/ui.snapshot';

test('porcelain v2 counts a rename once and ignores headers in path names', () => {
  const status = ['# branch.head release/demo', '# branch.ab +15 -3', '2 R. renamed', '# branch.head spoof',
    '1 .M edited', 'u UU conflict', '? line\nbreak', '! ignored', ''].join('\0');
  expect(parseSnapshotStatus(status)).toEqual({ branch: 'release/demo', ahead: 15, behind: 3, dirty: 4 });
  expect(parseSnapshotStatus('# branch.head (detached)\0')?.branch).toBe('HEAD');
  expect(parseSnapshotStatus('# branch.oid (initial)\0# branch.head main\0')).toBeUndefined();
});

test('status is quiet off Git, handles an unborn HEAD, then reads the committed worktree', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'snapshot-')));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root });
  const ac = new AbortController();
  try {
    expect((await readRepository(root, ac.signal)).git).toBeUndefined();
    git('init', '-q', '-b', 'main');
    expect((await readRepository(root, ac.signal)).git).toBeUndefined();
    git('commit', '-qm', 'fixture', '--allow-empty');
    writeFileSync(join(root, 'two\nlines.ts'), 'test');
    expect((await readRepository(root, ac.signal)).git).toEqual({ branch: 'main', ahead: 0, behind: 0, dirty: 1 });
    ac.abort();
    await expect(readRepository(root, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('initial UI state is immediate and shutdown cancels pending Git and debounce work', async () => {
  const events = new EngineEvents();
  const snapshot = jest.fn();
  events.on('ui_snapshot', snapshot);
  const stop = startUiSnapshot(undefined, undefined, events);
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(snapshot.mock.calls[0][0].git).toBeUndefined();
  events.emit('context_changed');
  stop();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(snapshot).toHaveBeenCalledTimes(1);
  events.close();
});
