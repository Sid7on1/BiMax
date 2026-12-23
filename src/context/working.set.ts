import type { Message } from '../core/llm.provider';
import { decodeReadPaths } from '../tools/read.arguments';
import { evidenceLimits as policy } from './evidence.limits';
import { groupedListing } from './report.inventory';
import { sourceExcerpt } from '../memory/recall';
import { activeRequestText, isHumanRequest } from './history';
import { isOfflineInspection, scopedInspection } from '../tools/shell.readonly';

// Work in chunks so appending a small result doesn't invalidate the provider's
// cached prefix every round. The request budget still owns the hard limit.
const MIN_RESULT = 3200;

// One entry per live observation. Reuse the exact projected object so the
// token counter can reuse its weak identity cache too. No project-global
// text index or reference to a closed thread.
const excerpts = new WeakMap<Message, {
  source: string; query: string; width: number; files: string; view: Message;
}>();

export function readPaths(args: string): string[] {
  try {
    const a = JSON.parse(args);
    const files = 'paths' in a ? decodeReadPaths(a.paths) : [a.path, ...(a.relatedPaths ?? [])];
    return Array.isArray(files) ? files.filter(p => typeof p === 'string') : [];
  } catch { return []; }
}

export function excerpt(text: string, query: string, width: number): string {
  if (text.length <= width) return text;
  const gap = '\n[… earlier output abridged …]\n';
  // With a small allowance, give matching lines priority over file edges.
  const edge = Math.floor((width - gap.length * 2) / (width < 900 ? 6 : 4));
  const first = text.lastIndexOf('\n', edge);
  const last = text.indexOf('\n', text.length - edge);
  const start = first >= edge / 2 ? first : edge;
  const end = last !== -1 && last <= text.length - edge / 2 ? last + 1 : text.length - edge;
  const room = width - 2 * gap.length - start - (text.length - end);
  const middle = sourceExcerpt(text.slice(start, end), query, room);
  return text.slice(0, start) + gap + middle + gap + text.slice(end);
}

// Preserve the actual decisions behind earlier answers. A generic passage
// search tends to find a declaration or a test name instead of its guards.
// Select complete numbered rows. Gaps are explicit, with original ordering.
function sourceDecisions(part: string, query: string, width: number): string {
  if (part.length <= width) return part;
  const header = /^--- [^\n]+ ---\n/.exec(part)?.[0] ?? '';
  const lines = part.slice(header.length).trimEnd().split('\n');
  if (!lines.every(line => /^\d+:/.test(line))) return excerpt(part, query, width);
  const words = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]{4,}|\d{2,}/g) ?? [];
  const terms = new Set(words(query));
  const scores = lines.map(line => {
    const code = line.slice(line.indexOf(':') + 1).trim();
    if (!code || /^(?:\/\/|\/\*|\*)/.test(code)) return 0;
    const matches = new Set(words(code).filter(term => terms.has(term))).size;
    const branch = /\b(?:if|while|for|switch|case)\b|[!=]==|[<>]=? |(?:&&|\|\|)$/.test(code);
    const effect = /\b(?:return|throw|await|assert|expect|yield)\b|\bthis\.\w+\s*=/.test(code);
    const bound = /\b(?:limit|offset)\s+\d+/i.test(code) || /[<>]=?\s*[\dA-Z]|\b[A-Z_]+\s*=\s*\d/.test(code);
    const delegation = /\breturn\s+(?:await\s+)?[\w.]+\(/.test(code);
    return Math.min(5, matches) * 2 + (branch ? 5 : 0) + (effect ? 4 : 0) + (bound ? 8 : 0) + (delegation ? 7 : 0);
  });
  // Include adjacent context for high-scoring lines before isolated weak matches.
  const ranked = scores.map((score, i) => ({
    i, score: Math.max(score, (scores[i - 1] || 0) * 0.6, (scores[i + 1] || 0) * 0.6),
  })).sort((a, b) => b.score - a.score);
  const gap = '[…]';
  const keep = new Set<number>();
  let room = width - header.length - gap.length - 1;
  for (const { i } of ranked) {
    const cost = lines[i].length + 1 + (1 - Number(keep.has(i - 1)) - Number(keep.has(i + 1))) * (gap.length + 1);
    if (room >= cost) { keep.add(i); room -= cost; }
  }
  if (!keep.size) return excerpt(part, query, width);
  const output: string[] = [];
  for (const [i, line] of lines.entries()) {
    if (keep.has(i)) output.push(line);
    else if (!i || keep.has(i - 1)) output.push(gap);
  }
  return header + output.join('\n');
}

