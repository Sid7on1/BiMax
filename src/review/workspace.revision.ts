import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const git = promisify(execFile);
const MAX_ENTRIES = 12_000;
const MAX_BYTES = 256 * 1024 * 1024;
const IGNORED = new Set(['.git', '.breakglass', '.DS_Store', 'node_modules']);
const BIMAX_RUNTIME_STATE = /^(?:claims\.json(?:\.sqlite(?:-journal)?|\.[\da-f-]+\.tmp)|undo|traces|execution|episodes|worktrees|journal|memory|habits|ledger\.db(?:-wal|-shm)?|(?:epistemic|usage|drives|workspace|habits|agent-tree|self-model|claims|subagent-capacity|ide-selection)\.json)$/;

function runtimeRecord(file: string): boolean {
  return /^\.bimax\/(?:user-model\.json|genome-patterns\.jsonl|harness-patches\.json|harness-lab\/(?:\.eval\.lock|cx-[a-f0-9]{12}\.json(?:\.tmp-\d+-[a-f0-9]{6})?))$/.test(file);
}

function workspaceInput(file: string): boolean {
  const segments = file.split(path.sep);
  return !segments.some((segment, index) =>
    IGNORED.has(segment) || (segment === '.bimax' && BIMAX_RUNTIME_STATE.test(segments[index + 1] ?? '')));
}

async function inventory(root: string, includeGenerated: boolean, binary = 'git'): Promise<{ head: string; files: string[]; generated?: Set<string> }> {
  const opts = { cwd: root, timeout: 2500, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' } };
  try {
    await git(binary, ['rev-parse', '--show-prefix'], opts);
  } catch (error) {
    const { code, stderr } = error as { code?: number; stderr?: string };
    // Finder can put Apple's unavailable launcher before a working standalone
    // Git. Retry only that launcher failure, with the same inventory rules.
    // Never change PATH for project commands or fall back on repository errors.
    if (process.platform === 'darwin' && binary === 'git' && code === 69 && stderr?.includes('Xcode license')) {
      const dirs = (process.env.PATH ?? '').split(path.delimiter);
      for (const dir of dirs) {
        if (dir !== '/opt/homebrew/bin' && dir !== '/usr/local/bin') continue;
        const candidate = path.join(dir, 'git');
        try { await fs.access(candidate, constants.X_OK); } catch { continue; }
        return inventory(root, includeGenerated, candidate);
      }
    }
    if (!stderr?.includes('not a git repository')) throw error;
    const files: string[] = [];
    const pending = [''];
    let count = 0;
    while (pending.length) {
      const directory = pending.pop()!;
      for await (const entry of await fs.opendir(path.join(root, directory))) {
        if (++count > MAX_ENTRIES) throw new Error('Workspace inventory limit', { cause: error });
        const relative = path.join(directory, entry.name);
        if (runtimeRecord(relative) || !workspaceInput(relative)) continue;
        if (entry.isDirectory()) pending.push(relative);
        else files.push(relative);
      }
    }
    return { head: '', files: files.sort() };
  }
  const [head, listing] = await Promise.all([
    git(binary, ['rev-parse', '--verify', '--quiet', 'HEAD'], opts).then(result => result.stdout.trim(), error => {
      if (error.code === 1 && !error.stderr) return '';
      throw error;
    }),
    git(binary, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], opts),
  ]);
  // A clean build can still depend on ignored generated assets. Include them
  // in disposable check identity without indexing caches or installed packages.
  let generated: Set<string> | undefined;
  if (includeGenerated) {
    // Tests in one workspace can import the compiled entry points of a
    // sibling package. Keep those modules in the check digest only.
    const sources = listing.stdout.split('\0');
    const packages = new Set(sources.filter(file =>
      file.endsWith('/package.json') && workspaceInput(file)).map(file => path.dirname(file)));
    // Some sibling packages emit src/foo.ts directly to foo.js. Only
    // collect ignored runtime modules with a corresponding workspace source.
    const outputs = new Set<string>();
    for (const file of sources) {
      const source = /^(.+)\/src\/(.+)\.(m|c)?tsx?$/.exec(file);
      if (!source || !packages.has(source[1]) || file.endsWith('.d.ts')) continue;
      outputs.add(source[1] + '/' + source[2] + '.' + (source[3] ?? '') + 'js');
    }
    const extra = await git(binary, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--',
      ':(glob)**/generated/**', ':(glob)**/dist/**/*.js', ':(glob)**/dist/**/*.mjs',
      ':(glob)**/dist/**/*.cjs', ':(exclude,glob)**/node_modules/**',
      ':(exclude,glob)**/.bimax/worktrees/**'], opts);
    generated = new Set(extra.stdout.split('\0').filter(file => {
      if (file.split('/').includes('generated')) return true;
      const dist = file.lastIndexOf('/dist/');
      return dist > 0 && packages.has(file.slice(0, dist));
    }));
    // Literal, bounded argument batches avoid scanning every ignored cache.
    const candidates = [...outputs];
    for (let i = 0; i < candidates.length; i += 96) {
      const matches = await git(binary, ['--literal-pathspecs', 'ls-files', '-z', '--others', '--ignored',
        '--exclude-standard', '--', ...candidates.slice(i, i + 96)], opts);
      for (const file of matches.stdout.split('\0')) if (outputs.has(file)) generated.add(file);
    }
    listing.stdout += [...generated].join('\0');
  }
  const files = [...new Set(listing.stdout.split('\0').filter(Boolean))].filter(workspaceInput).sort();
  // The app updates its own untracked state during a turn. A tracked file
  // at that path is project input, as is a file in any nested project.
  if (files.some(runtimeRecord)) {
    const tracked = (await git(binary, ['ls-files', '-z', '--cached', '--', '.bimax'], opts)).stdout;
    const projectFiles = new Set(tracked.split('\0'));
    return { head, generated, files: files.filter(file => !runtimeRecord(file) || projectFiles.has(file)) };
  }
  return { head, files, generated };
}

