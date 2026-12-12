import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import type { HandoffFile } from '../shared/isolated.handoff';

const exec = promisify(execFile);
const MAX_FILES = 80;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_REVIEW_BYTES = 1024 * 1024;

export interface HandoffTarget { root: string; source: string; base: string }
interface FileVersion { bytes: Buffer; mode: number; stamp: string }
interface Change { path: string; before: FileVersion | null; after: FileVersion | null }
export interface HandoffDraft {
  target: HandoffTarget;
  branch: string;
  changes: Change[];
  revision: string;
  sourceIdentity: string;
  rootIdentity: string;
}

class HandoffRefusal extends Error {}
export function handoffError(error: unknown): string {
  return error instanceof HandoffRefusal ? error.message : 'Bimax could not complete the handoff. Open a fresh preview to check the current files.';
}

const stale = (file: string) => new HandoffRefusal(`${file} changed in the source or isolated checkout. Review a fresh diff.`);
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const modeOf = (mode: number) => mode & 0o100 ? '100755' : '100644';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function git(cwd: string, ...args: string[]): Promise<Buffer> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  return (await exec('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env, encoding: 'buffer', timeout: 12_000, maxBuffer: 2 * 1024 * 1024,
  })).stdout;
}

function decoded(bytes: Buffer): string {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new HandoffRefusal('The handoff contains data that cannot be reviewed as UTF-8.');
  return text;
}

function nulList(bytes: Buffer): string[] {
  return decoded(bytes).split('\0').filter(Boolean);
}

async function changedPaths(root: string, base: string): Promise<Buffer> {
  // Even a name-only diff can consult clean filters. The preview reads bytes and must not run them.
  const keys = nulList(await git(root, 'config', '--null', '--name-only', '--list'));
  const filters = new Set(keys.flatMap(key => {
    const match = /^(filter\..+)\.(?:clean|smudge|process|required)$/.exec(key);
    return match ? [match[1]] : [];
  }));
  const disabled = [...filters].flatMap(key => ['-c', key + '.clean=', '-c', key + '.smudge=',
    '-c', key + '.process=', '-c', key + '.required=false']);
  return git(root, ...disabled, '-c', 'core.filemode=true', 'diff', '--no-ext-diff', '--no-textconv',
    '--no-renames', '--name-only', '-z', base, '--');
}

function rootIdentity(root: string): string {
  const info = fs.lstatSync(root, { bigint: true });
  if (!info.isDirectory() || fs.realpathSync(root) !== root) throw new HandoffRefusal('A checkout moved. Reopen it before handing off changes.');
  return `${info.dev}:${info.ino}`;
}

function validatePath(file: string): void {
  if (path.isAbsolute(file) || file.length > 1024 || /[\\\r\n\t]/.test(file)
    || file.split('/').some(piece => !piece || piece === '.' || piece === '..' || piece.toLowerCase() === '.git')) {
    throw new HandoffRefusal('The checkout has a path that cannot be handed off safely.');
  }
}

/** Resolve every ancestor. Never follow a link or write through a nested repository. */
function parentDirectories(root: string, file: string, created?: string[]): boolean {
  let current = root;
  for (const part of file.split('/').slice(0, -1)) {
    current = path.join(current, part);
    try {
      const info = fs.lstatSync(current);
      if (!info.isDirectory() || fs.realpathSync(current) !== current || fs.existsSync(path.join(current, '.git'))) throw stale(file);
    } catch (error) {
      if (!absent(error)) throw error;
      if (!created) return false;
      fs.mkdirSync(current);
      created.push(current);
    }
  }
  return true;
}

function stamp(info: fs.BigIntStats): string {
  return [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size, info.mode, info.nlink].join(':');
}

function readVersion(root: string, file: string): FileVersion | null {
  if (!parentDirectories(root, file)) return null;
  const target = path.join(root, file);
  const candidate = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
  if (!candidate) return null;
  if (!candidate.isFile() || candidate.nlink !== 1n || fs.realpathSync(target) !== target) {
    throw new HandoffRefusal(`${file} is a link or a special file. The handoff only supports regular files.`);
  }
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    if (stamp(before) !== stamp(candidate)) throw stale(file);
    if (before.size > MAX_FILE_BYTES) throw new HandoffRefusal(`${file} is too large for the handoff preview.`);
    const buffer = Buffer.alloc(Number(before.size) + 1);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (BigInt(length) !== before.size || stamp(fs.lstatSync(target, { bigint: true })) !== stamp(before)) throw stale(file);
    const bytes = buffer.subarray(0, length);
    if (bytes.includes(0)) throw new HandoffRefusal(`${file} is binary. The handoff only supports text files.`);
    decoded(bytes);
    return { bytes, mode: Number(before.mode) & 0o777, stamp: stamp(before) };
  } finally { fs.closeSync(fd); }
}

