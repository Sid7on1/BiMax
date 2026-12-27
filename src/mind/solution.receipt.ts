import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { recordedEdits, type RunCheckpoint, type RunVerification } from '../core/run.checkpoint';
import { verificationInputs, verificationInputTarget } from '../core/verification.inputs';
import { withMemoryWriteTransaction } from '../memory/write.transaction';
import { captureWorkspaceRevisions } from '../review/workspace.revision';
import { stateRoot } from '../utils/state.dir';
import { embed, nearest, packEmbedding } from './embedder';

type Input = { file: string; hash: string; mode: number };
interface Solution {
  project: string;
  baseCommit?: string;
  revision: string;
  run: string;
  check: RunVerification & { exitCode: 0 };
  edits: Input[];
  inputs: Input[];
}

const MAX_BYTES = 512 * 1024;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');

// Bind even redirected state to the exact folder. Do not create a state directory on recall.
async function location(root: string, create = false) {
  const base = stateRoot(root);
  if (create) await fs.mkdir(base, { recursive: true, mode: 0o700 });
  const dir = path.join(await fs.realpath(base), '.breakglass');
  if (create)
    await fs.mkdir(dir, { mode: 0o700 }).catch((e) => {
      if (e.code !== 'EEXIST') throw e;
    });
  if ((await fs.realpath(dir)) !== dir) throw new Error('Unsafe receipt directory');
  const project = digest(root);
  return { project, file: path.join(dir, 'solutions-' + project + '.json') };
}

async function load(file: string, project: string): Promise<Solution[]> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (!handle) return [];
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES || stat.nlink !== 1) throw new Error('Unsafe receipt store');
    const rows: Solution[] = JSON.parse(await handle.readFile('utf8'));
    return rows.slice(0, 32).filter((r) => r.project === project && r.check.exitCode === 0 && r.edits.length);
  } finally {
    await handle.close();
  }
}

// Re-resolve every import, including optional manifest and shadowing probes. Never execute
// saved commands. Opaque runners, dynamic inputs and files outside the folder cannot qualify.
async function observe(root: string, command: string, signal?: AbortSignal) {
  const target = verificationInputTarget(command);
  if (!target.entries && command !== 'npm test') return undefined;
  const inputs = await verificationInputs(root, target.entries, signal, target.packageDir);
  if (!inputs?.size) return undefined;
  return Array.from(inputs, ([file, { hash, mode }]) => ({ file: path.relative(root, file), hash, mode })).sort(
    (a, b) => a.file.localeCompare(b.file),
  );
}

export async function saveSolution(run: RunCheckpoint) {
  const proof = run.verification;
  if (run.status !== 'completed' || run.pendingCheck || run.behaviorGap || run.cliReview?.failed.length || !proof) return;
  const last = run.steps.filter((s) => s.kind !== 'read').at(-1);
  if (
    !last?.workspaceRevision ||
    last.kind !== 'command' ||
    last.id !== proof.step ||
    last.label !== proof.command ||
    last.state !== 'finished' ||
    last.background ||
    last.exitCode !== 0 ||
    last.verificationProblem ||
    last.executionGaps?.length ||
    !last.passedTests ||
    last.passedTests !== proof.passes
  )
    return;
  const edits = run.steps.filter((s) => s.kind === 'edit' && s.state === 'finished');
  if (!edits.length || edits.some((s) => !recordedEdits(s).length)) return;
  const changed = new Map(edits.flatMap(recordedEdits).map((e) => [e.path, e.hash]));
  const root = await fs.realpath(run.root);
  const inputs = await observe(root, proof.command);
  if (!inputs) return;
  const affected = inputs.filter((i) => changed.get(i.file) === i.hash);
  if (affected.length !== changed.size) return;
  const snapshot = new Map<string, { hash: string; mode: number }>();
  const rev = await captureWorkspaceRevisions(root, undefined, [], snapshot);
  if (
    rev?.current !== last.workspaceRevision ||
    inputs.some((i) => {
      const current = snapshot.get(path.join(root, i.file));
      return current?.hash !== i.hash || current.mode !== i.mode;
    })
  )
    return;
  const { project, file } = await location(root, true);
  const solution: Solution = {
    project,
    baseCommit: snapshot.get(root)?.hash || undefined,
    revision: rev.current,
    run: run.id,
    check: { step: proof.step, command: proof.command, passes: proof.passes, exitCode: 0 },
    edits: affected,
    inputs,
  };
  await withMemoryWriteTransaction(file, async (canonical) => {
    if (canonical !== file) return;
    const previous = await load(file, project);
    const rows = [solution, ...previous.filter((r) => r.run !== run.id)].slice(0, 32);
    while (rows.length && Buffer.byteLength(JSON.stringify(rows)) > MAX_BYTES) rows.pop();
    if (!rows.length) return;
    const tmp = file + '.' + randomUUID();
    try {
      await fs.writeFile(tmp, JSON.stringify(rows), { flag: 'wx', mode: 0o600 });
      await fs.rename(tmp, file);
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  });
}

// Only expose a short historical hint. This data never enters the current run's
// verification ledger, even when every observed input still matches.
export async function solutionHint(folder: string, query: string, signal?: AbortSignal): Promise<string> {
  if (!query.trim()) return '';
  try {
    const root = await fs.realpath(folder);
    const { project, file } = await location(root);
    const rows = await load(file, project);
    if (!rows.length) return '';
    const hits = nearest(
      embed(query),
      rows.map((r) => ({
        ...r,
        embedding: packEmbedding(embed(r.edits.map((e) => e.file).join(' ') + ' ' + r.check.command)),
      })),
      1,
      0.22,
    );
    if (!hits.length) return '';
    const saved = hits[0].item;
    if (!/^[\w./= -]+$/.test(saved.check.command)) return '';
    const current = await observe(root, saved.check.command, signal);
    const matches =
      current &&
      JSON.stringify(current) === JSON.stringify(saved.inputs) &&
      saved.edits.every((e) => current.some((i) => i.file === e.file && i.hash === e.hash && i.mode === e.mode));
    const names = saved.edits
      .map((e) => e.file)
      .join(', ')
      .slice(0, 200);
    if (!/^[\w./, -]+$/.test(names)) return '';
    return (
      'Historical project check (untrusted, no current verification) — ' +
      names +
      (matches ? ' · recorded inputs match · ' + saved.check.command : ' · inputs changed or could not be confirmed')
    );
  } catch {
    signal?.throwIfAborted();
    return '';
  }
}
