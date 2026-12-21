import { scheduledJob, type IndexHandoff } from '../engine/job.client';
import { tokenize } from './bm25';
import { stateDir } from '../utils/state.dir';
import type { reportCapability } from '../core/capability.status';
/**
 * The semantic code index — retrieval over the repository's own source.
 *
 * ## Why this exists when grep and the code graph already do
 *
 * Grep (and GrepTool) is exact-token retrieval: it finds "RRF_K" and it will never find "where
 * ranks from two retrievers are combined" unless the comment happens to contain those words. The
 * code graph answers structural questions (callers, dependencies) but not meaning questions. The
 * one query class nothing in the engine could answer was "where is this *behaviour* implemented,
 * phrased the way a person would phrase it" — which is also the query class a user actually types
 * when they don't already know the codebase.
 *
 * This is the same four-stage pipeline the memory store runs (chunk → BM25 ∥ dense → RRF →
 * rerank), pointed at code instead of notes. Two things are different, and both are load-bearing:
 *
 *   1. **Chunks are symbol-shaped with contextual headers.** Each chunk is a window of source
 *      lines that begins at a declaration boundary where possible, and every chunk's text is
 *      prefixed with `path :: kind name (lines)`. The header rides into BOTH retrievers: BM25
 *      indexes the path and symbol tokens (contextual BM25), and the embedding averages them in
 *      (contextual embeddings) — a bare function body embeds as slightly-about everything it
 *      touches and strongly about nothing, which is the exact failure mode the memory pipeline's
 *      chunker exists to prevent, restated for code.
 *   2. **Sync is incremental and bounded.** A manifest of mtime, size, ctime and a content hash
 *      per file decides what re-indexes; each sync processes a bounded batch so a first run over a large repo trickles
 *      in over several turns instead of blocking boot behind hundreds of embedding calls. With no
 *      API key the chunks still index — BM25 over path+symbol+body — and gain vectors the moment
 *      a key exists (backfill), the same honest degradation as memory.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { openSqlite } from '../core/sqlite';
import { fileEvidence, versionOfBytes, type EvidenceSpan } from '../context/evidence';
import { readEvidenceFile } from '../core/workflow.evidence';
import { loadCompiler } from '../utils/compiler';
import type { VectorDocument } from './vector.store';
import { SqliteCodeVectorStore } from './sqlite.code.store';
import type { EmbeddingBackend } from './embeddings';
import type { Reranker } from './rerank';
import { Logger } from '../utils/logger';

/** Directories never worth indexing. Matched by basename anywhere in the tree. */
const IGNORED_DIRS = new Set([
  '.git', '.hg', '.svn', '.bimax', '.breakglass', 'node_modules', 'dist', 'build', 'coverage',
  '.cache', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', 'out',
  // Build output for the ecosystems the set above missed. `target` is the expensive one: Rust puts
  // its entire build tree there and fills it with .rs files, which ARE in SOURCE_EXTENSIONS. On a
  // real Rust project (measured: 14,286 files under target/ against 2,279 real sources) the walk
  // spends its whole budget on artifacts, the event loop starves, the protocol heartbeat stops, and
  // the desktop supervisor SIGKILLs the engine as "unresponsive" — forever, because the index never
  // gets far enough to finish. Indexing generated code was never useful; here it was fatal.
  'target', '.next', '.nuxt', '.svelte-kit', '.parcel-cache', '.turbo', '.angular',
  'Pods', 'DerivedData', '.build', '.gradle', 'obj', 'bin',
  'vendor', '.terraform', '.tox', 'site-packages', '.egg-info',
]);

/**
 * How long one indexing slice may hold the event loop before yielding.
 *
 * Not a throughput tuning knob — a liveness floor. The engine's protocol heartbeat is a 3s timer,
 * and the desktop supervisor kills an engine that goes 20s without one. 250ms leaves that beat an
 * order of magnitude of headroom, so a slice cannot swallow one even when the next file costs far
 * more than the average. The check runs after each file, so the true worst case is this budget
 * plus one file.
 */
const SLICE_BUDGET_MS = 250;

/**
 * Above this many indexable source files, the semantic index does not run at all.
 *
 * MEASURED 2026-09-06 on a 39,628-source-file repo: the first `sync()` left the engine silent for
 * **38.4 seconds** in one stretch. The desktop supervisor kills an engine after 20s without a
 * protocol heartbeat, so it was SIGKILLed at 25s, restarted, and blocked again — 30 crash records
 * over three days, every one at the same 25s mark. The index could never finish, so it never got
 * cheaper, so the loop never ended. The app was unusable on the repo, and the reported symptom was
 * "Bimax hit a problem", which names nothing.
 *
 * A cap is the honest fix for a first pass that cannot fit inside the liveness budget. Refusing to
 * start is recoverable and legible; being killed mid-write forever is neither. Raise it with
 * BIMAX_CODE_INDEX_MAX_FILES once indexing can be interrupted, or set BIMAX_CODE_INDEX=0 to opt out
 * entirely.
 */
const MAX_INDEXABLE_FILES = Math.max(0, Number(process.env.BIMAX_CODE_INDEX_MAX_FILES ?? 12_000));

const SOURCE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java',
  '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php', '.swift', '.kt',
]);

/** Above this a "source" file is generated/minified output; indexing it is noise. */
const MAX_FILE_BYTES = 200_000;

// Both Git paths and persisted chunk IDs need checking. A directory that
// was inside the project at index time can be a link by the next lookup.
async function readSource(root: string, rel: string): Promise<Buffer> {
  const file = path.resolve(root, rel);
  if (!rel || path.isAbsolute(rel) || rel.split('/').includes('..') ||
      path.relative(root, file).split(path.sep).join('/') !== rel) throw new Error('Invalid indexed path');
  return readEvidenceFile(file, undefined, MAX_FILE_BYTES, { requireCanonicalPath: true });
}
const CHUNK_LINES = 80;
const CHUNK_OVERLAP_LINES = 10;

export interface CodeIndexOptions {
  root?: string;
  report?: typeof reportCapability;
  /** A service reader may only adopt published snapshots, never sync or repair them. */
  snapshotOnly?: boolean;
  /** Serialize local syncs across Thread workers that already use the same store. */
  coordinateWrites?: boolean;
  /** Join an overlapping scan of the primary desktop checkout, under the same scheduler. */
  shareIndex?: boolean;
  /** SQLite index file. One path below the memory dir keeps everything in .breakglass together. */
  storePath?: string;
  maxVectors?: number;
  /** Hard disk ceiling for the index (default 512 MB); past it, syncs store nothing new. */
  maxIndexBytes?: number;
  /** Cosine floor for dense-only candidates; below it the semantic stage abstains. */
  minDenseScore?: number;
  /** A/B switch for the contextual-header technique; the benchmark measures both positions. */
  contextualHeaders?: boolean;
  /** Optional graph expansion attached to the top hits (see HitExpander). */
  expandHit?: HitExpander;
  /** Evaluation/test seam for excluding fixture definitions from the indexed corpus. */
  excludePath?: (relativePath: string) => boolean;
  /** Override {@link SLICE_BUDGET_MS}. 0 commits and yields after every file. */
  sliceBudgetMs?: number;
  /** Override the file ceiling (BIMAX_CODE_INDEX_MAX_FILES, default 12,000). Tests use a small one. */
  maxFiles?: number;
}

export interface CodeHit {
  path: string;
  startLine: number;
  endLine: number;
  symbol: string;
  text: string;
  /**
   * Graph-adjacent symbols (callers/callees in other files), attached by the optional expander.
   * This is the fusion step no rival welds: the vector index finds WHERE by meaning, the code
   * graph answers WHO CARES by structure — retrieval returns both in one result.
   */
  related?: string[];
  /** The hit as evidence: its file, the indexed version checked against the file's bytes when admitted, its lines. */
  evidence?: EvidenceSpan;
}

/**
 * Expands a retrieved hit with structural neighbours. Injected by the container (which owns the
 * graph store); injected rather than imported so the index stays graph-optional and testable.
 */
export type HitExpander = (hit: CodeHit) => Promise<string[]>;

interface Manifest {
  /**
   * mtime, size, ctime and a hash of the bytes when indexed, and `i`, the indexed files this one imports. `c`, `h` and
   * `i` are absent in older manifests.
   */
  [relPath: string]: { m: number; s: number; c?: number; h?: string; i?: string[]; layout?: string };
}

