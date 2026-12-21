import { outcomeError } from '../outcome';
import { ToolDef, buildTool, BuiltTool } from '../tool.factory';
import { IGovernor } from '../../core/interfaces';
import { tokenize } from '../../memory/bm25';
import { stem } from '../../memory/sufficiency';
import type { CodeIndex } from '../../memory/code.index';
import { reportEditExcerpt, type EditEvidenceSink } from '../edit.evidence';

interface ComparedIndex {
  index: CodeIndex;
  revision?: string;
  service: Pick<import('../../engine/project.service.client').ProjectClient, 'compare'>;
}
export type CodeIndexResolver = (cwd: string, signal?: AbortSignal) => Promise<CodeIndex | ComparedIndex>;

// Keep the same excerpt budget, but include the matching source instead
// of spending it on the preceding declaration or a long import block.
function focusedExcerpt(text: string, terms: Set<string>, start: number) {
  const lines = text.split('\n');
  const size = 12;
  let focus = 0;
  let best = 0;
  if (lines.length > size && terms.size) {
    // The word index also finds inflections. Use them to locate the
    // excerpt, keeping exact matches ahead of stem-only matches.
    const stems = new Set([...terms].map(stem));
    for (const [i, line] of lines.entries()) {
      const words = new Set(tokenize(line));
      let exact = 0;
      const related = new Set<string>();
      for (const word of words) {
        if (terms.has(word)) exact++;
        const root = stem(word);
        if (stems.has(root)) related.add(root);
      }
      const score = exact * (stems.size + 1) + related.size;
      if (score > best) {
        best = score;
        focus = i;
      }
    }
  }
  const offset = Math.max(0, Math.min(focus - 3, lines.length - size));
  const excerpt = lines.slice(offset, offset + size);
  return { text: excerpt.join('\n'), first: start + offset, last: start + offset + excerpt.length - 1 };
}

export function createCodeSearchTool(
  governor: IGovernor,
  codeIndex: CodeIndex,
  resolveIndex: CodeIndexResolver = async () => codeIndex,
): BuiltTool {
  const def: ToolDef = {
    name: 'CodeSearchTool',
    description: `Intent search over the CURRENT repository's source code. Local BM25 is always available; optional user-enabled embeddings add semantic fusion and reranking. Finds exact identifiers locally and, when semantic search is enabled, can find where a BEHAVIOUR lives even when you don't know its name.

Prefer GrepTool when you know the exact token (error code, identifier, string literal) — lexical search is faster and exact. Use this when you know the INTENT but not the name.

# Instructions
- **Query in plain intent language.** The retriever ranks path, symbol name, and body together.
- **Edit from exact excerpts:** copy text from the displayed source excerpt. Read a specific line range if you need additional context.
- **Scope when useful:** \`pathPrefix\` (e.g. "src/memory") restricts to a subtree.`,
    schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What the code does, in plain language (or an identifier you half-remember).' },
        limit: { type: 'number', description: 'Results to return (default 5).' },
        pathPrefix: { type: 'string', description: 'Optional subtree scope, e.g. "src/memory".' },
      },
      required: ['query'],
    },
    isDestructive: false,
    isConcurrencySafe: true,
    execute: async (args: { query: string; limit?: number; pathPrefix?: string }, context?: { cwd?: string; signal?: AbortSignal } & EditEvidenceSink) => {
      const cwd = context?.cwd || process.cwd();
      const resolved = context?.signal ? await resolveIndex(cwd, context.signal) : await resolveIndex(cwd);
      const activeIndex = 'index' in resolved ? resolved.index : resolved;
      context?.signal?.throwIfAborted();
      let hits;
      try {
        hits = await (context?.signal ? activeIndex.search(args.query, args.limit || 5, args.pathPrefix, 'hybrid', context.signal)
          : activeIndex.search(args.query, args.limit || 5, args.pathPrefix));
      }
      catch { return outcomeError('io', 'Code search failed. No conclusion about matching files can be drawn; use GrepTool or inspect index storage.'); }
      if ('service' in resolved && resolved.revision) {
        resolved.service.compare(resolved.revision, hits, args.query, args.limit || 5, args.pathPrefix, context?.signal);
      }
      // Results whose files changed and could not be re-verified are left out; say so rather than present the rest as all.
      const dropped = typeof activeIndex.lastDroppedStale === 'number' ? activeIndex.lastDroppedStale : 0;
      const droppedNote = dropped
        ? `${dropped} result${dropped === 1 ? ' was' : 's were'} left out because ${dropped === 1 ? 'its file' : 'their files'} changed after indexing and the index has not caught up. Search again shortly, or read the files directly.`
        : '';
      if (!hits.length) {
        return droppedNote
          ? `No current match. ${droppedNote}`
          : activeIndex.coverage().partial
            ? `No matching code in the ${activeIndex.coverage().partial!.indexed} prioritized files the index covers (of ${activeIndex.coverage().partial!.total}). Some files are not indexed — use GrepTool for exact tokens.`
            : 'No matching code found. The index may still be syncing (first run trickles in over a minute) — try GrepTool for exact tokens.';
      }
      const mode = activeIndex.stats().lastMode;
      const coverage = activeIndex.coverage();
      const partial = (coverage as { partial?: { indexed: number; total: number } | null }).partial ?? null;
      const incomplete = coverage.syncing || coverage.pending === null || coverage.pending > 0 || !!partial;
      const pipeline = `lexical${mode.dense ? '+dense' : ''}${mode.reranked ? '+rerank' : ''}`;
      // Files the results import, or that import them: a behaviour question rarely names the helper, contract or test a
      // change needs (record 50 step 7, benchmark M1 and M2).
      const connected = typeof activeIndex.connectedFiles === 'function'
        ? await activeIndex.connectedFiles(hits.map((h) => h.path)).catch(() => [])
        : [];
      // One directed edge communicates both ends of the relationship.
      const relations = new Set(connected.map(({ path, relation }) => relation.startsWith('imported by ')
        ? '- ' + relation.slice('imported by '.length) + ' — imports ' + path
        : '- ' + path + ' — ' + relation));
      const connectedText = relations.size ? '\nConnected by imports:\n' + [...relations].join('\n') : '';
      const terms = new Set(tokenize(args.query));
      const rendered = await Promise.all(hits.map(async (h) => {
          const related = h.related?.length
            ? `\nRelated by graph: ${h.related.join(' · ')}`
            : '';
          const source = h.evidence;
          // A legacy hit can contain a generated header or a shortened
          // preview. Only a verified source body has exact line offsets.
          const excerpt = source ? focusedExcerpt(source.text, terms, h.startLine)
            : { text: h.text.split('\n').slice(0, 12).join('\n'), first: h.startLine, last: h.endLine };
          if (source?.locator.kind === 'file' && /^sha256:[a-f0-9]{64}$/.test(source.sourceVersion)) {
            await reportEditExcerpt(context, source.locator.path, source.sourceVersion.slice(7), excerpt.text, excerpt.first);
          }
          return `${h.path}:${excerpt.first}-${excerpt.last} · ${h.symbol}${related}\n\`\`\`\n${excerpt.text}\n\`\`\``;
      }));
      return rendered.join('\n---\n') + connectedText + (droppedNote ? `\n${droppedNote}` : '')
        + (partial ? `\nThis project is large: the index covers the ${partial.indexed} prioritized files out of ${partial.total} source files, so a missing result is not proof — use GrepTool for exact tokens.` : '')
        + `\n(${pipeline}${incomplete ? '; index incomplete' : ''})`;
    },
  };
  return buildTool(def, governor);
}
