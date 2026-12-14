import type { Message } from '../core/llm.provider';
import { contentToText, isScreenshotObservationMessage } from '../core/multimodal';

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

// Project only the current request. Never cache command executions or erase
// receipts. The first identical, visible result stays inline, so dropping it
// in a later compaction automatically brings the next copy back in full.
export function shareCommandOutput(messages: Message[]): Message[] {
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
