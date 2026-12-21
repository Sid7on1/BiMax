// Each channel is bound to one checkout by Electron main. Requests cannot name
// a root, a database, a principal, or a recipient. No source bytes travel back.
export type ProjectRequest =
  | { t: 'sync'; id: number; boot: boolean }
  | { t: 'publish'; id: number; revision: string | null }
  | { t: 'compare'; id: number; revision: string; query: string; limit: number; prefix?: string; digest: string }
  | { t: 'cancel'; id: number };

export type ProjectReply =
  | { t: 'writer'; id: number }
  | { t: 'searching'; id: number }
  | { t: 'snapshot'; id: number; revision: string }
  | { t: 'comparison'; id: number; outcome: 'match' | 'different' | 'invalidated' }
  | { t: 'local'; id: number };

export const MAX_PROJECT_REQUESTS = 4;
export const MAX_PROJECT_QUERY = 2048;
export const MAX_PROJECT_LIMIT = 20;

/** Order, exact span and verified file version. Graph decoration remains Thread-local. */
export function comparisonKey(hits: readonly {
  path: string; startLine: number; endLine: number; evidence?: { sourceVersion: string };
}[]): string {
  return JSON.stringify(hits.map(hit => [hit.path, hit.startLine, hit.endLine, hit.evidence?.sourceVersion]));
}
