import { nodeRelevance } from './pagerank';
import { IGraphStore, GraphNode } from './models';

// Shared graph-node lookup/formatting used by every graph-backed tool (GraphQueryTool,
// READ_SYMBOL, the context planner, @symbol mentions). Lives in one module so resolution
// semantics (exact-id → unique-keyword → ambiguous) are identical everywhere.

const CRIT_RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };

/** One-line human/agent-readable description of a node. */
export function fmtNode(n: GraphNode): string {
  const crit = n.criticality ? ` [${n.criticality}${n.riskScore != null ? ` risk=${n.riskScore}` : ''}]` : '';
  const where = n.filePath ? ` (${n.filePath})` : '';
  return `${n.type} ${n.name}${crit}${where} — id=${n.id}`;
}

/** Keyword search across name/id/purpose/path, ranked by criticality. */
export function searchNodes(store: IGraphStore, keyword: string, limit = 25): GraphNode[] {
  const kw = keyword.toLowerCase();
  const hits: GraphNode[] = [];
  for (const node of store.getGraph().nodes.values()) {
    const hay = `${node.name} ${node.id} ${node.purpose || ''} ${node.filePath || ''}`.toLowerCase();
    if (hay.includes(kw)) hits.push(node);
    if (hits.length >= limit * 3) break;
  }
  hits.sort((a, b) => (CRIT_RANK[b.criticality || ''] || 0) - (CRIT_RANK[a.criticality || ''] || 0));
  return hits.slice(0, limit);
}

/** Discovery alone can fall back to individual terms. Never use approximate
 * matches for id resolution, source reads or edits. Show each location once. */
export function discoverNodes(store: IGraphStore, query: string, limit = 25): GraphNode[] {
  const literal = searchNodes(store, query, limit);
  const terms = query.trim().split(/\s+/);
  if (literal.length || terms.length < 2) return literal;
  const relevance = nodeRelevance(terms);
  const locations = new Map<string, { node: GraphNode; score: number }>();
  for (const node of store.getGraph().nodes.values()) {
    if (!node.filePath) continue;
    const score = relevance(node);
    if (score > (locations.get(node.filePath)?.score ?? 0)) locations.set(node.filePath, { node, score });
  }
  return [...locations.values()].sort((a, b) => b.score - a.score)
    .slice(0, limit).map(hit => hit.node);
}

/** Resolve a query token to a node id: exact id, then unique keyword match. */
export function resolveNodeId(store: IGraphStore, token: string): { id?: string; ambiguous?: GraphNode[] } {
  if (store.getNode(token)) return { id: token };
  const matches = searchNodes(store, token, store.getGraph().nodes.size);
  if (matches.length === 1) return { id: matches[0].id };
  if (matches.length === 0) return {};
  // Exact NAME match wins over substring matches: a bare "IncrementalAnalyzer" matches the class AND
  // its methods (IncrementalAnalyzer.bootstrap, …) and used to bail as "ambiguous" — but the node
  // named exactly that is unambiguously what was meant. Same for a unique method short name.
  const exactName = matches.filter(n => (n.name || '').toLowerCase() === token.toLowerCase());
  if (exactName.length === 1) return { id: exactName[0].id };
  if (exactName.length > 1) return { ambiguous: exactName.slice(0, 6) };
  // A file-path-looking target (e.g. "src/index.ts") matches the FILE node AND every symbol inside
  // it → "ambiguous". But the model almost always means the FILE itself (its dependents / blast
  // radius), so if there's exactly one FILE among the matches, pick it instead of asking to clarify.
  if (/[/.]/.test(token)) {
    const files = matches.filter(n => n.type === 'FILE');
    if (files.length === 1) return { id: files[0].id };
  }
  return { ambiguous: matches.slice(0, 6) };
}
