/**
 * The SQLite-backed vector store for the code index — same retrieval science as
 * vector.store.ts (BM25 ∥ dense → reciprocal rank fusion → cross-encoder rerank), a different
 * memory posture.
 *
 * ## Why a second store instead of extending the first
 *
 * The JSON store keeps every document, chunk text, and float vector resident in RAM — correct
 * for a 500-memory note store (~4 MB) and wrong for a code index, where the same design holds
 * ~6 KB of vector per chunk and dies with the laptop somewhere around 10k chunks. This store
 * keeps ONLY a small tag map resident; texts live in FTS5, int8-quantized vectors live in BLOBs,
 * and both stream from disk per query. Resident cost is metadata; corpus size buys disk, not RAM.
 *
 * ## The three RAM decisions
 *
 *   1. **int8 quantization.** A unit vector's ranking survives 8-bit quantization easily
 *      (cosine error ~0.5%, monotone for ranking purposes); 768 dims drop from 6 KB (boxed JS
 *      numbers) to 768 bytes on disk, dequantized during scoring.
 *   2. **No ANN.** A streamed scan touches every vector but materializes none of them: ~100 ms
 *      at 100k chunks on an agent tool-call budget (not autocomplete), for ZERO resident index.
 *      HNSW would buy milliseconds and cost 80–800 MB — the exact trade this store exists to
 *      refuse.
 *   3. **Texts only on demand.** Chunk text is fetched for the final top-k (and the rerank
 *      window), never for the scan.
 *
 * Lexical candidates come from FTS5 (bm25() ranking, unicode61 tokenizer) so corpus statistics
 * never live in RAM either. Fusions, the reranker, the lexical-overlap floor and the
 * hybrid/lexical/dense modes behave exactly as in vector.store.ts — the science is imported,
 * only the plumbing is new.
 */

import { EmbeddingRecovery } from './embedding.recovery';
import { stateDir } from '../utils/state.dir';
import * as fs from 'fs';
import * as path from 'path';
import { openSqlite, type SqliteDB } from '../core/sqlite';
import { Logger } from '../utils/logger';
import { rankSourceFiles, type SourceFiles } from './code.rank';
import { tokenize } from './bm25';
import { diverseCodeHits } from './passage.selection';
import { reciprocalRankFusion } from './fusion';
import { BoundedTopK } from '../utils/bounded.top.k';
import { type SearchMode, type SearchOptions } from './vector.store';
import type { VectorDocument } from './vector.store';
import type { EmbeddingBackend } from './embeddings';
import type { Reranker } from './rerank';

export interface SqliteStoreOptions {
  /** A coordinated CodeIndex opens the database under its writer reservation. */
  deferOpen?: boolean;
  /** Composer only. Code index sync owns its separate consent and backfill policy. */
  recoverOnSearch?: boolean;
  storePath?: string;
  maxVectors?: number;
  /** Hard disk ceiling; a sync past it stores nothing new (the index self-limits, never grows). */
  maxIndexBytes?: number;
  /** Dense candidates below this cosine abstain instead of becoming confident-looking noise. */
  minDenseScore?: number;
}

const DEFAULT_MAX_VECTORS = 150_000;
const DEFAULT_MAX_INDEX_BYTES = 512 * 1024 * 1024;
const DEFAULT_MIN_DENSE_SCORE = 0.20;

export class SqliteCodeVectorStore {
  private db: SqliteDB | null = null;
  private readonly recovery?: EmbeddingRecovery;
  private readonly coordinated: boolean;
  private completeSpace?: string;
  private hasWordIndex = false;
  private pendingBackfill = false;
  private readonly storePath: string;
  private readonly maxVectors: number;
  private readonly maxIndexBytes: number;
  private readonly minDenseScore: number;
  /** id → tags: the ONLY resident per-document state (~100 bytes/doc; texts/vectors stay on disk). */
  private rowIndex?: { version: number; bytes: number; ids: Map<number, string> };
  private tagsById = new Map<string, string[]>();
  private queryScratch = new Float32Array(0);
  private mode: SearchMode = { lexical: true, dense: false, reranked: false };

