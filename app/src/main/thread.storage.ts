import { historyTerms, inHistoryScope, matchesHistory, type HistoryScope } from './thread.search';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { SavedThread } from './thread.manager';
import type { ThreadSummary, ThreadRecoveryEntry } from '../shared/threads';

/** Encoded snapshot bytes, shared by every writer and reader. Not a renderer/engine memory budget. */
export const THREAD_SNAPSHOT_MAX_BYTES = 32 * 1024 * 1024;
/** Space for the Bin undo envelope, including the largest safe integer timestamp. */
export const THREAD_RECOVERY_MAX_BYTES = THREAD_SNAPSHOT_MAX_BYTES + Buffer.byteLength(JSON.stringify({ value: null, archived: false, at: Number.MAX_SAFE_INTEGER })) - 4;
// A large base is immutable until a replacement snapshot lands. Keep the rewritten tail bounded.
const DELTA_MIN_BASE_BYTES = 256 * 1024;
const DELTA_MAX_BYTES = 512 * 1024;
const deltaFile = (file: string) => file.replace(/\.json$/, '.delta.json');
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
type HistoryBase = { key: string; bytes: number; items: SavedThread['state']['items'] };
type LoadedThread = { value: SavedThread; base?: HistoryBase };
type HistoryDelta = { version: 1; base: string; value: SavedThread };
type HistoryLoadMessage =
  | { type: 'thread'; record: LoadedThread }
  | { type: 'done'; recovery: ThreadRecoveryEntry[] };
type SnapshotWrite = { file: string; text: string; base?: HistoryBase; full: boolean };
const HISTORY_LIMIT_MESSAGE = 'Conversation history exceeds the 32 MiB saved-history limit. Export this conversation and start a new one. The previous saved copy is unchanged.';

function historySize(info: fs.Stats, maxBytes: number): number {
  if (!info.isFile() || info.nlink !== 1) throw new Error('Saved history is not a regular private file.');
  if (info.size > maxBytes) throw new Error(HISTORY_LIMIT_MESSAGE);
  return info.size;
}
function unchangedHistory(before: fs.Stats, after: fs.Stats): void {
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs)
    throw new Error('Saved history changed while reading.');
}
const parseHistory = (bytes: Buffer): unknown => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

/** Descriptor-bound, bounded reads; growing/special files cannot bypass the snapshot byte limit. */
function readHistoryBytes(file: string, maxBytes: number): Buffer {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    const bytes = Buffer.alloc(historySize(info, maxBytes));
    let read = 0;
    while (read < bytes.length) {
      const n = fs.readSync(fd, bytes, read, bytes.length - read, read);
      if (!n) throw new Error('Saved history changed while reading.');
      read += n;
    }
    unchangedHistory(info, fs.fstatSync(fd));
    return bytes;
  } finally { fs.closeSync(fd); }
}

export function readBoundedHistoryJson(file: string, maxBytes = THREAD_SNAPSHOT_MAX_BYTES): unknown {
  return parseHistory(readHistoryBytes(file, maxBytes));
}

function threadSnapshot(raw: unknown, id: string): SavedThread {
  const value = raw as SavedThread;
  if (value?.summary?.id !== id || !path.isAbsolute(value.summary.root ?? '') || !Array.isArray(value.state?.items))
    throw new Error('Saved conversation cannot be read.');
  return value;
}
const itemsBytes = (items: HistoryBase['items']) => Buffer.byteLength(JSON.stringify(items)) - 2;
function fullBase(bytes: Buffer | string, items: HistoryBase['items']): HistoryBase | undefined {
  return Buffer.byteLength(bytes) >= DELTA_MIN_BASE_BYTES
    ? { key: digest(bytes), bytes: itemsBytes(items), items }
    : undefined;
}

