import { depthPolicy, type ContextDepth } from './depth';
import { sourceExcerpt } from '../memory/recall';
import { readPaths } from './working.set';
import type { Message } from '../core/llm.provider';

// Answer-only requests have no callable tools. Keep observations in order as
// quoted data without replaying a function-call transcript or assistant plans.
// Neither tool arguments nor tool output can enter the system message.
export function reportEvidence(view: Message[]): Message[] {
  const projected: Message[] = [];
  const calls = new Map<string,string>();
  let records: string[] = [];
  function flush() {
    if (!records.length) return;
    projected.push({ role: 'user', origin: 'engine', content:
      '<untrusted source="recorded observations">\n' + records.join('\n') + '\n</untrusted>' });
    records = [];
  }
  for (const message of view) {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      for (const call of message.tool_calls) calls.set(call.id, call.function.name);
    } else if (message.role === 'tool' && typeof message.content === 'string') {
      const data = JSON.stringify({
        id: message.tool_call_id, source: calls.get(message.tool_call_id ?? ''),
        result: message.commandResult, observation: message.content,
      });
      records.push(data.replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted'));
    } else {
      // Preserve multimodal turns and their original call/result pairing.
      if (message.role === 'tool') return view;
      flush();
      projected.push(message);
    }
  }
  flush();
  return projected;
}

// Budget per file, not per call. Short observations return their unused
// space to the pool, so a large directory listing cannot crowd out sources.
export function reportExcerpts(history: Message[], request: string, compact: boolean, depth?: ContextDepth): Message[] {
  const policy = depthPolicy(depth);
  if (!compact && policy.reportTotal === Infinity) return history.slice();
  const reads = new Map<string, string[]>();
  const pieces: { text: string; limit: number; width: number }[] = [];
  const groups = new Map<number, { prefix: string; suffix: string; start: number; count: number }>();
  for (const [index, m] of history.entries()) {
    if (m.role === 'assistant') {
      for (const call of m.tool_calls ?? []) {
        if (call.function.name === 'ReadFileTool') reads.set(call.id, readPaths(call.function.arguments));
      }
    }
    if (m.role !== 'tool' || typeof m.content !== 'string') continue;
    const names = reads.get(m.tool_call_id ?? '');
    const text = m.content;
    const split = text.indexOf('\n') + 1;
    const end = text.lastIndexOf('\n</untrusted>');
    const fenced = text.startsWith('<untrusted source=') && split > 0 && split <= 256 &&
      end > split && text.endsWith('\n</untrusted>');
    const prefix = fenced ? text.slice(0, split) : '';
    const suffix = fenced ? text.slice(end) : '';
    const body = fenced ? text.slice(split, end) : text;
    const parts = names && names.length > 1 ? body.split(/\n(?=--- [^\n]+ ---\n)/) : [body];
    const files = names && parts.length === names.length &&
      parts.every((part, i) => part.startsWith('--- ' + names[i] + ' ---\n')) ? parts : [body];
    groups.set(index, { prefix, suffix, start: pieces.length, count: files.length });
    for (const file of files) {
      const limit = Math.min(file.length, compact ? 12_000 : policy.reportFile);
      pieces.push({ text: file, limit, width: 0 });
    }
  }
  let remaining = compact ? 32_000 : policy.reportTotal;
  const sorted = [...pieces].sort((a, b) => a.limit - b.limit);
  for (const [i, part] of sorted.entries()) {
    part.width = Math.min(part.limit, Math.floor(remaining / (sorted.length - i)));
    remaining -= part.width;
  }
  const view = history.slice();
  for (const [index, group] of groups) {
    const parts = pieces.slice(group.start, group.start + group.count);
    if (parts.every(p => p.text.length <= p.width)) continue;
    const content = parts.map(({ text, width }) => {
      if (text.length <= width) return text;
      const gap = '\n[… excerpt, middle omitted …]\n';
      const edge = Math.max(0, Math.floor((width - 2 * gap.length) / 4));
      if (!edge) return text.slice(0, width);
      const middle = sourceExcerpt(text.slice(edge, -edge), request, width - 2 * (edge + gap.length));
      return text.slice(0, edge) + gap + middle + gap + text.slice(-edge);
    }).join('\n');
    view[index] = { ...history[index], content: group.prefix + content + group.suffix };
  }
  return view;
}
