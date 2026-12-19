import * as path from 'node:path';
import type { Message } from '../core/llm.provider';
import { readEvidenceFile } from '../core/workflow.evidence';
import { hashFileBytes } from '../memory/file-state-cache';
import type { EditEvidence } from '../tools/edit.evidence';
import { activeHumanMessages } from './history';
import { readArchivedOutput } from './output.archive';
import { countTokens } from './request.budget';

interface Source {
  request: Message;
  id: string;
  args: string;
  digest: string;
  prefix: string;
  revisions: Map<string, string>;
}

function terms(text: string) {
  return new Set(text.toLowerCase().match(/[a-z_][a-z0-9_]{3,}/g) ?? []);
}

// Only the engine can bind a specific projected object to its complete observation.
// No handles, paths or permissions are inferred from model or tool text.
export class ReportRestore {
  private readonly sources = new WeakMap<Message, Source>();

  bind(request: Message, args: string, views: Message[], parts: readonly EditEvidence[], digest: string, prefix: string) {
    const id = views[0]?.tool_call_id;
    if (!id || !parts.length || parts.some(p => p.resultHash !== digest || p.lineage || p.visibleDiff || p.writtenPath)) return;
    const revisions = new Map(parts.map(p => [p.file, p.hash]));
    if (parts.some(p => revisions.get(p.file) !== p.hash)) return;
    for (const view of views) this.sources.set(view, { request, id, args, digest, prefix, revisions });
  }

  // One bounded pass over previously returned reads. Never replace a diagnostic,
  // a recent result or a checklist entry to make space. No changes to edit evidence.
  async project(history: Message[], root: string, bytes: number, tokens: number, signal?: AbortSignal): Promise<Message[]> {
    const request = activeHumanMessages(history)[0];
    if (!request || !(bytes > 0 && tokens > 0)) return history;
    const start = history.lastIndexOf(request);
    const calls = new Map<string, string | undefined>();
    const seen = new Set<string>();
    const candidates: { index: number; source: Source; text: string; cost: number; words: Set<string> }[] = [];
    let capacity = bytes * 8;
    for (let i = start; i < history.length; i++) {
      const m = history[i];
      for (const call of m.tool_calls ?? []) {
        calls.set(call.id, calls.has(call.id) || call.function.name !== 'ReadFileTool' ? undefined : call.function.arguments);
      }
      if (typeof m.content !== 'string') continue;
      for (const word of terms(m.content)) seen.add(word);
      const source = this.sources.get(m);
      if (!source || source.request !== request || source.id !== m.tool_call_id || m.role !== 'tool' ||
          m.observationFailed || m.commandResult || calls.get(source.id) !== source.args ||
          capacity <= 0 || candidates.length >= 48) continue;
      signal?.throwIfAborted();
      const archived = readArchivedOutput('archive:' + source.digest.slice(0, 32));
      if (!archived.ok || archived.sha256 !== source.digest ||
          !archived.text.startsWith('<untrusted source="file: ') || !archived.text.endsWith('\n</untrusted>')) continue;
      capacity -= Buffer.byteLength(archived.text);
      const text = source.prefix + archived.text;
      const cost = Buffer.byteLength(JSON.stringify(text)) - Buffer.byteLength(JSON.stringify(m.content));
      if (cost > 0 && cost <= bytes) candidates.push({index:i, source, text, cost, words:terms(archived.text)});
    }

    let view = history;
    const checked = new Map<string, string>();
    let validationBytes = 16 * 1024 * 1024;
    async function current(source: Source) {
      for (const [file, revision] of source.revisions) {
        const relative = path.relative(root, file);
        if (!path.isAbsolute(file) || !relative || relative === '..' || relative.startsWith('..' + path.sep) ||
            path.isAbsolute(relative)) return false;
        if (!checked.has(file)) {
          try {
            const data = await readEvidenceFile(file, signal, validationBytes, {requireCanonicalPath:true});
            validationBytes -= data.length;
            checked.set(file, hashFileBytes(data));
          } catch {
            signal?.throwIfAborted();
            return false;
          }
        }
        if (checked.get(file) !== revision) return false;
      }
      return true;
    }
    while (candidates.length) {
      let best = -1, score = 0;
      for (const [i, candidate] of candidates.entries()) {
        if (candidate.cost > bytes) continue;
        let gain = 0;
        for (const word of candidate.words) if (!seen.has(word)) gain++;
        if (gain / candidate.cost > score) {
          best = i;
          score = gain / candidate.cost;
        }
      }
      if (best < 0) break;
      const [pick] = candidates.splice(best, 1);
      // The observation is a JSON string embedded in a message. Charge its
      // escaped representation, not just the number of characters on disk.
      const encoded = (value: string) => countTokens(JSON.stringify(JSON.stringify(value)));
      const delta = Math.max(0, encoded(pick.text) - encoded(history[pick.index].content as string));
      if (delta > tokens || calls.get(pick.source.id) !== pick.source.args || !await current(pick.source)) continue;
      if (view === history) view = history.slice();
      view[pick.index] = {...history[pick.index], content:pick.text};
      bytes -= pick.cost;
      tokens -= delta;
      for (const word of pick.words) seen.add(word);
    }
    return view;
  }
}