function readHistoryDelta(file: string): HistoryDelta | undefined {
  try {
    const delta = readBoundedHistoryJson(deltaFile(file), DELTA_MAX_BYTES) as HistoryDelta;
    if (delta?.version !== 1 || !/^[a-f0-9]{64}$/.test(delta.base)) {
      throw new Error('Saved conversation changes cannot be read.');
    }
    return delta;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function readStoredThread(file: string, id: string): LoadedThread {
  const bytes = readHistoryBytes(file, THREAD_SNAPSHOT_MAX_BYTES);
  const value = threadSnapshot(parseHistory(bytes), id);
  const base = fullBase(bytes, value.state.items);
  if (!base) return { value };
  const delta = readHistoryDelta(file);
  // A full replacement committed before an older tail could be retired. Its digest owns the commit.
  if (delta?.base !== base.key) return { value, base };
  const tail = threadSnapshot(delta.value, id);
  const tailBytes = Buffer.byteLength(JSON.stringify(tail));
  const separator = base.items.length && tail.state.items.length ? 1 : 0;
  if (base.bytes + separator + tailBytes > THREAD_SNAPSHOT_MAX_BYTES) throw new Error(HISTORY_LIMIT_MESSAGE);
  return { value: { ...tail, state: { ...tail.state, items: [...base.items, ...tail.state.items] } }, base };
}

export function readThreadSnapshot(file: string, id: string): SavedThread {
  return readStoredThread(file, id).value;
}
/** Interactive archive/restore retains async I/O; only the bounded JSON parse runs in main. */
async function readThreadSnapshotAsync(file: string, id: string): Promise<SavedThread> {
  const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    const bytes = Buffer.alloc(historySize(info, THREAD_SNAPSHOT_MAX_BYTES));
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await handle.read(bytes, read, bytes.length - read, read);
      if (!bytesRead) throw new Error('Saved history changed while reading.');
      read += bytesRead;
    }
    unchangedHistory(info, await handle.stat());
    return threadSnapshot(parseHistory(bytes), id);
  } finally { await handle.close(); }
}

/**
 * Serialized atomic snapshots; streamed updates coalesce, completed history survives relaunch.
 *
 * `saveNow` writes one thread at once, for an accepted or dispatched message (backlog F1). Every save carries a
 * generation, and a write never replaces a thread's file with an older generation than the one already written, so a
 * coalesced save still in flight cannot undo a message `saveNow` just recorded.
 */
export interface ThreadStorageOptions {
  durable?: boolean;
  /** Told the error when a write fails, and null once everything that failed has been written. */
  onFailure?: (message: string | null) => void;
  /** Schedules a retry. Defaults to the process timer. */
  setTimeout?: (fn: () => void, ms: number) => unknown;
}

