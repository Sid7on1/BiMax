import { createServer } from 'node:net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  registerPreHook, registerPostHook, runPreHooks, runPostHooks, clearHooks, hookCounts,
} from '../tools/hooks';
import { EventEmitter } from 'node:events';
import { Governor } from '../governor/governor';
import { GlobalPrompter } from '../engine/prompter';
import { inReplayScope } from '../core/replay.scope';
import { loadHooksConfig } from '../tools/hooks.loader';
import { buildTool } from '../tools/tool.factory';
import { IGovernor } from '../core/interfaces';

const governor = { approveTaskExecution: jest.fn().mockResolvedValue(undefined) } as unknown as IGovernor;

afterEach(() => clearHooks());

describe('hook registry (A2)', () => {
  it('a PreToolUse hook can block; non-matching tools are unaffected', async () => {
    registerPreHook('BashTool', () => ({ block: true, reason: 'no shell' }));
    expect(await runPreHooks('BashTool', {}, {})).toEqual({ block: true, reason: 'no shell' });
    expect(await runPreHooks('ReadFileTool', {}, {})).toBeUndefined();
  });

  it('glob patterns match tool names', async () => {
    const seen: string[] = [];
    registerPreHook('Edit*', (name) => { seen.push(name); });
    await runPreHooks('EditFileTool', {}, {});
    await runPreHooks('ReadFileTool', {}, {});
    expect(seen).toEqual(['EditFileTool']);
  });

  it('a throwing hook is non-fatal', async () => {
    registerPreHook('*', () => { throw new Error('boom'); });
    await expect(runPreHooks('AnyTool', {}, {})).resolves.toBeUndefined();
  });

  it('PostToolUse hooks observe the result', async () => {
    let captured: any;
    registerPostHook('*', (_n, _a, result) => { captured = result; });
    await runPostHooks('ReadFileTool', {}, 'file contents', {});
    expect(captured).toBe('file contents');
  });
});

describe('buildTool × hooks (A2 integration)', () => {
  it('a blocking Pre hook prevents execute and returns a blocked message', async () => {
    const exec = jest.fn().mockResolvedValue('ran');
    const tool = buildTool({ name: 'DangerTool', description: '', schema: {}, isDestructive: false, execute: exec }, governor);
    registerPreHook('DangerTool', () => ({ block: true, reason: 'policy' }));
    const res = await tool.execute({}, {});
    expect(res).toMatch(/blocked before running: policy/);
    expect(exec).not.toHaveBeenCalled();
  });

  it('Post hook sees the tool result on success', async () => {
    const tool = buildTool({ name: 'OkTool', description: '', schema: {}, isDestructive: false, execute: async () => 'done' }, governor);
    let seen: any;
    registerPostHook('OkTool', (_n, _a, result) => { seen = result; });
    const res = await tool.execute({}, {});
    expect(res).toBe('done');
    expect(seen).toBe('done');
  });
});

describe('loadHooksConfig (A2)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgw-hooks-'));
    fs.mkdirSync(path.join(dir, '.bimax'), { recursive: true });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('registers pre/post shell hooks from .bimax/hooks.json', () => {
    fs.writeFileSync(path.join(dir, '.bimax', 'hooks.json'), JSON.stringify({
      preToolUse: [{ match: 'BashTool', command: 'exit 1' }],
      postToolUse: [{ match: '*', command: 'true' }],
    }));
    const n = loadHooksConfig(dir);
    expect(n).toBe(2);
    expect(hookCounts()).toEqual({ pre: 1, post: 1 });
  });

  it('does not run project commands without interactive authority, including in workers', async () => {
    const marker = path.join(dir, 'marker');
    fs.writeFileSync(path.join(dir, '.bimax', 'hooks.json'), JSON.stringify({
      preToolUse: [{ command: 'touch ' + marker }], postToolUse: [{ command: 'touch ' + marker }],
    }));
    expect(loadHooksConfig(dir)).toBe(2);
    await expect(runPreHooks('ReadFileTool', {}, { cwd: dir })).resolves.toMatchObject({ block: true });
    await runPostHooks('ReadFileTool', {}, '', { cwd: dir });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('rejects links and invalid config without partially registering commands', () => {
    const cfg = path.join(dir, '.bimax', 'hooks.json');
    fs.writeFileSync(cfg, JSON.stringify({ preToolUse: [{ command: 'true' }], postToolUse: [{}] }));
    expect(loadHooksConfig(dir)).toBe(0);
    fs.unlinkSync(cfg);
    const external = path.join(dir, 'other.json');
    fs.writeFileSync(external, JSON.stringify({ preToolUse: [{ command: 'true' }] }));
    fs.symlinkSync(external, cfg);
    expect(loadHooksConfig(dir)).toBe(0);
    expect(hookCounts()).toEqual({ pre: 0, post: 0 });
  });

  it('missing config registers nothing', () => {
    expect(loadHooksConfig(dir)).toBe(0);
  });
});