  constructor(
    private readonly embeddings: EmbeddingBackend | null,
    private readonly reranker: Reranker | null,
    options: SqliteStoreOptions = {},
  ) {
    this.storePath = options.storePath ?? path.join(stateDir('.breakglass'), 'memory', 'code-index.db');
    this.coordinated = !!options.deferOpen;
    this.maxVectors = Math.max(1, options.maxVectors ?? DEFAULT_MAX_VECTORS);
    this.maxIndexBytes = options.maxIndexBytes ?? DEFAULT_MAX_INDEX_BYTES;
    this.minDenseScore = options.minDenseScore ?? DEFAULT_MIN_DENSE_SCORE;
    if (options.recoverOnSearch) this.recovery = new EmbeddingRecovery();
    if (!options.deferOpen) this.open();
  }

  private portable = false;
  private reading = false;

  /** Never initialize a journal, create schema or repair postings on a reader. */
  openReader(): void {
    if (this.reading && this.db) return;
    this.close();
    const db = openSqlite(this.storePath, true);
    if (!db) throw new Error('Cannot open code snapshot');
    try {
      db.exec('PRAGMA query_only = ON');
      const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='fts'").get()?.sql;
      if (!schema) throw new Error('Missing search schema');
      this.portable = !/VIRTUAL TABLE/i.test(String(schema));
      this.hasWordIndex = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='source_words'").get();
      this.pendingBackfill = this.hasWordIndex &&
        !!db.prepare('SELECT 1 FROM fts WHERE rowid NOT IN (SELECT rowid FROM source_words) LIMIT 1').get();
      this.db = db;
      this.reading = true;
      this.loadTagMap();
    } catch (error) {
      this.db = null;
      db.close();
      throw error;
    }
  }

  dataVersion(): number {
    return Number(this.db?.prepare('PRAGMA data_version').get()?.data_version);
  }

  open(): void {
    if (this.reading) this.close();
    if (this.db) return;
    try {
      // SQLite cannot create its parent directory. A first launch must not permanently poison the
      // manifest by opening the store before .breakglass/memory exists.
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      const db = openSqlite(this.storePath);
      if (!db) throw new Error('no SQLite backend on this runtime');
      this.db = db;
      db.exec('PRAGMA busy_timeout = 3000');
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA foreign_keys = ON');
      db.exec(`CREATE TABLE IF NOT EXISTS docs (
        id TEXT PRIMARY KEY,
        tags TEXT NOT NULL,
        last_used INTEGER NOT NULL
      )`);
      // The FTS table carries the text itself (id UNINDEXED): one copy on disk, zero in RAM, and
      // deletes stay trivial (no external-content bookkeeping).
      // A plain SQLite build can still persist and scan text. Never
      // replace a virtual table created by a more capable runtime.
      const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='fts'").get()?.sql;
      this.portable = !!schema && !/VIRTUAL TABLE/i.test(String(schema));
      if (!schema) {
        // Another Thread can initialize the same new checkout after our schema lookup.
        try { db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(id UNINDEXED, content)'); }
        catch (error) {
          if (!/no such module: fts5/i.test(String(error))) throw error;
          db.exec('CREATE TABLE IF NOT EXISTS fts (id TEXT PRIMARY KEY, content TEXT NOT NULL)');
          this.portable = true;
        }
      }
      db.prepare('SELECT id FROM fts LIMIT 0').all();
      db.exec(`CREATE TABLE IF NOT EXISTS embs (
        chunk_id TEXT PRIMARY KEY,
        space TEXT NOT NULL,
        scale REAL NOT NULL,
        vec BLOB NOT NULL
      )`);
      // Keep verbatim text in fts for exact identifiers, vectors and edit
      // evidence. This derived index stores only postings, never file bodies.
      if (!this.portable) try {
        db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS source_words USING fts5(filename, parts, body, tokenize='porter unicode61', content='', contentless_delete=1)");
        this.hasWordIndex = true;
        this.pendingBackfill = Boolean(db.prepare('SELECT 1 FROM fts WHERE rowid NOT IN (SELECT rowid FROM source_words) LIMIT 1').get());
      } catch { /* Older SQLite builds retain exact lexical search. */ }
      this.loadTagMap();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      Logger.warn(`[SqliteCodeVectorStore] unavailable (${message}); the code index will be empty this session.`);
      this.close();
    }
  }

  close(): void {
    const db = this.db;
    this.db = null;
    this.reading = false;
    this.hasWordIndex = this.pendingBackfill = false;
    this.rowIndex = undefined;
    this.tagsById.clear();
    db?.close();
  }

  retag(ids: string[], from: string, to: string): boolean {
    if (!this.db || !ids.length) return false;
    const updates = new Map<string, string[]>();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const read = this.db.prepare('SELECT tags FROM docs WHERE id = ?');
      const write = this.db.prepare('UPDATE docs SET tags = ? WHERE id = ?');
      for (const id of ids) {
        const row = read.get(id);
        if (!row) throw new Error('Missing stored document');
        const tags: string[] = JSON.parse(String(row.tags));
        if (!tags.includes(from)) throw new Error('Document scope changed');
        const next = tags.map(tag => tag === from ? to : tag);
        write.run(JSON.stringify(next), id);
        updates.set(id, next);
      }
      this.db.exec('COMMIT');
      this.rowIndex = undefined;
    } catch {
      this.db.exec('ROLLBACK');
      return false;
    }
    for (const [id, tags] of updates) this.tagsById.set(id, tags);
    return true;
  }

