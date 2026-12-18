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
