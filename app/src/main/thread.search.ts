import { isQuickThread, type ThreadSummary } from '../shared/threads';
import type { SavedThread } from './thread.manager';

export type HistoryScope = { project: string } | { quick: true };

export function inHistoryScope(summary: ThreadSummary, scope: HistoryScope): boolean {
  return 'project' in scope ? !isQuickThread(summary) && summary.root === scope.project : isQuickThread(summary);
}

const fold = (text: string) => text.normalize('NFC').toLowerCase();

export function historyTerms(query: string): string[] {
  return [...new Set(fold(query).split(/\s+/).filter(Boolean))];
}

// Match across messages, without flattening a whole conversation, tool payloads,
// pending approval input or private reasoning into another searchable copy.
export function matchesHistory(
  { summary, state }: Pick<SavedThread, 'summary' | 'state'>,
  terms: readonly string[],
  folder = true,
): boolean {
  const missing = new Set(terms);
  function visit(text: string): boolean {
    const normalized = fold(text);
    for (const term of missing) if (normalized.includes(term)) missing.delete(term);
    return !missing.size;
  }
  if (!missing.size || visit(summary.title || '') || (folder && visit(summary.root))) return true;
  for (const item of state.items) {
    if (item?.kind !== 'msg') continue;
    const msg = item.msg;
    if ((msg?.role === 'user' || msg?.role === 'assistant') && typeof msg.content === 'string' && visit(msg.content))
      return true;
  }
  return false;
}