  available(): boolean { return this.db !== null; }

  private tagsVersion = -1;

  private refreshTags(): void {
    if (this.db && this.tagsVersion !== Number(this.db.prepare('PRAGMA data_version').get()?.data_version)) this.loadTagMap();
  }

  private loadTagMap(): void {
    this.completeSpace = undefined;
    this.tagsVersion = Number(this.db?.prepare('PRAGMA data_version').get()?.data_version);
    this.rowIndex = undefined;
    this.tagsById.clear();
    if (!this.db) return;
    for (const row of this.db.prepare('SELECT id, tags FROM docs').iterate()) {
      this.tagsById.set(String(row.id), JSON.parse(String(row.tags)));
    }
  }

  lastSearchMode(): SearchMode {
    return this.mode;
  }

  stats() {
    this.refreshTags();
    const docs = this.tagsById.size;
    let embedded = 0;
    let indexBytes = 0;
    if (this.db) {
      const space = this.embeddings?.id;
      if (space) {
        embedded = Number(this.db.prepare('SELECT COUNT(*) AS n FROM embs WHERE space = ?').get(space)?.n ?? 0);
      }
      const page = this.db.prepare('PRAGMA page_size').get();
      const count = this.db.prepare('PRAGMA page_count').get();
      indexBytes = Number(page?.page_size ?? 0) * Number(count?.page_count ?? 0);
    }
    return {
      documents: docs,
      chunks: docs,
      embedded,
      pending: Math.max(0, docs - embedded),
      maxVectors: this.maxVectors,
      indexBytes,
      denseConfigured: Boolean(this.embeddings),
      minDenseScore: this.minDenseScore,
      lastMode: this.mode,
    };
  }

  /** Resident-metadata bytes — the number the RAM ledger test watches. */
  residentBytes(): number {
    let total = this.rowIndex?.bytes ?? 0;
    for (const [id, tags] of this.tagsById) total += id.length + tags.join('').length + 32;
    return total;
  }

  private wordWriter() {
    const insert = this.db!.prepare('INSERT OR REPLACE INTO source_words(rowid,filename,parts,body) VALUES (?,?,?,?)');
    return (row: number, id: string, body: string) => {
      const filename = /^code:(.+):L\d+$/.exec(id)?.[1] ?? '';
      // With no declaration the synthetic header repeats the basename as
      // the symbol. Count that as path evidence only, never as source code.
      if (filename && body.startsWith(`${filename} :: ${path.basename(filename)} (lines `)) {
        body = body.slice(body.indexOf('\n') + 1);
      }
      // Preserve the whole identifier in the body. Index the parts as a
      // separate field so no synthetic text can enter a source excerpt.
      const identifiers = body.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
      const components = identifiers.filter(word => /[\p{Ll}\p{N}]\p{Lu}|\p{Lu}\p{Lu}\p{Ll}/u.test(word));
      insert.run(row, tokenize(filename).join(' '), components.flatMap(word => tokenize(word).slice(1)).join(' '), body);
    };
  }

