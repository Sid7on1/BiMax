import { initialEngineState, engineReducer, type TranscriptItem } from '../renderer/src/engine.state';
import { ThreadHistoryPages, THREAD_HISTORY_PAGE_ITEMS } from '../main/thread.history.pages';

const timestamp = '2026-12-07T12:00:00.000Z';
const message = (id: string, content = 'Same text', role: 'assistant' | 'user' = 'assistant'): TranscriptItem => ({
  kind: 'msg', msg: { id, role, content, timestamp },
});

test('the newest page and every older page partition the transcript in order', () => {
  const history = new ThreadHistoryPages();
  const items = Array.from({ length: 147 }, (_, i) => message(String(i)));
  const state = { ...initialEngineState, items };
  const selection = history.select({ id: 'chat', state });
  expect(selection.state.items).toEqual(items.slice(-THREAD_HISTORY_PAGE_ITEMS));
  const revision = selection.history!.revision;
  let cursor = selection.history!.before;
  const loaded = [...selection.state.items];
  while (cursor) {
    const page = history.older('chat', revision, cursor)!;
    expect(page.before).toBeLessThan(cursor);
    loaded.unshift(...page.items);
    cursor = page.before;
  }
  expect(loaded).toEqual(items);
  expect(state.items).toBe(items);
});

test('older pages are scoped to one selection and are retired by a clear', () => {
  const history = new ThreadHistoryPages();
  const state = { ...initialEngineState, items: Array.from({ length: 98 }, (_, i) => message(String(i))) };
  const old = history.select({ id: 'chat', state }).history!;
  expect(history.older('elsewhere', old.revision, old.before)).toBeNull();
  expect(history.older('chat', old.revision, old.before + 1)).toBeNull();
  expect(history.older('chat', old.revision, NaN)).toBeNull();
  const fresh = history.select({ id: 'chat', state }).history!;
  expect(history.older('chat', old.revision, old.before)).toBeNull();
  expect(history.older('chat', fresh.revision, fresh.before)?.items).toHaveLength(THREAD_HISTORY_PAGE_ITEMS);
  history.retire('chat');
  expect(history.older('chat', fresh.revision, fresh.before)).toBeNull();
  expect(engineReducer({ ...state, history: fresh }, { type: 'outbound', msg: { t: 'event', name: 'clear', args: [] } }).history)
    .toBeUndefined();
});

test('large items keep their full body and long reasoning remains available on demand', () => {
  const history = new ThreadHistoryPages();
  const large = message('large', 'あ'.repeat(160_000));
  const thought = { ...message('thought'), thought: 'History reasoning '.repeat(9000) };
  const items = [message('prompt', 'Find the owner', 'user'), large, thought];
  const selection = history.select({ id: 'chat', state: { ...initialEngineState, items } });
  const cursor = selection.history!;
  expect(selection.state.items).toEqual([{ ...thought, thought: undefined, deferredThought: true }]);
  expect(cursor.lastUser).toEqual({ id: 'prompt', at: Date.parse(timestamp) });
  expect(history.older('chat', cursor.revision, cursor.before)).toEqual({ before: 1, items: [large] });
  expect(items[2]).toBe(thought);
});
