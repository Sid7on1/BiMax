import { selectPassages } from './passage.selection';
import { reportCapability } from '../core/capability.status';
/**
 * Automatic recall — the stage that decides whether any of the rest is ever used.
 *
 * ## The gap this closes
 *
 * Retrieval was reachable only through `MemoryQueryTool`: the model had to *decide* to search. That
 * makes recall conditional on the model noticing it might not know something, which is the one
 * thing models are reliably bad at. A perfect retrieval pipeline behind a tool the model never
 * calls contributes exactly nothing, and the failure is invisible — the answer is simply worse,
 * with no missing-tool-call to point at.
 *
 * So retrieval runs on the turn, not on request. The tool stays, because an explicit "search my
 * memory for X" is a different and legitimate act; this is the involuntary half.
 *
 * ## Why it does not run on every turn
 *
 * Because most turns do not need it, and a block of recalled memory injected into a turn that was
 * about the previous tool result is not neutral — it is a distraction with a token cost, and at the
 * volume of an agent loop it displaces the working context that turn actually depends on. Three
 * guards, cheapest first:
 *
 *   1. **Only on a user turn.** The turns in between are the model reacting to its own tool output;
 *      it has not asked anything new, so there is nothing new to recall against.
 *   2. **Only on a substantial one.** "yes", "continue", "try again" carry no retrievable intent,
 *      and searching on them returns whatever the store happens to rank highest for noise.
 *   3. **Never twice for the same thing.** A repeated query inside one session re-injects text the
 *      model can already see, which is pure cost.
 *
 * ## Why it is injected as a system note and marked
 *
 * The recalled text is *evidence the system found*, not something the user said, and attributing it
 * to the user would let the model treat a half-relevant old note as a fresh instruction. The block
 * is prefixed so the compaction passes can find and drop it — `ContextManager` already strips
 * `[RepoMap]` blocks the same way — and so a reader of the transcript can tell what the model was
 * given from what it was told.
 */

import type { StoredChunk, VectorDocument, VectorStore } from './vector.store';
import { evidenceSpan, versionOfText, type EvidenceSpan } from '../context/evidence';
import { contentStems } from './sufficiency';

export const RECALL_PREFIX = '[Recalled memory]';

/** Below this a message is an acknowledgement, not a question. Measured in characters. */
const MIN_QUERY_CHARS = 24;

export interface RecallOptions {
  limit?: number;
  signal?: AbortSignal;
  onLookupError?: () => void;
  /** How much recalled text may be injected. A recall bigger than the turn is not help. */
  maxChars?: number;
}

export interface RecalledMemory {
  text: string;
  ids: string[];
  /** What was injected, as evidence: the memory, the version of its stored text, and which part. */
  evidence: EvidenceSpan[];
}

/**
 * Whether this turn should trigger a recall, and on what.
 *
 * Pure and exported so the policy is testable without a store, a model or a loop — every one of the
 * guards above is a decision that can regress silently otherwise.
 */
export function recallQuery(
  role: string,
  content: unknown,
  alreadyAsked: ReadonlySet<string>,
): string | null {
  if (role !== 'user') return null;
  if (typeof content !== 'string') return null;

  const text = content.trim();
  if (text.length < MIN_QUERY_CHARS) return null;
  // Slash commands are instructions to the CLI, not questions about the work.
  if (text.startsWith('/')) return null;
  // Our own injected blocks must never become a query — that recalls against a recall.
  if (text.startsWith(RECALL_PREFIX)) return null;

  const key = recallKey(text);
  if (alreadyAsked.has(key)) return null;
  return text;
}

/** Normalized form used to remember what has already been recalled against this session. */
export function recallKey(query: string): string {
  return versionOfText(query.trim().toLowerCase().replace(/\s+/g, ' '));
}

/**
 * Run the pipeline for this turn and format what it found.
 *
 * Returns null when there is nothing worth injecting, which includes the case where retrieval
 * itself failed — a recall block that says "no memories found" is noise the model has to read.
 */
/** What automatic recall never searches: the persona injects project memory itself, and code belongs to code search. */
const RECALL_EXCLUDED_TAGS = ['project-memory', 'code'];