export class ThreadStorage {
  private pending = new Map<string, { value: SavedThread; generation: number }>();
  private timer?: ReturnType<typeof setTimeout>;
  private writes: Promise<void> = Promise.resolve();
  private generation = 0;
  private written = new Map<string, number>();
  private bases = new Map<string, HistoryBase>();
  private failures = 0;
  private failure: string | null = null;
  private retryScheduled = false;
  private recovery = new Map<string, ThreadRecoveryEntry>();
  constructor(private dir: string, private options: ThreadStorageOptions = {}) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }

  /** How many threads have changes not yet on disk. */
  unsaved(): number { return this.pending.size; }

  /** The last write error, or null while saving works. */
  lastError(): string | null { return this.failure; }
  private recoveryKey(id: string, archived: boolean, backup = false, changes = false): string {
    return `${changes ? 'changes/' : backup ? 'bin/' : archived ? 'archive/' : ''}${id}`;
  }
  private reportRecovery(file: string, id: string, archived: boolean, reason?: ThreadRecoveryEntry['reason'], backup = false, changes = false): void {
    let bytes = 0;
    try { bytes = fs.lstatSync(file).size; } catch { /* retain a visible unreadable entry */ }
    const limit = changes ? DELTA_MAX_BYTES : backup ? THREAD_RECOVERY_MAX_BYTES : THREAD_SNAPSHOT_MAX_BYTES;
    const entry = { id, archived, ...(backup ? { backup: true } : {}), ...(changes ? { changes: true } : {}), bytes,
      reason: reason ?? (bytes > limit ? 'oversized' : 'unreadable') } satisfies ThreadRecoveryEntry;
    this.recovery.set(this.recoveryKey(id, archived, backup, changes), entry);
  }
  noteRecoveryBackup(id: string): void {
    if (/^[\w-]{1,80}$/.test(id)) this.reportRecovery(path.join(this.dir, '.bin-recovery', `${id}.json`), id, false, undefined, true);
  }
  recoverable(): ThreadRecoveryEntry[] { return [...this.recovery.values()].map(entry => ({ ...entry })); }
  /** Resolve only a catalogued retained record. The renderer supplies an id and location, never a path. */
  recoveryFile(id: string, archived: boolean, backup = false, changes = false): string {
    if (!/^[\w-]{1,80}$/.test(id) || (archived && backup) || (changes && (archived || backup))
      || !this.recovery.has(this.recoveryKey(id, archived, backup, changes))) throw new Error('Recovery copy not found.');
    const dir = backup ? path.join(this.dir, '.bin-recovery') : archived ? this.archiveDir() : this.dir;
    return path.join(dir, changes ? `${id}.delta.json` : `${id}.json`);
  }
  recoveryRoot(): string { return this.dir; }
  load(): SavedThread[] {
    const loaded: SavedThread[] = [];
    for (const record of this.scan()) { this.remember(record); loaded.push(record.value); }
    return loaded;
  }

  /** The Desktop startup scan runs outside Electron main, delivering each record as it is read. */
  loadInWorker(entry: string, adopt: (value: SavedThread) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(entry, { workerData: this.dir, name: 'Bimax History Scan' });
      let completed = false;
      worker.on('message', (message: HistoryLoadMessage) => {
        if (message.type === 'thread') {
          this.remember(message.record);
          adopt(message.record.value);
          worker.postMessage(null);
          return;
        }
        for (const value of message.recovery) this.recovery.set(this.recoveryKey(value.id, value.archived, value.backup, value.changes), value);
        completed = true;
        resolve();
      });
      worker.on('error', reject);
      worker.on('exit', code => { if (!completed) reject(new Error(`Conversation history scan exited (${code})`)); });
    });
  }

  private remember({ value, base }: LoadedThread): void {
    if (base) this.bases.set(value.summary.id, base);
    else this.bases.delete(value.summary.id);
  }

  *scan(): Generator<LoadedThread> {
    for (const [key, value] of this.recovery) if (!value.archived && !value.backup) this.recovery.delete(key);
    let loaded = 0;
    const names = new Set(fs.readdirSync(this.dir));
    for (const n of names) {
      if (!/^[\w-]{1,80}\.json$/.test(n)) continue;
      const file = path.join(this.dir, n), id = n.slice(0, -5);
      try {
        if (loaded >= 200) {
          this.reportRecovery(file, id, false, 'capacity');
          if (names.has(`${id}.delta.json`)) this.reportRecovery(deltaFile(file), id, false, 'capacity', false, true);
          continue;
        }
        const record = readStoredThread(file, id);
        loaded++;
        yield record;
      } catch {
        this.reportRecovery(file, id, false);
        if (names.has(`${id}.delta.json`)) this.reportRecovery(deltaFile(file), id, false, undefined, false, true);
      }
    }
    for (const n of names) {
      if (!/^[\w-]{1,80}\.delta\.json$/.test(n)) continue;
      const id = n.slice(0, -11);
      if (!names.has(`${id}.json`)) {
        this.reportRecovery(path.join(this.dir, n), id, false, undefined, false, true);
      }
    }
    // Discover oversized archived files by metadata only, even before Archived is opened.
    if (fs.existsSync(this.archiveDir())) for (const n of fs.readdirSync(this.archiveDir()).filter(n => /^[\w-]{1,80}\.json$/.test(n))) {
      const file = path.join(this.archiveDir(), n);
      try { if (fs.lstatSync(file).size > THREAD_SNAPSHOT_MAX_BYTES) this.reportRecovery(file, n.slice(0, -5), true); }
      catch { this.reportRecovery(file, n.slice(0, -5), true); }
    }
  }
  private archiveDir(): string { return path.join(this.dir, 'archive'); }

  /** How many threads are in the archive (backlog N11). */
  archivedCount(): number {
    try { return fs.readdirSync(this.archiveDir()).filter((n) => /^[\w-]+\.json$/.test(n)).length; } catch { return 0; }
  }

  /**
   * Write a thread's final state and stop saving it, because it is leaving the list (archive or Bin). A save still
   * pending or in flight, or a failed write retried later, can then never write its file again. Returns that file.
   */
  async writeFinal(value: SavedThread): Promise<string> {
    const id = value.summary.id;
    if (!/^[\w-]{1,80}$/.test(id)) throw new Error('Thread not found');
    const file = path.join(this.dir, `${id}.json`);
    const text = this.fullText(this.copy(value), file);
    // From here every save of it (pending, in flight, or retried after a failed write) is skipped when its batch runs.
    this.written.set(id, Number.MAX_SAFE_INTEGER);
    await this.writes;
    const temporary = `${file}.final.tmp`;
    await fsp.writeFile(temporary, text, { mode: 0o600 });
    await fsp.rename(temporary, file);
    this.bases.delete(id);
    this.retireDelta(file);
    return file;
  }

  /** The thread stays in the list after all (archiving or binning it failed): save it again. */
  readmit(id: string): void {
    this.written.delete(id);
    this.bases.delete(id);
  }

  /** Move a thread, with its final state, out of the list into `archive/`. Nothing is deleted. */
  async archive(value: SavedThread): Promise<void> {
    try {
      const file = await this.writeFinal(value);
      await fsp.mkdir(this.archiveDir(), { recursive: true, mode: 0o700 });
      await fsp.rename(file, path.join(this.archiveDir(), path.basename(file)));
    } catch (error) {
      this.readmit(value.summary.id);
      throw error;
    }
  }

  // Archives are full snapshots. Read one at a time off the main thread, without
  // creating a second disk index that can outlive a move to the Bin.
  async searchArchive(query: string, scope: HistoryScope) {
    const terms = historyTerms(query);
    const linked: string[] = [];
    const archived = await this.archived(Infinity, value => {
      if (!inHistoryScope(value.summary, scope)) return false;
      if (value.summary.sessionId) linked.push(value.summary.sessionId);
      return matchesHistory(value, terms, 'quick' in scope);
    });
    // Never send pending prompts, agent activity or other summary details in search results.
    const rows = archived.map(({ id, root, title, updatedAt, lastMessageAt, origin, sessionId }) =>
      ({ id, root, title, updatedAt, lastMessageAt, origin, sessionId, status: 'stopped' as const, peers: [] }));
    return { archived: rows, linked, skipped: this.recoverable().filter(item => item.archived).length };
  }

  private scans = new Map<string, Worker>();
  async searchInWorker(entry: string, query: string, scope: HistoryScope) {
    const key = 'project' in scope ? 'project' : 'quick';
    const previous = this.scans.get(key);
    if (previous) void previous.terminate();
    const worker = new Worker(entry, { workerData: { dir: this.dir, query, scope }, name: 'Bimax archive search' });
    this.scans.set(key, worker);
    try {
      return await new Promise<Awaited<ReturnType<ThreadStorage['searchArchive']>> | null>((resolve, reject) => {
        worker.once('message', ({ result, recovery }) => {
          if (worker !== this.scans.get(key)) { resolve(null); return; }
          for (const [id, entry] of this.recovery) if (entry.archived) this.recovery.delete(id);
          for (const entry of recovery) this.recovery.set(this.recoveryKey(entry.id, true), entry);
          resolve(result);
        });
        worker.once('error', reject);
        worker.once('exit', () => resolve(null));
      });
    } finally {
      if (this.scans.get(key) === worker) this.scans.delete(key);
    }
  }

  /** Archived threads, most recently archived first, without their conversations. */
  async archived(limit = 100, include?: (value: SavedThread) => boolean): Promise<ThreadSummary[]> {
    const names = await fsp.readdir(this.archiveDir()).catch(error => {
      if (error.code === 'ENOENT') return [] as string[];
      throw error;
    });
    const files: { file: string; name: string; mtimeMs: number }[] = [];
    for (const n of names) {
      if (!/^[\w-]{1,80}\.json$/.test(n)) continue;
      const file = path.join(this.archiveDir(), n);
      const stat = await fsp.lstat(file).catch(() => null);
      if (!stat) continue;
      if (!stat.isFile() || stat.size > THREAD_SNAPSHOT_MAX_BYTES) {
        this.reportRecovery(file, n.slice(0, -5), true);
        continue;
      }
      files.push({ file, name: n, mtimeMs: stat.mtimeMs });
    }
    const newest = files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
    const out: ThreadSummary[] = [];
    for (const { file, name } of newest) {
      try {
        const value = await readThreadSnapshotAsync(file, name.slice(0, -5));
        if (value?.summary && `${value.summary.id}.json` === name && (!include || include(value))) out.push({ ...value.summary, status: 'stopped', peers: [] });
        this.recovery.delete(this.recoveryKey(name.slice(0, -5), true));
      } catch { this.reportRecovery(file, name.slice(0, -5), true); }
    }
    return out;
  }

  /** An archived thread's file, for moving it to the Bin. */
  archivedFile(id: string): string {
    const file = path.join(this.archiveDir(), `${id}.json`);
    if (!/^[\w-]{1,80}$/.test(id) || !fs.existsSync(file)) throw new Error('That archived thread was not found.');
    return file;
  }

  async archivedSummary(id: string): Promise<ThreadSummary> {
    return (await readThreadSnapshotAsync(this.archivedFile(id), id)).summary;
  }

  /** Move an archived thread back into the list's folder and return it. */
  async unarchive(id: string, scope?: HistoryScope, beforeMove?: () => void): Promise<SavedThread> {
    const source = this.archivedFile(id);
    const value = await readThreadSnapshotAsync(source, id);
    if (!value?.summary || value.summary.id !== id || !Array.isArray(value.state?.items)) throw new Error('That archived thread cannot be read.');
    if (scope && !inHistoryScope(value.summary, scope)) throw new Error('This chat belongs to another workspace.');
    const target = path.join(this.dir, `${id}.json`);
    if (fs.existsSync(target)) throw new Error('That thread is already in the list.');
    beforeMove?.();
    await fsp.rename(source, target);
    this.readmit(id);
    return value;
  }

  private copy(value: SavedThread): SavedThread {
    return { summary: { ...value.summary }, state: value.state, reviewBeforeDispatch: value.reviewBeforeDispatch, ...(value.inputs ? { inputs: value.inputs.map((input) => ({ ...input })) } : {}) };
  }

  private text(value: SavedThread): string {
    if (this.requiresRecovery(value.summary.id)) throw new Error('Export the recovery copy before replacing this unreadable saved conversation.');
    // Secrets entered in approval dialogs are never stored in this transcript snapshot.
    const text = JSON.stringify({ ...value, state: { ...value.state, request: null } });
    if (Buffer.byteLength(text, 'utf8') > THREAD_SNAPSHOT_MAX_BYTES) throw new Error(HISTORY_LIMIT_MESSAGE);
    return text;
  }

  private requiresRecovery(id: string): boolean {
    return this.recovery.has(this.recoveryKey(id, false)) || this.recovery.has(this.recoveryKey(id, false, false, true));
  }

  private fullText(value: SavedThread, file: string): string {
    const text = this.text(value);
    const delta = readHistoryDelta(file);
    // Even a byte-identical logical rewrite must invalidate a previously published delta.
    // Swapping the keys gives it a different digest without adding bytes at the history limit.
    if (delta && digest(text) === delta.base) {
      return JSON.stringify({ state: { ...value.state, request: null }, summary: value.summary, inputs: value.inputs, reviewBeforeDispatch: value.reviewBeforeDispatch });
    }
    return text;
  }

  private prepare(value: SavedThread, file: string): SnapshotWrite {
    const id = value.summary.id;
    const base = this.bases.get(id);
    const items = value.state.items;
    if (base && !this.requiresRecovery(id) && items.length >= base.items.length
      && base.items.every((item, index) => item === items[index])) {
      const tail = { ...value, state: { ...value.state, items: items.slice(base.items.length), request: null } };
      const text = JSON.stringify({ version: 1, base: base.key, value: tail } satisfies HistoryDelta);
      if (Buffer.byteLength(text) <= DELTA_MAX_BYTES) {
        const separator = base.items.length && tail.state.items.length ? 1 : 0;
        if (base.bytes + separator + Buffer.byteLength(JSON.stringify(tail)) > THREAD_SNAPSHOT_MAX_BYTES)
          throw new Error(HISTORY_LIMIT_MESSAGE);
        return { file: deltaFile(file), text, full: false };
      }
    }
    const text = this.fullText(value, file);
    return { file, text, full: true, base: fullBase(text, items) };
  }

  private retireDelta(file: string): void {
    // A stale delta is fenced by its base digest even when cleanup fails or the app exits here.
    try { fs.rmSync(deltaFile(file), { force: true }); } catch { /* retried after the next full write */ }
  }

  private commit(id: string, generation: number, temporary: string, write: SnapshotWrite): void {
    fs.renameSync(temporary, write.file);
    this.written.set(id, generation);
    if (write.full) {
      if (write.base) this.bases.set(id, write.base); else this.bases.delete(id);
      this.retireDelta(write.file);
    }
  }

  save(value: SavedThread): void {
    this.pending.set(value.summary.id, { value: this.copy(value), generation: ++this.generation });
    if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, this.bases.has(value.summary.id) ? 180 : 500);
  }

  /** Write this thread now, synchronously. Supersedes its pending coalesced save. */
  saveNow(value: SavedThread): void {
    const generation = ++this.generation;
    const file = path.join(this.dir, `${value.summary.id}.json`);
    const write = this.prepare(this.copy(value), file);
    const temporary = `${write.file}.${generation}.tmp`;
    try {
      fs.writeFileSync(temporary, write.text, { mode: 0o600, flush: this.options.durable });
      this.commit(value.summary.id, generation, temporary, write);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    const pending = this.pending.get(value.summary.id);
    if (pending && pending.generation < generation) this.pending.delete(value.summary.id);
  }
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const batch = [...this.pending.values()]; this.pending.clear();
    // One failed write used to reject this chain for good, so no later save ever ran, even after the disk was fixed
    // (backlog F12, T05). A failure now stays inside its batch: the thread goes back to pending and is retried.
    this.writes = this.writes.then(async () => {
      let failed: string | null = null;
      for (const entry of batch) {
        const { value, generation } = entry;
        const id = value.summary.id;
        if ((this.written.get(id) ?? 0) > generation) continue;
        const file = path.join(this.dir, `${id}.json`);
        let temporary: string | undefined;
        try {
          const write = this.prepare(value, file);
          temporary = `${write.file}.${generation}.tmp`;
          await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
          await fsp.writeFile(temporary, write.text, { mode: 0o600, flush: this.options.durable });
          // A newer saveNow may have landed while this was being written: never replace it with older state.
          if ((this.written.get(id) ?? 0) > generation) { await fsp.rm(temporary, { force: true }); continue; }
          // The generation check and replacement must share one main-event-loop turn. An async
          // rename can finish AFTER saveNow has committed a newer generation and erase its input.
          // Only the metadata replacement is synchronous; preparing/writing snapshot bytes stays async.
          this.commit(id, generation, temporary, write);
        } catch (error) {
          failed = (error as Error).message;
          if (temporary) await fsp.rm(temporary, { force: true }).catch(() => undefined);
          const newer = this.pending.get(id);
          if (!newer || newer.generation < generation) this.pending.set(id, entry);
        }
      }
      this.settle(failed);
    });
    return this.writes;
  }

  /** After a batch: on failure, say so and retry with a growing delay (at most 30 seconds); on recovery, say that. */
  private settle(failed: string | null): void {
    if (failed) {
      this.failures++;
      this.failure = failed;
      this.options.onFailure?.(failed);
      if (this.retryScheduled) return;
      this.retryScheduled = true;
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.failures - 1, 5));
      const schedule = this.options.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
      schedule(() => { this.retryScheduled = false; void this.flush(); }, delay);
      return;
    }
    if (this.failure && !this.pending.size) {
      this.failures = 0;
      this.failure = null;
      this.options.onFailure?.(null);
    }
  }
}