/** Same tracked and non-ignored inputs as Review, without reading their contents. */
export async function workspaceInputPaths(root: string): Promise<string[]> {
  return (await inventory(root, false)).files;
}

export interface WorkspaceEditProof { path: string; before: string; after: string; mode: number }

// One buffer per in-flight reader. A fresh stream for every small file otherwise
// allocates a full high-water buffer even for the final, empty EOF read.
export async function hashWorkspaceInput(input: fs.FileHandle, size: number, buffer: Buffer, signal?: AbortSignal) {
  const hash = createHash('sha256');
  let read = 0;
  while (read < size) {
    signal?.throwIfAborted();
    const { bytesRead } = await input.read(buffer, 0, Math.min(size - read, buffer.length), read);
    if (!bytesRead) throw new Error('File shrank during scan');
    hash.update(buffer.subarray(0, bytesRead));
    read += bytesRead;
  }
  signal?.throwIfAborted();
  if ((await input.read(buffer, 0, 1, read)).bytesRead) throw new Error('File grew during scan');
  return hash.digest('hex');
}

/** Compare the observed revision with the revision before these exact, recorded edits. */
export async function captureWorkspaceRevisions(folder: string, signal?: AbortSignal, edits: readonly WorkspaceEditProof[] = [],
  inputs?: Map<string, { hash: string; mode: number }>, includeGenerated = false) {
  try {
    const root = await fs.realpath(folder);
    const { head, files, generated } = await inventory(root, includeGenerated);
    inputs?.set(root, { hash: head, mode: 0 });
    if (files.length > MAX_ENTRIES) return null;
    let bytes = 0;
    const digest = createHash('sha256').update(JSON.stringify(['workspace-v1', head]));
    // Derive the ordinary Review digest from the same stable scan as the
    // disposable snapshot. Only ignored generated files are extra inputs.
    const review = generated?.size ? digest.copy() : undefined;
    const preEdit = createHash('sha256').update(JSON.stringify(['workspace-v1', head]));
    const pending = new Map(edits.map(edit => [edit.path, edit]));
    const states: Array<{ file: string; stamp: string | null }> = [];
    const stamp = (stat: Awaited<ReturnType<typeof lstat>>) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mode}:${stat.ctimeNs}`;
    const buffers: Buffer[] = [];
    for (let offset = 0; offset < files.length; offset += 16) {
      signal?.throwIfAborted();
      const group = await Promise.all(files.slice(offset, offset + 16).map(async (file, slot) => {
        const absolute = path.resolve(root, file);
        if (!absolute.startsWith(root + path.sep)) throw new Error('Path outside workspace');
        const before = await statIfPresent(absolute);
        if (!before) return { file, stamp: null, hash: 'missing' };
        if (!before.isFile() || await fs.realpath(absolute) !== absolute) throw new Error('Unresolved workspace input');
        bytes += Number(before.size);
        if (bytes > MAX_BYTES) throw new Error('Workspace read limit');
        const input = await fs.open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const original = stamp(before);
          if (stamp(await input.stat({ bigint: true })) !== original) throw new Error('File changed during scan');
          const buffer = buffers[slot] ??= Buffer.allocUnsafe(64 * 1024);
          const hash = await hashWorkspaceInput(input, Number(before.size), buffer, signal);
          if (stamp(await input.stat({ bigint: true })) !== original) throw new Error('File changed during scan');
          return { file, stamp: original, hash: hash + ':' + String(before.mode) };
        } finally { await input.close(); }
      }));
      states.push(...group);
      for (const { file, hash } of group) {
        if (inputs) {
          const [digest, mode] = hash.split(':');
          inputs.set(path.resolve(root, file), { hash: digest, mode: Number(mode ?? 0) });
        }
        const edit = pending.get(file);
        if (edit && hash !== `${edit.after}:${edit.mode}`) return null;
        const record = JSON.stringify([file, hash]);
        digest.update(record);
        if (review && !generated!.has(file)) review.update(record);
        if (edits.length) preEdit.update(JSON.stringify([file, edit ? `${edit.before}:${edit.mode}` : hash]));
        pending.delete(file);
      }
    }
    const after = await inventory(root, includeGenerated);
    if (head !== after.head || files.length !== after.files.length || files.some((file, index) =>
      file !== after.files[index] || generated?.has(file) !== after.generated?.has(file))) return null;
    for (let offset = 0; offset < states.length; offset += 32) {
      signal?.throwIfAborted();
      await Promise.all(states.slice(offset, offset + 32).map(async entry => {
        const current = await statIfPresent(path.join(root, entry.file));
        if ((current && stamp(current)) !== entry.stamp) throw new Error('File changed during scan');
      }));
    }
    if (pending.size) return null;
    const current = digest.digest('hex');
    return { current, review: review?.digest('hex') ?? current, before: edits.length ? preEdit.digest('hex') : undefined };
  } catch { return null; }
}

/** Content identity of the selected workspace. Failure or a partial scan never produces a receipt. */
export async function captureWorkspaceRevision(folder: string, signal?: AbortSignal): Promise<string | null> {
  return (await captureWorkspaceRevisions(folder, signal))?.current ?? null;
}

const lstat = (file: string) => fs.lstat(file, { bigint: true });
async function statIfPresent(file: string) {
  try { return await lstat(file); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}
