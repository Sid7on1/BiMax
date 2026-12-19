import type { Message } from '../core/llm.provider';
import { sourceExcerpt } from '../memory/recall';
import { activeRequestText, carryLaunch } from './history';
import { carriedSummary, summarizeLog } from './log.summary';
import { countTokens } from './request.budget';
import { readPaths } from './working.set';

// A quoted archive reference in repository text is not a receipt. Reuse only
// handles we attached to this exact result, without retaining its original body.
const fitted = new WeakMap<Message, { handle: string; content: string; note: string; summary?: string }>();
export function archivedView(m: Message, content: string, handle: string | null, note = '', summary?: string): Message {
  const view = carryLaunch(m, { ...m, content });
  if (handle) fitted.set(view, { handle, content, note, summary });
  return view;
}

export function resultArchive(m: Message) {
  const prior = fitted.get(m);
  return prior && prior.content === m.content ? prior : undefined;
}

function sections(body: string, files: string[]) {
  if (files.length > 1 && files.length <= 12) {
    const parts = body.split(/\n(?=--- [^\n]+ ---\n)/);
    const headers = files.map(file => '--- ' + file + ' ---\n');
    if (parts.length === files.length && parts.every((part, i) => part.startsWith(headers[i]))) {
      return parts.map((part, i) => ({ header: headers[i], text: part.slice(headers[i].length) }));
    }
  }
  return [{ header: '', text: body }];
}

// Hard admission only. Keep the call, receipt, source fence and grouped paths.
// Quoted passages are observations, never stitched together into edit evidence.
function project(m: Message, files: string[], query: string, allowance: number, archive: (text: string) => string | null) {
  const text = m.content as string;
  const prior = resultArchive(m);
  const open = /^<untrusted source="[^"\n]*">\n/.exec(text)?.[0] ?? '';
  const close = open ? '\n</untrusted>' : '';
  if (open && !text.endsWith(close)) return undefined;
  const body = text.slice(open.length + (prior ? prior.note.length : 0), text.length - close.length);
  const handle = prior ? prior.handle : archive(text);
  if (!handle) return undefined;
  const receipt = m.commandResult ? ' Command result ' + JSON.stringify(m.commandResult) : '';
  const log = prior?.summary ?? carriedSummary(body) ?? (m.commandResult ? summarizeLog(body) : null);
  let note = '[Partial excerpt. Earlier output: ' + handle + ' (ContextArchiveTool).' + receipt + ']\n';
  if (log && countTokens(note + log) < allowance / 2) note += log + '\n';
  const parts = sections(body, files);
  const fixed = countTokens(open + note + parts.map(p => p.header).join('\n') + close);
  const room = allowance - fixed;
  if (room <= 0) return undefined;
  // Estimate density once, then measure each proposed view with the actual
  // tokenizer. Token counts are not monotonic as the selected passages change.
  let width = Math.floor(room * body.length / Math.max(1, countTokens(body)) / parts.length);
  for (let attempt = 0; attempt < 6 && width > 0; attempt++) {
    const excerpt = parts.map(({ header, text }) => header + sourceExcerpt(text, query, width)).join('\n');
    const content = open + note + excerpt + close;
    // Newlines and quotes in source expand on the wire. Budget for the
    // larger representation, keeping the adapter's full-payload guard.
    const tokens = Math.max(countTokens(content), countTokens(JSON.stringify(content)));
    if (tokens <= allowance) {
      return { view: archivedView(m, content, handle, note, log ?? undefined), tokens };
    }
    width = Math.floor(width * 0.95 * room / Math.max(room, tokens - fixed));
  }
  return undefined;
}

export function latestBatch(messages: Message[]) {
  let end = messages.length;
  while (end && messages[end - 1].role !== 'tool') end--;
  let start = end;
  while (start && messages[start - 1].role === 'tool') start--;
  return { start, end };
}

/** Share the available tokens among the latest parallel results. Smaller
 * observations keep their exact bytes first. Nothing is changed on failure. */
export function fitLatestResults(messages: Message[], budget: number, excess: number, archive: (text: string) => string | null): Message[] {
  if (excess <= 0) return messages;
  const { start, end } = latestBatch(messages);
  if (start === end) return messages;
  const calls = new Map(messages[start - 1]?.tool_calls?.map(c => [c.id, c.function]));
  const candidates: { i: number; size: number }[] = [];
  let room = -excess;
  for (let i = start; i < end; i++) {
    const m = messages[i];
    if (typeof m.content !== 'string' || m.reasoning_content || !m.content) continue;
    const size = countTokens(m.content);
    candidates.push({ i, size });
    room += size;
  }
  if (room <= 0) return messages;
  // Measure framing and calls without serializing the oversized bodies a
  // second time. Images and provider-only metadata stay with the adapter.
  if (messages.every(m => !Array.isArray(m.content))) {
    const flexible = new Set(candidates.map(c => c.i));
    const fixed = messages.map((m, i) => ({
      role: m.role, content: flexible.has(i) ? '' : m.content, tool_call_id: m.tool_call_id,
      tool_calls: m.tool_calls, name: m.name, reasoning_content: m.reasoning_content,
    }));
    room = Math.min(room, budget - countTokens(JSON.stringify(fixed)));
    if (room <= 0) return messages;
  }
  const query = activeRequestText(messages, 'newest-first');
  const out = messages.slice();
  candidates.sort((a, b) => a.size - b.size);
  for (const [rank, { i, size }] of candidates.entries()) {
    const allowance = Math.floor(room / (candidates.length - rank));
    if (size <= allowance) {
      const wire = Math.max(size, countTokens(JSON.stringify(messages[i].content)));
      if (wire <= allowance) { room -= wire; continue; }
    }
    const call = calls.get(messages[i].tool_call_id ?? '');
    const files = call?.name === 'ReadFileTool' ? readPaths(call.arguments) : [];
    const result = project(messages[i], files, query, allowance, archive);
    if (!result) return messages;
    out[i] = result.view;
    room -= result.tokens;
  }
  return out;
}