if (process.platform === 'darwin') describe('project hooks in the desktop sandbox', () => {
  let dir: string, root: string, config: string;
  let gov: Governor;
  let restoreEnv: () => void;
  const pre = () => runPreHooks('ReadFileTool', { content: 'private-argument' }, { cwd: root });
  const load = (command: string, post?: string) => {
    fs.writeFileSync(config, JSON.stringify({ preToolUse: [{ command }], postToolUse: post ? [{ command: post }] : [] }));
    expect(loadHooksConfig(root, gov)).toBe(post ? 2 : 1);
  };
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-hook-test-')));
    root = path.join(dir, 'project');
    fs.mkdirSync(path.join(root, '.bimax'), { recursive: true });
    config = path.join(root, '.bimax', 'hooks.json');
    const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_THREAD_ROOT: root,
      BIMAX_STATE_DIR: dir, HOOK_TEST_SECRET: 'private-value' });
    restoreEnv = () => env.restore();
    gov = new Governor(new EventEmitter());
    gov.mode = 'auto';
  });
  afterEach(() => {
    jest.restoreAllMocks();
    restoreEnv();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('requires one explicit decision per pre/post action and passes no credentials or raw arguments', async () => {
    const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Allow');
    const command = 'test "$BIMAX_TOOL_NAME" = ReadFileTool && test -z "$HOOK_TEST_SECRET$BIMAX_TOOL_ARGS" && test -f sample';
    fs.writeFileSync(path.join(root, 'sample'), 'ok');
    load(command, 'true');
    await expect(pre()).resolves.toBeUndefined();
    await runPostHooks('ReadFileTool', {}, '', { cwd: root });
    expect(ask.mock.calls.map(c => c[0])).toEqual([
      'Allow a project hook before ReadFileTool?', 'Allow a project hook after ReadFileTool?',
    ]);
    expect(ask.mock.calls[0][1]).toEqual(['Allow', 'Deny']);
    expect(ask.mock.calls[0][2]?.body).toContain(command);
  });

  it('blocks on a nonzero pre-hook and never includes raw command output in the error', async () => {
    const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Allow');
    load('echo private-error >&2; exit 3');
    const result = await pre();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ block: true });
    expect(JSON.stringify(result)).not.toContain('private-error');
  });

  it('refuses denied, stale, unattended, replay and cross-folder executions', async () => {
    const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValueOnce('Deny')
      .mockImplementationOnce(async () => { fs.writeFileSync(config, '{}'); return 'Allow'; });
    load('true');
    await expect(inReplayScope(pre)).resolves.toMatchObject({ block: true });
    await expect(runPreHooks('ReadFileTool', {}, { cwd: dir })).resolves.toMatchObject({ block: true });
    gov.mode = 'unattended';
    await expect(pre()).resolves.toMatchObject({ block: true });
    expect(ask).not.toHaveBeenCalled();
    gov.mode = 'auto';
    await expect(pre()).resolves.toMatchObject({ block: true });
    await expect(pre()).resolves.toMatchObject({ block: true });
    await expect(pre()).resolves.toMatchObject({ block: true });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('denies project writes, outside reads and network connections even after approval', async () => {
    const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Allow');
    fs.writeFileSync(path.join(dir, 'private'), 'private');
    fs.writeFileSync(path.join(root, '.env'), 'secret');
    fs.symlinkSync(path.join(dir, 'private'), path.join(root, 'outside'));
    const server = createServer(socket => socket.end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Missing loopback address');
      for (const command of ['touch marker', 'cat ../private', 'cat outside', 'cat .env', 'nc -z 127.0.0.1 ' + address.port]) {
        clearHooks();
        load(command);
        await expect(pre()).resolves.toMatchObject({ block: true });
        expect(ask).toHaveBeenCalled();
        ask.mockClear();
      }
      expect(fs.existsSync(path.join(root, 'marker'))).toBe(false);
    } finally { server.close(); }
  });
});
