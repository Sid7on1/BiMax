import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SubAgentManager } from '../core/subagent.manager';
import { interruptedWorkers, recordWorker, reserveRecovery, workerMarker } from '../core/worker.recovery';
import { type CheckpointedAgent, resumeConfigFor } from '../core/agent.checkpoint';
import { createWorktree, integrateWorktree, snapshotWorktree } from '../core/worktree.manager';
import { peerContext } from '../core/subagent.context';
import { leaseToolWrite } from '../tools/write.lease';
import { openSqlite } from '../core/sqlite';

let root: string;
let state: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
beforeEach(() => {
  state = fs.mkdtempSync(join(tmpdir(), 'bimax-recovery-'));
  root = fs.realpathSync(state);
  jest.replaceProperty(process, 'env', {
    ...process.env,
    BIMAX_THREAD_ROOT: root,
    BIMAX_AGENT_TREE_PATH: join(root, 'tree'),
    BIMAX_AGENT_CAPACITY_PATH: join(root, 'capacity'),
  });
  git(root, 'init', '-qb', 'main');
  fs.writeFileSync(join(root, 'a'), 'before');
  git(root, 'add', 'a');
  git(root, '-c', 'user.name=Trial', '-c', 'user.email=t@local', 'commit', '-qm', 'seed');
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(state, { recursive: true, force: true });
});
function crashed(id: string): CheckpointedAgent {
  const agent: CheckpointedAgent = {
    claim: {
      taskId: id,
      agentType: 'BiMax',
      scope: 'a',
      prompt: 'look',
      status: 'running',
      phase: 'working',
      startedAt: Date.now(),
      toolCalls: 1,
      progress: 'read first section',
    },
    config: { cwd: root, agentType: 'BiMax', scope: 'a', prompt: 'look', parentMode: 'bypass' },
  };
  recordWorker(agent);
  const file = workerMarker(id).slice(0, -7);
  fs.writeFileSync(file, JSON.stringify({ pid: 999999999, agent }));
  return agent;
}
it('reconciles dead owners independently, preserving uncertain effects and reserving a clean replay once', () => {
  crashed('one');
  crashed('two');
  fs.writeFileSync(workerMarker('two'), 'pending');
  const saved = interruptedWorkers();
  expect(saved).toHaveLength(2);
  const clean = saved.find((a) => a.claim.taskId === 'one')!;
  const uncertain = saved.find((a) => a.claim.taskId === 'two')!;
  expect(uncertain.interruption).toMatchObject({ uncertain: true, finding: 'read first section' });
  expect(() => reserveRecovery(uncertain)).toThrow();
  expect(resumeConfigFor(clean).parentMode).toBe('default');
  reserveRecovery(clean);
  expect(() => reserveRecovery(clean)).toThrow();
  expect(interruptedWorkers().every((a) => a.interruption?.reason)).toBe(true);
});
it('refuses a retry if a write marker appears between discovery and launch', () => {
  crashed('late');
  const [pending] = interruptedWorkers();
  fs.writeFileSync(workerMarker('late'), 'pending');
  expect(() => reserveRecovery(pending)).toThrow();
});
it('rejects staged drift and a revision-only change even when current bytes still match', () => {
  const wt = createWorktree(root, 'subagent-drift')!;
  fs.writeFileSync(join(wt.path, 'a'), 'after');
  wt.settled = snapshotWorktree(wt);
  git(wt.path, 'add', 'a');
  const integrate = () => integrateWorktree(wt, ['a'], 'a', 'drift');
  expect(integrate).toThrow(/settlement/);
  git(wt.path, 'reset', '-q', 'HEAD', '--', 'a');
  git(wt.path, '-c', 'user.name=Trial', '-c', 'user.email=t@local', 'commit', '--allow-empty', '-qm', 'new head');
  expect(integrate).toThrow(/settlement/);
  expect(fs.readFileSync(join(root, 'a'), 'utf8')).toBe('before');
});
it('reports dependencies and blockers only to peers on the same team', () => {
  const { claim } = crashed('peer');
  claim.teamId = 'abc';
  claim.dependencies = ['build'];
  claim.notice = 'removed export';
  expect(peerContext([claim], 'abc', 'me')).toMatch(/removed export.*Depends on build/);
  claim.status = 'failed';
  claim.error = 'blocked';
  expect(peerContext([claim], 'abc', 'me')).toContain('Blocked: blocked');
  expect(peerContext([claim], 'unrelated', 'me')).toBe('');
});
it.each(['timeout', 'abort'])('waits for exit before saving the worktree on %s', async (kind) => {
  const script = join(root, 'hang.js');
  fs.writeFileSync(
    script,
    `
    const {parentPort,workerData}=require('worker_threads');
    const fs=require('fs');
    fs.writeFileSync(process.env.BIMAX_WRITE_MARKER,'pending');
    fs.writeFileSync(workerData.cwd+'/a','after');
    parentPort.postMessage({type:'tool_event',subtype:'worker_progress',call:'unverified draft'});
    setInterval(()=>{},1000);
  `,
  );
  const manager = new SubAgentManager({ workerScriptPath: script, timeoutMs: kind === 'timeout' ? 800 : 5000 });
  const abort = new AbortController();
  const job = manager.spawnWorker(
    'subagent-' + kind,
    { cwd: root, agentType: 'BiMax', scope: 'a', prompt: 'work', parentMode: 'default', isolation: 'worktree' },
    abort.signal,
  );
  if (kind === 'abort') setTimeout(() => abort.abort(), 350);
  await expect(job).rejects.toThrow(kind === 'abort' ? /parent turn/ : /timed out/);
  const [record] = interruptedWorkers();
  expect(record.claim.status).toBe('failed');
  expect(record.interruption?.manifest?.files.map((f) => f.path)).toEqual(['a']);
  expect(record.interruption?.finding).toBe('unverified draft');
  expect(fs.readFileSync(join(record.config.cwd, 'a'), 'utf8')).toBe('after');
  expect(fs.readFileSync(join(root, 'a'), 'utf8')).toBe('before');
  expect(() => resumeConfigFor(record)).toThrow();
});
it('a competing SQLite writer, lease conflict or persistence failure prevents admission', async () => {
  const write = (file: string) => leaseToolWrite('EditFileTool', { path: file }, root, false, false);
  const release = await write('a');
  await expect(write('a')).rejects.toThrow(/owns/);
  const other = await write('b');
  other!();
  release!();
  const file = join(root, '.bimax', 'claims.json');
  const db = openSqlite(file + '.sqlite')!;
  try {
    db.exec('BEGIN IMMEDIATE');
    await expect(write('a')).rejects.toThrow(/locked|busy/i);
  } finally {
    db.close();
  }
  const orig = fs.renameSync;
  const fault = jest.spyOn(require('fs') as typeof fs, 'renameSync').mockImplementation((a, b) => {
    if (b === file) throw Error('ENOSPC');
    orig(a, b);
  });
  try {
    await expect(write('a')).rejects.toThrow('ENOSPC');
  } finally {
    fault.mockRestore();
  }
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([]);
});