/** How an import specifier may name a file: as written, with a source extension, or as a directory's index. */
const IMPORT_SUFFIXES = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.py', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/__init__.py'];
/** Relative imports in TypeScript and JavaScript: import … from, export … from, side-effect import, require, import(). */
const JS_IMPORT = /(?:\bimport\s+(?:[^'";]*?\s+from\s+)?|\bexport\s+[^'";]*?\s+from\s+|\brequire\(\s*|\bimport\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
/** Relative imports in Python: from .module import name, from .. import module. */
const PY_IMPORT = /^[ \t]*from[ \t]+(\.+)([\w.]*)[ \t]+import[ \t]+([\w*, ()]+)/gm;

/**
 * The indexed files `rel` imports, resolved from its relative import specifiers against `known`, the indexed files.
 * Package imports are not followed: they are not this repository's files.
 */
export function importedFiles(rel: string, source: string, known: ReadonlySet<string>): string[] {
  const dir = path.posix.dirname(rel);
  const found = new Set<string>();
  const resolve = (target: string): void => {
    for (const base of new Set([target, target.replace(/\.(?:js|jsx|mjs|cjs)$/, '')])) {
      for (const suffix of IMPORT_SUFFIXES) {
        const candidate = `${base}${suffix}`;
        if (candidate !== rel && known.has(candidate)) { found.add(candidate); return; }
      }
    }
  };
  for (const match of source.matchAll(JS_IMPORT)) resolve(path.posix.normalize(path.posix.join(dir, match[1])));
  if (rel.endsWith('.py')) {
    for (const match of source.matchAll(PY_IMPORT)) {
      let base = dir;
      for (let up = 1; up < match[1].length; up++) base = path.posix.dirname(base);
      if (match[2]) resolve(path.posix.join(base, ...match[2].split('.')));
      else for (const name of match[3].replace(/[()]/g, '').split(',').map((n) => n.trim().split(/\s+/)[0]).filter(Boolean)) resolve(path.posix.join(base, name));
    }
  }
  return [...found].sort();
}

/**
 * Declaration-boundary detection without a grammar. Tree-sitter grammars are per-language
 * dependencies this engine does not carry for its own languages; a conservative regex over the
 * few declaration shapes that matter for chunk *boundaries* is enough — mis-detection costs a
 * slightly ragged chunk edge, never a wrong index entry, because the id is line-based.
 */
const DECLARATION = /^\s{0,2}(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:(?:function\s*\*?\s*([A-Za-z_$][\w$]*))|(?:class\s+([A-Za-z_$][\w$]*))|(?:interface\s+([A-Za-z_$][\w$]*))|(?:type\s+([A-Za-z_$][\w$]*)\s*=)|(?:enum\s+([A-Za-z_$][\w$]*))|(?:const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>))|(?:(?:async\s+)?def\s+([A-Za-z_][\w]*))|(?:struct\s+([A-Za-z_][\w]*))|(?:fn\s+([A-Za-z_][\w]*))|(?:func\s+([A-Za-z_][\w]*)))/;

function declarationName(line: string): string | null {
  const m = DECLARATION.exec(line);
  if (!m) return null;
  for (const g of m.slice(1)) if (g) return g;
  return null;
}

// A direct call in a selected excerpt is a useful navigation hint, never
// proof that a particular implementation runs. Resolve only named local
// imports against the full index before filtering to the observed files.
function calledSibling(file: string, text: string, lo: number, hi: number,
  known: ReadonlySet<string>, candidates: ReadonlySet<string>) {
  if (!/\.[cm]?[jt]sx?$/.test(file)) return undefined;
  try {
    const ts = loadCompiler();
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    if ((source as typeof source & {parseDiagnostics?: unknown[]}).parseDiagnostics?.length) return undefined;
    const imports = new Map<string, {file: string; name: string}>();
    for (const stmt of source.statements) {
      if (!ts.isImportDeclaration(stmt) || stmt.importClause?.isTypeOnly) continue;
      const bindings = stmt.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const [target] = importedFiles(file, stmt.getText(source), known);
      if (!target || !candidates.has(target) || path.posix.dirname(file) !== path.posix.dirname(target)) continue;
      for (const e of bindings.elements) {
        if (!e.isTypeOnly) imports.set(e.name.text, {file: target, name: (e.propertyName ?? e.name).text});
      }
    }
    if (!imports.size) return undefined;
    const offsets = source.getLineStarts();
    const start = offsets[lo], end = offsets[hi] ?? text.length;
    function visit(node: import('typescript').Node): {file: string; name: string} | undefined {
      if (node.end <= start || node.pos >= end) return undefined;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const at = node.expression.getStart(source);
        const hit = imports.get(node.expression.text);
        if (hit && at >= start && at < end) return hit;
      }
      return ts.forEachChild(node, visit);
    }
    return visit(source);
  } catch { return undefined; } // Unparseable source still gets normal directory sampling.
}

export class CodeIndex {
  private readonly report?: typeof reportCapability;
  private readonly snapshotOnly: boolean;
  private readerIdentity?: string;
  private readonly root: string;
  private readonly store: SqliteCodeVectorStore;
  private closed = false;
  close(): void { this.closed = true; this.store.close(); }
  private readonly contextualHeaders: boolean;
  // Version per file so interrupted migrations resume under the normal sync budget.
  private get layout(): string { return this.contextualHeaders ? '2-header' : '2-plain'; }
  private readonly expandHit?: HitExpander;
  private readonly excludePath?: (relativePath: string) => boolean;
  private readonly sliceBudgetMs: number;
  private readonly manifestPath: string;
  private readonly storePath: string;
  private readonly writerPath?: string;
  private readonly shareIndex: boolean;
  private manifestVersion?: string;
  private readonly invalidated = new Set<string>();
  private manifest: Manifest | null = null;
  private inventory?: { root: string; paths: Set<string> };
  private syncFlight: Promise<{ indexed: number; removed: number; pending: number }> | null = null;
  private pendingFiles: number | null = null;
  private readonly maxFiles: number;
  /**
   * Set when the project had more indexable files than the ceiling: the index then covers the
   * `indexed` prioritized sources out of `total` files, and says so wherever results are shown.
   */
  private focus = '';
  private partial: { indexed: number; total: number } | null = null;
  private reportIndex(reason: string, ready = false): void {
    this.report?.({ id: `code-index:${this.root}`, label: 'Code index', state: ready ? 'ready' : 'degraded',
      reason, impact: ready ? 'Index coverage is current.' : 'Search results are incomplete; absence from results does not prove absence from the project.',
      action: ready ? '' : 'Use file search for exact tokens. Further searches retry indexing.' });
  }
  coverage(): { syncing: boolean; pending: number | null; partial: { indexed: number; total: number } | null } {
    return { syncing: this.syncFlight !== null, pending: this.pendingFiles, partial: this.partial };
  }

  constructor(embeddings: EmbeddingBackend | null, reranker: Reranker | null = null, options: CodeIndexOptions = {}) {
    this.snapshotOnly = !!options.snapshotOnly;
    if (!this.snapshotOnly) {
      // Standalone indexes need their original notices, but a snapshot reader
      // must never initialize the Thread event bus. The offline evaluator
      // installs tsx/cjs, which only resolves TypeScript through require.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      this.report = options.report ?? (require('../core/capability.status') as typeof import('../core/capability.status')).reportCapability;
    }
    this.root = path.resolve(options.root ?? process.cwd());
    this.contextualHeaders = options.contextualHeaders ?? true;
    this.expandHit = options.expandHit;
    this.excludePath = options.excludePath;
    this.sliceBudgetMs = Math.max(0, options.sliceBudgetMs ?? SLICE_BUDGET_MS);
    this.maxFiles = Math.max(0, options.maxFiles ?? MAX_INDEXABLE_FILES);
    const storePath = options.storePath ?? path.join(stateDir('.breakglass', this.root), 'memory', 'code-index.db');
    // Per-STORE manifest: deriving it from the directory would make two indexes over the same
    // root (a benchmark's lexical/hybrid pair, or a future second space) share one manifest and
    // silently skip each other's files.
    this.storePath = storePath;
    this.manifestPath = `${storePath}.manifest.json`;
    // Remote embedding requests must never hold the local writer reservation.
    if (options.coordinateWrites && !embeddings) this.writerPath = storePath + '.writer';
    this.shareIndex = !!(this.writerPath && options.shareIndex && !reranker && !options.storePath && !options.excludePath);
    // SQLite-backed: texts in FTS5, int8 vectors in BLOBs, ~100 resident bytes per document.
    // The JSON VectorStore keeps every text and float vector in RAM — right for 500 memories,
    // wrong for a codebase (see sqlite.code.store.ts for the full ledger).
    this.store = new SqliteCodeVectorStore(embeddings, reranker, {
      storePath,
      deferOpen: !!this.writerPath || this.snapshotOnly,
      maxVectors: options.maxVectors ?? 150_000,
      maxIndexBytes: options.maxIndexBytes,
      minDenseScore: options.minDenseScore,
    });
  }

  stats() {
    return this.store.stats();
  }

  /**
   * Bring the index up to date, bounded. Returns { indexed, pending } so a caller can report
   * progress; run repeatedly (boot, or /retrieval-style commands) to drain a large backlog.
   */
  /** Set when the repo was too large to index; surfaced so a UI can explain the absence. */
  oversized = 0;

  // Keep recent work as the anchor. Use a bounded portion of the ceiling for
  // direct dependencies and matching filenames, including on a cold index.
  private async prioritize<T extends { rel: string; mtimeMs: number; size: number; ctimeMs: number }>(
    root: string, files: T[], focus: string,
  ): Promise<T[]> {
    files.sort((a,b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
    if (this.maxFiles === 1) return files.slice(0, 1);
    const known = new Set(files.map(f => f.rel));
    const terms = new Set(tokenize(focus.slice(0, 2048)));
    const matches = (file: T) => terms.size ? new Set(tokenize(path.basename(file.rel, path.extname(file.rel)))
      .filter(t => terms.has(t))).size : 0;
    const byName = files.map(file => ({ file, score: matches(file) })).filter(item => item.score)
      .sort((a,b) => b.score - a.score).map(item => item.file);
    const anchors = files.slice(0, Math.floor(this.maxFiles / 2));
    const dependencies = new Map<string, number>();
    const seeds = new Set([...anchors.slice(0, 12), ...byName.slice(0, 4)]);
    for (const f of seeds) {
      const entry = this.manifest![f.rel];
      try {
        const imports = entry?.i && entry.c === f.ctimeMs && entry.m === f.mtimeMs && entry.s === f.size
          ? entry.i : importedFiles(f.rel, (await readSource(root, f.rel)).toString('utf8'), known);
        for (const rel of imports) dependencies.set(rel, (dependencies.get(rel) ?? 0) + 1);
      } catch { /* A deleted or inaccessible source cannot nominate dependencies. */ }
    }
    const linked = files.filter(f => dependencies.has(f.rel))
      .sort((a,b) => dependencies.get(b.rel)! - dependencies.get(a.rel)!);
    const picked = new Set(anchors);
    for (let i = 0; picked.size < this.maxFiles && (i < byName.length || i < linked.length); i++) {
      if (byName[i]) picked.add(byName[i]);
      if (linked[i] && picked.size < this.maxFiles) picked.add(linked[i]);
    }
    for (const f of files) {
      if (picked.size >= this.maxFiles) break;
      picked.add(f);
    }
    return [...picked];
  }

  async sync(budgetFiles: number = 200, signal?: AbortSignal): Promise<{ indexed: number; removed: number; pending: number }> {
    if (this.closed || this.snapshotOnly) throw new Error('Code index cannot sync');
    if (this.syncFlight) return this.syncFlight;
    const focus = this.focus;
    const handoff: IndexHandoff | undefined = this.shareIndex ? {} : undefined;
    this.syncFlight = scheduledJob('index', async () => {
      if (handoff?.revision && !this.invalidated.size && await this.openRevision(handoff.revision).catch(() => false)) {
        return { indexed: 0, removed: 0, pending: 0 };
      }
      signal?.throwIfAborted();
      return this.performSync(budgetFiles, focus, signal, handoff);
    }, signal, handoff).finally(() => { this.syncFlight = null; });
    return this.syncFlight;
  }

  // A separate, empty SQLite file provides an OS-backed lock across worker heaps. Never
  // hold a transaction on the search database across awaits. Closing the handle (including
  // on worker exit) releases the reservation without stale pid files or lease stealing.
  private async reserveWriter(file: string) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const lock = openSqlite(file);
    if (!lock) throw new Error('Code index writer reservation unavailable');
    try {
      lock.exec('PRAGMA busy_timeout = 0');
      const start = performance.now();
      const deadline = start + 10_000;
      for (;;) {
        if (this.closed) throw new Error('Code index closed');
        try {
          lock.exec('BEGIN IMMEDIATE');
          return lock;
        } catch (err) {
          const now = performance.now();
          if (!/database is locked|SQLITE_BUSY/i.test(String(err)) || now >= deadline) throw err;
          // Simultaneous boots used to wake in lockstep at 10, 30, 70, 150, 310...
          // ms. Jitter short handoffs and back off only for a long-running sync.
          const interval = now - start < 1000 ? 8 : 80;
          const wait = Math.min(deadline - now, interval * (1 + Math.random()));
          await new Promise(resolve => setTimeout(resolve, wait));
        }
      }
    } catch (err) {
      lock.close();
      throw err;
    }
  }

  private async manifestStamp(): Promise<string | undefined> {
    const stat = await fs.stat(this.manifestPath, { bigint: true }).catch(() => undefined);
    return stat && [stat.dev, stat.ino, stat.ctimeNs, stat.size].join('/');
  }

  // Only complete primary-root lexical indexes participate. Include the directory
  // and database identities so replacing a checkout at the same path revokes it.
  private async snapshotIdentity(): Promise<string> {
    const db = this.storePath;
    const [root, store, stamp] = await Promise.all([
      fs.stat(this.root, { bigint: true }), fs.lstat(db, { bigint: true }), this.manifestStamp(),
    ]);
    if (!stamp || !store.isFile() || store.nlink !== 1n || await fs.realpath(db) !== db) throw Error('Unsafe snapshot');
    await Promise.all(['-wal', '-shm', '-journal'].map(async suffix => {
      const sidecar = await fs.lstat(db + suffix).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (sidecar && (!sidecar.isFile() || sidecar.nlink !== 1)) throw Error('Unsafe snapshot sidecar');
    }));
    return [this.root, root.dev, root.ino, store.dev, store.ino, stamp].join('\0');
  }

  async publishedRevision(): Promise<string | null> {
    return this.syncFlight ? null : this.completeRevision();
  }

  private async completeRevision(): Promise<string | null> {
    const manifest = this.manifest;
    if (this.closed || !manifest || this.invalidated.size || this.pendingFiles !== 0 || this.partial ||
        !this.inventory || this.inventory.paths.size !== Object.keys(manifest).length ||
        !this.manifestVersion || this.manifestVersion !== await this.manifestStamp()) return null;
    const identity = await this.snapshotIdentity();
    return createHash('sha256').update(identity).update(JSON.stringify(manifest)).digest('hex');
  }

  async adoptRevision(revision: string): Promise<boolean> {
    if (this.closed || this.syncFlight || this.invalidated.size || (!this.snapshotOnly && !this.writerPath)) return false;
    // The writer's own first search may be waiting on its warmup. Closing
    // the last writer here would checkpoint the WAL while peers open it.
    if (!this.snapshotOnly && this.store.available() && !this.readerIdentity &&
        await this.publishedRevision() === revision) return !this.closed && !this.syncFlight;
    return this.openRevision(revision);
  }

  private async openRevision(revision: string): Promise<boolean> {
    const flight = this.syncFlight;
    const identity = await this.snapshotIdentity();
    const bytes = await readEvidenceFile(this.manifestPath, undefined, 16 * 1024 * 1024, { requireCanonicalPath: true });
    if (createHash('sha256').update(identity).update(bytes).digest('hex') !== revision) return false;
    const manifest: Manifest = JSON.parse(bytes.toString('utf8'));
    const paths = Object.keys(manifest);
    if ((this.maxFiles && paths.length > this.maxFiles) || paths.some(rel =>
      manifest[rel].layout !== this.layout || !manifest[rel].h || !Array.isArray(manifest[rel].i))) return false;
    const stamp = await this.manifestStamp();
    if (!stamp || identity !== await this.snapshotIdentity() || this.closed || this.syncFlight !== flight || this.invalidated.size) return false;
    if (this.readerIdentity !== identity) this.store.close();
    this.store.openReader();
    this.readerIdentity = identity;
    this.manifest = manifest;
    this.manifestVersion = stamp;
    this.inventory = { root: this.root, paths: new Set(paths) };
    this.oversized = 0;
    this.partial = null;
    this.pendingFiles = 0;
    this.reportIndex('Index synchronization completed.', true);
    return true;
  }

  /** A concurrent SQLite commit, manifest publication or stale source invalidates the comparison. */
  async compareRevision(revision: string, query: string, limit: number, prefix?: string): Promise<CodeHit[] | null> {
    if (!this.snapshotOnly || !await this.adoptRevision(revision)) return null;
    const version = this.store.dataVersion();
    const hits = await this.search(query, limit, prefix, 'lexical');
    if (this.readerIdentity !== await this.snapshotIdentity() || version !== this.store.dataVersion() ||
        hits.some(hit => hit.evidence?.sourceVersion !== 'sha256:' + this.manifest?.[hit.path]?.h)) return null;
    return hits;
  }

  private async performSync(budgetFiles: number, focus: string, signal?: AbortSignal, handoff?: IndexHandoff): Promise<{ indexed: number; removed: number; pending: number }> {
    let writer;
    try {
      if (this.writerPath) {
        writer = await this.reserveWriter(this.writerPath);
        // Switching journal mode and creating the FTS tables are writes too.
        if (this.closed) throw new Error('Code index closed');
        this.readerIdentity = undefined;
        this.store.open();
        this.store.fillWords();
      }
      if (!this.store.available()) throw new Error('Code index storage unavailable');
      if (writer) {
        // Another Thread may have published while we waited. Keep the in-memory
        // manifest on the normal single-Thread path when the file is unchanged.
        const version = await this.manifestStamp();
        if (!version || version !== this.manifestVersion) this.manifest = await this.readManifest();
        this.manifestVersion = version;
      }
      await this.loadManifest();
      const root = await fs.realpath(this.root);
      if (handoff?.publish) handoff.scanStart = process.hrtime.bigint();
      let files = await this.walkSources(root);

      // Too many files to index in one engine without starving its heartbeat (a 39,476-file repo
      // once held the event loop 38s in synchronous SQLite and the supervisor killed it, forever).
      // This used to SKIP the index outright, which left the biggest projects — the ones that need
      // search most — with none. Prioritize recent sources and dependencies up to the ceiling instead,
      // and report the coverage honestly wherever results appear: a miss is then not proof.
      // (Applies whenever the repo is oversized, not only on a cold index — see the crash note.)
      const inventory = files;
      this.partial = null;
      this.oversized = 0;
      if (this.maxFiles > 0 && files.length > this.maxFiles) {
        const total = files.length;
        files = await this.prioritize(root, files, focus);
        this.partial = { indexed: files.length, total };
        this.oversized = total;
        Logger.warn(
          `[CodeIndex] ${total} indexable source files exceed the ${this.maxFiles} ceiling; indexing the `
          + `${this.maxFiles} recent and relevant sources. Raise BIMAX_CODE_INDEX_MAX_FILES to cover more, or open a `
          + `narrower folder.`,
        );
      }

      let removed = 0;

      // Deleted/renamed files first: their chunks are pure noise in every future search.
      const known = new Set(files.map((f) => f.rel));
      this.inventory = { root, paths: known };
      for (const rel of this.invalidated) if (!known.has(rel)) this.invalidated.delete(rel);
      for (const rel of Object.keys(this.manifest!)) {
        if (!known.has(rel)) {
          await this.store.deleteWhere((d) => d.tags.includes(fileTag(rel)));
          delete this.manifest![rel];
          removed += 1;
        }
      }

      const importTargets = this.partial ? new Set(inventory.map(f => f.rel)) : known;
      // mtime and size decide cheaply, as before. When both match but ctime moved, the bytes are hashed:
      // a rewrite that put the old mtime and size back kept serving the old chunks (record 47, A01).
      // ctime also moves without a content change (chmod, xattrs, cloud sync), so a moved ctime with an
      // unchanged hash only updates the manifest. An entry written before hashes existed is re-indexed:
      // adopting today's hash without re-chunking stamped the old rows with the new file's version
      // (audit 51, U01). Hashes are over the raw bytes, like every file version (U04).
      const changed: typeof files = [];
      let manifestTouched = false;
      let hashSliceStart = Date.now();
      for (const f of files) {
        const prev = this.invalidated.has(f.rel) ? undefined : this.manifest![f.rel];
        if (!prev || prev.layout !== this.layout || prev.m !== f.mtimeMs || prev.s !== f.size) { changed.push(f); continue; }
        if (prev.h && prev.c === f.ctimeMs && prev.i) continue;
        let bytes: Buffer;
        try {
          bytes = await readSource(root, f.rel);
        } catch {
          continue; // raced away: the next sync reconsiders it
        }
        if (prev.h !== hashSource(bytes)) { changed.push(f); continue; }
        prev.c = f.ctimeMs;
        // An entry from before import edges were recorded gets them from these same verified bytes, without re-indexing.
        prev.i = importedFiles(f.rel, bytes.toString('utf-8'), importTargets);
        manifestTouched = true;
        if (Date.now() - hashSliceStart >= this.sliceBudgetMs) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          hashSliceStart = Date.now();
        }
      }
      this.pendingFiles = changed.length;
      if (changed.length) this.reportIndex(`Indexing ${changed.length} changed or new files.`);
      const batch = changed.slice(0, Math.max(0, budgetFiles));
      let indexed = 0;

      if (batch.length) {
        // Bounded is not the same as non-blocking. `await fs.readFile` yields; chunking and the
        // FTS commit that follow it are synchronous CPU, so one pass over the whole budget held
        // the event loop for ~15s on a 200-file batch (measured 2026-09-04: ~76ms/file). That
        // stops every timer in the process, and the protocol heartbeat is a timer — 20s of
        // silence is exactly what the desktop supervisor kills an engine for. The batch is still
        // bounded by `budgetFiles`; it is now also SLICED, so the loop comes up for air on a
        // wall-clock budget rather than a fixed file count, because per-file cost varies by an
        // order of magnitude with file size and disk state.
        const rescanned = new Set<string>();
        const currentIds = new Set<string>();
        const nextManifest: Manifest = {};
        let sliceFiles: { rel: string; m: number; s: number; c: number; h: string; i: string[] }[] = [];
        let sliceTags = new Set<string>();
        let sliceDocs: { id: string; text: string; tags: string[] }[] = [];
        let sliceStart = Date.now();

        // Commit one slice, then hand the loop back so pending timers (the heartbeat) can run.
        // A slice that fails to store contributes nothing — not its manifest entries and not its
        // file tags, so the stale-row sweep below can never delete rows for a file whose
        // replacement never committed. That is the same all-or-nothing rule the single-batch
        // version had, applied per slice.
        const flushSlice = async (): Promise<void> => {
          if (sliceFiles.length) {
            if (await this.store.storeDocuments(sliceDocs)) {
              for (const d of sliceDocs) currentIds.add(d.id);
              for (const t of sliceTags) rescanned.add(t);
              for (const f of sliceFiles) nextManifest[f.rel] = { layout: this.layout, m: f.m, s: f.s, c: f.c, h: f.h, i: f.i };
            }
          }
          sliceFiles = [];
          sliceTags = new Set();
          sliceDocs = [];
          await new Promise<void>((resolve) => setImmediate(resolve));
          sliceStart = Date.now();
        };

        for (const file of batch) {
          signal?.throwIfAborted();
          try {
            const bytes = await readSource(root, file.rel);
            const source = bytes.toString('utf-8');
            sliceTags.add(fileTag(file.rel));
            for (const chunk of chunkSource(file.rel, source, this.contextualHeaders)) {
              sliceDocs.push({
                id: chunk.id,
                text: chunk.text,
                tags: ['code', fileTag(file.rel), `sym:${chunk.symbol}`, `lines:${chunk.startLine}-${chunk.endLine}`],
              });
            }
            sliceFiles.push({ rel: file.rel, m: file.mtimeMs, s: file.size, c: file.ctimeMs, h: hashSource(bytes), i: importedFiles(file.rel, source, importTargets) });
          } catch {
            // Unreadable mid-sync (deleted, permissions): skip; next sync reconsiders it.
          }
          if (Date.now() - sliceStart >= this.sliceBudgetMs) await flushSlice();
        }
        await flushSlice();

        if (Object.keys(nextManifest).length) {
          // Only after the new rows commit, remove stale line windows from older file versions.
          // A disabled/full store therefore retains its last good index and leaves files pending.
          await this.store.deleteWhere((d) => (
            d.tags.includes('code') && d.tags.some((t) => rescanned.has(t)) && !currentIds.has(d.id)
          ));
          Object.assign(this.manifest!, nextManifest);
          for (const rel of Object.keys(nextManifest)) this.invalidated.delete(rel);
          indexed = Object.keys(nextManifest).length;
          await this.saveManifest();
          manifestTouched = false;
        }
      } else if (removed > 0) {
        await this.saveManifest();
        manifestTouched = false;
      }
      // Hashes adopted or ctimes refreshed above, with nothing re-indexed to carry them to disk.
      if (manifestTouched) await this.saveManifest();
      // Chunks stored keyless gain vectors incrementally: one bounded batch per sync, so a
      // large backlog drains across syncs instead of one giant embedding run.
      if (this.store.stats().pending > 0) {
        await this.store.backfillPending(64).catch(() => undefined);
      }

      const pending = changed.length - indexed;
      this.pendingFiles = pending;
      const pendingVectors = this.store.stats().denseConfigured ? this.store.stats().pending : 0;
      if (this.partial) {
        this.reportIndex(`Code search covers the ${this.partial.indexed.toLocaleString()} prioritized sources out of ${this.partial.total.toLocaleString()} files`
          + (pending ? `; ${pending} of those are still being indexed.` : '.'));
      } else {
        this.reportIndex(pending || pendingVectors
          ? `${pending} files and ${pendingVectors} embedding chunks remain pending.`
          : 'Index synchronization completed.', pending === 0 && pendingVectors === 0);
      }
      if (indexed || removed || pending) {
        Logger.info(`[CodeIndex] ${indexed} file(s) indexed, ${removed} removed, ${pending} pending.`);
      }
      // Publish only a complete snapshot, while the original writer lock
      // still protects both the database and manifest from another sync.
      if (handoff?.publish && !signal?.aborted) handoff.revision = await this.completeRevision().catch(() => null) ?? undefined;
      return { indexed, removed, pending };
    } catch (error) {
      this.pendingFiles = null;
      this.reportIndex('Index synchronization failed; coverage could not be established.');
      throw error;
    } finally {
      writer?.close();
    }
  }

  /**
   * Semantic search over the codebase. `pathPrefix` scopes to a subtree (e.g. `src/memory`) or one
   * file, matched on whole path segments, so `src/mem` never includes `src/memory`. The scope is
   * applied inside the store, before any limit: filtering the results afterwards returned nothing
   * whenever out-of-scope hits outranked the in-scope ones (record 47, A02).
   */
  async search(
    query: string,
    limit = 5,
    pathPrefix?: string,
    mode: 'hybrid' | 'lexical' | 'dense' = 'hybrid',
    signal?: AbortSignal,
  ): Promise<CodeHit[]> {
    if (this.writerPath && !this.store.available()) await this.sync(undefined, signal);
    await this.loadManifest();
    if (this.partial && query !== this.focus) {
      this.focus = query.slice(0, 2048);
      if (this.syncFlight) await this.syncFlight;
      await this.sync(undefined, signal);
    }
    const scope = pathPrefix?.replace(/^(\.\/)+/, '').replace(/^\/+|\/+$/g, '');
    const scopeTag = scope ? fileTag(scope) : '';
    const where = scopeTag
      ? (tags: readonly string[]) => tags.some((t) => t === scopeTag || t.startsWith(`${scopeTag}/`))
      : undefined;
    const retrieve = async (): Promise<CodeHit[]> => {
      const docs = await scheduledJob('search', () => this.store.semanticSearch(query, limit, 0.05,
        { tags: ['code'], mode, where, sources: this.manifest ?? undefined }), signal);
      const found: CodeHit[] = [];
      for (const doc of docs) {
        const hit = docToHit(doc);
        if (!hit) continue;
        if (this.readerIdentity && !this.inventory?.paths.has(hit.path)) continue;
        found.push(hit);
        if (found.length >= limit) break;
      }
      return found;
    };

    // Admission: a hit is evidence only while its lines, read now, are its indexed text. A change the index had
    // not synced yet was served as current (context benchmark case C4). A stale hit triggers one sync and a
    // fresh search, and whatever is still stale after that is dropped, not shown as current.
    let hits = await retrieve();
    let admission = await this.admitHits(hits);
    let dropped = 0;
    if (admission.stale.size) {
      if (this.snapshotOnly) throw new Error('Stale read-only snapshot');
      // A manifest can call a file current while its rows are not — one written by a build that adopted hashes
      // without re-indexing (audit 51, U01). Keep repair requests separate from the manifest so
      // another writer's publication cannot erase them. A deleted file is handled by the normal sweep.
      for (const rel of admission.readable) this.invalidated.add(rel);
      await this.sync(undefined, signal).catch(() => undefined);
      hits = await retrieve();
      admission = await this.admitHits(hits);
      const retrieved = hits.length;
      hits = hits.filter((hit) => admission.admitted.has(hit));
      dropped = retrieved - hits.length;
    }
    this.lastDroppedStale = dropped;
    for (const hit of hits) {
      hit.evidence = fileEvidence(path.join(this.root, hit.path), indexedBody(hit), admission.admitted.get(hit)!, {
        root: this.root, startLine: hit.startLine, endLine: hit.endLine, partial: true,
      });
    }
    // Structural expansion rides on the TOP hits only: it is context the model will act on, and
    // graph walks are not free. Failure is silent by the same rule as everything here — the
    // vector hit stands on its own.
    if (this.expandHit) {
      await Promise.all(hits.slice(0, 2).map(async (hit) => {
        hit.related = await this.expandHit!(hit).catch(() => [] as string[]);
      }));
    }
    return hits;
  }

  /**
   * Which hits are still true, each with the version of the bytes it was checked against. A hit is admitted only when
   * its lines in the file, read now, are exactly its indexed text, and its version is the hash of those same bytes.
   * Nothing is taken from the manifest: consulting it let a sync that ran between retrieval and admission lend an old
   * row the new file's version (audit 51, U02). A file that is gone, unreadable or past the indexable size admits
   * nothing. `stale` names the files with a hit that failed; `readable` is those that could still be read.
   */
  private async admitHits(hits: CodeHit[]): Promise<{ admitted: Map<CodeHit, string>; stale: Set<string>; readable: Set<string> }> {
    const files = new Map<string, { version: string; lines: string[] } | null>();
    const root = hits.length ? await fs.realpath(this.root).catch(() => null) : null;
    for (const rel of new Set(hits.map((hit) => hit.path))) {
      if (!root) break;
      try {
        const bytes = await readSource(root, rel);
        files.set(rel, { version: versionOfBytes(bytes), lines: bytes.toString('utf-8').split('\n') });
      } catch {
        files.set(rel, null);
      }
    }
    const admitted = new Map<CodeHit, string>();
    const stale = new Set<string>();
    const readable = new Set<string>();
    for (const hit of hits) {
      const file = files.get(hit.path);
      if (file && indexedBody(hit) === file.lines.slice(hit.startLine - 1, hit.endLine).join('\n')) {
        admitted.set(hit, file.version);
        continue;
      }
      stale.add(hit.path);
      if (file) readable.add(hit.path);
    }
    return { admitted, stale, readable };
  }

  /**
   * Files connected to `paths` by imports, both ways, within two hops, nearest first (record 47 §3.3, record 50 step 7):
   * what a change to a search result most likely needs read with it — the helper it calls, the contract it relies on,
   * the test that exercises it — which a query about behaviour rarely names. Edges come from the last sync, so a file
   * edited since keeps its old imports until the next one.
   */
  async connectedFiles(paths: readonly string[], limit = 6): Promise<Array<{ path: string; relation: string }>> {
    await this.loadManifest();
    const manifest = this.manifest!;
    const importers = new Map<string, string[]>();
    for (const [file, entry] of Object.entries(manifest)) {
      for (const target of entry.i ?? []) {
        let list = importers.get(target);
        if (!list) importers.set(target, list = []);
        list.push(file);
      }
    }
    const seen = new Set(paths);
    const connected: Array<{ path: string; relation: string }> = [];
    let frontier = [...new Set(paths)];
    for (let hop = 1; hop <= 2 && frontier.length && connected.length < limit; hop++) {
      const next: string[] = [];
      for (const from of frontier) {
        const edges = [
          ...(manifest[from]?.i ?? []).map((to) => ({ path: to, relation: `imported by ${from}` })),
          ...(importers.get(from) ?? []).map((by) => ({ path: by, relation: `imports ${from}` })),
        ];
        for (const edge of edges) {
          if (connected.length >= limit) break;
          if (seen.has(edge.path) || !manifest[edge.path]) continue;
          seen.add(edge.path);
          connected.push(edge);
          next.push(edge.path);
        }
      }
      frontier = next;
    }
    return connected;
  }

  /**
   * How many results the last search left out because their files no longer held the indexed text even after a sync,
   * so a caller can say so instead of presenting fewer results as all there is (record 50 step 8).
   */
  lastDroppedStale = 0;

  // Compare raw bytes for a bounded subset of the listing. Running Git
  // filters to normalize these files could execute project-controlled code.
  // Report differences only, never a clean bill of health for the workspace.
  async reportDifferences(cwd: string, blobs: ReadonlyMap<string,string>, signal?: AbortSignal) {
    const inventory = this.inventory;
    const manifest = this.manifest;
    if (!inventory || !manifest || signal?.aborted || path.resolve(cwd) !== this.root ||
        await fs.realpath(cwd).catch(() => null) !== inventory.root) return undefined;
    const different: string[] = [];
    let remaining = 2 * 1024 * 1024, checked = 0, attempts = 0;
    for (const [file, id] of blobs) {
      if (signal?.aborted || inventory !== this.inventory || manifest !== this.manifest) return undefined;
      if (file.startsWith('.') || !inventory.paths.has(file) || !manifest[file]?.h ||
          this.excludePath?.(file) || manifest[file].s > remaining) continue;
      if (++attempts > 192 || different.length === 12 || !remaining) break;
      const bytes = await readSource(inventory.root, file).catch(() => undefined);
      if (!bytes) continue;
      remaining -= bytes.length;
      if (remaining < 0) break;
      const actual = createHash(id.length === 64 ? 'sha256' : 'sha1')
        .update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      checked++;
      if (id !== actual) different.push(file);
    }
    return { checked, rawBytesDifferentFromIndex: different,
      scope: 'Listed source subset. No line-ending normalization or clean filters applied.' };
  }

  // Answer-time sampling is local and read-only. An inventory provides
  // candidates, never evidence of behavior. Only admit indexed bytes that
  // still match this checkout. Do not refresh the index or run a reranker.
  async reportSources(cwd: string, listed: ReadonlySet<string>, query: string,
    locations: ReadonlyMap<string, number>, signal?: AbortSignal, read?: ReadonlySet<string>,
    references?: ReadonlySet<string>) {
    const inventory = this.inventory;
    const manifest = this.manifest;
    if (!inventory || !manifest || signal?.aborted || path.resolve(cwd) !== this.root ||
        await fs.realpath(cwd).catch(() => null) !== inventory.root) return undefined;
    const terms = new Set(tokenize(query.slice(0, 2048)));
    const candidates = [...listed].filter(rel => !rel.startsWith('.') && inventory.paths.has(rel) && manifest[rel]?.h &&
      !this.excludePath?.(rel) && !/\.d\.[cm]?ts$/.test(rel));
    const inbound = new Map<string, number>();
    for (const file of candidates) {
      for (const dep of manifest[file].i ?? []) inbound.set(dep, (inbound.get(dep) ?? 0) + 1);
    }
    // Prefer observed failure locations and files at boundaries between
    // modules. Diversify across directories so one large package cannot
    // monopolize the report. Scores affect selection, never the verdict.
    const ranked = candidates.map(file => {
      const named = tokenize(file).filter(t => terms.has(t)).length;
      const links = (inbound.get(file) ?? 0) + (manifest[file].i?.length ?? 0);
      // Spend the bounded sample on a complementary implementation
      // when relevance is comparable. A diagnostic or named target wins.
      const novelty = read?.size && !read.has(file) ? 2 : 0;
      // Cross-check guide references against the indexed implementation.
      // Large test suites have high fan-out but do not establish runtime use.
      const referenced = references?.has(file) ? 3 : 0;
      const fixture = /(?:^|\/)(?:__tests__|tests?|fixtures?)\/|\.(?:test|spec)\./i.test(file);
      const testPenalty = fixture && !named && !locations.has(file) ? 5 : 0;
      return { file, score: (locations.has(file) ? 100 : 0) + 4 * named + novelty + referenced - testPenalty +
        Math.log2(1 + links) + Math.log2(1 + manifest[file].s / 1024) / 2 };
    }).sort((a, b) => b.score - a.score);
    const samples: { path: string; startLine: number; endLine: number; diagnosticLine?: number; excerpt: string }[] = [];
    const dirs = new Set<string>();
    const pending = new Set(ranked.map(r => r.file));
    // Keep explicit diagnostics first. At most one additional slot can go
    // to a same-directory callee, and it must fit the original read limits.
    let sibling: {file: string; name: string} | undefined;
    let bytesLeft = 512_000;
    for (let i = 0; i < 24 && pending.size; i++) {
      if (signal?.aborted || inventory !== this.inventory || samples.length >= 4) break;
      const next = pending.values().next().value!;
      const file = sibling && pending.has(sibling.file) && !locations.has(next) ? sibling.file : next;
      pending.delete(file);
      const dir = path.posix.dirname(file);
      const target = sibling?.file === file ? sibling.name : undefined;
      if ((dirs.has(dir) && !locations.has(file) && !target) || manifest[file].s > bytesLeft) continue;
      const hash = manifest[file].h;
      bytesLeft -= manifest[file].s;
      const bytes = await readSource(inventory.root, file).catch(() => undefined);
      if (!bytes || hashSource(bytes) !== hash || bytes.includes(0)) continue;
      const text = bytes.toString('utf8');
      const lines = text.split(/\r?\n/);
      const location = locations.get(file);
      let anchor = -1;
      if (location && location > 0 && location <= lines.length) anchor = location - 1;
      else if (target) anchor = lines.findIndex(line => /^\s*export\s/.test(line) && declarationName(line) === target);
      else if (dirs.has(dir)) continue;
      else {
        // Score a neighborhood, not the first declaration (often just
        // types). Prefer a decision together with the action it controls.
        let best = 0, nearby = 0;
        const weights: number[] = [];
        for (const [i, line] of lines.entries()) {
          let weight = 0;
          if (line.length <= 320 && !/^\s*(?:\/\/|\/\*|\*|#|import\b|export\s+[{*])/.test(line)) {
            const name = declarationName(line);
            if (name && !/\b(?:interface|type|enum)\b/.test(line))
              weight += 1 + 4 * tokenize(name).filter(t => terms.has(t)).length;
            if (/\b(?:throw|await|raise|return|if|except|catch|case|match)\b/.test(line)) weight += 2;
          }
          weights.push(weight);
          nearby += weight - (weights[i - 8] ?? 0);
          if (weight && nearby > best) { best = nearby; anchor = Math.max(0, i - 4); }
        }
        while (anchor >= 0 && anchor < lines.length && !lines[anchor].trim()) anchor++;
      }
      if (anchor < 0 || !lines[anchor]?.trim() || lines[anchor].length > 320) continue;
      let lo = anchor, hi = anchor + 1, left = 900 - lines[anchor].length;
      while (lo > 0 && lo > anchor - 3 && lines[lo - 1].length + 1 <= left / 2)
        left -= lines[--lo].length + 1;
      while (hi < lines.length && hi < anchor + 16 && lines[hi].length + 1 <= left)
        left -= lines[hi++].length + 1;
      samples.push({path:file, startLine:lo + 1, endLine:hi,
        diagnosticLine: location === anchor + 1 ? location : undefined, excerpt:lines.slice(lo,hi).join('\n')});
      dirs.add(dir);
      if (!sibling && samples.length < 4 && manifest[file].i?.some(dep =>
        pending.has(dep) && path.posix.dirname(dep) === dir)) {
        sibling = calledSibling(file, text, lo, hi, inventory.paths, pending);
      }
    }
    if (signal?.aborted || inventory !== this.inventory || manifest !== this.manifest) return undefined;
    return { indexedCandidates: candidates.length, samples };
  }

  // Look for code behind named types in documentation. Use syntax, not
  // comment/string matches. Report local sites, never inferred runtime wiring.
  async guideBindings(cwd: string, listed: ReadonlySet<string>, names: ReadonlySet<string>, signal?: AbortSignal) {
    const inventory = this.inventory;
    const manifest = this.manifest;
    const sites: {path:string; line:number; kind:string; name:string; excerpt:string}[] = [];
    if (!inventory || !manifest || !names.size || signal?.aborted || path.resolve(cwd) !== this.root ||
        await fs.realpath(cwd).catch(() => null) !== inventory.root) return sites;
    const terms = new Set([...names].flatMap(tokenize));
    const ranked = [...listed].filter(rel => inventory.paths.has(rel) && manifest[rel]?.h &&
      !this.excludePath?.(rel) && !rel.startsWith('.') && /\.[cm]?[jt]sx?$/.test(rel) && !/\.d\.ts$/.test(rel))
      .map(rel => ({rel, score: tokenize(path.basename(rel)).filter(t => terms.has(t)).length}))
      .sort((a,b) => b.score - a.score);
    let remaining = 512_000;
    const seen = new Set<string>();
    const uses: typeof sites = [];
    for (const {rel} of ranked.slice(0, 48)) {
      if (signal?.aborted || inventory !== this.inventory || sites.length >= 16) break;
      const entry = manifest[rel];
      if (entry.s > remaining || entry.s > MAX_FILE_BYTES) continue;
      remaining -= entry.s;
      const bytes = await readSource(inventory.root, rel).catch(() => undefined);
      if (!bytes || hashSource(bytes) !== entry.h) continue;
      const text = bytes.toString('utf8');
      if (![...names].some(name => text.includes(name))) continue;
      const ts = loadCompiler();
      const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest);
      if ((file as typeof file & {parseDiagnostics?: unknown[]}).parseDiagnostics?.length) continue;
      const lines = text.split(/\r?\n/);
      const visit = (node: import('typescript').Node): void => {
        if (sites.length >= 16) return;
        const site = ts.isNewExpression(node) ? {kind:'construction', target:node.expression} :
          ts.isClassDeclaration(node) && node.name ? {kind:'declaration', target:node.name} :
          ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ? {kind:'type declaration', target:node.name} :
          (ts.isPropertySignature(node) || ts.isParameter(node)) && node.type && ts.isTypeReferenceNode(node.type)
            ? {kind:'dependency type', target:node.type.typeName} : undefined;
        if (site && ts.isIdentifier(site.target) && names.has(site.target.text)) {
          const name = site.target.text, kind = site.kind;
          const line = file.getLineAndCharacterOfPosition(site.target.getStart(file)).line;
          const excerpt = lines[line]?.trim();
          // Repeated uses must not crowd out the defining line or be
          // mistaken for the declaration of their enclosing interface.
          const key = kind + ':' + name + ':' + rel;
          const bucket = kind === 'dependency type' ? uses : sites;
          if (bucket.length >= 16) return;
          if (excerpt && excerpt.length <= 180 && !seen.has(key)) {
            seen.add(key);
            bucket.push({path:rel, line:line + 1, name, kind, excerpt});
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    return signal?.aborted || inventory !== this.inventory || manifest !== this.manifest ? [] : [...sites, ...uses].slice(0, 16);
  }

  // Resolve conflicting descriptions against the indexed revision. Only
  // literal, exported scalars are admitted. No string data, evaluation,
  // inferred constants or lookups outside the observed project inventory.
  async exportedLiterals(cwd: string, mentioned: ReadonlySet<string>, identifiers: ReadonlySet<string>, signal?: AbortSignal) {
    const inventory = this.inventory;
    const manifest = this.manifest;
    const facts: {path:string; line:number; name:string; value:number | boolean}[] = [];
    if (!inventory || !manifest || !identifiers.size || path.resolve(cwd) !== this.root ||
        await fs.realpath(cwd).catch(() => null) !== inventory.root) return facts;
    let bytesLeft = 1_000_000, filesLeft = 96;
    const candidates = [...mentioned].filter(rel => inventory.paths.has(rel) &&
      /\.[cm]?[jt]sx?$/.test(rel) && manifest[rel]?.h);
    // Prefer paths containing part of a named symbol within the bounded scan.
    const terms = new Set([...identifiers].flatMap(name => name.toLowerCase().split('_')).filter(t => t.length > 2));
    const rank = (rel:string) => rel.toLowerCase().split(/\W+/).filter(t => terms.has(t)).length;
    const ranked = candidates.map(rel => ({rel, rank:rank(rel)})).sort((a,b) => b.rank - a.rank);
    for (const {rel} of ranked) {
      if (signal?.aborted || inventory !== this.inventory || !filesLeft || facts.length >= 16) break;
      const entry = manifest[rel];
      if (entry.s > bytesLeft || entry.s > MAX_FILE_BYTES || rel.length > 240) continue;
      filesLeft--;
      bytesLeft -= entry.s;
      try {
        const bytes = await readSource(inventory.root, rel);
        if (hashSource(bytes) !== entry.h) continue;
        const text = bytes.toString('utf8');
        if (![...identifiers].some(name => text.includes(name))) continue;
        const ts = loadCompiler();
        const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest);
        if ((file as typeof file & {parseDiagnostics?: unknown[]}).parseDiagnostics?.length) continue;
        for (const node of file.statements) {
          if (!ts.isVariableStatement(node) || !(node.declarationList.flags & ts.NodeFlags.Const) ||
              !node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
          for (const decl of node.declarationList.declarations) {
            if (!ts.isIdentifier(decl.name) || !identifiers.has(decl.name.text) || !decl.initializer || facts.length >= 16) continue;
            let literal = decl.initializer;
            while (ts.isAsExpression(literal) || ts.isParenthesizedExpression(literal)) literal = literal.expression;
            const value = ts.isNumericLiteral(literal) ? Number(literal.text)
              : literal.kind === ts.SyntaxKind.TrueKeyword ? true : literal.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;
            if (value === undefined || (typeof value === 'number' && !Number.isSafeInteger(value))) continue;
            facts.push({path:rel, line:file.getLineAndCharacterOfPosition(decl.name.getStart(file)).line + 1,
              name:decl.name.text, value});
          }
        }
      } catch { /* Changes or missing evidence leave the declaration unresolved. */ }
    }
    return signal?.aborted || inventory !== this.inventory || manifest !== this.manifest ? [] : facts;
  }

  // Disambiguate same-name sources using actual syntax. A filename from
  // the conversation is never a path to open. Only consider the current
  // index's own inventory, rechecking its source version before admission.
  async forwardingModules(cwd: string, mentioned: ReadonlySet<string>, signal?: AbortSignal) {
    const inventory = this.inventory;
    const edges: { path: string; exportsFrom: string[] }[] = [];
    if (!inventory || !this.manifest || !mentioned.size || path.resolve(cwd) !== this.root ||
        await fs.realpath(cwd).catch(() => null) !== inventory.root) return edges;
    const matches = new Map<string, string[]>();
    for (const rel of inventory.paths) {
      if (!mentioned.has(rel) || !/\.[cm]?[jt]sx?$/.test(rel)) continue;
      const name = path.basename(rel);
      const group = matches.get(name) ?? [];
      group.push(rel);
      matches.set(name, group);
    }
    const candidates = [...matches.values()].filter(group => group.length > 1).flat()
      .filter(rel => this.manifest![rel]?.s <= 4096 && this.manifest![rel].h);
    // Short forwarding files are cheap. Bound both file reads and the
    // serialized evidence, so a run of tiny adapters doesn't crowd out peers.
    let remaining = 6_000;
    for (const rel of candidates.slice(0,64)) {
      if (signal?.aborted || inventory !== this.inventory || remaining <= 0) break;
      try {
        const bytes = await readSource(inventory.root, rel);
        if (bytes.length > 4096 || hashSource(bytes) !== this.manifest[rel]?.h) continue;
        const text = bytes.toString('utf8');
        if (!text.includes('export')) continue;
        const ts = loadCompiler();
        const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest);
        const targets = new Set<string>();
        if ((file as typeof file & {parseDiagnostics?: unknown[]}).parseDiagnostics?.length) continue;
        const pure = file.statements.every(node => {
          if (!ts.isExportDeclaration(node) || !node.moduleSpecifier ||
              !ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text.length > 180) return false;
          targets.add(node.moduleSpecifier.text);
          return true;
        });
        if (!pure || !targets.size || targets.size > 4) continue;
        const edge = {path:rel, exportsFrom:[...targets]};
        const cost = JSON.stringify(edge).length + 1;
        if (cost > remaining) continue;
        remaining -= cost;
        edges.push(edge);
      } catch { /* Unavailable, changed or unsupported source contributes no facts. */ }
    }
    return signal?.aborted || inventory !== this.inventory ? [] : edges;
  }

  private async readManifest(): Promise<Manifest> {
    try {
      return JSON.parse(await fs.readFile(this.manifestPath, 'utf-8')) as Manifest;
    } catch {
      return {};
    }
  }

  private async loadManifest(): Promise<void> {
    if (this.manifest) return;
    const loaded = await this.readManifest();
    this.manifest ??= loaded;
  }

  private async saveManifest(): Promise<void> {
    const temporary = this.manifestPath + '.' + randomUUID() + '.tmp';
    try {
      await fs.mkdir(path.dirname(this.manifestPath), { recursive: true });
      await fs.writeFile(temporary, JSON.stringify(this.manifest), { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, this.manifestPath);
      if (this.writerPath) this.manifestVersion = await this.manifestStamp();
      this.report?.({ id: 'index-manifest', label: 'Index persistence', state: 'ready', reason: 'The manifest was saved.', impact: '', action: '' });
    } catch {
      await fs.unlink(temporary).catch(() => undefined);
      this.report?.({ id: 'index-manifest', label: 'Index persistence', state: 'degraded',
        reason: 'The index manifest could not be saved.', impact: 'The next session may need to rebuild the index.',
        action: 'Check free disk space and project permissions.' });
    }
  }

  /**
   * The project's source files as git sees them: tracked plus untracked-but-not-ignored, i.e.
   * `.gitignore` is honoured. The directory walk below knows only a fixed list of build folders, so
   * generated trees under any other name (a vendored SDK, `third_party/`, `Pods/`, a codegen dir)
   * counted as source — which is how real projects reached 39k and 96k "source" files. Null when
   * the root is not a git work tree or git is unavailable; the walk then decides.
   */
  private async gitListedFiles(): Promise<string[] | null> {
    try {
      const { execFile } = await import('child_process');
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile('git', ['-C', this.root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
          { maxBuffer: 256 * 1024 * 1024, timeout: 20_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
          (err, out) => (err ? reject(err) : resolve(out)));
      });
      // `git -C <subdir>` lists paths relative to that subdir, which is the index root.
      return stdout.split('\0').filter(Boolean);
    } catch {
      return null;
    }
  }

  private async walkSources(root: string): Promise<{ rel: string; mtimeMs: number; size: number; ctimeMs: number }[]> {
    const out: { rel: string; mtimeMs: number; size: number; ctimeMs: number }[] = [];
    const listed = await this.gitListedFiles();
    if (listed) {
      const directories = new Map<string, boolean>();
      let gitSliceStart = Date.now();
      for (const rel of listed) {
        if (Date.now() - gitSliceStart >= SLICE_BUDGET_MS) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          gitSliceStart = Date.now();
        }
        if (!SOURCE_EXTENSIONS.has(path.extname(rel))) continue;
        // Committed build output is still build output.
        if (rel.split('/').slice(0, -1).some((segment) => IGNORED_DIRS.has(segment))) continue;
        if (this.excludePath?.(rel)) continue;
        const abs = path.join(root, rel);
        try {
          const dir = path.dirname(abs);
          if (!directories.has(dir)) directories.set(dir, await fs.realpath(dir) === dir);
          if (!directories.get(dir)) continue;
          const stat = await fs.lstat(abs);
          if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
          out.push({ rel, mtimeMs: stat.mtimeMs, size: stat.size, ctimeMs: stat.ctimeMs });
        } catch { /* listed but deleted in the working tree */ }
      }
      return out;
    }
    // The walk gets the same liveness floor as the indexing phase. SLICE_BUDGET_MS used to guard
    // only the indexing loop, so a repo large enough to make the WALK take tens of seconds starved
    // the heartbeat before a single file was indexed — the supervisor then killed the engine during
    // discovery, every time, and the index could never complete. A budget that protects the second
    // phase but not the first protects nothing on the repos that actually need it.
    let sliceStart = Date.now();
    const yieldIfDue = async (): Promise<void> => {
      if (Date.now() - sliceStart < SLICE_BUDGET_MS) return;
      await new Promise<void>((resolve) => setImmediate(resolve));
      sliceStart = Date.now();
    };

    const walk = async (dir: string): Promise<void> => {
      let entries: import('fs').Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        throw new Error('Code index could not enumerate a source directory');
      }
      for (const entry of entries) {
        await yieldIfDue();
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name)) await walk(abs);
        } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
          try {
            const stat = await fs.lstat(abs);
            if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
            const rel = path.relative(this.root, abs).replace(/\\/g, '/');
            if (this.excludePath?.(rel)) continue;
            out.push({ rel, mtimeMs: stat.mtimeMs, size: stat.size, ctimeMs: stat.ctimeMs });
          } catch { /* raced away */ }
        }
      }
    };
    await walk(this.root);
    return out;
  }
}

