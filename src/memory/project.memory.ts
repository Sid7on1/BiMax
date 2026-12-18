import { memoryPassage } from './recall';
import { type ProjectNoteSource, VectorStore } from './vector.store';

/**
 * Self-writing project memory. A thin, file-backed layer over the VectorStore that
 * stores durable project knowledge — conventions, decisions, gotchas — and recalls the
 * most relevant entries for a given prompt so they can be injected into context
 * each turn. Retrieval runs the full hybrid pipeline (BM25 + dense + rerank) when the
 * store has an embedding backend, and BM25 alone otherwise — see VectorStore.
 */
export class ProjectMemory {
  constructor(private store?: VectorStore) {}

  /**
   * Adopt the container-configured store (embeddings + reranker riding the chat key pool).
   * Must happen once at boot, before the first turn. Without it this instance searches
   * lexically only. The store binds the project root once and serializes writes across workers.
   */
  useStore(store: VectorStore): void {
    this.store = store;
  }

  /** The backing store, so callers that need raw hybrid search (AgentLoop auto-recall) share this index. */
  get backingStore(): VectorStore {
    return this.store ??= new VectorStore();
  }

  async remember(
    content: string, kind: 'convention' | 'decision' | 'gotcha' | 'note' = 'note', tags: string[] = [],
    options: { source?: ProjectNoteSource; supersedes?: string } = {},
  ): Promise<string> {
    const trimmed = content.trim();
    if (!trimmed) return '';
    return this.backingStore.saveProjectNote(trimmed, kind, tags, options.source ?? 'agent', options.supersedes);
  }

  async forget(id: string): Promise<boolean> {
    if (!id.startsWith('pmem-')) return false;
    return (await this.backingStore.deleteWhere(doc => doc.id === id && doc.metadata.tags.includes('project-memory'))) > 0;
  }

  async recall(query: string, limit = 3): Promise<string[]> {
    // Low lexical floor: project memories are short notes, and a strict word-overlap cutoff
    // would suppress genuinely relevant conventions that the dense/rerank stages surfaced.
    // Tag-scoped IN the store (not post-filtered) so `limit` project-memories means the `limit`
    // BEST project-memories, not "whatever survived after untagged documents took the slots".
    const docs = await this.backingStore.semanticSearch(query, limit, 0.08, { tags: ['project-memory'] });
    return docs.map((d) => d.metadata.content);
  }

  /** A compact context block for injection into the system prompt, or '' if nothing relevant. */
  async recallBlock(query: string, limit = 3): Promise<string> {
    // An automatic hint needs stronger evidence than an explicit memory search.
    // Take the matched passage, even when the note begins with unrelated history.
    const docs = await this.backingStore.semanticSearch(query, limit, 0, {
      tags: ['project-memory'], passages: true, requireRelevantEvidence: true,
    });
    const excerpts = new Set(docs.map(doc => memoryPassage(doc, 240, query).text
      .replace(/\s+/g, ' ').trim().slice(0, 240)).filter(Boolean));
    if (!excerpts.size) return '';
    return '### PROJECT MEMORY (retrieved notes, may be outdated)\n' +
      [...excerpts].map(text => '- ' + JSON.stringify(text)).join('\n');
  }
}

export const globalProjectMemory = new ProjectMemory();
