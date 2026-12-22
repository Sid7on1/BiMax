import type { Message } from '../core/llm.provider';
import { sourceExcerpt } from '../memory/recall';
import { activeRequestText, carryLaunch, latestHumanRequest } from './history';
import { selectPassages } from '../memory/passage.selection';
import { redactSecrets } from '../security/secret.scan';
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

function readSections(m: Message, files: string[]) {
  if (typeof m.content !== 'string' || !files.length || files.length > 12) return undefined;
  const open = /^<untrusted source="file: [^"\n]*">\n/.exec(m.content)?.[0];
  const note = resultArchive(m)?.note ?? '';
  const close = '\n</untrusted>';
  if (!open || !m.content.startsWith(open + note) || !m.content.endsWith(close)) return undefined;
  const parts = sections(m.content.slice(open.length + note.length, -close.length), files);
  return parts.length === files.length ? parts : undefined;
}

// A large read can go straight from a fitted excerpt to a cleared receipt,
// before normal discovery retirement ever sees it. Keep one matching source
// line per file, bound to the actual receipt, never to an archive ID in text.
// The projection is for answering only. History and edit evidence stay cleared.
export class EarlierReadExcerpts {
  private readonly quotes = new WeakMap<Message, {
    request: Message; id: string; args: string; stub: string; content: string; compact: string;
  }>();

  remember(messages: Message[], index: number, stub: Message, handle: string): void {
    const m = messages[index];
    if (!m.tool_call_id || m.commandResult || m.observationFailed ||
        typeof stub.content !== 'string' || !stub.content.includes(handle) ||
        typeof m.content !== 'string' || !m.content.startsWith('<untrusted source="file: ')) return;
    const request = latestHumanRequest(messages);
    if (!request || messages.lastIndexOf(request) >= index) return;
    let owner = index - 1;
    while (messages[owner]?.role === 'tool') owner--;
    const call = messages[owner]?.tool_calls?.find(c => c.id === m.tool_call_id);
    if (call?.function.name !== 'ReadFileTool') return;
    const args = call.function.arguments;
    const parts = readSections(m, readPaths(args));
    if (!parts) return;
    const open = m.content.slice(0, m.content.indexOf('\n') + 1);
    const close = '\n</untrusted>';
    const query = activeRequestText(messages, 'newest-first');
    const excerpts: string[] = [];
    for (const part of parts) {
      const lines = redactSecrets(part.text).split('\n');
      const [match] = selectPassages(lines, query, 1).picks;
      if (match === undefined || lines[match].length > 240) continue;
      excerpts.push(part.header + lines[match]);
    }
    if (!excerpts.length) return;
    const body = excerpts.join('\n') + close;
    const content = open + '[Historical excerpts only. Earlier output: ' + handle + ' (ContextArchiveTool).]\n' + body;
    if (content.length > 1600 || content.length >= m.content.length) return;
    const compact = open + '[Historical excerpts only.]\n' + body;
    this.quotes.set(stub, { request, id: m.tool_call_id, args, stub: stub.content, content, compact });
  }

  project(messages: Message[], budget: number, measure: (view: Message[]) => number,
    archive: (text: string) => string | null): Message[] {
    const request = latestHumanRequest(messages);
    if (!request || budget <= 0 || messages.some(m => Array.isArray(m.content))) return messages;
    const { start, end } = latestBatch(messages);
    let view = messages;
    let room = 16_000;
    let owner: Message | undefined;
    for (let i = messages.lastIndexOf(request) + 1; i < start && room > 0; i++) {
      const m = messages[i];
      if (m.role !== 'tool') { owner = m; continue; }
      const q = this.quotes.get(m);
      if (!q || q.request !== request || q.id !== m.tool_call_id || q.stub !== m.content ||
          q.content.length > room || m.observationFailed || m.commandResult) continue;
      const call = owner?.tool_calls?.find(c => c.id === q.id);
      if (call?.function.name !== 'ReadFileTool' || call.function.arguments !== q.args) continue;
      if (view === messages) view = messages.slice();
      view[i] = { ...m, content: q.content };
      room -= q.content.length;
    }
    if (view === messages) return messages;
    // Many small paired calls cost more on the wire than a count of their
    // individual bodies suggests. Budget the wrappers before adding history.
    const fits = (items: Message[]) => measure(items) <= budget && wireTokens(items) <= budget;
    if (fits(view)) return view;
    for (let i = start - 1; i > 0; i--) {
      if (view[i] === messages[i]) continue;
      view[i] = { ...messages[i], content: this.quotes.get(messages[i])!.compact };
    }
    if (fits(view)) return view;
    // Share space with a large read only if it can retain its own source
    // excerpts and archive. Never shorten diagnostics or failed operations.
    const latest = messages.slice(start, end);
    if (latest.length && latest.every(m => !m.commandResult && !m.observationFailed &&
        typeof m.content === 'string' && m.content.startsWith('<untrusted source="file: ') &&
        messages[start - 1]?.tool_calls?.some(c => c.id === m.tool_call_id && c.function.name === 'ReadFileTool'))) {
      // fitLatestResults counts serialized wrappers separately. Charging
      // them against the body here as well would double the framing cost.
      const excess = Math.max(1, measure(view) - budget);
      const fitted = fitLatestResults(view, budget, excess, archive);
      if (fitted !== view && fits(fitted)) {
        const query = activeRequestText(messages, 'newest-first');
        const retained = latest.every((m, i) => {
          const shown = fitted[start + i];
          if (m === shown) return true;
          const args = messages[start - 1].tool_calls!.find(c => c.id === m.tool_call_id)!.function.arguments;
          const files = readPaths(args);
          const original = readSections(m, files);
          const projected = readSections(shown, files);
          if (!original || !projected) return false;
          return original.every((part, j) => {
            const lines = part.text.split('\n');
            const [match] = selectPassages(lines, query, 1).picks;
            return match !== undefined && projected[j].text.split('\n').some(s => s.trim() === lines[match].trim());
          });
        });
        if (retained) return fitted;
      }
    }
    let spare = budget - Math.max(measure(messages), wireTokens(messages));
    let changed = false;
    for (let i = start - 1; i > 0; i--) {
      if (view[i] === messages[i]) continue;
      const cost = Math.max(measure([view[i]]) - measure([messages[i]]),
        wireTokens([view[i]]) - wireTokens([messages[i]]));
      if (cost > spare) view[i] = messages[i];
      else { spare -= cost; changed = true; }
    }
    return changed && fits(view) ? view : messages;
  }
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

function wireTokens(messages: Message[], flexible?: Set<number>): number {
  return countTokens(JSON.stringify(messages.map((m, i) => ({
    role: m.role, content: flexible?.has(i) ? '' : m.content, tool_call_id: m.tool_call_id,
    tool_calls: m.tool_calls, name: m.name, reasoning_content: m.reasoning_content,
  }))));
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
    room = Math.min(room, budget - wireTokens(messages, flexible));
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