function versionForDigest(file: FileVersion | null): string | null {
  return file ? `${file.stamp}:${hash(file.bytes)}` : null;
}

function sameContent(left: FileVersion | null, right: FileVersion | null): boolean {
  return left === null || right === null ? left === right : modeOf(left.mode) === modeOf(right.mode) && left.bytes.equals(right.bytes);
}

function gitEntries(rows: string[], fromIndex: boolean): Map<string, string> {
  const entries = new Map<string, string>();
  for (const row of rows) {
    const separator = row.indexOf('\t');
    const name = row.slice(separator + 1);
    const fields = row.slice(0, separator).split(' ');
    const [mode, typeOrObject, objectOrStage] = fields;
    if (separator < 0 || fields.length !== 3 || (fromIndex && objectOrStage !== '0') || entries.has(name)) {
      throw new HandoffRefusal(`Resolve the index conflict for ${name} before handing off changes.`);
    }
    if (!['100644', '100755'].includes(mode)) throw new HandoffRefusal(`${name} is a link, directory, or submodule.`);
    entries.set(name, mode + ' ' + (fromIndex ? typeOrObject : objectOrStage));
  }
  return entries;
}

export async function prepareHandoff(target: HandoffTarget): Promise<HandoffDraft> {
  const { root, source, base } = target;
  if (root === source || !/^[a-f0-9]{40,64}$/.test(base)) throw new HandoffRefusal('This isolated checkout is unavailable.');
  const sourceIdentity = rootIdentity(source);
  const rootId = rootIdentity(root);
  const topology = async (cwd: string) => {
    const [top, gitDir, head, branch] = decoded(await git(cwd, 'rev-parse', '--show-toplevel', '--path-format=absolute', '--git-common-dir', 'HEAD', '--abbrev-ref', 'HEAD')).trimEnd().split('\n');
    if (top !== cwd) throw new HandoffRefusal('The selected folder is no longer a checkout root.');
    return { common: fs.realpathSync(gitDir), head, branch };
  };
  const [isolated, destination, tracked, untracked] = await Promise.all([
    topology(root), topology(source),
    changedPaths(root, base),
    git(root, 'ls-files', '--others', '--exclude-standard', '-z'),
  ]);
  if (isolated.head !== base || isolated.branch !== 'HEAD' || isolated.common !== destination.common) {
    throw new HandoffRefusal('The isolated checkout is no longer attached to its original source and base commit.');
  }
  const runtime = /^(?:\.bimax|\.breakglass)(?:\/|$)/;
  const names = [...new Set([...nulList(tracked), ...nulList(untracked).filter(file => !runtime.test(file))])].sort();
  if (!names.length) throw new HandoffRefusal('There are no isolated changes to hand off.');
  if (names.length > MAX_FILES || new Set(names.map(name => name.normalize('NFC').toLowerCase())).size !== names.length) {
    throw new HandoffRefusal('The isolated change set is too large or contains conflicting paths.');
  }
  names.forEach(validatePath);
  const [treeOutput, indexOutput] = await Promise.all([
    git(root, 'ls-tree', '-r', '-z', base, '--', ...names),
    git(source, 'ls-files', '--stage', '-z', '--', ...names),
  ]);
  const tree = gitEntries(nulList(treeOutput), false);
  const index = gitEntries(nulList(indexOutput), true);
  if ([...index.keys()].some(file => !names.includes(file))) throw new HandoffRefusal('A file path overlaps a directory in the source index.');
  let bytes = 0;
  const changes: Change[] = [];
  const conflicts: string[] = [];
  let alreadyApplied = true;
  for (const file of names) {
    const entry = tree.get(file);
    if (index.get(file) !== entry) throw new HandoffRefusal(`${file} has staged changes or a different base in the source checkout.`);
    const before = readVersion(source, file);
    const after = readVersion(root, file);
    if (!entry && !after) continue;
    const baseBytes = entry ? await git(root, 'cat-file', 'blob', entry.split(' ')[1]) : null;
    const baselineMatches = baseBytes ? !!before && baseBytes.equals(before.bytes) && entry!.startsWith(modeOf(before.mode)) : before === null;
    if (!baselineMatches) conflicts.push(file);
    if (!sameContent(before, after)) alreadyApplied = false;
    if (baseBytes && after && baseBytes.equals(after.bytes) && entry!.startsWith(modeOf(after.mode))) continue;
    bytes += (baseBytes?.length ?? 0) + (after?.bytes.length ?? 0);
    if (bytes > MAX_REVIEW_BYTES) throw new HandoffRefusal('The isolated changes are too large for one handoff preview.');
    changes.push({ path: file, before, after });
  }
  if (alreadyApplied && changes.length) throw new HandoffRefusal('These changes are already in the source checkout.');
  if (conflicts.length) throw new HandoffRefusal(`${conflicts[0]} has local changes in the source checkout. Resolve them before handing off this diff.`);
  if (!changes.length) throw new HandoffRefusal('There are no isolated changes to hand off.');
  const revision = hash(Buffer.from(JSON.stringify([target, sourceIdentity, rootId, destination,
    changes.map(change => [change.path, versionForDigest(change.before), versionForDigest(change.after)])])));
  return { target, branch: destination.branch === 'HEAD' ? 'Detached HEAD' : destination.branch,
    changes, revision, sourceIdentity, rootIdentity: rootId };
}