export async function recallForTurn(
  store: VectorStore,
  query: string,
  options: RecallOptions = {},
): Promise<RecalledMemory | null> {
  options.signal?.throwIfAborted();
  const limit = options.limit ?? 3;
  const maxChars = options.maxChars ?? 1_800;
  if (limit <= 0 || maxChars <= 2) return null;

  let documents;
  try {
    // project-memory is EXCLUDED: the persona already injects those as a prompt block every turn
    // (conventions are deliberately re-shown), and one memory arriving twice — from two paths
    // that cannot see each other — is the exact token cost this module's guards exist to prevent.
    // code is EXCLUDED for the same reason from the other side: source chunks belong to
    // CodeSearchTool, and auto-recall injecting a wall of code into a user turn is displacement,
    // not help. Recall is for durable knowledge; code has its own door.
    documents = await store.semanticSearch(query, limit, 0, { excludeTags: RECALL_EXCLUDED_TAGS, passages: true, requireRelevantEvidence: true });
  } catch {
    options.onLookupError?.();
    options.signal?.throwIfAborted();
    reportCapability({ id: 'memory-recall', label: 'Memory recall', state: 'degraded',
      reason: 'Memory lookup failed.', impact: 'This turn continues without recalled context.',
      action: 'Check memory storage and retrieval settings.' });
    return null;
  }
  options.signal?.throwIfAborted();
  reportCapability({ id: 'memory-recall', label: 'Memory recall', state: 'ready',
    reason: 'Memory lookup completed.', impact: '', action: '' });
  if (!documents.length) return null;
  const parts: string[] = [];
  const ids: string[] = [];
  const evidence: EvidenceSpan[] = [];
  let budget = maxChars;
  for (const [index, doc] of documents.entries()) {
    // Reserve a useful excerpt for later retrieved sources rather than spending the whole
    // prompt allowance on the first long note. Small budgets still prioritize the best source.
    const reservePerSource = MIN_EXCERPT_CHARS + LABEL_ALLOWANCE + 3;
    const later = Math.min(documents.length - index - 1, Math.max(0, Math.floor((budget - reservePerSource) / reservePerSource)));
    // The list marker and inter-item newline count against the body budget.
    const overhead = parts.length ? 3 : 2;
    const available = budget - overhead - later * reservePerSource;
    const passage = memoryPassage(doc, available, query);
    const content = passage.text;
    if (!content || !passage.segments.length) continue;
    // Truncate the last one that fits rather than dropping it: a partial memory is usually still
    // the fact that was wanted, and the alternative is silently recalling less than the budget.
    const shown = content.length <= available ? content : content.slice(0, Math.max(0, available - 1)).trimEnd();
    const slice = shown === content ? content : `${shown}…`;
    if (!shown) break;
    parts.push(`- ${slice}`);
    ids.push(doc.id);
    evidence.push(...memoryEvidence(doc, passage, shown.length));
    budget -= slice.length + overhead;
    if (budget <= 80) break;
  }
  if (!parts.length) return null;

  return {
    ids,
    evidence,
    text: [
      `${RECALL_PREFIX} — retrieved for this turn, not stated by the user. May be outdated; verify before relying on it.`,
      ...parts,
    ].join('\n'),
  };
}

/**
 * The part of a recalled document worth injecting: its matched chunks, best first until `budget` is
 * spent, shown in document order with their position when the document has several. Injecting the start
 * of the document lost the answer whenever it sat further down a long note (record 47, A03). A result
 * without matched chunks, from a store that does not report them, falls back to the whole content.
 */
interface Passage {
  text: string;
  /**
   * What `text` is made of, in order, joined by PASSAGE_JOINER: each chunk's position label and the text shown from it,
   * which is an excerpt (`partial`) when the whole chunk did not fit.
   */
  segments: Array<{ chunk: StoredChunk | null; label: string; body: string; partial?: boolean }>;
}

/** Room left for a label such as "(part 12 of 12, excerpt) " and the joiner, per segment. */
const LABEL_ALLOWANCE = 28;
/** A later chunk is excerpted only when at least this much of the budget is left for it. */
const MIN_EXCERPT_CHARS = 120;

/** Find the strongest cluster of query terms, leaving space after it for the answering value. */
function excerptWithinLine(line: string, weight: ReadonlyMap<string, number>, budget: number): string {
  const hits = Array.from(line.matchAll(/\S+/gu)).flatMap(match => {
    const terms = contentStems(match[0]).filter(term => weight.has(term));
    return terms.length && match[0].length <= budget
      ? [{ start: match.index!, end: match.index! + match[0].length, terms }]
      : [];
  });
  if (!hits.length) return line.slice(0, budget).trimEnd();

  const counts = new Map<string, number>();
  let score = 0;
  const update = (terms: string[], delta: 1 | -1) => {
    for (const term of terms) {
      const before = counts.get(term) ?? 0;
      const after = before + delta;
      counts.set(term, after);
      if (!before || !after) score += delta * weight.get(term)!;
    }
  };
  let left = 0;
  let bestScore = -1;
  let best = { start: hits[0].start, end: hits[0].end };
  for (const hit of hits) {
    update(hit.terms, 1);
    // Use at most two thirds of the excerpt for matched anchors, except for a single long term.
    while (hits[left] !== hit && hit.end - hits[left].start > Math.floor(budget * 2 / 3)) {
      update(hits[left++].terms, -1);
    }
    const start = hits[left].start;
    if (score > bestScore || (score === bestScore && hit.end - start < best.end - best.start)) {
      bestScore = score;
      best = { start, end: hit.end };
    }
  }
  const spare = budget - (best.end - best.start);
  let start = Math.max(0, Math.min(line.length - budget, best.start - Math.floor(spare / 3)));
  let end = start + budget;
  while (start < best.start && !/\s/.test(line[start - 1] ?? ' ') && !/\s/.test(line[start])) start++;
  while (end > best.end && !/\s/.test(line[end - 1]) && !/\s/.test(line[end] ?? ' ')) end--;
  return line.slice(start, end).trim();
}