// Treat only successful inspections as expendable during investigation.
// Leave the JSON envelope, exit information, stderr and fence intact.
function inspectionText(m: Message, args: string) {
  const result = m.commandResult;
  const text = m.content;
  if (result?.exitCode !== 0 || result.running || result.failedToStart || result.stale ||
      result.verificationProblem || result.unexercisedFiles || typeof text !== 'string' ||
      !text.startsWith('<untrusted source="shell: ') || !text.endsWith('\n</untrusted>')) return undefined;
  try {
    const command = JSON.parse(args).command;
    if (typeof command !== 'string' || !(isOfflineInspection(command) || scopedInspection(command))) return undefined;
    const start = text.indexOf('\n') + 1;
    const body = JSON.parse(text.slice(start, -'\n</untrusted>'.length));
    if (body.exitCode !== 0 || body.checks || body.stderr || typeof body.stdout !== 'string') return undefined;
    if (groupedListing(body.stdout)) return undefined;
    return (query: string) => {
      // Multi-file shell reads often label each result. Preserve every
      // label and evidence from each section, including the ones in the middle.
      const sections: string[] = body.stdout.split(/\n(?=(?:===|---) [^\n]{1,180} (?:===|---)\n)/);
      const width = Math.max(1200, Math.floor(3600 / sections.length));
      const stdout = sections.map(section => excerpt(section, query, width)).join('\n');
      if (stdout === body.stdout) return text;
      const json = JSON.stringify({ ...body, stdout }).replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted');
      return text.slice(0, start) + json + '\n</untrusted>';
    };
  } catch { return undefined; } // partial or non-JSON output
}

// Only the outgoing view changes. A fresh read or a reference to an earlier
// identical read must always have a full source in the current working set.
export function workingSet(messages: Message[], scope: 'all' | 'closed' | 'active' | 'priorReads' = 'all',
  closedChars = Infinity, focused = false, worker = false): Message[] {
  // A series of small turns can exceed the budget even though no single
  // turn did. Age only older inspections and leave a live turn intact.
  let current = messages.length - 1;
  while (current > 0 && (!isHumanRequest(messages[current]) || messages[current].origin === 'steering')) current--;
  const priorReads = scope === 'priorReads';
  const closed = scope === 'closed' || priorReads;
  let olderChars = 0;
  let olderParts = 0;
  for (let i = 0; i < current; i++) {
    const m = messages[i];
    if (m.role !== 'tool' || typeof m.content !== 'string' || m.content.length < MIN_RESULT) continue;
    if (m.commandResult && (m.commandResult.exitCode !== 0 || m.commandResult.running || m.commandResult.verificationProblem)) continue;
    if (priorReads && (m.observationFailed || !m.content.startsWith('<untrusted source="file: '))) continue;
    olderChars += m.content.length;
    olderParts++;
  }
  // A small window can reach its compaction threshold before the normal
  // report allowance is filled. In that case project the earlier reads now.
  const archive = closed ? olderChars > (priorReads ? closedChars : 0) : olderChars > policy.reportTotal + policy.chunk;
  if (closed && !archive) return messages;
  const followup = archive ? activeRequestText(messages) : '';
  // Closed turns share one allowance. Quantize the divisor so adding a
  // single round doesn't move every excerpt boundary in the prefix.
  const width = priorReads ? Math.floor(closedChars / Math.max(1, olderParts)) : Math.max(closed ? 480 : 900, Math.floor(Math.min(policy.reportTotal, closedChars)
    / 2 ** Math.ceil(Math.log2(Math.max(1, olderParts)))));
  // A follow-up must not expand the entire previous turn. Recompute each
  // closed prefix against its own request, independent of later steering.
  let start = scope === 'active' ? current : 0;
  let view = messages;
  for (let i = start + 1; i <= messages.length; i++) {
    if (i !== messages.length && (!isHumanRequest(messages[i]) || messages[i].origin === 'steering')) continue;
    if (closed && i > current) break;
    const turn = start === 0 && i === messages.length ? messages : messages.slice(start, i);
    const projected = projectTurn(turn, worker, archive && i <= current ? followup : undefined, width,
      focused && i === messages.length, priorReads);
    if (projected !== turn) {
      if (view === messages) view = messages.slice();
      projected.forEach((m, j) => { view[start + j] = m; });
    }
    start = i;
  }
  return view;
}

