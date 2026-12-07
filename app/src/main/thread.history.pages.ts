import type { TranscriptItem } from '../renderer/src/engine.state';
import type { ThreadHistoryPage, ThreadSelection } from '../shared/threads';

export const THREAD_HISTORY_PAGE_ITEMS = 48;
const PAGE_BYTES = 384 * 1024;

function pageBefore(items: readonly TranscriptItem[], end: number): ThreadHistoryPage {
  const page: TranscriptItem[] = [];
  let bytes = 0;
  let before = end;
  while (before > 0 && page.length < THREAD_HISTORY_PAGE_ITEMS) {
    const item = items[before - 1];
    const view = item.kind === 'msg' && item.msg.role === 'assistant' && (item.thought?.length ?? 0) > 4096
      ? { ...item, thought: undefined, deferredThought: true }
      : item;
    const size = Buffer.byteLength(JSON.stringify(view));
    // A single large message still gets an exact page of its own.
    if (page.length && bytes + size > PAGE_BYTES) break;
    page.push(view);
    bytes += size;
    before--;
  }
  return { before, items: page.reverse() };
}

function lastUserBefore(items: readonly TranscriptItem[], before: number) {
  for (let i = before - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== 'msg' || item.msg.role !== 'user') continue;
    const at = Date.parse(item.msg.timestamp);
    return Number.isFinite(at) ? { id: item.msg.id, at } : undefined;
  }
  return undefined;
}

/** The main window pages an immutable selection. Disk saves and engine state retain the full transcript. */
export class ThreadHistoryPages {
  private revision = 0;
  private selection?: { id: string; items: readonly TranscriptItem[]; before: number };

  select(value: ThreadSelection): ThreadSelection {
    const { items } = value.state;
    const tail = pageBefore(items, items.length);
    this.selection = tail.before ? { id: value.id, items, before: tail.before } : undefined;
    // The current run's Review cutoff can fall before the first visible page.
    const lastUser = tail.before && !tail.items.some(item => item.kind === 'msg' && item.msg.role === 'user')
      ? lastUserBefore(items, tail.before) : undefined;
    return {
      id: value.id,
      state: { ...value.state, items: tail.items },
      history: {
        revision: ++this.revision,
        before: tail.before,
        ...(lastUser ? { lastUser } : {}),
      },
    };
  }

  older(id: unknown, revision: unknown, before: unknown): ThreadHistoryPage | null {
    const selection = this.selection;
    if (!selection || selection.id !== id || revision !== this.revision || typeof before !== 'number'
      || !Number.isSafeInteger(before) || before <= 0 || before > selection.before) return null;
    return pageBefore(selection.items, before);
  }

  retire(id: string): void {
    if (this.selection?.id === id) this.selection = undefined;
  }
}