/**
 * The lines of `text` that best answer `query`, contiguous and within `budget` characters: the line holding the most
 * weight of query terms, widened by its neighbours while they fit. A term weighs more the fewer lines hold it, so a
 * word on every line does not choose the line. With no query term in `text`, its head, as before.
 *
 * This is the "exact span" representation of record 47 §3.4 for recall. Showing the head of a chunk the budget could
 * not hold cut the answer whenever it sat at the chunk's end (context benchmark case B5).
 */
export function answeringExcerpt(text: string, query: string, budget: number): string {
  if (budget <= 0) return '';
  if (text.length <= budget) return text;
  const lines = text.split('\n');
  const { picks, weight } = selectPassages(lines, query, 1);
  if (!picks.length) return text.slice(0, budget).trimEnd();
  return around(lines, picks[0], weight, budget);
}

function around(lines: string[], best: number, weight: ReadonlyMap<string, number>, budget: number,
  min = 0, max = lines.length): string {
  if (lines[best].length > budget) return excerptWithinLine(lines[best], weight, budget);
  let start = best;
  let end = best + 1;
  let length = lines[best].length;
  for (let grew = true; grew;) {
    grew = false;
    if (end < max && length + 1 + lines[end].length <= budget) { length += 1 + lines[end].length; end++; grew = true; }
    if (start > min && length + 1 + lines[start - 1].length <= budget) { start--; length += 1 + lines[start].length; grew = true; }
  }
  return lines.slice(start, end).join('\n').trim();
}

// Source projections can quote several disjoint passages. A memory evidence
// span, in contrast, must always be a single verbatim substring.
export function sourceExcerpt(text: string, query: string, budget: number, fallbackQuery?: string): string {
  if (budget <= 0) return '';
  if (text.length <= budget) return text;
  const gap = '\n[…]\n';
  const lines = text.split('\n');
  const slots = Math.max(1, Math.min(4, Math.floor(budget / (MIN_EXCERPT_CHARS + gap.length))));
  const primary = selectPassages(lines, query, slots);
  // An open-ended request often names no symbols. Only spend otherwise
  // unused slots on locally observed plan terms, never override user matches.
  const { picks, weight } = !primary.picks.length && fallbackQuery
    ? selectPassages(lines, fallbackQuery, slots) : primary;
  if (!picks.length && fallbackQuery !== undefined) {
    // In repetitive source the head and tail already show the common
    // pattern. Spend the middle excerpt on a distinct row if one exists.
    // Normalize only for ranking. Always return the original source.
    const shapes = lines.map(line => line.trim().replace(/\d+/g, '#'));
    const counts = new Map<string, number>();
    let peak = 0;
    for (const shape of shapes) {
      if (!shape) continue;
      const count = (counts.get(shape) ?? 0) + 1;
      counts.set(shape, count);
      peak = Math.max(peak, count);
    }
    if (peak > lines.length / 2) {
      let rare = peak;
      let index = -1;
      // Ignore cut rows at the edges of the excerpt.
      for (let i = 1; i < lines.length - 1; i++) {
        const frequency = counts.get(shapes[i]) ?? peak;
        if (frequency < rare && /[\p{L}\p{N}]/u.test(lines[i])) {
          rare = frequency;
          index = i;
        }
      }
      if (index !== -1) picks.push(index);
    }
  }
  if (!picks.length) return text.slice(0, budget).trimEnd();
  if (picks.length === 1) return around(lines, picks[0], weight, budget);
  // Divide at midpoints so nearby anchors never repeat a source line.
  picks.sort((a, b) => a - b);
  let remaining = budget - gap.length * (picks.length - 1);
  let lo = 0;
  return picks.map((line, i) => {
    const hi = i + 1 < picks.length ? Math.ceil((line + picks[i + 1]) / 2) : lines.length;
    const body = around(lines, line, weight, Math.floor(remaining / (picks.length - i)), lo, hi);
    remaining -= body.length;
    lo = hi;
    return body;
  }).join(gap);
}

const PASSAGE_JOINER = '\n  ';

