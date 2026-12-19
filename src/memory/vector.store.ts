import { EmbeddingRecovery } from './embedding.recovery';
import { stateDir } from '../utils/state.dir';
import { reportCapability } from '../core/capability.status';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Logger } from '../utils';
import { Mutex } from 'async-mutex';
import { Bm25Index, tokenize } from './bm25';
import { BoundedTopK } from '../utils/bounded.top.k';
import { acceptsSemanticRecall, contentStems, projectSymbolMatcher, recallCalibration, recallQueryEvidence, semanticRecallPassage } from './sufficiency';
import { reciprocalRankFusion } from './fusion';
import { chunkDocument } from './chunking';
import { dot, type EmbeddingBackend } from './embeddings';
import type { Reranker } from './rerank';
import { realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { withMemoryWriteTransaction } from './write.transaction';

/**
 * File-backed memory with a four-stage retrieval pipeline.
 *
 *   chunk → { BM25 ∥ dense } → reciprocal rank fusion → cross-encoder rerank
 *
 * Each stage exists because the one before it has a specific ceiling:
 *
 *   - **Chunking** because an embedding is an average: a long note embeds as slightly-about each of
 *     the eight things it covers and strongly about none, so the information is present and the
 *     representation buries it.
 *   - **Two retrievers** because they fail in opposite directions. BM25 owns exact tokens — error
 *     codes, identifiers, branch names — which are precisely where a model that never saw them is
 *     worst. Dense owns paraphrase, which is precisely where a lexical matcher scores zero.
 *   - **Rank fusion** rather than score addition, because BM25 is unbounded and corpus-dependent
 *     while cosine is bounded: adding them lets one drown the other with no error and no way to see
 *     it from the output.
 *   - **Reranking** because both retrievers score a document without ever seeing it beside the
 *     query. That is what makes them fast enough to run over everything, and it is their ceiling.
 *     Fusion is good at putting the right document *somewhere* in the top twenty and mediocre at
 *     putting it in the top three — and the top three is all that fits in a prompt.
 *
 * ## Every stage degrades separately, and says so
 *
 * Embeddings and reranking each need a network and a key. When either is unavailable it returns
 * null and the pipeline runs without that stage — never with a fabricated substitute. A reranker
 * that silently returned its input unchanged, or an embedder that returned hashed pseudo-vectors,
 * would be indistinguishable from one that worked. `lastSearchMode()` reports which stages actually
 * ran, so a caller can admit to degraded results instead of quietly serving them.
 *
 * ## Writes deduplicate before they store
 *
 * A memory that keeps every phrasing of the same fact is a store that slowly fills with near
 * copies, and retrieval then spends its top-three budget on the same fact twice. `storeDocument`
 * therefore merges into an existing document when the new text is near-identical (embedding
 * centroid cosine, with a lexical Jaccard fallback when embeddings are off) instead of appending.
 */
export interface StoredChunk {
  id: string;
  text: string;
  /** Unit-length dense vector, absent until embedded. */
  embedding?: number[];
  /** The vector space `embedding` belongs to. A mismatch invalidates it rather than comparing. */
  space?: string;
}

// Keep the retrieval order within each group. A second answer to the same
// clause should not consume the last slot before a different clause is seen.
function prioritizeCoverage<T extends { id: string }>(ranked: T[], coverage: Map<string, number[]>): T[] {
  if (!coverage.size) return ranked;
  const seen = new Set<number>();
  const first: T[] = [], remaining: T[] = [];
  for (const item of ranked) {
    const facets = coverage.get(item.id) ?? [];
    const addsEvidence = facets.some(facet => !seen.has(facet));
    if (addsEvidence) {
      first.push(item);
      for (const facet of facets) seen.add(facet);
    } else remaining.push(item);
  }
  return first.concat(remaining);
}

export type ProjectNoteSource = 'manual' | 'agent' | 'worker';

export interface VectorDocument {
  id: string;
  /** Fresh on each content replacement; binds delayed work even across an old→new→old edit. */
  generation?: string;
  metadata: {
    tags: string[];
    content: string;
    projectNote?: {
      scope: string;
      source: ProjectNoteSource;
      revision: number;
      supersedes?: string;
    };
  };
  /** Retrieval operates on these; the document is what gets returned. */
  chunks?: StoredChunk[];
  /**
   * Only on search results requested with `SearchOptions.passages`: this document's chunks that matched,
   * best first. Those results are copies, so this is never stored.
   */
  matchedChunks?: StoredChunk[];
  /**
   * When this document was last *retrieved*, not when it was written.
   *
   * Eviction reads this. FIFO — the previous policy — discards the oldest record regardless of how
   * often it has proved useful, which on a memory store means the hard-won fact learned in week one
   * is the first thing thrown away. Least-recently-retrieved keeps what the system actually uses.
   */
  lastUsedAt?: number;
}

/** Which stages ran. Reported rather than inferred — a degraded pipeline looks identical. */
export interface SearchMode {
  lexical: boolean;
  dense: boolean;
  reranked: boolean;
}

export interface SearchOptions {
  /**
   * Restrict retrieval to documents carrying at least one of these tags. Applied BEFORE depth is
   * consumed, not as a post-filter: a caller asking for 3 project-memories must get the 3 best
   * project-memories, not the 3 best documents of which 1 happens to be tagged.
   */
  tags?: string[];
  /**
   * Exclude documents carrying any of these tags. The two injection paths divide the store this
   * way: the persona's prompt block owns project-memory (conventions deliberately re-shown every
   * turn), automatic recall owns everything else — without the exclusion, one memory would be
   * injected twice in the same turn from two paths that cannot see each other.
   */
  excludeTags?: string[];
  /**
   * Restrict retrieval to documents whose tags pass this test, applied before depth is consumed like
   * `tags`. Tag equality cannot express a path scope, and filtering the results afterwards returned
   * nothing whenever out-of-scope documents ranked higher (record 47, A02).
   */
  where?: (tags: readonly string[]) => boolean;
  /**
   * Report which chunks of each result matched (`VectorDocument.matchedChunks`), best first, so a caller
   * can quote the part of a long note that answers instead of its opening (record 47, A03). Honoured by
   * VectorStore; the code store's documents are single chunks already.
   */
  passages?: boolean;
  /** Require query-centered lexical evidence or a strong semantic match for memory recall. */
  requireRelevantEvidence?: boolean;
  /**
   * Which retrievers run. Default 'hybrid'. 'lexical' skips the embedding call entirely (no key,
   * or a caller that wants grep-class results fast); 'dense' skips BM25 — the diagnostic position
   * that isolates what fusion adds over either retriever alone.
   */
  mode?: 'hybrid' | 'lexical' | 'dense';
}

export interface StoreStats {
  documents: number;
  chunks: number;
  /** Chunks with a live vector in the active space. */
  embedded: number;
  /** Chunks the dense stage cannot see — embedded by `backfillEmbeddings` once a key exists. */
  pending: number;
  maxVectors: number;
  lastMode: SearchMode;
}

/** Kept exported: callers outside this module score ad-hoc text against a query with it. */
export function lexicalRelevance(query: string, text: string): number {
  const q = new Set(tokenize(query));
  const d = tokenize(text);
  if (!q.size || !d.length) return 0;
  let hits = 0;
  for (const term of d) if (q.has(term)) hits++;
  return hits / d.length;
}

/**
 * Jaccard over content tokens — the dedup floor when embeddings are off. Word order and length do
 * not matter, which is the point: "the fix asks a freshly spawned child" and "a freshly spawned
 * child is what the fix asks for" are the same memory.
 */
function tokenJaccard(a: string, b: string): number {
  const sa = new Set(tokenize(a));
  const sb = new Set(tokenize(b));
  if (!sa.size || !sb.size) return 0;
  let shared = 0;
  for (const t of sa) if (sb.has(t)) shared++;
  return shared / (sa.size + sb.size - shared);
}

/** Above this a stored document and the incoming text are the same memory in different words. */
const DEDUP_COSINE = 0.92;
/**
 * Lexical corroboration required alongside the cosine. Embedding centroids of two DIFFERENT facts
 * about the same topic can collide above any fixed threshold — the coarser the space (a small
 * Matryoshka cut, a low-dimension model), the easier — and a merge is a deletion of the older
 * memory, so embeddings alone must never be enough to trigger it. A genuine paraphrase shares most
 * of its content words with the original, which a different fact about the same topic does not.
 */
const DEDUP_CORROBORATION = 0.35;
// A single changed word can reverse a decision. Without a second signal
// only collapse formatting variants, keeping code punctuation and order.
function normalizedNote(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').replace(/^\p{Lu}(?=\p{Ll})/u, c => c.toLowerCase())
    .replace(/(\p{L})\.$/u, '$1');
}

/**
 * Unit-length mean of a document's chunk vectors in the given space, or null when it has none
 * there. Chunk-level detail is deliberately averaged away: dedup wants "same fact?", and two
 * phrasings of one note share their centre of mass even when their chunk boundaries differ.
 */
function centroidOf(chunks: StoredChunk[], spaceId: string | null): number[] | null {
  if (!spaceId) return null;
  let sum: number[] | null = null;
  for (const chunk of chunks) {
    if (!chunk.embedding || chunk.space !== spaceId) continue;
    if (!sum) sum = new Array(chunk.embedding.length).fill(0);
    chunk.embedding.forEach((v, i) => { sum![i] += v; });
  }
  if (!sum) return null;
  const norm = Math.sqrt(sum.reduce((acc, v) => acc + v * v, 0));
  if (!norm || !Number.isFinite(norm)) return null;
  return sum.map((v) => v / norm);
}

export interface VectorStoreOptions {
  /** Where the JSON store lives. Default: <cwd>/.breakglass/memory/vectors.json. */
  storePath?: string;
  /** Fixed owner, even when a worker is running inside a temporary worktree. */
  projectRoot?: string;
  /**
   * Document cap before LRU-by-retrieval eviction. The memory store's 500 is tuned for
   * hand-written notes; a code index over a real repo needs an order of magnitude more.
   */
  maxVectors?: number;
  /**
   * How a document becomes chunks. The default splits prose; a code index passes an identity
   * chunker because it pre-chunks by source symbol, and re-splitting code on sentence
   * boundaries would index tokens the file never contained.
   */
  chunker?: (id: string, text: string) => { id: string; text: string }[];
  /**
   * Near-duplicate merging is right for memory (two phrasings of one fact are one memory) and
   * WRONG for code (two files with similar bodies are two files). Default true.
   */
  dedup?: boolean;
}

export class VectorStore {
  private store: VectorDocument[] = [];
  private diskIdentity: string | null = null;
  private readonly STORE_PATH: string;
  private rwMutex = new Mutex();
  private recovery = new EmbeddingRecovery();
  private readonly MAX_VECTORS: number;

  private readonly embeddings: EmbeddingBackend | null;
  private readonly reranker: Reranker | null;
  private readonly chunk: (id: string, text: string) => { id: string; text: string }[];
  private readonly dedup: boolean;
  /** Indexed over CHUNKS, not documents — the unit retrieval scores. */
  private index = new Bm25Index();
  private indexDirty = true;
  /** Mixed-radix positions reuse the stored arrays without allocating an object per chunk. */
  private chunkOwner = new Map<string, number | readonly [number, number]>();
  private duplicateChunkOwners = false;
  private mode: SearchMode = { lexical: true, dense: false, reranked: false };
  /** Recency changed on the read path and is waiting for the coalesced flush (see semanticSearch). */
  private recencyDirty = false;
  private recencyTimer: NodeJS.Timeout | null = null;
  /** Tunable for tests and tight loops; 10s is the production default. */
  private readonly recencyFlushMs = Math.max(1, Number(process.env.BIMAX_RECENCY_FLUSH_MS ?? 10_000));

  private readonly projectScope: string;
  private readonly localLegacyNotes: boolean;
  private otherNotes: VectorDocument[] = [];

  constructor(
    embeddings: EmbeddingBackend | null = null,
    reranker: Reranker | null = null,
    options: VectorStoreOptions = {},
  ) {
    this.embeddings = embeddings;
    this.reranker = reranker;
    const root = path.resolve(options.projectRoot || process.cwd());
    this.STORE_PATH = options.storePath ?? path.join(stateDir('.breakglass', root), 'memory', 'vectors.json');
    let canonical = root;
    try { canonical = realpathSync(root); } catch { /* unopened folder, use its absolute identity */ }
    this.projectScope = createHash('sha256').update(canonical).digest('hex');
    this.localLegacyNotes = path.resolve(this.STORE_PATH) === path.join(root, '.breakglass', 'memory', 'vectors.json');
    this.MAX_VECTORS = Math.max(1, options.maxVectors ?? 500);
    this.chunk = options.chunker ?? ((id, text) => chunkDocument(id, text));
    this.dedup = options.dedup ?? true;
    this.loadStore().catch(() => {});
  }

  lastSearchMode(): SearchMode {
    return this.mode;
  }

  private stemCache = new WeakMap<VectorDocument, { content: string; stems: Set<string> }>();

  /**
   * Which of these stemmed content words appear in no document a search with `scope` could return (see
   * `memory/sufficiency.ts`). Reads the store as the last search left it.
   */
  unknownTerms(stems: readonly string[], scope: Pick<SearchOptions, 'tags' | 'excludeTags' | 'where'> = {}): string[] {
    const remaining = new Set(stems);
    for (const doc of this.store) {
      if (!remaining.size) break;
      const tags = doc.metadata?.tags ?? [];
      if (scope.tags?.length && !tags.some((t) => scope.tags!.includes(t))) continue;
      if (scope.excludeTags?.length && tags.some((t) => scope.excludeTags!.includes(t))) continue;
      if (scope.where && !scope.where(tags)) continue;
      const content = doc.metadata?.content ?? '';
      let cached = this.stemCache.get(doc);
      if (!cached || cached.content !== content) {
        cached = { content, stems: new Set(contentStems(content)) };
        this.stemCache.set(doc, cached);
      }
      for (const term of remaining) if (cached.stems.has(term)) remaining.delete(term);
    }
    return [...remaining];
  }

  /** A snapshot for readouts (/retrieval) — counts, not contents. */
  stats(): StoreStats {
    let chunks = 0;
    let embedded = 0;
    const space = this.embeddings?.id;
    for (const doc of this.store) {
      for (const chunk of doc.chunks ?? []) {
        chunks++;
        if (space && chunk.embedding && chunk.space === space) embedded++;
      }
    }
    return {
      documents: this.store.length,
      chunks,
      embedded,
      pending: chunks - embedded,
      maxVectors: this.MAX_VECTORS,
      lastMode: this.mode,
    };
  }

  private async loadStore(alreadyLocked: boolean = false) {
    const load = async () => {
      try {
        // A retrieval may have updated recency in memory while its coalesced disk flush is still
        // pending. Reloading the file for the next search must not erase that newer timestamp.
        const stat = await fs.stat(this.STORE_PATH, { bigint: true });
        const identity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
        if (identity === this.diskIdentity) return;
        const pendingRecency = this.recencyDirty
          ? new Map(this.store.map((doc) => [doc.id, doc.lastUsedAt ?? 0]))
          : null;
        const data = await fs.readFile(this.STORE_PATH, 'utf-8');
        const parsed = JSON.parse(data);
        if (!Array.isArray(parsed)) throw new Error('Invalid memory store');
        // Keep the persisted model@width stamp. A cold backend only knows its
        // requested width until the first response. Dense scoring checks the
        // observed space and vector length, and backfill replaces stale spaces.
        // Only active records in this folder enter BM25, backfill, eviction and deletion.
        // Keep foreign rows opaque on the same locked read/modify/write transaction.
        this.store = [];
        this.otherNotes = [];
        for (const doc of parsed as VectorDocument[]) {
          const note = doc.metadata?.projectNote;
          const legacy = doc.id.startsWith('pmem-') && doc.metadata?.tags?.includes('project-memory');
          if (note ? note.scope !== this.projectScope : legacy && !this.localLegacyNotes) this.otherNotes.push(doc);
          else this.store.push(doc);
        }
        for (const doc of this.store) {
          if (pendingRecency?.has(doc.id)) {
            doc.lastUsedAt = Math.max(doc.lastUsedAt ?? 0, pendingRecency.get(doc.id) ?? 0);
          }
          // Records written before chunking existed have no `chunks`. Derive them on load rather
          // than migrating the file: a read-time upgrade cannot corrupt anything, and the next
          // write persists the result anyway.
          if (!doc.chunks?.length) {
            const chunks = this.chunk(doc.id, doc.metadata?.content || '').map((c) => ({ id: c.id, text: c.text }));
            doc.chunks = chunks;
          }
        }
        this.diskIdentity = identity;
        this.indexDirty = true;
        Logger.info(`[VectorStore] Loaded ${this.store.length} memories from disk.`);
        reportCapability({ id: 'memory-storage-read', label: 'Memory storage', state: 'ready',
          reason: 'Stored memories were read successfully.', impact: '', action: '' });
      } catch (error: any) {
        if (error?.code === 'ENOENT') {
          this.store = [];
          this.otherNotes = [];
          this.diskIdentity = null;
          this.indexDirty = true;
          return;
        }
        reportCapability({ id: 'memory-storage-read', label: 'Memory storage', state: 'unavailable',
          reason: 'Stored memories could not be read.', impact: 'Memory results cannot be trusted as complete.',
          action: 'Check the memory file and disk access before retrying.' });
        throw error;
      }
    };

    if (alreadyLocked) await load();
    else await this.rwMutex.runExclusive(load);
  }

  private async saveStore() {
    try {
      await fs.mkdir(path.dirname(this.STORE_PATH), { recursive: true });
      const tmp = `${this.STORE_PATH}.${randomUUID()}.tmp`;
      try {
        const rows = this.otherNotes.length ? this.store.concat(this.otherNotes) : this.store;
        await fs.writeFile(tmp, JSON.stringify(rows, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        const written = await fs.stat(tmp, { bigint: true });
        await fs.rename(tmp, this.STORE_PATH);
        const stat = await fs.stat(this.STORE_PATH, { bigint: true });
        // Cache only the bytes we wrote. Another writer may replace/overwrite the destination
        // between rename and stat; its identity must never be attached to our in-memory data.
        const stillOurs = stat.dev === written.dev && stat.ino === written.ino
          && stat.size === written.size && stat.mtimeNs === written.mtimeNs;
        this.diskIdentity = stillOurs ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : null;
      } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
      reportCapability({ id: 'memory-storage-write', label: 'Memory persistence', state: 'ready',
        reason: 'Stored memories were saved successfully.', impact: '', action: '' });
    } catch (error) {
      reportCapability({ id: 'memory-storage-write', label: 'Memory persistence', state: 'unavailable',
        reason: 'Memories could not be saved.', impact: 'The update is not durable.',
        action: 'Check free disk space and memory-directory permissions, then retry.' });
      throw error;
    }
  }

  /** All JSON mutators share one reload/publication authority, including background recency. */
  private async mutateStore<T>(run: () => Promise<T>): Promise<T> {
    return this.rwMutex.runExclusive(() => withMemoryWriteTransaction(this.STORE_PATH, async () => {
      // A same-size rewrite within one filesystem tick can preserve the cached stat identity.
      this.diskIdentity = null;
      await this.loadStore(true);
      try { return await run(); }
      catch (error) {
        // A rejected write must not leave a cache identity that can later republish ghost edits.
        this.diskIdentity = null;
        this.indexDirty = true;
        throw error;
      }
    }));
  }

  private rebuildIndex(): void {
    if (!this.indexDirty) return;
    const documents: { id: string; text: string }[] = [];
    this.chunkOwner = new Map();
    this.duplicateChunkOwners = false;
    const width = this.store.length;
    for (const [docAt, doc] of this.store.entries()) {
      for (const [chunkAt, chunk] of (doc.chunks ?? []).entries()) {
        documents.push({ id: chunk.id, text: chunk.text });
        // Preserve the original lookup's first chunk within the last owning document.
        const previous = this.chunkOwner.get(chunk.id);
        const ownerAt = typeof previous === 'number' ? previous % width : previous?.[0];
        if (ownerAt === docAt) continue;
        if (previous !== undefined) this.duplicateChunkOwners = true;
        const address = chunkAt * width + docAt;
        // The tuple is only a correctness fallback for positions beyond safe integer arithmetic.
        this.chunkOwner.set(chunk.id, Number.isSafeInteger(address) ? address : [docAt, chunkAt]);
      }
    }
    this.index.build(documents);
    this.indexDirty = false;
  }

  private ownerOf(chunkId: string): VectorDocument | undefined {
    const address = this.chunkOwner.get(chunkId);
    return address === undefined ? undefined : this.store[typeof address === 'number' ? address % this.store.length : address[0]];
  }

  private chunkAt(address: number | readonly [number, number], doc: VectorDocument): StoredChunk | undefined {
    return doc.chunks?.[typeof address === 'number' ? Math.floor(address / this.store.length) : address[1]];
  }

  private async prepareDocuments(inputs: { id: string; text: string; tags: string[] }[]) {
    const prepared = inputs.map((input) => ({
      ...input,
      chunks: this.chunk(input.id, input.text).map((c): StoredChunk => ({ id: c.id, text: c.text })),
    }));

    // Embed OUTSIDE the mutex: network call, and the store lock must not serialize behind it.
    const flatText = prepared.flatMap((d) => d.chunks.map((c) => c.text));
    let vectors: number[][] | null = null;
    if (this.embeddings && flatText.length) {
      vectors = await this.embeddings.embed(flatText, 'passage').catch(() => null);
    }
    if (vectors) {
      let k = 0;
      for (const doc of prepared) {
        for (const chunk of doc.chunks) {
          const v = vectors[k++];
          if (v) {
            chunk.embedding = v;
            chunk.space = this.embeddings!.id;
          }
        }
      }
    }

    return prepared;
  }

  /** Each revision has a fresh ID. A delayed correction can never target a newer or re-created note. */
  async saveProjectNote(text: string, kind: string, tags: string[], source: ProjectNoteSource, supersedes?: string): Promise<string> {
    const id = 'pmem-' + randomUUID();
    const [prepared] = await this.prepareDocuments([{ id, text, tags }]);
    return this.mutateStore(async () => {
      const notes = this.store.filter(d => d.id.startsWith('pmem-') && d.metadata.tags.includes('project-memory'));
      const old = supersedes === undefined ? undefined : notes.find(d => d.id === supersedes);
      if (supersedes !== undefined && !old) throw new Error('This project note is missing or has changed. Search memory again.');
      const previous = old?.metadata.projectNote;
      if (old && source !== 'manual' && (!previous || previous.source === 'manual')) {
        throw new Error('Only the user can replace a manual or legacy project note.');
      }
      const duplicate = notes.find(d => d.metadata.content === text && d.metadata.tags[1] === kind);
      if (duplicate && old && duplicate !== old) throw new Error('A different note already contains this fact.');
      const current = old ?? duplicate;
      const prior = current?.metadata.projectNote;
      if (duplicate && (source !== 'manual' || prior?.source === 'manual')) return duplicate.id;
      const doc: VectorDocument = {
        id, generation: randomUUID(), chunks: prepared.chunks, lastUsedAt: Date.now(),
        metadata: {
          tags: Array.from(new Set(['project-memory', kind, ...tags.filter(t => source === 'manual' || t !== 'manual')])), content: text,
          projectNote: {
            source, scope: this.projectScope, revision: current ? (prior?.revision ?? 1) + 1 : 1,
            ...(current ? { supersedes: current.id } : {}),
          },
        },
      };
      // Keep the predecessor ID for provenance, never its stale text or embeddings.
      if (current) this.store[this.store.indexOf(current)] = doc;
      else this.store.push(doc);
      await this.persistDocuments();
      return id;
    });
  }

  async storeDocument(id: string, text: string, tags: string[]): Promise<void> {
    return this.storeDocuments([{ id, text, tags }]);
  }

  /**
   * Store many documents with ONE embedding pass over all their chunks. A code index syncing a
   * directory is hundreds of documents; per-document embed calls would turn that into hundreds of
   * HTTP round trips carrying one vector each, when the backend exists to batch 64 to a call.
   */
  async storeDocuments(inputs: { id: string; text: string; tags: string[] }[]): Promise<void> {
    if (!inputs.length) return;
    const prepared = await this.prepareDocuments(inputs);
    await this.mutateStore(async () => {
      for (const input of prepared) {
        if (input.id.startsWith('pmem-') && this.store.some(d => d.id === input.id && d.metadata.projectNote)) {
          throw new Error('Use an explicit project note correction.');
        }
        // Near-duplicate merge BEFORE insert (memory only — see VectorStoreOptions.dedup): a
        // store that keeps every phrasing of one fact spends its top-three retrieval budget
        // showing the same memory twice. The incoming text replaces the older copy's content
        // (newest phrasing wins) under the OLD id, so references and the retrieval history
        // attached to that memory survive; tags union so nothing is lost.
        const centroid = this.dedup ? centroidOf(input.chunks, this.embeddings?.id ?? null) : null;
        // An explicit update must target its own id, even if the new text
        // now resembles another document.
        const duplicateId = this.dedup && !this.store.some(d => d.id === input.id)
          ? this.findNearDuplicate(input.text, input.tags, centroid) : null;
        const targetId = duplicateId ?? input.id;
        const existing = this.store.find((d) => d.id === targetId);
        const mergedTags = Array.from(new Set([...(existing?.metadata?.tags ?? []), ...input.tags]));
        const doc: VectorDocument = {
          id: targetId,
          generation: randomUUID(),
          metadata: { tags: mergedTags, content: input.text },
          chunks: input.chunks,
          lastUsedAt: Date.now(),
        };
        const existingIdx = this.store.findIndex((d) => d.id === targetId);
        if (existingIdx >= 0) this.store[existingIdx] = doc;
        else this.store.push(doc);
        if (duplicateId) {
          Logger.info(`[VectorStore] Merged near-duplicate of '${duplicateId}' (${input.chunks.length} chunk(s)).`);
        }
      }
      const memorized = prepared.filter((p) => this.store.some((d) => d.id === p.id));
      if (memorized.length) {
        Logger.info(`[VectorStore] Memorized ${memorized.length} document(s) (${prepared.reduce((n, p) => n + p.chunks.length, 0)} chunk(s)).`);
      }

      await this.persistDocuments();
    });
  }

  private async persistDocuments() {
    // Least-recently-USED, not first-in. See `lastUsedAt`.
    if (this.store.length > this.MAX_VECTORS) {
      this.store.sort((a, b) => (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0));
      this.store.splice(0, this.store.length - this.MAX_VECTORS);
    }
    this.indexDirty = true;
    await this.saveStore();
  }

  /**
   * Keep high lexical similarity for ranking. It cannot establish identity.
   * Optional dense retrieval can additionally recognize paraphrases with
   * both centroid and lexical agreement, inside the same scope.
   */
  private findNearDuplicate(incomingText: string, tags: readonly string[], incomingCentroid: number[] | null): string | null {
    let best: { id: string; cosine: number; jaccard: number } | null = null;
    // Tag sets are also retrieval boundaries. Combining tags can expose a
    // note in an unrelated scope. Similar prose with a different literal
    // (port, version, quantity, ticket) is not evidence of a restatement.
    const scope = new Set(tags);
    const literals = (text: string) => JSON.stringify((text.match(/[\p{L}\p{N}._:-]+/gu) ?? [])
      .filter(token => /\p{N}/u.test(token)).map(token => token.replace(/\.+$/, '')));
    const key = normalizedNote(incomingText);
    const values = incomingCentroid ? literals(incomingText) : undefined;
    for (const doc of this.store) {
      if (doc.metadata.projectNote) continue;
      const savedTags = doc.metadata.tags ?? [];
      if (savedTags.length !== scope.size || savedTags.some(tag => !scope.has(tag))) continue;
      if (key && key === normalizedNote(doc.metadata.content)) return doc.id;
      if (!incomingCentroid || values !== literals(doc.metadata.content)) continue;
      const c = centroidOf(doc.chunks ?? [], this.embeddings?.id ?? null);
      if (!c) continue;
      const cosine = dot(incomingCentroid, c);
      const jaccard = tokenJaccard(incomingText, doc.metadata.content);
      if (cosine >= DEDUP_COSINE && jaccard >= DEDUP_CORROBORATION) {
        if (!best || cosine + jaccard > best.cosine + best.jaccard) best = { id: doc.id, cosine, jaccard };
      }
    }
    return best?.id ?? null;
  }

  /** Remove documents matching the predicate. Returns how many were removed. Persists immediately. */
  async deleteWhere(predicate: (doc: VectorDocument) => boolean): Promise<number> {
    return this.mutateStore(async () => {
      const before = this.store.length;
      this.store = this.store.filter((doc) => !predicate(doc));
      const removed = before - this.store.length;
      if (removed > 0) {
        this.indexDirty = true;
        await this.saveStore();
      }
      return removed;
    });
  }

  /**
   * The full pipeline.
   *
   * `minScore` is kept for API compatibility and reinterpreted: RRF scores and cross-encoder logits
   * are not similarities, so a cosine floor is meaningless against them. It is applied as a lexical
   * overlap floor, and ONLY to documents that no semantic stage surfaced. Recall may instead use
   * query-centered lexical coverage, with a separate cosine floor for semantic-only candidates.
   */
  async semanticSearch(query: string, limit: number = 3, minScore: number = 0.25, options: SearchOptions = {}): Promise<VectorDocument[]> {
    if (!query.trim() || limit <= 0) return [];

    const mode = options.mode ?? 'hybrid';
    const relevance = options.requireRelevantEvidence ? recallQueryEvidence(query) : null;
    if (relevance && !relevance.hasTerms) return [];
    const matchesSymbol = relevance && projectSymbolMatcher(query);
    const lexicalEligible = (text: string): boolean => minScore <= 0 || lexicalRelevance(query, text) >= minScore;
    // Tag scoping happens BEFORE depth is consumed (see SearchOptions) — filtering after
    // truncation quietly returns fewer results than asked for whenever unscoped documents rank
    // higher, which reads to the caller as "the memory doesn't exist".
    const tagSet = options.tags?.length ? new Set(options.tags) : null;
    const exclSet = options.excludeTags?.length ? new Set(options.excludeTags) : null;
    const docAllowed = (doc: VectorDocument | undefined): boolean => {
      if (!doc) return false;
      const tags = doc.metadata?.tags ?? [];
      if (tagSet && !tags.some((t) => tagSet.has(t))) return false;
      if (exclSet && tags.some((t) => exclSet.has(t))) return false;
      if (options.where && !options.where(tags)) return false;
      return true;
    };
    // Do not send a request to a remote service when this scope has no memories.
    // Recheck the scope below because the store may change during embedding.
    if (this.embeddings && mode !== 'lexical') {
      const eligible = await this.rwMutex.runExclusive(async () => {
        await this.loadStore(true);
        return this.store.some(docAllowed);
      });
      if (!eligible) {
        this.mode = { lexical: true, dense: false, reranked: false };
        return [];
      }
    }
    const queryVector = this.embeddings && mode !== 'lexical'
      ? (await this.embeddings.embed([query], 'query').catch(() => null))?.[0] ?? null
      : null;
    // Never replay old source chunks via note search. CodeIndex has its own consent gate.
    if (queryVector) await this.recovery.run(batch => this.backfillEmbeddings(batch,
      doc => docAllowed(doc) && !doc.metadata.tags?.includes('code')));
    const calibration = recallCalibration(this.embeddings?.id);
    const denseScore = (chunk: StoredChunk): number | undefined => {
      if (!queryVector || !chunk.embedding || chunk.embedding.length !== queryVector.length || chunk.space !== this.embeddings?.id) return undefined;
      const score = dot(queryVector, chunk.embedding);
      if (!Number.isFinite(score) || score <= 0) return undefined;
      return score;
    };

    const coverage = new Map<string, number[]>();
    let rankedVersion: string | null = null;
    // Stages 1–3 under the lock; stage 4 is another network call and must not hold it.
    const fusedCandidates = await this.rwMutex.runExclusive(async () => {
      await this.loadStore(true);
      if (!this.store.length) return null;
      rankedVersion = this.diskIdentity;
      this.rebuildIndex();

      const allowed = (chunkId: string): boolean => docAllowed(this.ownerOf(chunkId));

      // Deeper than `limit` on purpose: fusion can only promote a candidate that appears in a list,
      // and the reranker can only reorder what it is given. Truncating early throws away the
      // agreement RRF exists to find and the recovery reranking exists to perform. The floor scales
      // with corpus reality: 32 was tuned on a memory store of hundreds of chunks; a code index
      // runs to thousands, where a 32-deep window is a sample, not a ranking.
      const depth = Math.max(limit * 8, 64);
      let lexicalHits = mode === 'dense' ? [] : this.index.search(query).filter(h => allowed(h.id));
      if (relevance) {
        const bestByFacet: number[] = [];
        const ownersByFacet: Set<string>[] = [];
        // Split identifiers improve BM25 recall, but matching the parts of
        // another setting is not evidence for the requested project symbol.
        const projectOwners = new Map<number, Set<string>>();
        const supported = [];
        for (const hit of lexicalHits) {
          const owner = this.ownerOf(hit.id)!;
          const text = this.chunkAt(this.chunkOwner.get(hit.id)!, owner)!.text;
          if (matchesSymbol && owner.metadata.projectNote && !matchesSymbol(text)) continue;
          const points = relevance.coverage(text);
          // Identical stored copies agree. Different notes with the same
          // identifier still require disambiguation, even for a shared chunk.
          const source = owner.metadata.content || owner.id;
          points.forEach((score, i) => {
            if (score <= 0) return;
            if (score > (bestByFacet[i] ?? 0)) {
              bestByFacet[i] = score;
              ownersByFacet[i] = new Set([source]);
              projectOwners.delete(i);
            } else if (score === bestByFacet[i]) {
              ownersByFacet[i].add(source);
            }
            if (matchesSymbol && owner.metadata.projectNote && score === bestByFacet[i]) {
              if (!projectOwners.has(i)) projectOwners.set(i, new Set());
              projectOwners.get(i)!.add(source);
            }
          });
          supported.push({ hit, points, text, owner });
        }
        // Deduplicate only after scoping and ambiguity checks. Do it before
        // the retrieval window, so repeated excerpts cannot crowd out a hit.
        const passages = new Set<string>();
        lexicalHits = [];
        for (const { hit, points, text, owner } of supported) {
          const facets = points.flatMap((score, i) =>
            score > 0 && score === bestByFacet[i] && (!relevance.exactFacets[i] || ownersByFacet[i].size === 1)
              && !(owner.metadata.projectNote && (projectOwners.get(i)?.size ?? 0) > 1) ? [i] : []);
          if (!facets.length || passages.has(text)) continue;
          passages.add(text);
          if (points.length > 1) coverage.set(hit.id, facets);
          lexicalHits.push(hit);
        }
        if (!lexicalHits.length && matchesSymbol && !/\p{N}/u.test(query)) {
          const exact = supported.filter(({ owner }) => owner.metadata.projectNote);
          if (exact.length && exact.every(entry => entry.owner === exact[0].owner)) {
            lexicalHits = exact.map(entry => entry.hit);
          }
        }
        if (lexicalHits.length > depth) lexicalHits = prioritizeCoverage(lexicalHits, coverage);
      }
      const lexical = lexicalHits.slice(0, depth).map(h => h.id);
      const supported = relevance ? new Set(lexicalHits.map(hit => hit.id)) : null;
      const semanticOnly = supported?.size === 0;
      let dense: string[] = [];
      type DenseCandidate = { id: string; score: number; recency: number };
      let denseScored: DenseCandidate[] = [];
      const compare = (a: DenseCandidate, b: DenseCandidate): number =>
        b.score - a.score
        || b.recency - a.recency
        || a.id.localeCompare(b.id);
      if (queryVector && !(semanticOnly && relevance?.anchored)) {
        const scored = new BoundedTopK<DenseCandidate>(depth, compare);
        const distinct = new BoundedTopK<DenseCandidate>(2, compare);
        for (const doc of this.store) {
          if (!docAllowed(doc)) continue;
          if (semanticOnly && matchesSymbol && doc.metadata.projectNote) continue;
          let best: DenseCandidate | undefined;
          for (const chunk of doc.chunks ?? []) {
            if (supported?.size && !supported.has(chunk.id)) continue;
            if (semanticOnly && !semanticRecallPassage(chunk.text)) continue;
            const score = denseScore(chunk);
            if (score === undefined) continue;
            const candidate = { id: chunk.id, score,
              recency: (this.duplicateChunkOwners ? this.ownerOf(chunk.id)?.lastUsedAt : doc.lastUsedAt) ?? 0 };
            if (semanticOnly) {
              if (!best || compare(candidate, best) < 0) best = candidate;
            } else {
              scored.add(candidate);
            }
          }
          if (best) distinct.add(best);
        }
        if (semanticOnly) {
          const [winner, runnerUp] = distinct.sorted();
          // Compare complete documents rather than the first two chunks of a single long note.
          // A close runner-up is a reason to abstain, never a way to fill another recall slot.
          if (winner && acceptsSemanticRecall(calibration, winner.score, runnerUp?.score)) denseScored = [winner];
        } else {
          denseScored = scored.sorted();
        }
        dense = denseScored.map(s => s.id);
      }

      const fused = reciprocalRankFusion({ lexical: { ids: lexical }, dense: { ids: dense } });
      const candidates = (hits: typeof fused) => hits.map(hit => {
        const address = this.chunkOwner.get(hit.id);
        const doc = address === undefined ? undefined : this.store[typeof address === 'number' ? address % this.store.length : address[0]];
        const chunk = address === undefined || !doc ? undefined : this.chunkAt(address, doc);
        return doc && chunk ? { id: hit.id, text: chunk.text, doc, chunk, fromDense: hit.ranks.dense !== undefined } : null;
      }).filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
      const primary = candidates(fused);
      const eligible = new Set<string>();
      for (const candidate of primary) {
        if (!candidate.fromDense && !relevance && !lexicalEligible(candidate.text)) continue;
        eligible.add(candidate.doc.id);
        // Reranking reorders this pool; it never removes a candidate. No backfill is needed.
        if (eligible.size >= limit) return { dense: dense.length > 0, candidates: primary, backfill: [] };
      }

      // Only an underfull primary pool needs document diversity. Keep its original ranks/prefix.
      const lexicalDocuments: string[] = [];
      const seenDocuments = new Set<string>();
      for (const hit of lexicalHits) {
        const doc = this.ownerOf(hit.id)!;
        if (seenDocuments.has(doc.id)) continue;
        const chunk = this.chunkAt(this.chunkOwner.get(hit.id)!, doc)!;
        if (!relevance && !lexicalEligible(chunk.text)) continue;
        seenDocuments.add(doc.id);
        lexicalDocuments.push(hit.id);
        if (lexicalDocuments.length >= limit) break;
      }
      let denseDocuments: string[] = [];
      if (queryVector && !relevance) {
        const known = new Map<VectorDocument, DenseCandidate>();
        if (!this.duplicateChunkOwners) for (const candidate of denseScored) {
          const doc = this.ownerOf(candidate.id)!;
          if (!known.has(doc)) known.set(doc, candidate);
        }
        const documents = new BoundedTopK<DenseCandidate>(limit, compare);
        for (const doc of this.store) {
          if (!docAllowed(doc)) continue;
          // A document represented in the global top-k already has its best chunk there.
          // Reuse it rather than rescoring the long document that crowded out the other sources.
          let best = known.get(doc);
          if (!best) for (const chunk of doc.chunks ?? []) {
            const score = denseScore(chunk);
            if (score === undefined) continue;
            const candidate = { id: chunk.id, score,
              recency: (this.duplicateChunkOwners ? this.ownerOf(chunk.id)?.lastUsedAt : doc.lastUsedAt) ?? 0 };
            if (!best || compare(candidate, best) < 0) best = candidate;
          }
          if (best) documents.add(best);
        }
        denseDocuments = documents.sorted().map(s => s.id);
      }
      const backfill = reciprocalRankFusion({ lexical: { ids: lexicalDocuments }, dense: { ids: denseDocuments } });
      return { dense: dense.length > 0, candidates: primary, backfill: candidates(backfill) };
    });

    if (!fusedCandidates) {
      this.mode = { lexical: true, dense: false, reranked: false };
      return [];
    }

    // Stage 4. A null result keeps the fused order — never a reordering we did not compute.
    let ordered = fusedCandidates.candidates;
    let reranked = false;
    if (this.reranker && ordered.length > 1) {
      const scores = await this.reranker
        .rerank(query, ordered.map((c) => ({ id: c.id, text: c.text })))
        .catch(() => null);
      if (scores?.length) {
        // A remote reranker is another signal, not an oracle. Fuse its ordering with the retrieval
        // ordering so one noisy response cannot erase candidates both first-stage retrievers liked.
        const guarded = reciprocalRankFusion({
          retrieval: { ids: ordered.map((candidate) => candidate.id), weight: 1.25 },
          rerank: { ids: scores.map((score) => score.id) },
        });
        const rank = new Map(guarded.map((hit, i) => [hit.id, i]));
        ordered = [...ordered].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
        reranked = true;
      }
      // Reranking ran outside the lock. A sibling worker can have replaced
      // or removed a memory even if the reranker returned no scores.
      await this.loadStore();
      if (!rankedVersion || rankedVersion !== this.diskIdentity) {
        const current = new Map(this.store.map(doc => [doc.id, doc]));
        const unchanged = ({ doc }: { doc: VectorDocument }) => {
          const live = current.get(doc.id);
          return live && docAllowed(live) && live.generation === doc.generation &&
            live.metadata.content === doc.metadata.content;
        };
        ordered = ordered.filter(unchanged);
        fusedCandidates.backfill = fusedCandidates.backfill.filter(unchanged);
      }
    }

    this.mode = { lexical: true, dense: fusedCandidates.dense, reranked };
    Logger.info(
      `[VectorStore] search "${query.substring(0, 30)}" — lexical${fusedCandidates.dense ? '+dense' : ''}${reranked ? '+rerank' : ''}`,
    );

    // Chunks collapse to documents: several chunks of one note are one result, ranked by its best.
    // With `passages`, each result also keeps the rest of its matching chunks, in rank order.
    const matched = new Map<string, StoredChunk[]>();
    const results: VectorDocument[] = [];
    for (const candidate of prioritizeCoverage(ordered, coverage)) {
      const chunks = matched.get(candidate.doc.id);
      if (chunks && !options.passages) continue;
      if (!chunks && results.length >= limit) {
        if (options.passages) continue;
        break;
      }
      if (!candidate.fromDense && !relevance && !lexicalEligible(candidate.text)) continue;
      if (chunks) {
        chunks.push(candidate.chunk);
        continue;
      }
      matched.set(candidate.doc.id, [candidate.chunk]);
      results.push(candidate.doc);
    }

    // This pool is document-diverse, at most one champion per document from each retriever.
    // It neither reorders the successful prefix nor adds another remote reranking request.
    if (results.length < limit) {
      for (const candidate of fusedCandidates.backfill) {
        if (matched.has(candidate.doc.id)) continue;
        if (!candidate.fromDense && !relevance && !lexicalEligible(candidate.text)) continue;
        matched.set(candidate.doc.id, [candidate.chunk]);
        results.push(candidate.doc);
        if (results.length >= limit) break;
      }
    }

    // Retrieval is what "used" means for eviction. Writing the file on EVERY search was the
    // obvious implementation and it was wrong twice: it puts a disk write on the read path of every
    // query, and — because it cannot be awaited without making every search wait on I/O it does not
    // need — it races anything that inspects the store right after a read. So the in-memory value
    // is updated immediately (eviction reads it on the next write, which persists everything
    // anyway), and the disk copy is flushed by a COALESCED background write: the first retrieval
    // arms one 10s timer, every further retrieval inside the window rides on it, and the timer is
    // unref'd so it can never hold the process open. Worst case is unchanged from before — a
    // crash inside the window forgets recency, which is a hint for eviction, not a fact anything
    // depends on.
    if (results.length) {
      const now = Date.now();
      for (const doc of results) {
        const live = this.store.find((d) => d.id === doc.id);
        if (live) live.lastUsedAt = now;
      }
      this.scheduleRecencyFlush();
    }

    return options.passages
      ? results.map((doc) => ({ ...doc, matchedChunks: matched.get(doc.id) }))
      : results;
  }

  private scheduleRecencyFlush(): void {
    this.recencyDirty = true;
    if (this.recencyTimer) return;
    this.recencyTimer = setTimeout(() => {
      this.recencyTimer = null;
      if (!this.recencyDirty) return;
      // A project can disappear while this timer is pending. Do not create a new
      // transaction directory or an empty memory store just to persist a read hint.
      fs.access(this.STORE_PATH).then(() => this.mutateStore(async () => {
        if (this.diskIdentity !== null && this.store.length) await this.saveStore();
        this.recencyDirty = false;
      })).catch(() => {
        // Keep the dirty bit: the next retrieval or write gets another chance to persist it.
        this.recencyDirty = true;
      });
    }, this.recencyFlushMs);
    this.recencyTimer.unref?.();
  }

  /** Embed every chunk that has no usable vector. Idempotent; safe to call repeatedly. */
  async backfillEmbeddings(batch: number = 32, allowed?: (doc: VectorDocument) => boolean): Promise<{ embedded: number; pending: number }> {
    if (!this.embeddings) return { embedded: 0, pending: 0 };

    const stale = await this.rwMutex.runExclusive(async () => {
      await this.loadStore(true);
      const out: { id: string; text: string; documentId: string; generation?: string; documentText: string; ordinal: number }[] = [];
      for (const doc of this.store) {
        if (allowed && !allowed(doc)) continue;
        for (const [ordinal, chunk] of (doc.chunks ?? []).entries()) {
          if (!chunk.embedding || chunk.space !== this.embeddings!.id) out.push({
            id: chunk.id, text: chunk.text, documentId: doc.id, generation: doc.generation,
            documentText: doc.metadata.content, ordinal,
          });
          if (out.length >= batch) return out;
        }
      }
      return out;
    });
    if (!stale.length) return { embedded: 0, pending: 0 };

    const vectors = await this.embeddings.embed(stale.map((s) => s.text), 'passage').catch(() => null);
    if (!vectors) return { embedded: 0, pending: stale.length };
    // A backend can learn its actual width on the first response. Bind that observed space now,
    // then recheck it after waiting for publication rather than stamping a later active space.
    const returnedSpace = this.embeddings.id;

    return this.mutateStore(async () => {
      const byId = new Map(this.store.map(doc => [doc.id, doc]));

      let embedded = 0;
      stale.forEach((item, i) => {
        const doc = byId.get(item.documentId);
        const chunk = doc?.chunks?.[item.ordinal];
        if (!doc || (allowed && !allowed(doc)) || doc.generation !== item.generation || doc.metadata.content !== item.documentText
          || !chunk || chunk.id !== item.id || chunk.text !== item.text
          || !vectors[i] || this.embeddings!.id !== returnedSpace) return;
        chunk.embedding = vectors[i];
        chunk.space = returnedSpace;
        embedded++;
      });
      if (embedded) { this.indexDirty = true; await this.saveStore(); }

      let pending = 0;
      for (const doc of this.store) {
        for (const chunk of doc.chunks ?? []) {
          if (!chunk.embedding || chunk.space !== this.embeddings!.id) pending++;
        }
      }
      return { embedded, pending };
    });
  }
}