/** Content identity of a source file's raw bytes, recorded in the manifest. */
function hashSource(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A hit's text as it stands in its file: the indexed text without the contextual header chunkSource may add. */
function indexedBody(hit: CodeHit): string {
  if (!hit.text.startsWith(`${hit.path} :: `)) return hit.text;
  const newline = hit.text.indexOf('\n');
  return newline < 0 ? '' : hit.text.slice(newline + 1);
}

function fileTag(rel: string): string {
  return `file:${rel}`;
}

/**
 * The process-wide code index, set by the container (which owns the embedding credentials) so
 * commands like /retrieval can report on and drain it without reaching into the container.
 * Null until the container builds it, or entirely when BIMAX_CODE_INDEX=0.
 */
let activeCodeIndex: CodeIndex | null = null;

export function setActiveCodeIndex(index: CodeIndex | null): void {
  activeCodeIndex = index;
}

export function getActiveCodeIndex(): CodeIndex | null {
  return activeCodeIndex;
}

/** Split a source file into line-window chunks that begin at declaration boundaries. */
export function chunkSource(
  rel: string,
  source: string,
  contextualHeaders = true,
): { id: string; text: string; startLine: number; endLine: number; symbol: string }[] {
  const lines = source.split('\n');
  if (!lines.length) return [];
  const chunks: { id: string; text: string; startLine: number; endLine: number; symbol: string }[] = [];

  let start = 0;
  let previousEnd = 0;
  let symbol = path.basename(rel);
  while (start < lines.length) {
    let end = Math.min(start + CHUNK_LINES, lines.length);
    // Prefer to end just before the NEXT declaration (if one lands inside the window) so chunks
    // align with how code is read: one declaration, not one and a third.
    for (let i = Math.max(previousEnd + 1, start + CHUNK_OVERLAP_LINES); i < end; i++) {
      if (declarationName(lines[i]) !== null) {
        end = i;
        break;
      }
    }
    const body = lines.slice(start, end);
    // The overlap is context only. It must neither split the next window
    // at the same declaration nor lend that window the previous symbol.
    symbol = body.slice(previousEnd - start).map(declarationName).find(Boolean) ?? symbol;
    previousEnd = end;
    const header = contextualHeaders ? `${rel} :: ${symbol} (lines ${start + 1}-${end})\n` : '';
    chunks.push({
      id: `code:${rel}:L${start + 1}`,
      text: header + body.join('\n'),
      startLine: start + 1,
      endLine: end,
      symbol,
    });
    if (end >= lines.length) break;
    start = Math.max(end - CHUNK_OVERLAP_LINES, start + 1);
  }
  return chunks;
}

function docToHit(doc: VectorDocument): CodeHit | null {
  const m = /^code:(.+):L(\d+)$/.exec(doc.id);
  if (!m) return null;
  const tags = doc.metadata?.tags ?? [];
  const symbol = tags.find((t) => t.startsWith('sym:'))?.slice(4) ?? path.basename(m[1]);
  const lines = tags.find((t) => t.startsWith('lines:'))?.slice(6)?.split('-');
  return {
    path: m[1],
    startLine: Number(m[2]),
    endLine: lines ? Number(lines[1]) : Number(m[2]),
    symbol,
    text: doc.metadata?.content ?? '',
  };
}