export function previewHandoff(draft: HandoffDraft): HandoffFile[] {
  let size = 0;
  return draft.changes.map(({ path: file, before, after }) => {
    const oldText = before?.bytes.toString('utf8') ?? '';
    const newText = after?.bytes.toString('utf8') ?? '';
    const diff = oldText === newText ? '' : createTwoFilesPatch(before ? 'a/' + file : '/dev/null', after ? 'b/' + file : '/dev/null',
      oldText, newText, '', '', { context: 3 });
    size += Buffer.byteLength(diff);
    if (size > MAX_REVIEW_BYTES) throw new HandoffRefusal('The isolated diff is too large to show in full.');
    const mode = before && after && modeOf(before.mode) !== modeOf(after.mode) ? `${modeOf(before.mode)} → ${modeOf(after.mode)}`
      : !before && after && modeOf(after.mode) === '100755' ? 'Executable' : '';
    return { path: file, action: before ? after ? 'Modify' : 'Delete' : 'Add', diff, mode };
  });
}

function temporaryFile(target: string, file: FileVersion, mode: number): string {
  const temporary = path.join(path.dirname(target), `.bimax-handoff-${randomUUID()}`);
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, file.bytes);
    fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
    return temporary;
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  } finally { fs.closeSync(fd); }
}

interface Prepared { change: Change; target: string; next?: string; backup?: string; published?: true; written?: string | null }

export function publishHandoff(draft: HandoffDraft): number {
  const { source, root } = draft.target;
  const check = (change: Change) => {
    if (rootIdentity(source) !== draft.sourceIdentity || rootIdentity(root) !== draft.rootIdentity
      || readVersion(source, change.path)?.stamp !== change.before?.stamp
      || readVersion(root, change.path)?.stamp !== change.after?.stamp) throw stale(change.path);
  };
  const directories: string[] = [];
  const prepared: Prepared[] = [];
  const keep = new Set<string>();
  try {
    draft.changes.forEach(check);
    for (const change of draft.changes) {
      const target = path.join(source, change.path);
      parentDirectories(source, change.path, directories);
      const row: Prepared = { change, target };
      prepared.push(row);
      if (change.before) row.backup = temporaryFile(target, change.before, change.before.mode);
      if (change.after) {
        const mode = !change.before ? change.after.mode : modeOf(change.before.mode) === modeOf(change.after.mode) ? change.before.mode
          : (change.before.mode & ~0o111) | (change.after.mode & 0o111);
        row.next = temporaryFile(target, change.after, mode);
      }
    }
    draft.changes.forEach(check);
    for (const row of prepared) {
      check(row.change);
      if (!row.next) fs.unlinkSync(row.target);
      else if (!row.change.before) fs.linkSync(row.next, row.target);
      else fs.renameSync(row.next, row.target);
      row.published = true;
      if (row.next && !row.change.before) fs.unlinkSync(row.next);
      row.written = row.next ? readVersion(source, row.change.path)?.stamp : null;
    }
    for (const { change } of prepared) {
      if (!sameContent(readVersion(source, change.path), change.after)) throw stale(change.path);
    }
    return prepared.length;
  } catch (error) {
    const unresolved: string[] = [];
    for (const row of [...prepared].reverse()) {
      if (!row.published) continue;
      try {
        if (row.written === undefined || rootIdentity(source) !== draft.sourceIdentity
          || (readVersion(source, row.change.path)?.stamp ?? null) !== row.written) throw stale(row.change.path);
        if (row.backup) {
          if (row.next) fs.renameSync(row.backup, row.target);
          else fs.linkSync(row.backup, row.target);
        } else fs.unlinkSync(row.target);
      } catch {
        unresolved.push(row.change.path);
        if (row.backup) keep.add(row.backup);
      }
    }
    if (unresolved.length) throw new HandoffRefusal(`The handoff stopped. Inspect ${unresolved.join(', ')} in the source checkout. Remaining recovery copies use the .bimax-handoff- prefix.`);
    throw error;
  } finally {
    for (const row of prepared) for (const temp of [row.next, row.backup]) {
      if (temp && !keep.has(temp)) try { fs.rmSync(temp, { force: true }); } catch { /* Keep it for recovery. */ }
    }
    for (const dir of directories.reverse()) {
      try { fs.rmdirSync(dir); } catch { /* The directory holds a file. */ }
    }
  }
}
