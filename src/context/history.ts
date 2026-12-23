import { groupedListing } from './report.inventory';
import type { Message } from '../core/llm.provider';
import { contentToText, isScreenshotObservationMessage } from '../core/multimodal';

// Only trusted, in-process compaction may carry a live observation forward.
// Neither a copied tool id nor a reloaded transcript carries this identity.
// A token avoids retaining the original (potentially large) tool output.
const launches = new WeakMap<Message, object>();

// Historical snapshots are for recall only. Keep them off the transcript,
// wire metadata and live tool identities. Dropping a message releases its view.
const savedReads = new WeakMap<Message, string>();
export function rememberSavedReads(message: Message, view: string): void {
  savedReads.set(message, view);
}

export function withSavedReads(messages: Message[]): Message[] {
  let view = messages;
  for (const [i, message] of messages.entries()) {
    const content = savedReads.get(message);
    if (!content) continue;
    if (view === messages) view = messages.slice();
    view[i] = { ...message, content };
  }
  return view;
}

export function bindLaunch(message: Message): object {
  const key = {};
  launches.set(message, key);
  return key;
}

export function launchOf(message: Message): object | undefined {
  return launches.get(message);
}

export function carryLaunch(original: Message, replacement: Message): Message {
  const key = launches.get(original);
  if (key && replacement.role === 'tool' && original.tool_call_id === replacement.tool_call_id) {
    launches.set(replacement, key);
  }
  return replacement;
}

/** Engine observations/nudges must not replace the human request protected by context trimming. */
export function latestHumanRequest(messages: readonly Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (isHumanRequest(message)) return message;
  }
  return undefined;
}

export function isHumanRequest(message: Message): boolean {
  if (message.role !== 'user') return false;
  if (message.origin !== undefined) return message.origin === 'human' || message.origin === 'steering';
  return !isScreenshotObservationMessage(message) && !/^\[(?:ContextManager|INCOMPLETE REPLY|LOOP DETECTED|Loop Warning|OPERATION BLOCKED)\b/i
    .test(contentToText(message.content));
}

export function activeHumanMessages(messages: readonly Message[]): Message[] {
  const active: Message[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!isHumanRequest(message)) continue;
    active.push(message);
    if (message.origin !== 'steering') break;
  }
  return active.reverse();
}

/** The task and its corrections, without injected attachments or previous tasks. */
export function activeRequestText(messages: readonly Message[], order: 'chronological' | 'newest-first' = 'chronological'): string {
  const active = activeHumanMessages(messages);
  if (order === 'newest-first') active.reverse();
  return active.map(m => m.humanText ?? contentToText(m.content)).join('\n');
}

/**
 * Retain a recent non-system suffix, its complete leading tool exchange, and the full active request.
 * The request can precede many tool rounds: preserving all work since it would defeat compaction.
 * Invalid leading result groups are discarded rather than assigning them to an unrelated call.
 */
export function retainRecentHistory(messages: readonly Message[], count: number): Message[] {
  const history = messages.filter((m) => m.role !== 'system');
  let start = Math.max(0, history.length - Math.max(0, count));
  if (history[start]?.role === 'tool') {
    let owner = start - 1;
    while (owner >= 0 && history[owner].role === 'tool') owner--;
    let end = start;
    while (end < history.length && history[end].role === 'tool') end++;
    const calls = history[owner]?.role === 'assistant' ? history[owner].tool_calls ?? [] : [];
    const ids = new Set(calls.map((call) => call.id));
    const results = history.slice(owner + 1, end);
    const returned = new Set(results.map((result) => result.tool_call_id));
    const complete = calls.length > 0 && ids.size === calls.length && returned.size === results.length
      && results.length === calls.length && results.every((result) => result.role === 'tool' && ids.has(result.tool_call_id ?? ''));
    start = complete ? owner : end;
  }
  const tail = history.slice(start);
  return [...activeHumanMessages(history).filter(message => !tail.includes(message)), ...tail];
}