function projectTurn(messages: Message[], worker: boolean,
  followup: string | undefined, width: number, focused: boolean, priorReads: boolean): Message[] {
  const chunk = worker ? policy.chunk / 2 : policy.chunk;
  let keep = worker ? 1 : policy.recent;
  const batches: { index: number; files: string[]; size: number; batch: number; shell?: (query: string) => string }[] = [];
  let batch = 0;
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const owner = messages[i];
    if (isHumanRequest(owner) && owner.origin !== 'steering') break;
    if (owner.role !== 'assistant' || !owner.tool_calls?.length) continue;
    batch++;
    for (let j = i + 1; j < messages.length && messages[j].role === 'tool'; j++) {
      const result = messages[j];
      if (typeof result.content !== 'string') continue;
      const call = owner.tool_calls.find(tc => tc.id === result.tool_call_id)?.function;
      if (priorReads && call?.name !== 'ReadFileTool') continue;
      if (call?.name === 'BashTool' && result.content.length >= MIN_RESULT) {
        const shell = inspectionText(result, call.arguments);
        if (shell) {
          batches.push({ index: j, files: [], size: result.content.length, batch, shell });
          total += result.content.length;
        }
        continue;
      }
      if (result.commandResult) continue;
      if (!call || (call.name !== 'ReadFileTool' && call.name !== 'GlobTool' && call.name !== 'GrepTool')) continue;
      const files = call.name === 'ReadFileTool' ? readPaths(call.arguments) : [];
      if (call.name === 'ReadFileTool' && !files.length) continue;
      batches.push({ index: j, files, size: result.content.length, batch });
      total += result.content.length;
    }
  }
  // Once the active turn has actually replayed its evidence budget, waiting
  // for two new chunks would keep cold reads in every small follow-up.
  // This projection is never used to construct the final report.
  if (!focused && followup === undefined && total < 2 * chunk) return messages;
  if (followup !== undefined) keep = 0;
  // Keep the question that motivated each read as well as the follow-up.
  // Short follow-ups and structured field names often omit the original symbols.
  const query = priorReads
    ? (followup + '\n' + activeRequestText(messages)).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')
    : followup || activeRequestText(messages);
  // Quantize the middle tier at the same boundaries as the normal view.
  // Keep at least the recent tool batches intact even for very large results.
  const tier = followup === undefined;
  const allowance = tier ? Math.min(MIN_RESULT, Math.floor(chunk / 6)) : Math.min(4200, width);
  const recent = new Set(batches.filter(b => b.batch <= keep).flatMap(b => b.files));
  // A repeated member of two broad reads need not expand every unrelated
  // file at the front of the prefix. Only reuse an existing projection if
  // the recent group still carries the identical member in full.
  const repeated = new Map<string, string>();
  function members(text: string, files: string[]) {
    if (files.length < 2 || !text.startsWith('<untrusted source="file: ') || !text.endsWith('\n</untrusted>')) return undefined;
    const parts = text.slice(text.indexOf('\n') + 1, -'\n</untrusted>'.length).split(/\n(?=--- [^\n]+ ---\n)/);
    if (parts.length === files.length && parts.every((part,i) => part.startsWith('--- ' + files[i] + ' ---\n')))
      return parts.map(part => part.replace(/\n$/, ''));
    return undefined;
  }
  for (const b of batches) {
    if (b.batch > keep) break;
    const m = messages[b.index];
    const parts = !m.observationFailed && members(m.content as string, b.files);
    b.files.forEach((file,i) => {
      if (!repeated.has(file)) repeated.set(file, parts ? parts[i] : '');
    });
  }
  const reserve = tier ? chunk / 2 : chunk;
  let remaining = followup !== undefined ? total : Math.floor(total / chunk) * chunk - reserve;
  if (focused) {
    // Age the first cold result immediately, then move the boundary in
    // half-chunk steps. Appending a small tool result should not invalidate
    // the provider's cached prefix all the way back to the last two rounds.
    const cold = batches.reduce((sum, b) => sum + (b.batch > keep ? b.size : 0), 0);
    remaining = Math.max(1, Math.floor(cold / reserve) * reserve);
  }
  // Leave a short contiguous opening in place. Rewriting even a small
  // first read invalidates every later message in an otherwise warm prefix.
  // Once a result exceeds the allowance, spend no more on this prefix.
  let opening = tier && total >= 2 * chunk ? Math.floor(chunk / 2) : 0;
  let projected = messages;
  for (const {index, files, size, batch, shell} of batches.reverse()) {
    if (remaining <= 0 || batch <= keep) break;
    remaining -= size;
    if (size <= opening) {
      opening -= size;
      continue;
    }
    opening = 0;
    if (size < MIN_RESULT) continue;
    const message = messages[index];
    if (message.observationFailed) continue;
    const text = message.content as string;
    const names = (priorReads ? 'decisions' : '') + JSON.stringify(files);
    const hit = excerpts.get(message);
    if (files.some(file => recent.has(file))) {
      const parts = hit && members(text, files);
      if (!parts || files.some((file,i) => recent.has(file) && repeated.get(file) !== parts[i])) continue;
    }
    if (!shell && hit && hit.source === text && hit.query === query && hit.width === allowance &&
        hit.files === names && hit.view.tool_call_id === message.tool_call_id && hit.view.name === message.name &&
        hit.view.reasoning_content === message.reasoning_content) {
      if (projected === messages) projected = messages.slice();
      projected[index] = hit.view;
      continue;
    }
    let content: string;
    if (shell) {
      content = shell(query);
    } else if (!files.length) {
      content = excerpt(text, query, Math.min(1800, allowance));
    } else {
      if (!text.startsWith('<untrusted source="file: ') || !text.endsWith('\n</untrusted>')) continue;
      const start = text.indexOf('\n') + 1;
      const body = text.slice(start, -'\n</untrusted>'.length);
      // Keep each member of a grouped read represented, including its name.
      const parts = body.split(/\n(?=--- [^\n]+ ---\n)/);
      if (parts.length !== files.length || (parts.length > 1 &&
        parts.some((part, i) => !part.startsWith('--- ' + files[i] + ' ---\n')))) continue;
      const perFile = Math.max(followup === undefined ? 1200 : 480, Math.floor(allowance / parts.length));
      content = text.slice(0, start) + parts.map(p => priorReads ? sourceDecisions(p, query, perFile) : excerpt(p, query, perFile)).join('\n') + '\n</untrusted>';
    }
    if (content.length >= size) continue;
    if (projected === messages) projected = messages.slice();
    projected[index] = { ...message, content };
    if (!shell) excerpts.set(message, { source: text, query, width: allowance, files: names, view: projected[index] });
  }
  return projected;
}