export function memoryPassage(doc: VectorDocument, budget: number, query: string): Passage {
  const chunks = doc.chunks ?? [];
  const matched = doc.matchedChunks ?? [];
  if (!matched.length || !chunks.length) {
    const whole = (doc.metadata?.content || '').trim();
    const body = whole.length > budget ? answeringExcerpt(whole, query, Math.max(0, budget - LABEL_ALLOWANCE)) : whole;
    const partial = body.length < whole.length;
    return { text: `${partial ? '(excerpt) ' : ''}${body}`, segments: body ? [{ chunk: null, label: partial ? '(excerpt) ' : '', body, partial }] : [] };
  }
  const picked: Array<{ chunk: StoredChunk; body: string }> = [];
  // Give separately matched facts in the same note a chance to survive
  // a long first match. Keep the retrieval winner and fill spare room in
  // rank order. Do not change which documents cleared the relevance gate.
  const cost = LABEL_ALLOWANCE + MIN_EXCERPT_CHARS;
  const slots = Math.min(4, Math.floor(budget / cost));
  const priority = slots >= 2 && matched.length > 1
    ? selectPassages(matched.map(chunk => chunk.text), query, slots, true).picks : [0];
  const order = new Set([...priority, ...matched.keys()]);
  let remaining = budget;
  for (const index of order) {
    const chunk = matched[index];
    const whole = chunk.text.trim();
    const reserve = Math.max(1, priority.length - picked.length);
    const room = Math.floor(remaining / reserve) - LABEL_ALLOWANCE;
    if (picked.length && room < MIN_EXCERPT_CHARS) break;
    const body = answeringExcerpt(whole, query, Math.max(0, room));
    if (!body) continue;
    picked.push({ chunk, body });
    remaining -= body.length + LABEL_ALLOWANCE;
  }
  const segments = picked
    .map(({ chunk, body }) => ({ chunk, body, at: chunks.indexOf(chunk), partial: body.length < chunk.text.trim().length }))
    .sort((a, b) => a.at - b.at)
    .map(({ chunk, body, at, partial }) => {
      const position = chunks.length > 1 && at >= 0 ? `part ${at + 1} of ${chunks.length}` : '';
      const label = position || partial ? `(${[position, partial ? 'excerpt' : ''].filter(Boolean).join(', ')}) ` : '';
      return { chunk, body, label, partial };
    })
    .filter((segment) => segment.body);
  return { text: segments.map((segment) => segment.label + segment.body).join(PASSAGE_JOINER), segments };
}

/**
 * A recalled document as evidence: one span per injected chunk, or one for the whole note when no chunk was reported,
 * holding exactly the text the recall block shows. The first `shownChars` of the passage reached the prompt; a chunk
 * the budget cut is recorded as its visible part and marked partial, and one cut entirely is not recorded. Recording
 * the whole chunk claimed the model saw text it never did (audit 51, U07). The version is the hash of the stored text.
 * A memory records no date, so `validFrom` stays unset rather than guessed.
 */
function memoryEvidence(doc: VectorDocument, passage: Passage, shownChars: number): EvidenceSpan[] {
  const content = doc.metadata?.content || '';
  const chunks = doc.chunks ?? [];
  const base = {
    sourceId: `memory:${doc.id}`,
    sourceVersion: versionOfText(content),
    scope: { tags: doc.metadata?.tags ?? [] },
    derivedFrom: [],
    kind: 'source' as const,
  };
  const spans: EvidenceSpan[] = [];
  let offset = 0;
  passage.segments.forEach((segment, n) => {
    if (n > 0) offset += PASSAGE_JOINER.length;
    const start = offset + segment.label.length;
    offset = start + segment.body.length;
    const text = segment.body.slice(0, Math.max(0, Math.min(segment.body.length, shownChars - start))).trimEnd();
    if (!text) return;
    const partial = text.length < segment.body.length || segment.partial ? { partial: true } : {};
    const locator = segment.chunk
      ? { kind: 'memory' as const, documentId: doc.id, part: chunks.indexOf(segment.chunk) + 1, parts: chunks.length, ...partial }
      : { kind: 'memory' as const, documentId: doc.id, ...partial };
    spans.push(evidenceSpan({ ...base, locator, text }));
  });
  return spans;
}

/**
 * Whether compaction dropped a recall block: `before` held one that `after` no longer contains.
 *
 * Compaction drops recall blocks because they are evidence for the turn they were retrieved for. The
 * session's "already recalled" set has to forget when that happens, or a question whose evidence was
 * compacted away could never recall again (record 47, A04).
 */
export function droppedRecall(
  before: readonly { role: string; content?: unknown }[],
  after: readonly { role: string; content?: unknown }[],
): boolean {
  const kept = new Set(after);
  return before.some((message) =>
    message.role === 'system'
    && typeof message.content === 'string'
    && message.content.startsWith(RECALL_PREFIX)
    && !kept.has(message));
}