// Project only after fitting. Every reference must point directly to a visible
// original in this request. Never use an excerpt, a saved pointer, or the
// current task (including steering) as a substitute for edit evidence.
export function shareClosedReadOutput(messages: Message[], originals: readonly Message[]): Message[] {
  const active = activeHumanMessages(messages)[0];
  const end = active ? messages.lastIndexOf(active) : -1;
  if (end < 6) return messages;
  const raw = messages === originals ? undefined : new Set(originals);
  const calls = new Set<string>();
  const results = new Set<string>();
  const ambiguous = new Set<string>();
  for (const m of messages) {
    for (const call of m.tool_calls ?? []) {
      if (calls.has(call.id)) ambiguous.add(call.id);
      calls.add(call.id);
    }
    if (m.tool_call_id) {
      if (results.has(m.tool_call_id)) ambiguous.add(m.tool_call_id);
      results.add(m.tool_call_id);
    }
  }

  const pending = new Map<string, string>();
  const seen = new Map<string, { id: string; text: string; turn: number }>();
  let projected = messages;
  let turn = 0;
  for (let i = 0; i < end; i++) {
    const m = messages[i];
    if (isHumanRequest(m) && m.origin !== 'steering') {
      turn++;
      pending.clear();
    }
    if (!turn || (raw && !raw.has(m))) continue;
    if (m.role === 'assistant') {
      for (const call of m.tool_calls ?? []) {
        if (call.function.name === 'ReadFileTool') pending.set(call.id, call.function.arguments);
      }
    }
    const id = m.tool_call_id;
    const text = m.content;
    if (m.role !== 'tool' || !id || ambiguous.has(id) || !/^[\w-]{1,128}$/.test(id) ||
        m.commandResult || typeof text !== 'string') continue;
    const key = pending.get(id);
    if (!key) continue;
    let args;
    try { args = JSON.parse(key); } catch { continue; }
    if (!args?.path || typeof args.path !== 'string' || args.paths || args.relatedPaths ||
        /["<>\r\n]/.test(args.path)) continue;
    const header = '<untrusted source="file: ' + args.path + '">\n';
    if (text.length < 512 || !text.startsWith(header) || !text.endsWith('\n</untrusted>') ||
        text.includes('[Preview clipped.') || text.includes('[… earlier output abridged …]')) {
      seen.delete(key);
      continue;
    }
    const prior = seen.get(key);
    if (prior?.text !== text) {
      seen.set(key, { id, text, turn });
    } else if (prior.turn !== turn) {
      if (projected === messages) projected = messages.slice();
      projected[i] = { ...m, content: header + JSON.stringify({ sameDisplayedReadAs: prior.id }) + '\n</untrusted>' };
    }
  }
  return projected;
}

// Project only the current request. Never cache command executions or erase
// receipts. The first identical, visible result stays inline, so dropping it
// in a later compaction automatically brings the next copy back in full.
export function shareCommandOutput(messages: Message[], packPaths = false): Message[] {
  const seen = new Map<string, string>();
  let projected = messages;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (isHumanRequest(m)) seen.clear();
    const result = m.commandResult;
    if (m.role !== 'tool' || !m.tool_call_id || result?.exitCode !== 0 || result.running ||
        result.failedToStart || result.stale || result.verificationProblem || result.unexercisedFiles) continue;
    const text = m.content;
    if (typeof text !== 'string' || !text.startsWith('<untrusted source="shell: ') || !text.endsWith('\n</untrusted>')) continue;
    const start = text.indexOf('\n') + 1;
    const body = text.slice(start);
    // The run adds this diagnostic only on subsequent observations. Compare
    // the actual displayed result, retaining every other field and stderr.
    let key = body;
    // Shell receipts are pretty-printed before the first overlap and compact
    // JSON afterwards. Normalize the envelope only, never the output strings.
    if (body.startsWith('{\n') || body.includes('"longLinesSeenEarlierThisTurn":')) {
      try {
        const payload = JSON.parse(body.slice(0, -'\n</untrusted>'.length));
        if (payload?.exitCode === 0 && typeof payload.stdout === 'string') {
          delete payload.longLinesSeenEarlierThisTurn;
          key = JSON.stringify(payload) + '\n</untrusted>';
        }
      } catch { /* A clipped report can only match verbatim. */ }
    }
    const prior = seen.get(key);
    if (!prior) {
      seen.set(key, m.tool_call_id);
      // Pack on first display. The next request reuses the same bytes
      // instead of shortening a directory listing once it ages.
      if (packPaths && body.length > 1200 && !m.observationFailed) {
        try {
          const data = JSON.parse(body.slice(0, -'\n</untrusted>'.length));
          if (data?.exitCode === 0 && !data.stderr && !data.checks && typeof data.stdout === 'string') {
            const stdout = groupedListing(data.stdout);
            if (stdout) {
              if (projected === messages) projected = messages.slice();
              const json = JSON.stringify({...data, stdout}).replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted');
              projected[i] = {...m, content: text.slice(0, start) + json + '\n</untrusted>'};
            }
          }
        } catch { /* Keep non-JSON, clipped or partial results verbatim. */ }
      }
      continue;
    }
    if (prior === m.tool_call_id || /[<>]/.test(prior)) continue;
    const reference = JSON.stringify({exitCode: result.exitCode, sameDisplayedResultAs: prior}) + '\n</untrusted>';
    if (reference.length >= body.length) continue;
    if (projected === messages) projected = messages.slice();
    projected[i] = { ...m, content: text.slice(0, start) + reference };
  }
  return projected;
}
