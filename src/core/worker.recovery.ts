import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { CheckpointedAgent } from './agent.checkpoint';
import { snapshotWorktree, type WorktreeSnapshot } from './worktree.manager';
import { homedir } from 'node:os';

export interface InterruptedEvidence {
  reason?: string;
  manifest?: WorktreeSnapshot;
  uncertain?: boolean;
  finding?: string;
}

function directory() {
  const base = process.env.BIMAX_AGENT_TREE_PATH;
  if (base) return base + '.workers';
  // Recovery can relaunch a prompt. Never load that authority from a checkout.
  const project = fs.realpathSync(process.env.BIMAX_THREAD_ROOT || process.cwd());
  return path.join(
    process.env.BIMAX_BREAKGLASS_DIR || path.join(homedir(), '.breakglass'),
    'workers',
    createHash('sha256').update(project).digest('hex'),
  );
}

function privateDirectory(create = false) {
  const dir = directory();
  if (process.env.BIMAX_AGENT_TREE_PATH && create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const folders = process.env.BIMAX_AGENT_TREE_PATH ? [dir] : [path.dirname(path.dirname(dir)), path.dirname(dir), dir];
  for (const folder of folders) {
    if (create && !fs.existsSync(folder)) {
      try {
        fs.mkdirSync(folder, { mode: 0o700 });
      } catch (e: any) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
    const stat = fs.lstatSync(folder);
    if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0)))
      throw Error('Unsafe worker recovery directory.');
  }
}

function flushDirectory(file: string) {
  const fd = fs.openSync(path.dirname(file), 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function recordPath(id: string) {
  return path.join(directory(), createHash('sha256').update(id).digest('hex') + '.json');
}

function durable(file: string, text: string) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// A worker records intent before entering a writer. A killed thread can never
// race the parent's asynchronous tool events and appear safe to replay.
export function markWorkerEffect() {
  const marker = process.env.BIMAX_WRITE_MARKER;
  if (!marker) return;
  const st = fs.lstatSync(marker, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw Error('Invalid worker intent marker.');
  if (!st) {
    try {
      durable(marker, 'pending');
    } catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  flushDirectory(marker);
}

export function workerMarker(id: string) {
  return recordPath(id) + '.effect';
}

export function recordWorker(agent: CheckpointedAgent) {
  privateDirectory(true);
  const file = recordPath(agent.claim.taskId);
  const tmp = file + '.' + randomUUID();
  try {
    const text = JSON.stringify({ pid: process.pid, agent });
    if (Buffer.byteLength(text) > 512 * 1024) throw new Error('Assignment exceeds the worker recovery limit.');
    durable(tmp, text);
    fs.renameSync(tmp, file);
    flushDirectory(file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function retireWorker(id: string) {
  // Remove the checkpoint first. A crash must never leave a replayable
  // record whose corresponding effect marker has already been erased.
  fs.rmSync(recordPath(id), { force: true });
  flushDirectory(recordPath(id));
  fs.rmSync(workerMarker(id), { force: true });
  fs.rmSync(recordPath(id) + '.taken', { force: true });
}

export function reconcileWorker(agent: CheckpointedAgent, stopped = false): InterruptedEvidence {
  const { claim, config } = agent;
  const evidence: InterruptedEvidence = { finding: (claim.progress || claim.memoryNote)?.slice(0, 320) };
  const wt = config.recoveryWorktree;
  if (config.isolation === 'worktree') {
    try {
      if (!wt || !wt.identity || wt.path !== config.cwd) throw new Error('Unverified worker checkout');
      evidence.manifest = snapshotWorktree(wt);
      if (evidence.manifest.files.length || evidence.manifest.head !== wt.baseCommit)
        evidence.reason = 'Interrupted worktree has changes. Inspect the retained checkout before continuing.';
    } catch {
      evidence.reason = 'Cannot verify the original worktree. Inspect it before continuing.';
    }
  }
  if (
    fs.lstatSync(workerMarker(claim.taskId), { throwIfNoEntry: false }) ||
    claim.phase === 'editing' ||
    agent.interruption?.uncertain
  ) {
    evidence.uncertain = true;
    evidence.reason ??= 'A write may have started. Review the saved work before continuing.';
  }
  if (stopped) evidence.reason ??= 'Worker stopped. Partial findings are unverified.';
  return evidence;
}

export function interruptedWorkers(): CheckpointedAgent[] {
  const result: CheckpointedAgent[] = [];
  let dir: string, names: string[];
  try {
    privateDirectory();
    dir = directory();
    names = fs.readdirSync(dir);
  } catch {
    return result;
  }
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    try {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      const { pid, agent }: { pid: number; agent: CheckpointedAgent } = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (recordPath(agent.claim.taskId) !== file || !agent.config.prompt || !Number.isSafeInteger(pid) || pid <= 0)
        continue;
      if (agent.claim.status === 'running') {
        try {
          process.kill(pid, 0);
          continue;
        } catch (e: any) {
          if (e.code !== 'ESRCH') continue;
        }
      } else if (agent.claim.status !== 'failed') continue;
      const wt = agent.config.recoveryWorktree;
      const project = wt?.repoRoot ?? agent.config.cwd;
      const root = fs.realpathSync(process.env.BIMAX_THREAD_ROOT || process.cwd());
      if (fs.realpathSync(project) !== root || agent.config.botRun) continue;
      agent.interruption = reconcileWorker(agent, agent.claim.status === 'failed');
      if (
        Boolean(wt) !== (agent.config.isolation === 'worktree') ||
        (agent.config.projectMemoryRoot && fs.realpathSync(agent.config.projectMemoryRoot) !== root) ||
        (agent.config.sandboxFloorRoot &&
          fs.realpathSync(agent.config.sandboxFloorRoot) !== fs.realpathSync(agent.config.cwd))
      )
        agent.interruption.reason = 'The original project boundary could not be verified.';
      if (fs.lstatSync(file + '.taken', { throwIfNoEntry: false }))
        agent.interruption.reason = 'This assignment was already claimed for recovery.';
      result.push(agent);
    } catch {
      /* Leave unreadable evidence untouched. Never dispatch it. */
    }
  }
  return result;
}

// Exclusive creation prevents two simultaneous restarts from dispatching
// the same assignment. Keep the original until its replacement is durable.
export function reserveRecovery(agent: CheckpointedAgent) {
  if (!agent.interruption) return undefined;
  const file = recordPath(agent.claim.taskId);
  if (!fs.existsSync(file) || agent.interruption.reason || reconcileWorker(agent).reason)
    throw new Error('Interrupted work must be reviewed before retrying.');
  durable(file + '.taken', String(process.pid));
  flushDirectory(file);
  return () => fs.rmSync(file + '.taken', { force: true });
}
