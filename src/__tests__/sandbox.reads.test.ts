import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildFloorProfile, buildOfflineProfile, buildProfile, commandScratch, offlineCheckArgv,
  sandboxArgv, sandboxBackend, sandboxBin } from '../sandbox/exec.sandbox';

const mac = process.platform === 'darwin' ? test : test.skip;
const original = process.env;
let owner: string, root: string, secret: string;
beforeEach(() => {
  owner = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-read-boundary-')));
  root = path.join(owner, 'project');
  mkdirSync(root);
  mkdirSync(path.join(owner, 'scratch'));
  writeFileSync(path.join(root, 'normal'), 'allowed');
  secret = path.join(owner, 'outside');
  writeFileSync(secret, 'outside-canary', { mode: 0o600 });
  symlinkSync(secret, path.join(root, 'alias'));
  process.env = { ...original, BIMAX_THREAD_ROOT: root };
});
afterEach(() => {
  process.env = original;
  rmSync(owner, { recursive: true, force: true });
});

mac.each(['local', 'offline', 'floor', 'isolated', 'inspection'])('%s enforces project reads at the kernel boundary', mode => {
  const profile = () => {
    if (mode === 'local') return buildProfile(root);
    if (mode === 'offline') return buildOfflineProfile(root);
    if (mode === 'floor') return buildFloorProfile(root);
    if (mode === 'inspection') return offlineCheckArgv('cat normal')[1];
    process.env.BIMAX_ISOLATED_PROJECT = '1';
    return sandboxArgv('cat normal', root)![1];
  };
  const policy = profile();
  const run = (target: string) => spawnSync('/usr/bin/sandbox-exec', ['-p', policy, '/bin/cat', target], { cwd: root, encoding: 'utf8' });
  expect(run('normal').stdout).toBe('allowed');
  mkdirSync(path.join(root, '.ssh'));
  writeFileSync(path.join(root, '.ssh/key'), 'dummy');
  const outside = [secret, '../outside', 'alias', '.ssh/key'];
  const dataAlias = '/System/Volumes/Data' + secret;
  if (existsSync(dataAlias)) outside.push(dataAlias);
  for (const file of outside) {
    const r = run(file);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/not permitted|denied/i);
    expect(r.stdout).toBe('');
  }
  const write = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, '/bin/sh', '-c', 'echo nope > ../outside'], { cwd: root });
  expect(write.status).toBe(1);
  expect(execFileSync('/bin/cat', [secret], { encoding: 'utf8' })).toBe('outside-canary');
});

mac('scratch access ends at the per-command boundary', () => {
  const own = commandScratch()!;
  const other = commandScratch()!;
  try {
    const args = sandboxArgv('echo ok > "$TMPDIR/data" && cat "$TMPDIR/data"', root, undefined, own.dir)!;
    expect(execFileSync('/usr/bin/sandbox-exec', args, { cwd: root, env: own.env, encoding: 'utf8' })).toBe('ok\n');
    const denied = sandboxArgv('cat "$TMPDIR/data"', root, undefined, other.dir)!;
    expect(spawnSync('/usr/bin/sandbox-exec', denied, { cwd: root, env: own.env }).status).toBe(1);
  } finally { own.dispose(); other.dispose(); }
  expect(existsSync(own.dir)).toBe(false);
});

(process.platform === 'linux' && (process.env.GITHUB_ACTIONS === 'true' || sandboxBackend() === 'bwrap') ? test : test.skip)('Linux shell can read its workspace but cannot see neighboring files', () => {
  expect(sandboxBackend()).toBe('bwrap');
  const launch = (command: string) => spawnSync(sandboxBin()!, sandboxArgv(command, root)!, { cwd: root, encoding: 'utf8' });
  expect(launch('cat normal').stdout).toBe('allowed');
  expect(launch('cat ../outside').status).toBe(1);
  expect(launch('cat alias').status).toBe(1);
});