it('does not replay a checkpoint replaced after discovery', () => {
  const agent = crashed('changed');
  const [pending] = interruptedWorkers();
  recordWorker({ ...agent, config: { ...agent.config, prompt: 'replacement' } });
  expect(() => reserveRecovery(pending)).toThrow();
  expect(fs.existsSync(workerMarker('changed').slice(0, -7) + '.taken')).toBe(false);
});

it('rejects recovery after the parent branch moved even if the worker is clean', () => {
  const wt = createWorktree(root, 'subagent-old')!;
  const agent = crashed('old');
  agent.config = { ...agent.config, cwd: wt.path, isolation: 'worktree', recoveryWorktree: wt };
  fs.writeFileSync(workerMarker('old').slice(0, -7), JSON.stringify({ pid: 999999999, agent }));
  const [pending] = interruptedWorkers();
  expect(pending.interruption?.reason).toBeUndefined();
  git(root, 'switch', '-q', '-c', 'other');
  expect(() => reserveRecovery(pending)).toThrow();
  expect(fs.existsSync(wt.path)).toBe(true);
});

it('does not inherit parent Git paths or run checkout hooks during worker integration', () => {
  const hook = join(root, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 33\n', { mode: 0o755 });
  process.env.GIT_INDEX_FILE = join(root, 'wrong-index');
  const wt = createWorktree(root, 'subagent-env')!;
  fs.writeFileSync(join(wt.path, 'a'), 'reviewed');
  wt.settled = snapshotWorktree(wt);
  const integration = integrateWorktree(wt, ['a'], 'a', 'env');
  expect(integration.paths).toEqual(['a']);
  expect(fs.existsSync(process.env.GIT_INDEX_FILE)).toBe(false);
  expect(fs.readFileSync(join(root, 'a'), 'utf8')).toBe('reviewed');
});

it('retains hidden tracked edits instead of issuing an empty receipt', () => {
  const wt = createWorktree(root, 'subagent-hidden')!;
  git(wt.path, 'update-index', '--assume-unchanged', 'a');
  fs.writeFileSync(join(wt.path, 'a'), 'hidden');
  expect(() => snapshotWorktree(wt)).toThrow();
  expect(fs.readFileSync(join(wt.path, 'a'), 'utf8')).toBe('hidden');
});

it('initializes a nested disposable profile but refuses a symlinked workers directory', () => {
  delete process.env.BIMAX_AGENT_TREE_PATH;
  const profile = join(root, 'fresh', 'profile');
  process.env.BIMAX_BREAKGLASS_DIR = profile;
  crashed('nested');
  expect(interruptedWorkers()).toHaveLength(1);
  fs.renameSync(join(profile, 'workers'), join(profile, 'redirect'));
  fs.symlinkSync(join(profile, 'redirect'), join(profile, 'workers'));
  expect(() => crashed('other')).toThrow(/Unsafe/);
});

it('keeps the original assignment identity during resume and rejects duplicate work', async () => {
  const agent = crashed('interrupted');
  const script = join(root, 'resume.js');
  fs.writeFileSync(
    script,
    `
    const { parentPort, workerData } = require('node:worker_threads');
    parentPort.postMessage({type:'success', result:workerData.prompt});
  `,
  );
  const manager = new SubAgentManager({ workerScriptPath: script, timeoutMs: 5000 });
  const team = { id: 'retry-team', request: 'inspect' };
  const resumed = manager.spawnWorker('replacement', { ...resumeConfigFor(agent), team }, undefined, {
    originalPrompt: agent.config.prompt,
    onCheckpointed() {
      const file = workerMarker('replacement').slice(0, -7);
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')).agent;
      expect(saved.config.prompt).toBe(agent.config.prompt);
      expect(resumeConfigFor(saved).prompt.match(/RESUMED AFTER CRASH/g)).toHaveLength(1);
    },
  });
  await expect(manager.spawnWorker('duplicate', { ...agent.config, team })).rejects.toThrow(/overlapping/);
  expect((await resumed).report).toContain('RESUMED AFTER CRASH');
});
