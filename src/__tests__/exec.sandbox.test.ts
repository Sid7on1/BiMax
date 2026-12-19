import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { checkCache, buildProfile, buildBwrapArgv, sandboxArgv, sandboxBin, setSandboxEnabled, sandboxAvailable, sandboxBackend } from '../sandbox/exec.sandbox';
import { createBashTool } from '../tools/implementations/bash.tool';
import { IGovernor } from '../core/interfaces';

const governor = { approveTaskExecution: jest.fn().mockResolvedValue(undefined) } as unknown as IGovernor;

afterEach(() => setSandboxEnabled(false));

describe('exec.sandbox (B3, pure)', () => {
  it('builds a seatbelt profile allowing writes to cwd', () => {
    const p = buildProfile('/work/dir');
    expect(p).toContain('(deny file-write*)');
    expect(p).toContain('(subpath "/work/dir")');
  });

  it('buildBwrapArgv gives the shell only its workspace, system tools and private temp', () => {
    const argv = buildBwrapArgv('/work/dir', false);
    expect(argv?.join(' ')).not.toMatch(/--(?:ro-)?bind(?:-try)? \/ \/ /);
    expect(argv).toContain('--tmpfs');
    expect(argv).toContain('--unshare-pid');
    expect(argv).toContain('--die-with-parent');
    const i = argv.indexOf('/work/dir');
    expect(argv[i - 1]).toBe('--bind');
    expect(argv[i + 1]).toBe('/work/dir');
    expect(argv).not.toContain('--unshare-net'); // network allowed in the regular profile
    expect(argv.slice(-2)).toEqual(['/bin/sh', '-c']);
  });

  it('buildBwrapArgv adds --unshare-net for the network-denying floor', () => {
    expect(buildBwrapArgv('/ep/root', true)).toContain('--unshare-net');
  });

  if (process.platform !== 'darwin') {
    it('refuses Isolated execution without Seatbelt, even with a Local sandbox', () => {
      const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_ISOLATED_PROJECT: '1' });
      try {
        expect(() => sandboxArgv('true', process.cwd())).toThrow(/macOS shell sandbox/);
      } finally {
        env.restore();
      }
    });
  }

  it('sandboxArgv is null when disabled', () => {
    setSandboxEnabled(false);
    expect(sandboxArgv('ls', '/tmp')).toBeNull();
  });

  it('sandboxArgv matches the platform backend when enabled', () => {
    setSandboxEnabled(true);
    const argv = sandboxArgv('ls', '/tmp');
    switch (sandboxBackend()) {
      case 'seatbelt':
        expect(argv).toEqual(['-p', expect.any(String), '/bin/sh', '-c', 'ls']);
        expect(sandboxBin()).toBe('sandbox-exec');
        break;
      case 'bwrap':
        expect(argv).toContain('--bind');
        expect(argv?.join(' ')).not.toMatch(/--(?:ro-)?bind(?:-try)? \/ \/ /);
        expect(argv?.[argv.length - 1]).toBe('ls');
        expect(sandboxBin()).toBe('bwrap');
        break;
      default: // no backend installed on this platform
        expect(argv).toBeNull();
    }
  });
});

// The end-to-end isolation behaviour runs on any platform with an OS sandbox backend: macOS
// seatbelt, or Linux bwrap (installed in CI). Skips where no backend is present.
const sandboxedIt = sandboxAvailable() ? it : it.skip;

describe(`BashTool × sandbox (B3, ${sandboxBackend() ?? 'no'} backend)`, () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgw-sbx-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  sandboxedIt('allows writes inside the workspace', async () => {
    setSandboxEnabled(true);
    const tool = createBashTool(governor);
    await tool.execute({ command: 'echo hi > inside.txt' }, { cwd: dir });
    expect(fs.existsSync(path.join(dir, 'inside.txt'))).toBe(true);
  });

  sandboxedIt('denies writes outside the workspace (home dir)', async () => {
    setSandboxEnabled(true);
    const target = path.join(os.homedir(), `.bgw_sbtest_${Date.now()}`);
    const tool = createBashTool(governor);
    await tool.execute({ command: `echo hi > "${target}"` }, { cwd: dir }).catch(() => { /* expected to fail */ });
    const leaked = fs.existsSync(target);
    if (leaked) fs.rmSync(target, { force: true });
    expect(leaked).toBe(false);
  });
});

if (process.platform === 'darwin') {
  test('Expo homes are private per command, scoped to offline scratch and removed on close', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-cache-test-'));
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-check-test-'));
    const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_THREAD_ROOT: root });
    try {
      const first = checkCache('npm run check 2>&1 | tail -60', true, scratch)!;
      const second = checkCache('npm test', true, scratch)!;
      const dir = first.env.__UNSAFE_EXPO_HOME_DIRECTORY;
      expect(path.dirname(dir)).toEqual(scratch);
      expect(first.env.XDG_CONFIG_HOME).toBe(path.join(dir, 'config'));
      expect(first.env.WRANGLER_LOG_PATH).toBe(path.join(dir, 'logs'));
      expect(first.env.EXPO_OFFLINE).toEqual('1');
      expect(fs.statSync(dir).mode & 0o077).toBe(0);
      expect(dir).not.toEqual(second.env.__UNSAFE_EXPO_HOME_DIRECTORY);
      expect(checkCache('npm test', true)).toBeUndefined();
      expect(checkCache('git status')).toBeUndefined();
      first.dispose();
      expect(fs.existsSync(dir)).toBe(false);
      expect(fs.existsSync(second.env.__UNSAFE_EXPO_HOME_DIRECTORY)).toBe(true);
      second.dispose();
    } finally {
      env.restore();
      for (const dir of [root, scratch]) fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