  // Older databases fill in gradually without re-embedding, changing
  // manifest ownership or blocking the desktop heartbeat on a large repo.
  fillWords(): void {
    if (this.reading || !this.db || !this.hasWordIndex || !this.pendingBackfill) return;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const rows = this.db.prepare('SELECT rowid, id, content FROM fts WHERE rowid NOT IN (SELECT rowid FROM source_words) LIMIT 128').all();
      if (this.stats().indexBytes + rows.reduce((n, row) => n + Buffer.byteLength(row.content) + 2048, 0) > this.maxIndexBytes) {
        this.db.exec('ROLLBACK');
        return;
      }
      const write = this.wordWriter();
      for (const row of rows) write(row.rowid, row.id, row.content);
      this.db.exec('COMMIT');
      this.rowIndex = undefined;
      this.pendingBackfill = rows.length === 128;
    } catch {
      try { this.db.exec('ROLLBACK'); } catch { /* lock unavailable before BEGIN */ }
      // Keep writes in sync and continue exact search until a later retry.
      this.pendingBackfill = true;
    }
  }

  async storeDocuments(inputs: { id: string; text: string; tags: string[] }[]): Promise<boolean> {
    if (!this.db) return false;
    if (!inputs.length) return true;

    this.refreshTags();
    const exceedsLimit = () => this.tagsById.size + new Set(inputs.filter(i => !this.tagsById.has(i.id)).map(i => i.id)).size > this.maxVectors;
    if (exceedsLimit()) {
      Logger.warn(`[SqliteCodeVectorStore] ${this.maxVectors}-chunk ceiling would be exceeded; storing nothing new.`);
      return false;
    }
    // Refuse before the network call. The estimate is deliberately conservative; a ceiling is a
    // safety boundary, not a storage target to squeeze to the last byte.
    const estimatedBytes = inputs.reduce((n, input) => n + Buffer.byteLength(input.text, 'utf8') * (this.hasWordIndex ? 2 : 1) + 2048, 0);
    if (this.stats().indexBytes + estimatedBytes > this.maxIndexBytes) {
      Logger.warn(`[SqliteCodeVectorStore] ${Math.round(this.maxIndexBytes / 1e6)} MB disk ceiling would be exceeded; storing nothing new.`);
      return false;
    }

    // Embed OUTSIDE any transaction — network call.
    let vectors: number[][] | null = null;
    if (this.embeddings) {
      vectors = await this.embeddings.embed(inputs.map((i) => i.text), 'passage').catch(() => null);
    }

    const space = this.embeddings?.id;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Embedding yielded control. Recheck both limits under the writer lock.
      this.refreshTags();
      if (exceedsLimit() || this.stats().indexBytes + estimatedBytes > this.maxIndexBytes) {
        this.db.exec('ROLLBACK');
        return false;
      }
      // UNINDEXED ids on FTS5 make a speculative DELETE a table scan.
      // Check the primary key first, including earlier inserts in this batch.
      const exists = this.db.prepare('SELECT 1 FROM docs WHERE id = ?');
      const insDoc = this.db.prepare('INSERT OR REPLACE INTO docs (id, tags, last_used) VALUES (?, ?, ?)');
      const insFts = this.db.prepare('INSERT INTO fts (id, content) VALUES (?, ?)');
      const delWords = this.hasWordIndex ? this.db.prepare('DELETE FROM source_words WHERE rowid IN (SELECT rowid FROM fts WHERE id = ?)') : null;
      const delFts = this.db.prepare("DELETE FROM fts WHERE id = ?");
      const delEmb = this.db.prepare('DELETE FROM embs WHERE chunk_id = ?');
      const insEmb = this.db.prepare('INSERT OR REPLACE INTO embs (chunk_id, space, scale, vec) VALUES (?, ?, ?, ?)');
      const now = Date.now();
      const words = this.hasWordIndex ? this.wordWriter() : null;
      const lastRow = this.db.prepare('SELECT last_insert_rowid() AS id');
      const committedTags: [string, string[]][] = [];

      for (let i = 0; i < inputs.length; i++) {
        const input = inputs[i];
        // Replace semantics: drop the previous fts row (INSERT OR REPLACE on docs keeps the id,
        // but FTS5 has no upsert) and any stale embedding before writing fresh ones.
        if (exists.get(input.id)) {
          delWords?.run(input.id);
          delFts.run(input.id);
          delEmb.run(input.id);
        }
        insDoc.run(input.id, JSON.stringify(input.tags), now);
        insFts.run(input.id, input.text);
        words?.(lastRow.get().id, input.id, input.text);
        if (space && vectors?.[i]) {
          const { blob, scale } = quantizeInt8(vectors[i]);
          insEmb.run(input.id, space, scale, blob);
        }
        committedTags.push([input.id, input.tags]);
      }

      this.db.exec('COMMIT');
      this.rowIndex = undefined;
      this.completeSpace = undefined;
      for (const [id, tags] of committedTags) this.tagsById.set(id, tags);
      return true;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async deleteWhere(predicate: (doc: { id: string; tags: string[] }) => boolean): Promise<number> {
    if (!this.db) return 0;
    this.refreshTags();
    const victims: string[] = [];
    for (const [id, tags] of this.tagsById) {
      if (predicate({ id, tags })) victims.push(id);
    }
    if (!victims.length) return 0;
    this.db.exec('BEGIN');
    try {
      const delWords = this.hasWordIndex ? this.db.prepare('DELETE FROM source_words WHERE rowid IN (SELECT rowid FROM fts WHERE id = ?)') : null;
      const delFts = this.db.prepare('DELETE FROM fts WHERE id = ?');
      const delEmb = this.db.prepare('DELETE FROM embs WHERE chunk_id = ?');
      const delDoc = this.db.prepare('DELETE FROM docs WHERE id = ?');
      for (const id of victims) {
        delWords?.run(id);
        delFts.run(id);
        delEmb.run(id);
        delDoc.run(id);
      }
      this.db.exec('COMMIT');
      this.rowIndex = undefined;
      for (const id of victims) this.tagsById.delete(id);
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return victims.length;
  }

  /**
   * The full pipeline, parity with VectorStore.semanticSearch: FTS5-bm25 ∥ streamed int8 dense →
   * RRF → optional cross-encoder rerank. FTS membership is the lexical confidence boundary;
   * dense candidates additionally have an explicit cosine abstention floor.
   */
  async semanticSearch(
    query: string,
    limit: number = 3,
    _minScore: number = 0.25,
    options: SearchOptions & { sources?: SourceFiles } = {},
  ): Promise<VectorDocument[]> {
    void _minScore; // retained for VectorStore API compatibility; FTS/dense each own confidence.
    if (!this.db || !query.trim()) return [];
    this.refreshTags();
    const mode = options.mode ?? 'hybrid';

    const tagSet = options.tags?.length ? new Set(options.tags) : null;
    const exclSet = options.excludeTags?.length ? new Set(options.excludeTags) : null;
    const allowed = (id: string, tags = this.tagsById.get(id)): boolean => {
      if (!tags) return false;
      if (tagSet && !tags.some((t) => tagSet.has(t))) return false;
      if (exclSet && tags.some((t) => exclSet.has(t))) return false;
      if (options.where && !options.where(tags)) return false;
      return true;
    };

    if (!this.tagsById.size || ((tagSet || exclSet || options.where) && !this.hasEligibleChunk(allowed))) {
      this.mode = { lexical: true, dense: false, reranked: false };
      return [];
    }
    const queryVector = this.embeddings && mode !== 'lexical'
      ? (await this.embeddings.embed([query], 'query').catch(() => null))?.[0] ?? null
      : null;

    this.refreshTags();
    if (queryVector && this.recovery && this.completeSpace !== this.embeddings?.id) {
      await this.recovery.run(batch => this.backfillPending(batch, allowed));
    }

    const depth = Math.max(limit * 8, 64);

    // Lexical half: FTS5 bm25. Tokens are quoted so punctuation in a chunk id can never become
    // FTS query syntax; OR keeps every term a candidate and bm25() does the ranking.
    const lexicalIds: string[] = [];
    const locations = new Map<string, number>();
    if (mode !== 'dense' && this.portable) {
      const terms = new Set(tokenize(query));
      const best = new BoundedTopK<{ id: string; hits: number }>(depth, (a, b) => b.hits - a.hits);
      for (const row of this.db.prepare('SELECT id,content FROM fts').iterate()) {
        const id = String(row.id);
        if (!allowed(id)) continue;
        let hits = 0;
        for (const word of new Set(tokenize(String(row.content)))) if (terms.has(word)) hits++;
        if (hits) best.add({ id, hits });
      }
      lexicalIds.push(...best.sorted().map(item => item.id));
    } else if (mode !== 'dense') {
      const words = this.searchTerms(query);
      const terms = words.map((t) => `"${t.replace(/"/g, '')}"`);
      if (terms.length) {
        try {
          if (!this.coordinated) this.fillWords();
          const match = terms.join(' OR ');
          // A path match reinforces body evidence but cannot win by
          // filename alone. Scope is applied before taking the top ranks.
          const natural = this.hasWordIndex && !this.pendingBackfill && terms.length > 1 && /\s/u.test(query.trim());
          if (natural && !options.where && options.sources) {
            try {
              const ranked = rankSourceFiles(this.db, options.sources, words, allowed, depth, this.sourceRows(), locations);
              if (ranked) lexicalIds.push(...ranked);
            } catch { /* Keep the original FTS search on older SQLite versions. */ }
          }
          const rows = lexicalIds.length ? [] : natural
            ? this.db.prepare(`SELECT fts.id FROM source_words JOIN fts ON fts.rowid = source_words.rowid
                WHERE source_words MATCH ? ORDER BY bm25(source_words,0,1,1) *
                CASE WHEN source_words.rowid IN (SELECT rowid FROM source_words WHERE source_words MATCH ?)
                  THEN 1.15 ELSE 1 END, source_words.rowid`).iterate('{parts body}: (' + match + ')', 'filename: (' + match + ')')
            : this.db.prepare('SELECT id FROM fts WHERE fts MATCH ? ORDER BY bm25(fts)').iterate(match);
          for (const row of rows) {
            if (allowed(String(row.id))) lexicalIds.push(String(row.id));
            if (lexicalIds.length >= depth) break;
          }
        } catch { /* malformed match — lexical half simply abstains */ }
      }
    }

    // Dense half: exact streamed int8 scan, retaining only the best `depth` scores in a heap.
    // Vector scoring remains linear; score selection uses O(depth) retained candidates.
    let denseIds: string[] = [];
    let denseWeight = 0;
    if (queryVector) {
      const space = this.embeddings!.id;
      if (this.queryScratch.length !== queryVector.length) {
        this.queryScratch = new Float32Array(queryVector);
      } else {
        this.queryScratch.set(queryVector);
      }
      const scored = new BoundedTopK<{ id: string; score: number }>(depth,
        (a, b) => b.score - a.score || a.id.localeCompare(b.id));
      const stmt = this.db.prepare('SELECT chunk_id, scale, vec FROM embs WHERE space = ?');
      for (const row of stmt.iterate(space)) {
        const id = String(row.chunk_id);
        if (!allowed(id)) continue;
        const blob: Uint8Array = row.vec;
        if (blob.length !== this.queryScratch.length) continue;
        const scale = Number(row.scale);
        let dot = 0;
        for (let i = 0; i < this.queryScratch.length; i++) {
          // Encode is q = v/scale + 127 (0..254); decode is exactly its inverse. Getting this
          // wrong by even a constant per-dim offset silently reranks everything — the failure is
          // confident garbage, not an error.
          dot += this.queryScratch[i] * ((blob[i] - 127) * scale);
        }
        scored.add({ id, score: dot });
      }
      const best = scored.sorted();
      // Absolute abstention rejects unrelated spaces; the relative window prevents a long tail of
      // weak-but-positive vectors from receiving the same RRF vote as the query's true neighbours.
      const denseFloor = Math.max(this.minDenseScore, (best[0]?.score ?? 0) - 0.05);
      // A barely-admitted neighbour should not receive the same vote as
      // a near-exact semantic match. Scale the list, not individual ranks.
      denseWeight = Math.max(0, Math.min(1, best[0]?.score ?? 0)) ** 2;
      denseIds = best.filter((s) => s.score >= denseFloor).map((s) => s.id);
    }

    // Rank the first excerpt of each file before its siblings. Otherwise
    // duplicate windows consume rank positions even if later deduplicated.
    const distinct = (ids: string[]) => {
      const files = new Set<string>();
      const first: string[] = [], rest: string[] = [];
      for (const id of ids) {
        const file = this.tagsById.get(id)?.find(tag => tag.startsWith('file:'));
        if (file && files.has(file)) rest.push(id);
        else {
          if (file) files.add(file);
          first.push(id);
        }
      }
      return first.concat(rest);
    };
    const sources = {
      lexical: { ids: distinct(lexicalIds), weight: 3 },
      dense: { ids: distinct(denseIds), weight: denseWeight },
    };

    // Rerank window: candidates' texts fetched from FTS only now, only for the window.
    // A shallow code search needs top ranks to matter. With the generic
    // smoothing constant a weak vote near the bottom of each list could
    // displace the best lexical match even after reranking.
    const rankOffset = 0;
    let ordered = reciprocalRankFusion(sources, rankOffset);
    let reranked = false;
    if (this.reranker && ordered.length > 1) {
      const window = ordered.slice(0, 24);
      const texts = this.textsFor(window.map((w) => w.id), locations);
      const present = window.filter((w) => texts.has(w.id));
      if (present.length > 1) {
        const scores = await this.reranker
          .rerank(query, present.map((w) => ({ id: w.id, text: texts.get(w.id)! })))
          .catch(() => null);
        if (scores?.length) {
          // The window selects candidates. Preserve the two original ranks
          // for the final vote so agreement survives a noisy reranker.
          const eligible = new Set(present.map(hit => hit.id));
          ordered = reciprocalRankFusion({
            ...sources,
            rerank: { weight: 0.5, ids: scores.map(score => score.id).filter(id => eligible.has(id)) },
          }, rankOffset);
          reranked = true;
        }
      }
    }

    this.mode = { lexical: lexicalIds.length > 0 || !queryVector, dense: denseIds.length > 0, reranked };

    // Prefer distinct files within a short ranked window before loading
    // text. A scoped search can still fill every slot with the same file.
    const window = ordered.slice(0, limit + Math.min(12, 2 * limit));
    const ids = distinct(window.map(candidate => candidate.id));
    // Code only. Keep citation order for documents and preserve explicit
    // dense diagnostics. The extra reads are bounded by the same short list.
    const diversify = tagSet?.size === 1 && tagSet.has('code') && mode !== 'dense'
      && limit > 1 && window.length <= 24 && ids.length > limit;
    const texts = this.textsFor(diversify ? ids : ids.slice(0, limit), locations);
    const finalIds = diversify ? diverseCodeHits(ids, texts, limit) : ids.slice(0, limit);

    // Coordinated code searches must perform no writes outside a sync.
    // Composer stores retain their existing usage accounting.
    if (!this.coordinated && !this.reading && finalIds.length) {
      const now = Date.now();
      for (let i = 0; i < finalIds.length; i += 128) {
        const batch = finalIds.slice(i, i + 128);
        this.db.prepare('UPDATE docs SET last_used = ? WHERE id IN (' + batch.map(() => '?').join(',') + ')').run(now, ...batch);
      }
    }

    return finalIds.map((id) => ({
      id,
      metadata: { tags: this.tagsById.get(id) ?? [], content: texts.get(id) ?? '' },
      lastUsedAt: Date.now(),
    }));
  }

  /** Re-embed chunks stored without vectors (keyless first sync) — bounded batches, SQL updates. */
  async backfillPending(batch: number = 64, allowed?: (id: string, tags: string[]) => boolean): Promise<{ embedded: number; pending: number }> {
    if (!this.db || !this.embeddings) return { embedded: 0, pending: 0 };
    const rows: { id: string; text: string; rowid: number }[] = [];
    // Page IDs only. The Bun adapter materializes each result set, so a scoped
    // search must never read an entire corpus of missing passage bodies.
    const stmt = this.db.prepare(
      `SELECT f.rowid AS rid, f.id AS id FROM fts f
       LEFT JOIN embs e ON e.chunk_id = f.id AND e.space = ?
       WHERE f.rowid > ? AND e.chunk_id IS NULL ORDER BY f.rowid LIMIT ?`,
    );
    const current = this.db.prepare('SELECT content FROM fts WHERE rowid = ? AND id = ?');
    const tags = this.db.prepare('SELECT tags FROM docs WHERE id = ?');
    const permitted = (id: string) => !allowed || allowed(id, JSON.parse(tags.get(id)?.tags ?? '[]'));
    let cursor = 0;
    while (rows.length < batch) {
      const page = stmt.all(this.embeddings.id, cursor, 64);
      if (!page.length) break;
      for (const row of page) {
        cursor = Number(row.rid);
        const id = String(row.id);
        if (!permitted(id)) continue;
        const text = current.get(cursor, id)?.content;
        if (typeof text === 'string') rows.push({ id, text, rowid: cursor });
        if (rows.length >= batch) break;
      }
      if (page.length < 64) break;
    }
    if (!cursor) this.completeSpace = this.embeddings.id;
    if (!rows.length) return { embedded: 0, pending: 0 };

    const vectors = await this.embeddings.embed(rows.map((r) => r.text), 'passage').catch(() => null);
    if (!vectors) return { embedded: 0, pending: rows.length };

    // The first response can establish the actual vector width. Text can also
    // be replaced or removed during the network call.
    const space = this.embeddings.id;
    const ins = this.db.prepare('INSERT OR REPLACE INTO embs (chunk_id, space, scale, vec) VALUES (?, ?, ?, ?)');
    let embedded = 0;
    this.db.exec('BEGIN');
    try {
      rows.forEach((row, i) => {
        if (!vectors[i] || !permitted(row.id) || current.get(row.rowid, row.id)?.content !== row.text) return;
        const { blob, scale } = quantizeInt8(vectors[i]);
        ins.run(row.id, space, scale, blob);
        embedded++;
      });
      this.db.exec('COMMIT');
      this.rowIndex = undefined;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    const pending = Number(
      this.db.prepare(
        'SELECT COUNT(*) AS n FROM fts f WHERE NOT EXISTS (SELECT 1 FROM embs e WHERE e.chunk_id = f.id AND e.space = ?)',
      ).get(space)?.n ?? 0,
    );
    if (!pending) this.completeSpace = space;
    return { embedded, pending };
  }

  private hasEligibleChunk(allowed: (id: string) => boolean): boolean {
    for (const id of this.tagsById.keys()) if (allowed(id)) return true;
    return false;
  }

  private searchTerms(query: string): string[] {
    const terms = [...new Set(tokenize(query))];
    const limit = 24;
    if (terms.length <= limit) return terms;

    // Use document frequency across the request, so identifiers at the end
    // compete with the introduction. Bound SQL parameters even on pasted logs.
    const candidates = terms.length > 512 ? [...terms.slice(0, 256), ...terms.slice(-256)] : terms;
    try {
      this.db!.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.code_terms USING fts5vocab(main, fts, 'row')");
      const params = candidates.map(() => '?').join(',');
      const rows = this.db!.prepare(
        `SELECT term FROM code_terms WHERE term IN (${params}) ORDER BY doc, term LIMIT ?`,
      ).all(...candidates, limit);
      if (rows.length) return rows.map(row => String(row.term));
    } catch { /* Some SQLite builds omit the vocabulary module. */ }
    return terms.slice(0, limit);
  }

  // The contentless word index uses the original FTS row numbers. Keep just
  // identifiers, never text. External SQLite commits change data_version.
  private sourceRows(): ReadonlyMap<number, string> {
    const version = Number(this.db!.prepare('PRAGMA data_version').get().data_version);
    if (this.rowIndex?.version === version) return this.rowIndex.ids;
    const ids = new Map<number, string>();
    let bytes = 0;
    for (const row of this.db!.prepare('SELECT rowid,id FROM fts').iterate()) {
      if (ids.size >= this.maxVectors) return new Map(); // Older, larger stores use the SQL fallback.
      ids.set(row.rowid, row.id);
      bytes += 48 + row.id.length * 2;
    }
    this.rowIndex = { version, ids, bytes };
    return ids;
  }

  private textsFor(ids: string[], locations?: ReadonlyMap<string, number>): Map<string, string> {
    const out = new Map<string, string>();
    if (!this.db || !ids.length) return out;
    if (locations?.size) {
      // A concurrent replacement may reuse a rowid. Check both identities.
      const exact = this.db.prepare('SELECT content FROM fts WHERE rowid = ? AND id = ?');
      for (const id of ids) {
        const row = locations.get(id);
        if (row == null) continue;
        const text = exact.get(row, id)?.content;
        if (typeof text === 'string') out.set(id, text);
      }
      ids = ids.filter(id => !out.has(id));
    }
    // FTS5's id is UNINDEXED. Scan once for a shortlist, not once per hit.
    for (let i = 0; i < ids.length; i += 128) {
      const batch = ids.slice(i, i + 128);
      const placeholders = batch.map(() => '?').join(',');
      const stmt = this.db.prepare('SELECT id, content FROM fts WHERE id IN (' + placeholders + ')');
      for (const row of stmt.iterate(...batch)) out.set(String(row.id), String(row.content));
    }
    return out;
  }
}

/** int8 quantization: one scale per vector; dequant is (q / 127) * scale. */
function quantizeInt8(vector: number[]): { blob: Uint8Array; scale: number } {
  let maxAbs = 0;
  for (const v of vector) maxAbs = Math.max(maxAbs, Math.abs(v));
  const scale = maxAbs > 0 ? maxAbs / 127 : 1;
  const blob = new Uint8Array(vector.length);
  for (let i = 0; i < vector.length; i++) {
    blob[i] = Math.max(0, Math.min(255, Math.round((vector[i] / scale + 127))));
  }
  return { blob, scale };
}
