import * as path from 'node:path';
import type { EditEvidence } from '../tools/edit.evidence';
import { LLMProvider, Message } from '../core/llm.provider';
import { contentToText } from '../core/multimodal';
import { Logger } from '../utils/logger';
import { fileStateCache, hashFileText } from './file-state-cache';
import { archivedView, EarlierReadExcerpts, fitLatestResults, latestBatch, resultArchive } from '../context/result.fit';
import { excerpt, workingSet } from '../context/working.set';
import { RECALL_PREFIX, sourceExcerpt } from './recall';
import { redactSecrets } from '../security/secret.scan';
import { archiveOutput } from '../context/output.archive';
import { ReportRestore } from '../context/report.restore';
import { ContextEvidence, evidenceSpan, fileEvidence, fileVersion, versionOfText } from '../context/evidence';
import { CONTINUATION_PREFIX, ContinuationState, isContinuationMessage } from '../context/continuation';
import { MESSAGE_FRAMING_TOKENS, countTokens, type RequestRecord } from '../context/request.budget';
import { carriedSummary, summarizeLog } from '../context/log.summary';
import { IGraphStore } from '../graph/models';
import { crossRepoMapSync } from '../graph/cross.repo';
import { compressBacklog, proxyCompress, recordCompression, looksLikeCode } from './headroom.compress';
import { engineEvents } from '../engine/events';
import { activeHumanMessages, activeRequestText, carryLaunch, latestHumanRequest, retainRecentHistory } from '../context/history';
import { withRequestDeadline } from '../utils/request.deadline';
import { types } from 'node:util';


// A surviving read already supplies its own context. Only exact, complete
// results count, never a path mention, a shortened range or a summary.
function retainedFileReads(messages: Message[]): Map<string, Set<string>> {
  const paths = new Map<string, string>();
  const reads = new Map<string, Set<string>>();
  for (const m of messages) {
    if (m.role === 'assistant') {
      for (const call of m.tool_calls ?? []) {
        if (call.function.name !== 'ReadFileTool') continue;
        try {
          const args = JSON.parse(call.function.arguments);
          if (typeof args?.path === 'string' && !args.relatedPaths && !args.paths &&
              args.startLine === undefined && args.endLine === undefined) {
            paths.set(call.id, path.resolve(process.env.BIMAX_THREAD_ROOT || process.cwd(), args.path));
          }
        } catch { /* incomplete call */ }
      }
    }
    if (m.role !== 'tool' || typeof m.content !== 'string' || !m.tool_call_id) continue;
    const file = paths.get(m.tool_call_id);
    if (!file) continue;
    const results = reads.get(file) ?? new Set<string>();
    const body = m.content.startsWith('<untrusted source="file: ') && m.content.endsWith('\n</untrusted>')
      ? m.content.slice(m.content.indexOf('\n') + 1, -'\n</untrusted>'.length) : m.content;
    results.add(body);
    reads.set(file, results);
  }
  return reads;
}

export type ContextMode = 'smart' | 'full';

/**
 * ContextManager — bimax's layered context manager (the analogue of Claude Code's multi-layer
 * compaction stack). Before each API call in SMART mode it runs an ordered set of deterministic
 * passes, cheapest first, so we only pay for the expensive (LLM-summarizing) layer when the cheap
 * ones haven't freed enough room:
 *
 *   1. capToolResults  — truncate any single oversized tool result (no LLM, always).
 *   2. microCompact    — clear OLD tool results, keep the last N intact (no LLM, always).
 *   3. snip            — drop the oldest history beyond a protected tail for runaway sessions (no LLM).
 *   4. compact         — summarize older messages into one system note (LLM, only under token pressure).
 *
 * FULL mode skips all proactive passes — everything is sent until the API itself rejects it, at
 * which point reactiveCompact() recovers. The model always sees the whole history in full mode.
 */
// Module-level graph store reference injected by the container at startup.
// When set, checkAndCompact() injects a compact RepoMap outline at the capToolResults layer.
let _graphStore: IGraphStore | null = null;
/** The note compaction appends to a tool result it compressed; the raw output's archive handle follows it. */
const RAW_OUTPUT_NOTE = 'compressed to save context; the raw output is archived as';

/** The raw output's archive handle in a tool result compaction compressed, or null. */
function rawHandleIn(content: string): string | null {
  const at = content.lastIndexOf(`[${RAW_OUTPUT_NOTE} archive:`);
  if (at < 0) return /… \[\d+ chars elided to save context; the full result is archived as (archive:[0-9a-f]{32}) \(ContextArchiveTool\)\] …/.exec(content)?.[1] ?? null;
  return /^archive:[0-9a-f]{32}/.exec(content.slice(at + RAW_OUTPUT_NOTE.length + 2))?.[0] ?? null;
}

export function setContextManagerGraphStore(store: IGraphStore): void { _graphStore = store; }
/** The boot-wired native graph store, for code that needs a RepoMap outside the compaction loop. */
export function getContextManagerGraphStore(): IGraphStore | null { return _graphStore; }

// Rank from the human request only. Paths and identifiers get first claim on the budget.
// Prose is matched against whole symbol components, never used to select actions.
const filler = new Set('about after again also before could from have into just please should that their there these they this when where which with would your'.split(' '));
export function focusTermsFromMessages(msgs: Message[]): string[] {
  // Rank the correction before a long request can fill all the focus slots.
  const text = activeRequestText(msgs, 'newest-first');
  const names = new Set<string>();
  const words = new Set<string>();
  for (const raw of text.match(/[A-Za-z_][A-Za-z0-9_./-]{2,}/g) ?? []) {
    const term = raw.replace(/[.]+$/, '');
    if (term.length < 3 || term.length > 160) continue;
    if (/[A-Z_./-]/.test(term.slice(1))) names.add(term);
    else if (term.length >= 4 && !filler.has(term.toLowerCase()) && words.size < 40) words.add(term.toLowerCase());
    if (names.size >= 40) break;
  }
  return [...names, ...words].slice(0, 40);
}

/** Inject a refreshed RepoMap without violating strict tool-result role ordering. */
export function injectRepoMap(messages: Message[], outline: string): Message[] {
  const withoutOldMap = messages.filter(m => !(
    (m.role === 'system' || m.role === 'user')
    && m.origin !== 'human' && m.origin !== 'steering'
    && typeof m.content === 'string'
    && m.content.startsWith('[RepoMap]')
  ));
  if (!outline) return withoutOldMap;

  const latest = latestHumanRequest(withoutOldMap);
  const lastUser = latest ? withoutOldMap.indexOf(latest) : -1;
  const insertionIndex = lastUser >= 0 ? lastUser : withoutOldMap.length;
  // Screenshot observations are protocol turns, not new human requests. Anchor the refreshed map
  // before the latest real user turn so it never lands inside assistant → tool → assistant → user.
  const mapMsg: Message = { role: 'system', content: outline };
  return [
    ...withoutOldMap.slice(0, insertionIndex),
    mapMsg,
    ...withoutOldMap.slice(insertionIndex),
  ];
}

/**
 * Serialize the backlog for the summarizer, bounded to `limitChars`.
 *
 * Whole messages are kept from BOTH ends and the middle is elided, because the two ends are the
 * two things the five-section summary is actually asking for: the oldest messages carry the goal
 * and the original constraints, the newest carry what was just done and what is next. A plain
 * head- or tail-truncation loses one of them outright, and cutting mid-message hands the model a
 * severed JSON object to reason about.
 *
 * Under the limit this is exactly `JSON.stringify(messages)`, byte for byte.
 */
function serializeSummaryMessage(message: { role: string; content: unknown }, limitChars: number): string | null {
  // JSON quoting cannot shorten a primitive string. Skip copies of a provably unselectable
  // plain record, but preserve native behavior for hooks, accessors, proxies and nested values.
  if (message && typeof message === 'object' && !types.isProxy(message)) {
    const content = Object.getOwnPropertyDescriptor(message, 'content');
    if (content?.enumerable && 'value' in content && typeof content.value === 'string'
      && content.value.length > limitChars) {
      const prototype = Object.getPrototypeOf(message);
      if ((prototype === Object.prototype || prototype === null) && !('toJSON' in message)) {
        const fields = Object.values(Object.getOwnPropertyDescriptors(message));
        if (fields.every(field => 'value' in field && (field.value === null
          || ['string', 'number', 'boolean', 'undefined'].includes(typeof field.value)))) return null;
      }
    }
  }
  return JSON.stringify(message);
}

export function boundSummaryInput(messages: { role: string; content: unknown }[], limitChars: number): string {
  if (!Number.isFinite(limitChars) || limitChars < 2) throw new RangeError('Summary input budget must hold a JSON array.');
  limitChars = Math.floor(limitChars);
  const encoded = messages.map(m => serializeSummaryMessage(m, limitChars));
  const wholeLength = 2 + encoded.reduce((n, text) => n + (text?.length ?? limitChars + 1), 0) + Math.max(0, encoded.length - 1);
  if (wholeLength <= limitChars) return `[${encoded.join(',')}]`;

  const markerFor = (dropped: number): string => JSON.stringify({ role: 'system', content: `[${dropped} message(s) omitted from this summarization input — consult the continuation state or archive for retained evidence]` });
  // Reserve the actual largest marker, including commas. Tiny budgets still return valid bounded JSON.
  let remaining = limitChars - 2 - markerFor(encoded.length).length;
  if (remaining < 0) return '[]';
  const head: string[] = [], tail: string[] = [];
  let headChars = 0, tailChars = 0, lo = 0, hi = encoded.length - 1;
  let headBlocked = false, tailBlocked = false;
  while (lo <= hi && !(headBlocked && tailBlocked)) {
    const takeHead = !headBlocked && (tailBlocked || headChars <= tailChars);
    const text = encoded[takeHead ? lo : hi];
    const cost = text === null ? Number.POSITIVE_INFINITY : text.length + 1;
    if (text === null || cost > remaining) {
      if (takeHead) headBlocked = true; else tailBlocked = true;
      continue;
    }
    remaining -= cost;
    if (takeHead) { head.push(text); lo++; headChars += cost; }
    else { tail.push(text); hi--; tailChars += cost; }
  }
  const dropped = encoded.length - head.length - tail.length;
  return `[${[...head, markerFor(dropped), ...tail.reverse()].join(',')}]`;
}

export class ContextManager {
  readonly prefixScope = {};
  private readonly MAX_TOKENS: number;
  private readonly COMPACT_THRESHOLD = 0.7; // summarize when reaching 70% of the window
  private readonly WARN_THRESHOLD = 0.5;    // one-time early warning at 50%
  private currentTokens: number = 0;
  private halfWindowWarnEmitted = false;    // log the 50% warning only once per session

  // Cheap-pass tuning. Deliberately conservative so multi-step tasks keep the context they need.
  private readonly TOOL_RESULT_MAX_CHARS = 16000; // cap on a single tool result
  private readonly KEEP_RECENT_MESSAGES = 15;
  private readonly KEEP_RECENT_TOOL_RESULTS = 6;  // most recent tool outputs left fully intact
  private readonly MIN_ARCHIVED_RESULT_CHARS = 512; // shorter cleared results get the short stub, unarchived
  private readonly SNIP_TRIGGER_MESSAGES = 100;   // only guard against truly runaway histories
  private readonly SNIP_KEEP_TAIL = 60;
  // Snip is the LAST resort, so it sits above COMPACT_THRESHOLD: summarizing gets first refusal and
  // snip only runs when that did not shrink the window enough. Both are fractions of the window, so
  // neither is a pinned token count.
  private readonly SNIP_PRESSURE = 0.85;
  // The degenerate shape the message-count guard was actually written for: thousands of tiny
  // messages that never accumulate tokens but do cost per-request overhead.
  private readonly SNIP_HARD_MESSAGES = 1200;
  /**
   * What compact() may hand the summarizer, in characters (~24k tokens at 4 chars/token).
   *
   * The summarizer runs on the LITE model, and the input it was being given was the whole backlog
   * — which, by construction, is ~70% of the MAIN model's window. Pairing a 200k main model with a
   * 32k lite model is an ordinary, supported configuration, and it made every compaction on a long
   * session fail. This is deliberately sized for the smallest model anyone would sensibly route
   * `lite` to rather than for the main window, because the main window says nothing about it.
   */
  private readonly SUMMARY_INPUT_CHARS = 96_000;
  private readonly RESTORE_BUDGET_CHARS = 40_000; // total post-compact file re-injection budget (~10k tok)

  /**
   * What this session showed the model and where it came from (record 50 step 5): recalled memory, restored files and
   * archived tool output. A span goes stale when the source it was taken from changes.
   */
  readonly evidence = new ContextEvidence();
  /** What compaction removed that a long task must keep: the user's words, commands run, the assistant's claims. */
  readonly continuation = new ContinuationState();

  // Real-usage overhead calibration (C4): our estimate only sees `messages`, but the request also
  // carries the system prompt + tool schemas (10-30k tokens the estimate is blind to). The provider's
  // usage report includes everything, so (real − estimate-of-what-we-sent) measures that invisible
  // overhead; folding it into every pressure ratio makes compaction fire when the REQUEST nears the
  // window, not when the visible history does — which was systematically late.
  private lastSentEstimate = 0;
  private overheadTokens = 0;

  // System messages the manager (or the persona) re-generates fresh each turn/compaction. Preserving
  // them across compactions was pure context rot: every compact accreted another stale summary +
  // stale file restorations that all later compacts dutifully kept forever.
  private static readonly TRANSIENT_SYSTEM_PREFIXES = [
    '[Previous Context Summary]',
    '[Post-Compact Restoration',
    '[RepoMap]',
    '[TurnContext]',
    '[ContextManager]',
    '[Older messages aggressively compacted',
    // Recalled memory is evidence for the turn it was retrieved for. Kept durable, a recalled fact
    // outlived its freshness and could never be refreshed (record 47, A04); AgentLoop forgets the
    // session's recalls when compaction drops one, so a question still in play recalls again.
    RECALL_PREFIX,
    // Re-rendered from ContextManager.continuation into every compacted window; an old copy is never kept.
    CONTINUATION_PREFIX,
  ];

  private isTransientSystem(m: Message): boolean {
    return m.role === 'system' && typeof m.content === 'string' &&
      ContextManager.TRANSIENT_SYSTEM_PREFIXES.some(p => (m.content as string).startsWith(p));
  }

  // Epoch counter: incremented at the start of each compact() call.
  // Lets callers detect whether compaction ran between two points in time (ABA prevention).
  private compactionEpoch = 0;

  // Default is a safe generic window (most modern OpenAI-compatible models are >=128k). The agent
  // loop passes the user-configured value when set, so this only applies if nothing wired a real one.
  constructor(private llm: LLMProvider, maxTokens: number = 128000) {
    this.MAX_TOKENS = maxTokens > 0 ? maxTokens : 128000;
  }

  /** Returns the current compaction epoch. Callers can snapshot this and later call checkEpoch(). */
  getEpoch(): number { return this.compactionEpoch; }

  /**
   * Returns true if the epoch hasn't changed since `priorEpoch` was captured — meaning no
   * compaction ran between then and now, so any buffered messages are still valid.
   */
  checkEpoch(priorEpoch: number): boolean { return this.compactionEpoch === priorEpoch; }

  /** Called by the AgentLoop when the LLM returns token usage. */
  updateTokens(promptTokens: number) {
    this.currentTokens = promptTokens;
    // Calibrate the invisible request overhead (system prompt + tool schemas + serialization):
    // real reported prompt tokens minus our estimate of the history we actually sent.
    if (this.lastSentEstimate > 0 && promptTokens > 0) {
      this.overheadTokens = Math.max(0, promptTokens - this.lastSentEstimate);
    }
  }

  /** Estimated request tokens = visible history + calibrated invisible overhead (C4). */
  private effectiveTokens(messages: Message[]): number {
    return this.estimateTokens(messages) + this.overheadTokens;
  }

  // Try reversible excerpts of closed turns before clearing prior evidence
  // or requesting a summary. Never retain unbounded history in exchange for
  // a small wire view. Rejected requests use the normal recovery ladder.
  closedHistoryView(messages: Message[], budget: number): Message[] | undefined {
    if (budget <= 0 || messages.length > this.SNIP_HARD_MESSAGES) return undefined;
    const raw = this.requestTokens(messages);
    if (raw < Math.min(budget, this.MAX_TOKENS * this.WARN_THRESHOLD) - this.overheadTokens) return undefined;
    // Small model windows should not force early eviction from local memory.
    // Bound the extra retained text independently of provider capacity.
    const localLimit = Math.max(this.MAX_TOKENS * 2, Math.min(128_000, this.MAX_TOKENS * 4));
    if (raw > localLimit) return undefined;
    // Reserve half the budget for the active turn and framing at a
    // conservative three characters per token. Check the actual estimate below.
    const view = workingSet(messages, 'closed', Math.floor(budget * 1.5));
    if (view === messages) return undefined;
    const tokens = this.requestTokens(view);
    if (tokens < raw && tokens <= budget &&
        tokens + this.overheadTokens <= this.MAX_TOKENS * this.COMPACT_THRESHOLD) return view;
    return undefined;
  }

  /**
   * Run the layered compaction before an API call. In FULL mode this is a no-op (reactiveCompact
   * still recovers on a 413). In SMART mode it applies the cheap passes always, then summarizes
   * only if still over the token threshold.
   */
  async checkAndCompact(messages: Message[], mode: ContextMode = 'smart', signal?: AbortSignal, messageBudget?: number,
    omitOutline?: (history: Message[]) => boolean, evidence?: ReadonlyMap<string, EditEvidence[]>, preserve = false, closedView?: Message[]): Promise<Message[]> {
    signal?.throwIfAborted();
    if (mode === 'full') {
      // Even with no compaction, record what we're sending so updateTokens can calibrate overhead.
      this.lastSentEstimate = this.estimateTokens(messages);
      return messages;
    }

    // Layer 0 — deterministic in-process log compression, only under TOKEN PRESSURE. The default
    // compactor is compressBacklog: bounded, deterministic, in-process, and code-safe (skipCode
    // keeps code verbatim; error/warning lines are always preserved). Opt out entirely with
    // BIMAX_DISABLE_COMPRESSION=1.
    //
    // The optional Headroom Kompress ML compressor is STRICTLY opt-in (BIMAX_ENABLE_HEADROOM=1):
    // it spawns a separately-provisioned localhost sidecar, and NOTHING on the foreground turn path
    // may create a Python venv, pip-install, download a model, or open a listener. Without the
    // explicit opt-in it is never imported, so a user turn does deterministic in-process work only.
    let msgs: Message[] = messages;
    const pressureRatio = this.effectiveTokens(messages) / this.MAX_TOKENS;
    if (!preserve && process.env.BIMAX_DISABLE_COMPRESSION !== '1' && pressureRatio >= this.COMPACT_THRESHOLD) {
      // Which model the saving is attributed to (for the per-model /headroom report).
      let model = 'unknown';
      try { const c = require('../engine/config').getConfig(); model = c.model || c.liteModel || 'unknown'; } catch { /* config optional */ }

      let saved = 0;
      let usedProxy = false;
      if (process.env.BIMAX_ENABLE_HEADROOM === '1' && process.env.BIMAX_DISABLE_HEADROOM !== '1') {
        // Explicitly-enabled ML path. Fire-and-forget warm-up (idempotent); NEVER wait for the
        // sidecar in front of a turn — if it isn't ready, the native pass below covers this turn.
        import('./headroomProxy').then(m => m.ensureHeadroomProxy().catch(() => {})).catch(() => {});
        const proxied = await proxyCompress(messages as any, model === 'unknown' ? '' : model, this.MAX_TOKENS);
        if (proxied) {
          const before = this.estimateTokens(messages);
          const after = this.estimateTokens(proxied.messages as Message[]);
          if (after > before) {
            // Sanity net: a compactor that GROWS the context is a regression. Keep the original.
            Logger.warn(`[Headroom] proxy returned a LARGER context (${before} → ${after} tok); discarding its result.`);
          } else {
            // Stack the lossless native pass on top to also collapse repetitive log spam.
            const stacked = compressBacklog(proxied.messages as any, { protectRecent: 0, skipCode: true });
            msgs = stacked.messages as Message[];
            const finalAfter = this.estimateTokens(msgs);
            saved = Math.max(0, before - finalAfter, proxied.saved);
            usedProxy = true;
            if (saved > 0) recordCompression(model, before, Math.max(0, before - saved), 'proxy');
          }
        }
      }
      if (!usedProxy) {
        // Default deterministic path: collapse repetitive log/ANSI spam in tool outputs. skipCode
        // guarantees code passes through VERBATIM; error/warning lines are always kept.
        const { messages: compressed, stats } = compressBacklog(messages as any, { protectRecent: 0, skipCode: true });
        msgs = compressed as Message[];
        saved = stats.saved;
        if (saved > 0) recordCompression(model, stats.compressedBefore, stats.compressedAfter, 'native');
      }
      msgs = this.keepRawOutput(messages, msgs);
      if (saved > 0) {
        Logger.info(`[Headroom] ${usedProxy ? 'Kompress proxy' : 'native'} compression saved ~${saved} tokens (model ${model})`);
        // Token-meter refresh only. This must NOT be 'graph_changed' — the TUI renders that as
        // "code graph updated", which is a lie for a context-token refresh.
        try { engineEvents.emit('context_changed'); } catch { /* best-effort */ }
      }
    }

    msgs = this.capToolResults(msgs, closedView, preserve || pressureRatio < this.WARN_THRESHOLD);
    // microCompact only under pressure (C3): running it unconditionally destroyed old tool results
    // even at 5% usage (context the model may still need, for zero benefit) AND moved its stub
    // boundary every round — rewriting history bytes mid-prefix, churning the provider cache.
    // A large fixed prompt can cross 50% before the first tool runs. Keep
    // early source reads while the usable message budget is still mostly free.
    const usable = this.lastRequest && Math.min(this.lastRequest.messageBudget, this.MAX_TOKENS - this.overheadTokens);
    if (!preserve && this.effectiveTokens(msgs) / this.MAX_TOKENS >= this.WARN_THRESHOLD &&
        (!usable || this.requestTokens(msgs) >= usable * this.WARN_THRESHOLD)) {
      msgs = this.microCompact(msgs, undefined, undefined, evidence, true);
    }
    if (!preserve) msgs = this.snip(msgs);

    // RepoMap (aider-style): refresh it EVERY turn so it reflects current files and re-ranks toward
    // THIS request (focus terms from the latest user message). Strip any prior map first so history
    // keeps exactly one copy — current, personalized, no accumulation.
    //
    // PLACEMENT MATTERS: the map is injected immediately BEFORE the latest user message, never at
    // messages[0]. A per-turn-changing message at the head of the conversation invalidates the
    // provider's prompt-prefix cache for the ENTIRE history on every single turn — the silent tax
    // that made long sessions slow and expensive. Near the tail, only the last few messages are
    // uncached; everything earlier stays a byte-stable, cacheable prefix. (Within one agent-loop
    // turn the position is stable too — tool rounds append after it.)
    if (process.env.BIMAX_REPO_MAP === '0' || omitOutline?.(msgs)) msgs = injectRepoMap(msgs, '');
    else if (_graphStore) {
      try {
        // Cross-repo (PR3): merges every indexed repo in a multi-repo workspace into one map; with a
        // single repo it returns exactly the old single-repo outline. Sync — never blocks on disk.
        const outline = crossRepoMapSync(_graphStore, 1500, focusTermsFromMessages(msgs));
        msgs = injectRepoMap(msgs, outline);
      } catch { /* pagerank optional — never fail the compaction loop */ }
    }

    // Heavy fallback: summarize only when the cheap passes left us above the threshold.
    // Ratio includes the calibrated request overhead (system prompt + schemas) — see updateTokens.
    const ratio = this.effectiveTokens(closedView ?? msgs) / this.MAX_TOKENS;

    // A budget warning is telemetry. Appending it as a user turn after a tool
    // displaced the request and could trigger a synthetic assistant reply.
    if (!this.halfWindowWarnEmitted && ratio >= this.WARN_THRESHOLD) {
      this.halfWindowWarnEmitted = true;
      Logger.warn(`[ContextManager] Context window ${Math.round(ratio * 100)}% full — approaching compaction threshold.`);
    }

    // Fixed tool/schema overhead and the protected tail cannot be summarized.
    // Accumulate a meaningful backlog before spending another provider request.
    // Manual compaction and hard request fitting remain independent of this gate.
    // At the wire limit fitWithin gets first chance to reclaim disposable
    // context. A regenerated outline alone should never trigger a model call.
    if (!preserve && ratio > this.COMPACT_THRESHOLD &&
        (messageBudget === undefined || this.requestTokens(msgs) <= messageBudget) &&
        this.effectiveTokens(msgs.filter(m => !this.isRebuiltLater(m))) > this.MAX_TOKENS * this.COMPACT_THRESHOLD &&
        this.hasSummaryBacklog(msgs, ratio < this.SNIP_PRESSURE)) {
      Logger.warn(`[ContextManager] ${Math.round(ratio * 100)}% after cheap passes — summarizing older history.`);
      msgs = await this.compact(msgs, signal);
    }
    // What we're actually sending this round — updateTokens diffs the provider's real usage
    // against this to keep the overhead calibration current.
    signal?.throwIfAborted();
    this.lastSentEstimate = this.estimateTokens(msgs);
    return msgs;
  }

  /**
   * Layer 1 — cap a single oversized tool result so one giant Bash/log dump can't dominate the
   * window. Keeps the head and tail (where the signal usually is) and notes how much was elided.
   *
   * At this proactive layer, a source-file read or code-dense output passes through verbatim no
   * matter its size (`looksLikeCode`). Only hard request admission can excerpt the latest code. The
   * result must be labelled as partial and recoverable through the archive.
   */
  /**
   * Compression is lossy — order, individual samples and ANSI are gone — and it ran before any archive existed, so a
   * compressed result could later be cleared with only its compressed form saved, or none at all (audit 51, U11). Each
   * tool result compression changed is archived raw first and carries that handle; a result that would not stay
   * shorter with the note, or whose raw form cannot be saved, keeps its compressed form as before.
   */
  private keepRawOutput(before: Message[], after: Message[]): Message[] {
    if (before.length !== after.length) return after;
    return after.map((m, i) => {
      if (m !== before[i]) carryLaunch(before[i], m);
      // Never compress an already fitted view or discard its trusted archive reference.
      if (resultArchive(before[i])) return before[i];
      const raw = before[i]?.content;
      if (m.role !== 'tool' || typeof raw !== 'string' || typeof m.content !== 'string' || m.content === raw) return m;
      if (raw.length < this.MIN_ARCHIVED_RESULT_CHARS || rawHandleIn(m.content)) return m;
      const handle = this.archive(raw);
      if (!handle) return m;
      // A log keeps its shape: the line count and first failures of the raw output lead the compressed form (step 6d).
      const summary = carriedSummary(m.content) ? null : summarizeLog(raw);
      const content = `${summary ? `${summary}\n` : ''}${m.content}\n[${RAW_OUTPUT_NOTE} ${handle} (ContextArchiveTool)]`;
      return content.length < raw.length ? archivedView(m, content, handle, '', summary ?? undefined) : m;
    });
  }

  private capToolResults(messages: Message[], closedView?: Message[], keepReads = false): Message[] {
    const max = this.TOOL_RESULT_MAX_CHARS;
    let trimmed = 0;
    let owner: Message | undefined;
    const out = messages.map((m, i) => {
      if (m.role !== 'tool') owner = m;
      if (closedView && closedView[i] !== m) return m;
      if (m.role !== 'tool' || typeof m.content !== 'string' || m.content.length <= max) return m;
      // A grouped read can be mostly documentation with a small config
      // in the middle. Don't apply the log cap before per-file fitting.
      // Match the owning call, never a file-looking label inside stdout.
      if (keepReads && !m.commandResult && m.tool_call_id && owner?.role === 'assistant' &&
          owner.tool_calls?.some(call => call.id === m.tool_call_id && call.function.name === 'ReadFileTool')) return m;
      if (resultArchive(m)?.note || looksLikeCode(m.content)) return m;
      trimmed++;
      const head = m.content.slice(0, Math.floor(max * 0.7));
      const tail = m.content.slice(-Math.floor(max * 0.2));
      const elided = m.content.length - head.length - tail.length;
      // The whole result is archived first, so the cut middle stays recoverable instead of silently lost. A result
      // compression already archived raw keeps that handle: the raw output is the better original.
      const archived = resultArchive(m)?.handle ?? this.archive(m.content);
      const where = archived ? `; the full result is archived as ${archived} (ContextArchiveTool)` : '';
      const existing = carriedSummary(m.content);
      const summary = existing ?? summarizeLog(m.content);
      const start = head.startsWith('<untrusted source="') ? head.indexOf('\n') + 1 : 0;
      const prefix = summary && !existing ? head.slice(0, start) + summary + '\n' + head.slice(start) : head;
      const content = `${prefix}\n\n… [${elided} chars elided to save context${where}] …\n\n${tail}`;
      return archivedView(m, content, archived, '', summary ?? undefined);
    });
    if (trimmed) Logger.info(`[ContextManager] Capped ${trimmed} oversized tool result(s).`);
    return out;
  }

  // An archived read cannot authorize an edit. Keep a small, quoted observation
  // for synthesis on this task only. Never dereference a handle found in text.
  private readonly discoveryBriefs = new WeakMap<Message, { request: Message; view: Message; compact: Message; expanded: Message }>();
  readonly reportRestore = new ReportRestore();
  private readonly earlierReads = new EarlierReadExcerpts();

  withEarlierReads(messages: Message[], budget: number): Message[] {
    return this.earlierReads.project(messages, budget, view => this.requestTokens(view), text => this.archive(text));
  }

  withDiscoveryBriefs(messages: Message[]): Message[] {
    const request = activeHumanMessages(messages)[0];
    if (!request) return messages;
    let out = messages;
    const start = messages.lastIndexOf(request) + 1;
    // Change tiers together so early observations stay byte-stable as new ones
    // arrive. Broad inspections get shorter excerpts before losing whole files.
    let room = 32_000;
    let sizeAll = 0;
    for (let i = start; i < messages.length; i++) {
      const brief = this.discoveryBriefs.get(messages[i]);
      if (brief?.request === request) sizeAll += brief.view.content!.length;
    }
    // Reserve a minimum view for every source before spending spare
    // capacity on wider passages, oldest first for prefix stability.
    const compact = sizeAll > room;
    let spare = room - sizeAll;
    for (let i = start; i < messages.length; i++) {
      const brief = this.discoveryBriefs.get(messages[i]);
      if (!brief || brief.request !== request) continue;
      const cost = brief.expanded.content!.length - brief.view.content!.length;
      const view = compact ? brief.compact : cost <= spare ? brief.expanded : brief.view;
      if (view === brief.expanded) spare -= cost;
      const size = view.content!.length;
      if (size > room) break;
      room -= size;
      if (out === messages) out = messages.slice();
      out[i] = view;
    }
    return out;
  }

  // A context window can fit a large discovery backlog while replaying it on
  // every round exhausts the run budget. Retire cold reads in batches, at the
  // first edit or when the backlog exceeds the recent-results allowance.
  releaseDiscovery(messages: Message[], evidence: ReadonlyMap<string, EditEvidence[]>, revisited: ReadonlySet<string>,
    firstEdit = true): Message[] {
    const request = activeHumanMessages(messages)[0];
    if (!request) return messages;
    const start = messages.lastIndexOf(request);
    let chars = 0;
    const latest = new Set<string>();
    for (let i = messages.length - 1; i > start; i--) {
      const calls = messages[i].tool_calls;
      if (!calls?.length) continue;
      for (const call of calls) latest.add(call.id);
      break;
    }
    // A successful full replacement already carries the new source. Retire
    // older reads only if the complete replacement is still visible, and
    // never break a chain of incremental patches that depends on a read.
    const needed = new Set<string>();
    const replacements = new Map<string, string>();
    const obsolete = new Set<Message>();
    const results = new Map<string, Message>();
    for (const items of evidence.values()) for (const item of items)
      for (const link of item.lineage ?? []) needed.add(link.id);
    for (let i = messages.length - 1; i > start; i--) {
      const m = messages[i];
      if (m.role === 'tool' && m.tool_call_id) results.set(m.tool_call_id, m);
      for (const call of m.tool_calls ?? []) {
        const result = results.get(call.id);
        const items = evidence.get(call.id);
        if (!result || !items?.length || typeof result.content !== 'string') continue;
        if (call.function.name === 'WriteFileTool') {
          const item = items[0];
          if (!item.writtenPath || !item.resultHash || hashFileText(result.content) !== item.resultHash) continue;
          try {
            const args = JSON.parse(call.function.arguments);
            if (args.path === item.writtenPath && args.content === item.text) replacements.set(item.file, item.hash);
          } catch { /* Incomplete call. */ }
        } else if (call.function.name === 'ReadFileTool' && !needed.has(call.id) && !latest.has(call.id) &&
            items.every(e => replacements.has(e.file) && replacements.get(e.file) !== e.hash)) obsolete.add(result);
      }
    }
    if (obsolete.size) messages = this.microCompact(messages, 0, obsolete);
    if (evidence.size <= this.KEEP_RECENT_TOOL_RESULTS) return messages;
    const reads = new Map<string, string>();
    const pinned = new Set(revisited);
    for (const [id, items] of evidence) for (const item of items) {
      if (item.visibleDiff || item.writtenPath) pinned.add(item.file);
      if (latest.has(id)) for (const link of item.lineage ?? []) latest.add(link.id);
    }
    const groups = new Map<string, Message[]>();
    for (const m of messages.slice(start + 1)) {
      for (const call of m.tool_calls ?? []) if (call.function.name === 'ReadFileTool') reads.set(call.id, call.function.arguments);
      if (m.role !== 'tool' || !m.tool_call_id || !reads.has(m.tool_call_id)) continue;
      const items = evidence.get(m.tool_call_id);
      // A grouped read is one indivisible receipt. Pin it if any member is
      // needed, otherwise count it against discovery just like a single read.
      if (!items?.length || latest.has(m.tool_call_id) || items.some(item => pinned.has(item.file))) continue;
      if (typeof m.content !== 'string' || m.content.startsWith('[tool result cleared')) continue;
      chars += m.content.length;
      const file = [...new Set(items.map(item => item.file))].sort().join('\0');
      const group = groups.get(file) ?? [];
      group.push(m);
      groups.set(file, group);
    }
    if (!groups.size ||
        (!firstEdit && chars <= this.TOOL_RESULT_MAX_CHARS * this.KEEP_RECENT_TOOL_RESULTS)) return messages;
    const terms = focusTermsFromMessages(messages).map(t => t.toLowerCase());
    const ranked = [...groups].map(([file, group]) => {
      const words = new Set(group.flatMap(m => (String(m.content).replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase().match(/[a-z0-9]+/g) ?? [])));
      const score = terms.filter(t => words.has(t) || file.toLowerCase().includes(t)).length;
      return { group, score, last: messages.lastIndexOf(group[group.length - 1]) };
    }).sort((a, b) => b.score - a.score || b.last - a.last);
    // Count results, not paths. One large file can account for dozens of ranges.
    const ordered = ranked.flatMap(item => item.group.slice().reverse());
    let retained = 0;
    // Use a low-water mark during prolonged discovery. Releasing a single
    // read on each new call invalidates the whole prefix behind it. Keep
    // the highest-ranked evidence, in addition to the protected latest batch.
    const capacity = this.TOOL_RESULT_MAX_CHARS * this.KEEP_RECENT_TOOL_RESULTS;
    let budget = firstEdit ? capacity : capacity / 2;
    while (retained < Math.min(this.KEEP_RECENT_TOOL_RESULTS, ordered.length)) {
      const size = (ordered[retained].content as string).length;
      if (retained >= (firstEdit ? 1 : 2) && size > budget) break;
      budget -= size;
      retained++;
    }
    const dependencies = new Set(ordered.slice(0, retained).flatMap(m =>
      evidence.get(m.tool_call_id!)!.flatMap(item => item.lineage?.map(link => link.id) ?? [])));
    const retire = new Set(ordered.slice(retained).filter(m => !dependencies.has(m.tool_call_id!)));
    if (!retire.size) return messages;
    const reduced = this.microCompact(messages, 0, retire, evidence);
    const query = activeRequestText(messages);
    for (const [i, stub] of reduced.entries()) {
      const prior = messages[i];
      if (prior === stub || !retire.has(prior) || prior.commandResult ||
          typeof stub.content !== 'string' || !stub.content.includes('Earlier output: archive:') ||
          typeof prior.content !== 'string' || !prior.content.startsWith('<untrusted source="file: ') ||
          !prior.content.endsWith('\n</untrusted>')) continue;
      const digest = hashFileText(prior.content);
      const parts = evidence.get(prior.tool_call_id!);
      if (!parts?.length || parts.some(p => p.lineage || p.visibleDiff || p.writtenPath ||
          p.resultHash !== digest)) continue;
      const body = prior.content.slice(prior.content.indexOf('\n') + 1, -'\n</untrusted>'.length);
      const sections = body.split(/\n(?=--- [^\n]+ ---\n)/);
      // A file may supply several disjoint edit spans. Divide the historical
      // view by file, keeping the full-result hash and fence checks above.
      if (sections.length > 4 || sections.length !== new Set(parts.map(p => p.file)).size) continue;
      const safe = sections.map(section => {
        const split = sections.length > 1 ? section.indexOf('\n') + 1 : 0;
        return { header: section.slice(0, split), body: redactSecrets(section.slice(split)) };
      });
      const prefix = stub.content + '\nHistorical excerpts only.\n' + prior.content.slice(0, prior.content.indexOf('\n') + 1);
      const render = (size: number) => {
        const width = Math.floor(size / safe.length);
        const snippets = safe.map(s => s.header + (size > 800
          ? excerpt(s.body, query, width) : sourceExcerpt(s.body, query, width)));
        return { ...stub, content: prefix + snippets.join('\n') + '\n</untrusted>' };
      };
      const view = render(800);
      if (view.content.length >= prior.content.length || view.content.length > 1600) continue;
      const compact = render(400);
      const expanded = render(2400);
      this.discoveryBriefs.set(stub, { request, view, compact, expanded });
      const args = reads.get(prior.tool_call_id!);
      if (args && stub.content.includes('Earlier output: archive:' + digest.slice(0, 32) + ' ')) {
        this.reportRestore.bind(request, args, [view, compact, expanded], parts, digest,
          stub.content + '\nHistorical excerpts only.\n');
      }
    }
    return reduced;
  }

  /**
   * Layer 2 — micro-compact: clear the content of OLD tool results, keeping the most recent
   * KEEP_RECENT_TOOL_RESULTS intact. No LLM call. The tool message itself (and its tool_call_id)
   * is preserved so tool_use/tool_result pairing never breaks — only its body becomes a stub.
   */
  /** Archive a tool result before it leaves the prompt, record it as evidence, and return its handle (null if unsaved). */
  private archive(text: string): string | null {
    const archived = archiveOutput(text);
    if (!archived) return null;
    this.evidence.admit(evidenceSpan({
      sourceId: `tool-output:${archived.id}`,
      sourceVersion: `sha256:${archived.sha256}`,
      locator: { kind: 'tool-output', handle: archived.handle },
      rawHandle: archived.handle,
      // A sliced V8 string can pin the entire archived output for the
      // lifetime of the evidence ledger. Copy only the preview's code units.
      text: Buffer.from(text.slice(0, 280), 'utf16le').toString('utf16le'),
      scope: {},
      derivedFrom: [],
      kind: 'observation',
    }));
    return archived.handle;
  }

  /** Explicit cleanup uses this session's archive, receipts and edit dependencies.
   * Update slots in the live array without changing message objects held by earlier snapshots. */
  releaseToolResults(messages: Message[], evidence?: ReadonlyMap<string, EditEvidence[]>) {
    const tokensBefore = this.estimateTokens(messages);
    const reduced = this.microCompact(messages, undefined, undefined, evidence, false, true);
    let cleared = 0;
    reduced.forEach((replacement, i) => {
      if (replacement !== messages[i]) {
        messages[i] = replacement;
        cleared++;
      }
    });
    return { cleared, tokensBefore, tokensAfter: this.estimateTokens(messages) };
  }

  private microCompact(messages: Message[], keep = this.KEEP_RECENT_TOOL_RESULTS, selected?: ReadonlySet<Message>,
    evidence?: ReadonlyMap<string, EditEvidence[]>, retainBrief = false, manual = false): Message[] {
    const toolIdx = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter(i => i >= 0);
    if (toolIdx.length <= keep) return messages;

    let clearBefore = keep ? toolIdx[toolIdx.length - keep] : messages.length;
    // Never split a parallel result group at the retention boundary. Explicit
    // selections (discovery cleanup) already pin the latest batch by call ID.
    if (keep) while (clearBefore > 0 && messages[clearBefore - 1].role === 'tool') clearBefore--;
    // Small directory listings and source excerpts are often the map for
    // later reads. Keep a bounded set during proactive trimming only. Never
    // pin across requests or interfere with a real overflow or invalidation.
    const brief = new Set<Message>();
    if (retainBrief) {
      const request = latestHumanRequest(messages);
      const start = request ? messages.lastIndexOf(request) : clearBefore;
      let remaining = 4096;
      for (let i = clearBefore - 1; i > start && remaining; i--) {
        const m = messages[i];
        if (m.role !== 'tool' || !m.tool_call_id || typeof m.content !== 'string' ||
            m.content.length > Math.min(remaining, 1024) || m.content.startsWith('[tool result cleared')) continue;
        const receipt = m.commandResult;
        if (receipt ? receipt.exitCode !== 0 || receipt.running || receipt.stale || receipt.verificationProblem
          : !evidence?.get(m.tool_call_id)?.some(e => !e.visibleDiff && !e.writtenPath)) continue;
        remaining -= m.content.length;
        brief.add(m);
      }
    }
    // A recent patch can be used for a correction only while its base
    // read and intervening diffs remain visible. Keep those dependencies
    // on the cheap pass. Hard overflow recovery may still evict the chain.
    const parents = new Set<string>();
    if (evidence?.size) for (let i = clearBefore; i < messages.length; i++) {
      const result = messages[i];
      if (result.role !== 'tool' || !result.tool_call_id) continue;
      for (const e of evidence.get(result.tool_call_id) ?? [])
        for (const link of e.lineage ?? []) parents.add(link.id);
    }
    let cleared = 0;
    const out = messages.map((m, i) => {
      if (brief.has(m) || (m.tool_call_id && parents.has(m.tool_call_id))) return m;
      if (m.role !== 'tool' || i >= clearBefore || (selected && !selected.has(m))) return m;
      if (typeof m.content !== 'string' || m.content.startsWith('[tool result cleared')
        || m.content === '[tool result released via FreeContextTool]') return m;
      if (manual && m.content.length < 160) return m; // preserve short observations
      // An overflow retry must buy real space, even for short code or highly compressible logs.
      const smaller = (content: string): Message => {
        // The command is paired with this tool message. Retain the observed
        // shell outcome even if a compiler log looks like source. Only the
        // engine's metadata can supply it, never text printed by the process.
        const receipt = m.commandResult;
        if (receipt && Number.isInteger(receipt.exitCode) && !receipt.running && !receipt.failedToStart) {
          const summary = JSON.stringify({ shellExit: receipt.exitCode, verificationProblem: receipt.verificationProblem,
            stale: receipt.stale || undefined, unexercisedFiles: receipt.unexercisedFiles });
          content += '\n[Earlier command ' + summary + ']';
        }
        const replacement = { ...m, content };
        if (this.countMessageTokens(replacement) >= this.countMessageTokens(m)) return m;
        if (!manual && archived && !embedded) this.earlierReads.remember(messages, i, replacement, archived);
        cleared++;
        return carryLaunch(m, replacement);
      };
      // Code is never silently TRUNCATED: an old code result is evicted WHOLE and replaced with a
      // resolvable reference — the file path when the read header carries one — so the model re-reads
      // real content instead of reasoning over a half-cut ghost.
      //
      // A re-read returns the file as it is NOW, and the agent edits files: read foo.ts → evict →
      // edit foo.ts → a re-read hands back different bytes. So the stub never promises that re-reading
      // gets the original back.
      //
      // What it can offer is the plumbing this comment once asked for instead of a bare hash: the cleared
      // text is archived under its content hash before the stub replaces it, and ContextArchiveTool checks
      // that hash on every read. The handle returns the earlier output, labelled as earlier; a re-read
      // returns the current file (record 50 step 5). When the archive cannot be written, the stub says
      // nothing about one.
      // A stub with a handle runs to about 130 characters, so a result shorter than MIN_ARCHIVED_RESULT_CHARS
      // keeps the short stub instead: archiving it would make micro-compaction grow the context it shrinks.
      const embedded = rawHandleIn(m.content);
      const archived = resultArchive(m)?.handle ?? embedded
        ?? (manual || m.content.length >= this.MIN_ARCHIVED_RESULT_CHARS ? this.archive(m.content) : null);
      if (manual && !archived) return m;
      const saved = archived ? ` Earlier output: ${archived} (ContextArchiveTool).` : '';
      // The paired read already names its paths. Retain only the observed
      // range(s), never source text, requested bounds or a claim of freshness.
      const parts = m.tool_call_id && evidence?.get(m.tool_call_id);
      if (parts && parts.length && parts.length <= 4 && parts.every(e => !e.visibleDiff && !e.writtenPath && !e.lineage)) {
        const ranges = parts.map(e => {
          const first = e.firstLine ?? 1;
          const rows = e.text.split('\n').length - (e.text.endsWith('\n') ? 1 : 0);
          return first + '–' + (first + Math.max(0, rows - 1));
        });
        return smaller('[tool result cleared to save context — earlier excerpts around lines ' +
          ranges.join(', ') + '. Contents may have changed.' + saved + ']');
      }
      if (typeof m.content === 'string' && looksLikeCode(m.content)) {
        const file = m.content.match(/^FILE\s+(.+?):/m)?.[1];
        return smaller(file
            ? `[tool result cleared to save context — ${file}; re-read for current contents, which may have changed.${saved}]`
            : `[tool result cleared to save context — earlier code output. Current contents may differ.${saved}]`);
      }
      const stub = archived
        ? `[tool result cleared to save context — archived as ${archived}; read it back with ContextArchiveTool]`
        : '[tool result cleared to save context]';
      // A cleared log keeps its one-line summary, when the stub stays well under what it replaces (step 6d).
      const summary = archived && typeof m.content === 'string' ? carriedSummary(m.content) ?? summarizeLog(m.content) : null;
      const withSummary = summary ? `${stub}\n${summary}` : stub;
      return smaller(typeof m.content === 'string' && withSummary.length * 2 <= m.content.length ? withSummary : stub);
    });
    if (cleared) Logger.info(`[ContextManager] Micro-compacted ${cleared} old tool result(s).`);
    return out;
  }

  /**
   * Reactive cheap recovery for a provider-reported context overflow. Unlike the proactive
   * micro-compact pass in checkAndCompact(), this is intentionally not pressure-gated: the
   * provider has already told us the request is too large. Tool-call/result structure remains
   * intact because microCompact only replaces old result bodies by message id.
   */
  reactiveDrain(messages: Message[], evidence?: ReadonlyMap<string, EditEvidence[]>, rejected = false): { messages: Message[]; changed: boolean } {
    const drained = this.microCompact(messages, undefined, undefined, evidence);
    // A provider rejection can occur with fewer than six large results.
    // Before replacing history with a summary, archive the largest earlier
    // exchange, retaining the newest parallel batch and compact observations.
    // Normal fitting and proactive budget management keep their own reserves.
    if (rejected && drained.every((m, i) => m === messages[i])) {
      const pinned = new Set<string>();
      for (const items of evidence?.values() ?? []) for (const item of items)
        for (const link of item.lineage ?? []) pinned.add(link.id);
      let latest = 0, largest = 0;
      let selected: Message[] = [];
      for (let end = messages.length; end > 0;) {
        if (messages[end - 1].role !== 'tool') { end--; continue; }
        let start = end - 1;
        while (start > 0 && messages[start - 1].role === 'tool') start--;
        const batch = messages.slice(start, end);
        end = start;
        if (!latest) { latest = batch.length; continue; }
        if (batch.some(m => m.tool_call_id && pinned.has(m.tool_call_id))) continue;
        const size = batch.reduce((sum, m) => sum + (typeof m.content === 'string' &&
          !m.content.startsWith('[tool result cleared') ? m.content.length : 0), 0);
        if (size >= this.MIN_ARCHIVED_RESULT_CHARS && size > largest) {
          selected = batch;
          largest = size;
        }
      }
      if (selected.length) {
        const reduced = this.microCompact(messages, latest, new Set(selected), evidence);
        if (this.requestTokens(reduced) < this.requestTokens(messages)) return { messages: reduced, changed: true };
      }
    }
    return {
      messages: drained,
      changed: drained.some((message, index) => message !== messages[index]),
    };
  }

  /**
   * Layer 3 — snip: a blunt guard for runaway sessions. When the non-system history grows past
   * SNIP_TRIGGER_MESSAGES, keep only the last SNIP_KEEP_TAIL of it (plus all system messages),
   * never letting the kept window begin on an orphaned tool result.
   */
  private snip(messages: Message[]): Message[] {
    this.adoptCarriedContinuation(messages);
    const nonSystem = messages.filter(m => m.role !== 'system');
    if (nonSystem.length <= this.SNIP_TRIGGER_MESSAGES) return messages;

    // A message count is not token pressure, and snipping on the count alone made this blunt guard
    // the ONLY control on every long session. Measured over 150 realistic rounds: the session
    // finished at the SAME 52,143 tokens whether the window was 32k, 128k, 200k or 1M — 5.2% of a
    // 1M window — because snip fired five times on the count while every token-driven layer below
    // its threshold stayed asleep. capToolResults never capped, microCompact never stubbed, and
    // compact() — the one pass that writes the goal/progress/decisions note — was never called
    // once. What the user sees is ~41 messages disappearing every ~20 rounds and the model losing
    // the thread, on a window that was three-quarters empty.
    //
    // So the count only nominates a session; pressure decides. Below SNIP_PRESSURE the ladder that
    // is designed to preserve meaning (cap → stub → summarize) gets first refusal, and snip goes
    // back to being what its name says: the last resort when summarizing did not shrink enough.
    // SNIP_HARD_MESSAGES still catches the degenerate case this guard was written for — thousands
    // of tiny messages that never accumulate tokens but do blow up per-request overhead.
    const pressure = this.effectiveTokens(messages) / this.MAX_TOKENS;
    if (pressure < this.SNIP_PRESSURE && nonSystem.length <= this.SNIP_HARD_MESSAGES) return messages;

    const tail = retainRecentHistory(nonSystem, this.SNIP_KEEP_TAIL);
    this.compactionEpoch++;
    this.continuation.absorb(nonSystem.filter(m => !tail.includes(m)), (text) => this.archive(text));
    const system = messages.filter(m => m.role === 'system' && !isContinuationMessage(m));
    Logger.warn(`[ContextManager] Snipped ${nonSystem.length - tail.length} old message(s) (runaway history guard).`);
    return [...system, ...this.continuationMessages(), ...tail];
  }

  // Identity avoids re-tokenizing unchanged strings. Mutable content parts are compared as rendered text.
  private tokenCache = new WeakMap<object, { text: string; reasoning: unknown; tokens: number }>();

  private countMessageTokens(m: Message): number {
    const key = m as unknown as object;
    const text = contentToText(m.content);
    const hit = this.tokenCache.get(key);
    if (hit && hit.text === text && hit.reasoning === m.reasoning_content) return hit.tokens;
    const tokens = countTokens(`${text}${m.reasoning_content || ''}`);
    this.tokenCache.set(key, { text, reasoning: m.reasoning_content, tokens });
    return tokens;
  }

  estimateTokens(messages: Message[]): number {
    // +1 per message ≈ the joining newline the old whole-conversation encode counted.
    let total = 0;
    for (const m of messages) total += this.countMessageTokens(m) + 1;
    return total;
  }

  private hasSummaryBacklog(messages: Message[], deferCleared = false): boolean {
    const protectedMessages = new Set(retainRecentHistory(messages, this.KEEP_RECENT_MESSAGES));
    const older = messages.filter(m => m.role !== 'system' && !protectedMessages.has(m));
    const threshold = Math.min(4096, Math.ceil(this.MAX_TOKENS * 0.06));
    if (!deferCleared) return this.requestTokens(older) >= threshold;

    // Only substantive content can benefit from an optional summary. Counting
    // the JSON arguments of cleared calls made long shell commands trigger a
    // provider round even with no results left to summarize. Leave the history
    // untouched. Near pressure and for hard admission we still count every byte.
    let content = 0;
    for (const m of older) {
      if (m.role === 'tool' && typeof m.content === 'string' &&
        m.content.startsWith('[tool result cleared to save context') && !m.content.includes('\n')) continue;
      content += this.countMessageTokens(m);
      if (content >= threshold) return true;
    }
    return false;
  }

  /** Keep as much of the usual suffix as fits, reserving room for its summary.
   * Never spend a summary request if even the newest exchange cannot fit. */
  private summaryTail(messages: Message[], budget: number): Message[] | undefined {
    const history = messages.filter(m => m.role !== 'system');
    const durable = messages.filter(m => m.role === 'system' && !this.isTransientSystem(m));
    const room = budget - this.requestTokens(durable);
    const active = activeHumanMessages(history);
    const start = active.length ? history.indexOf(active[0]) : 0;
    let last = history.length - 1;
    while (last > start && history[last].role === 'user') last--;
    const minimum = Math.max(1, history.length - last);
    let count = Math.max(minimum, this.KEEP_RECENT_MESSAGES);
    for (;;) {
      const recent = retainRecentHistory(history, count);
      const tokens = this.requestTokens(recent);
      if (count === minimum || tokens <= room * this.COMPACT_THRESHOLD) {
        return tokens < room ? recent : undefined;
      }
      count--;
    }
  }

  /** Layer 4 — summarize older messages into a single system note (the one LLM-backed pass). */
  async compact(
    messages: Message[], signal?: AbortSignal, restoreFiles = true,
    recentMessages = retainRecentHistory(messages, this.KEEP_RECENT_MESSAGES),
  ): Promise<Message[]> {
    signal?.throwIfAborted();
    this.adoptCarriedContinuation(messages);
    // Keep only DURABLE system messages (C2). Transients are either superseded by this compact
    // (the previous summary — folded into the new summarization input below — and the previous
    // file restorations) or regenerated fresh next turn (RepoMap, TurnContext, pressure nudges).
    // The old behavior kept every one of them forever: each compaction accreted another stale
    // summary + up to 250KB of stale restorations that all later compactions preserved.
    const systemMessages = messages.filter(m => m.role === 'system' && !this.isTransientSystem(m));
    const priorSummaries = messages.filter(m =>
      this.isTransientSystem(m) && (m.content as string).startsWith('[Previous Context Summary]'));

    const olderMessages = messages.filter(m =>
      m.role !== 'system' && !recentMessages.includes(m)
    );

    // Nothing to summarize — return BEFORE touching the epoch, so checkEpoch() doesn't see a
    // phantom "compaction happened" when none did (which falsely invalidated buffered messages).
    if (olderMessages.length === 0) {
      return messages;
    }

    // Increment epoch only now that a real compaction is underway, so a concurrent caller can
    // detect a compaction in flight.
    this.compactionEpoch++;
    const myEpoch = this.compactionEpoch;

    Logger.info(`[ContextManager] Summarizing ${olderMessages.length} older messages (epoch ${myEpoch})...`);

    // Flatten any multimodal (image) content to text before serializing: a base64 data URL can be
    // megabytes, and embedding it in the summary prompt would blow up tokens/cost and likely 400 the
    // very summarizer meant to SHRINK context. contentToText replaces image parts with "[image]".
    // Carry the previous summary forward behind the active request.
    const olderForSummary = [
      // The active request stays verbatim in the main window, but the summarizer also needs its
      // goal: it may otherwise see only tool activity or a summary of a previous request.
      ...activeHumanMessages(messages).map(m => ({ role: 'user' as const, content: m.humanText ?? contentToText(m.content) })),
      ...priorSummaries.map(m => ({ role: 'system' as const, content: contentToText(m.content) })),
      ...olderMessages.map(m => ({ ...m, content: contentToText(m.content) })),
    ];

    const summaryPrompt: Message[] = [
      {
        role: 'system',
        content: `You are summarizing a coding session. Output ONLY these five sections with NO other prose:

## Goal
One sentence: the exact task or question the user gave.

## Progress
Preserve substantive findings and evidence for each part of the request, including paths, symbols and observed check outcomes. Distinguish completed investigation from open questions. Avoid a list of tool calls.

## Key Decisions
Up to 3 bullets: non-obvious choices made and the reason (e.g. "Used X not Y because..."). Omit if nothing non-obvious occurred.

## Next Steps
Identify only unresolved work needed for the original request. If the evidence supports an answer, write "DONE" and preserve any uncertainty.

## Relevant Files
Comma-separated list of files created, modified, or important to the task.`,
      },
      {
        role: 'user',
        content: `Summarize these messages into the five sections above:\n${boundSummaryInput(olderForSummary, this.SUMMARY_INPUT_CHARS)}`,
      },
    ];

    let summaryText = '';
    try {
      summaryText = await this.collectSummary(summaryPrompt, signal);
    } catch (e: any) {
      signal?.throwIfAborted();
      const overflowed = /too long|too large|maximum context|context length|context window/i.test(String(e?.message ?? ''))
        || e?.code === 'context_length_exceeded' || e?.code === 'prompt_too_long' || e?.status === 413;
      if (overflowed) {
        Logger.warn('[ContextManager] Summarizer rejected the input — retrying at a quarter of the budget.');
        try {
          const retry: Message[] = [summaryPrompt[0], { role: 'user', content: `Summarize these messages into the five sections above:\n${boundSummaryInput(olderForSummary, Math.floor(this.SUMMARY_INPUT_CHARS / 4))}` }];
          summaryText = await this.collectSummary(retry, signal);
        } catch (retryError: any) {
          signal?.throwIfAborted();
          Logger.error(`[ContextManager] Reduced summary failed: ${retryError.message}`);
        }
      } else Logger.error(`[ContextManager] Failed to summarize context: ${e.message}`);
    }
    signal?.throwIfAborted();

    // If another compact() call ran while we were awaiting the LLM, our result is stale —
    // return original messages unchanged so the later epoch's result takes precedence.
    if (this.compactionEpoch !== myEpoch) {
      Logger.warn(`[ContextManager] Epoch mismatch after compact (started ${myEpoch}, now ${this.compactionEpoch}) — discarding stale result.`);
      return messages;
    }

    const summaryMsg: Message = {
      role: 'system',
      content: `[Previous Context Summary]\n${summaryText}`,
    };
    // The summary is a narrative a summarizer may get wrong or leave empty, so it is not the only record: the
    // continuation state keeps what these messages said, word for word (record 50 step 6).
    // Continuation and evidence publish together only after asynchronous restoration validates this epoch.

    // Post-compact file restoration: re-inject recently-read files as synthetic attachments
    // so the model doesn't need to re-read files it was actively working with. Bounded by a TOTAL
    // budget (C5): unbudgeted, 5 files × 50KB could pour ~60k tokens right back into the window the
    // compaction just fought to free. Most-recent files first; one oversized file can't starve a
    // smaller, newer one behind it.
    const recentReads = restoreFiles ? fileStateCache.getRecentReads() : [];
    const retained = retainedFileReads(recentMessages);
    const fileAttachments: Message[] = [];
    let restoreUsed = 0, restoreSkipped = 0, restoreStale = 0;
    const sourceVersions: Array<{ id: string; version: string | null }> = [];
    const restoredEvidence: ReturnType<typeof fileEvidence>[] = [];
    for (const f of recentReads) {
      if (restoreUsed + f.content.length > this.RESTORE_BUDGET_CHARS) { restoreSkipped++; continue; }
      // Cached content whose file was edited externally (or deleted) since the read must NEVER be
      // re-injected as current — that silently feeds the model a stale version of the file it is about
      // to modify. "Verified unchanged on disk" is a claim about bytes, and a matching mtime is not
      // proof: a rewrite that put the old mtime back was restored as current (record 47, A01). So the
      // file is read now and compared with the hash taken when it was cached; a read cached without a
      // hash is verified only when it was the complete file, by comparing the text itself. A preview of
      // a large file has neither, so it is never restored as the file. The comparison runs through the
      // session's evidence, so an earlier restoration of a file that has since changed goes stale too.
      const claimed = f.fileHash ? `sha256:${f.fileHash}` : f.complete ? versionOfText(f.content) : null;
      const current = await fileVersion(f.path, signal);
      signal?.throwIfAborted();
      sourceVersions.push({ id: `file:${f.path}`, version: current });
      let mtimeHolds = false;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        mtimeHolds = (require('fs') as typeof import('fs')).statSync(f.path).mtimeMs === f.mtime;
      } catch { /* deleted/unreadable — do not restore */ }
      if (!claimed || !mtimeHolds || current !== claimed) { restoreStale++; continue; }
      if (f.complete && retained.get(f.path)?.has(f.content)) continue;
      restoreUsed += f.content.length;
      // A partial read is labeled as exactly that — never presented as the complete file.
      const scope = f.complete
        ? 'complete file'
        : `PARTIAL read (offset ${f.offset}${f.limit >= 0 ? `, limit ${f.limit}` : ''}) — NOT the whole file`;
      fileAttachments.push({
        role: 'system' as const,
        content: `[Post-Compact Restoration — ${f.path} — ${scope}, verified unchanged on disk]\n${f.content}`,
      });
      restoredEvidence.push(fileEvidence(f.path, f.content, claimed, { partial: !f.complete }));
    }

    signal?.throwIfAborted();
    if (this.compactionEpoch !== myEpoch) return messages;
    if (!summaryText.trim()) {
      const saved = this.archive(JSON.stringify(olderForSummary));
      const prior = priorSummaries.map(m => contentToText(m.content)).join('\n');
      summaryText = `${prior ? `${prior}\n` : ''}[Context summary unavailable; ${saved ? `earlier conversation archived as ${saved} (ContextArchiveTool)` : 'only the bounded continuation evidence is retained'}]`;
      summaryMsg.content = `[Previous Context Summary]\n${summaryText}`;
    }
    this.continuation.absorb(olderMessages, (text) => this.archive(text));
    for (const source of sourceVersions) this.evidence.sourceChanged(source.id, source.version);
    // Restoring a file is optional. Keep the request, continuation, and recent turns
    // first, including tool envelopes and the provider's measured overhead. A failed
    // summary must not refill the window with copies of the files we just read.
    const prefix = [...systemMessages, summaryMsg, ...this.continuationMessages()];
    let room = Math.floor(this.MAX_TOKENS * this.COMPACT_THRESHOLD)
      - this.overheadTokens - this.requestTokens([...prefix, ...recentMessages]);
    const admitted: Message[] = [];
    for (const [i, attachment] of fileAttachments.entries()) {
      const cost = this.requestTokens([attachment]);
      if (cost > room) { restoreSkipped++; continue; }
      room -= cost;
      admitted.push(attachment);
      this.evidence.admitAll([restoredEvidence[i]]);
    }
    if (recentReads.length) {
      Logger.info('[ContextManager] Restored ' + admitted.length + ' recent file(s), ' +
        restoreSkipped + ' over budget, ' + restoreStale + ' stale.');
    }
    const compacted = [...prefix, ...admitted, ...recentMessages];
    this.currentTokens = this.estimateTokens(compacted);
    return compacted;
  }

  /** Aux requests have a whole-operation deadline; late tokens never publish into live context. */
  private async collectSummary(messages: Message[], parent?: AbortSignal): Promise<string> {
    return withRequestDeadline(180_000, parent, () => new Error('Context summary deadline exceeded.'), async (signal) => {
      let text = '';
      for await (const event of this.llm.chat(messages, { lite: true, signal })) {
        signal.throwIfAborted();
        if (event.type === 'error') {
          const error = new Error(event.message) as Error & { code?: string };
          if (event.kind === 'context') error.code = 'context_length_exceeded';
          throw error;
        }
        if (event.type === 'truncated') throw new Error('Context summary was truncated.');
        if (event.type === 'token') {
          text += event.text;
          if (text.length > 32_000) throw new Error('Context summary exceeded its output bound.');
        }
      }
      signal.throwIfAborted();
      if (!text.trim()) throw new Error('Context summary was empty.');
      return text;
    });
  }

  /**
   * A manager rebuilt mid-task — the persona makes a new one when the context window changes, as on a model switch —
   * takes over the continuation state its predecessor left in the window, before anything strips that block (step 8).
   */
  private adoptCarriedContinuation(messages: Message[]): void {
    if (!this.continuation.isEmpty()) return;
    const carried = messages.find((m) => isContinuationMessage(m));
    if (carried && typeof carried.content === 'string') this.continuation.adopt(carried.content);
  }

  /** The continuation state as one system message, or nothing while it is empty. */
  private continuationMessages(maxChars?: number): Message[] {
    const text = this.continuation.render((saved) => this.archive(saved), maxChars);
    return text ? [{ role: 'system', content: text }] : [];
  }

  /** A request-only view. Never persist a recalled quote as a fresh turn. */
  focusHistory(messages: Message[], budget: number): Message[] {
    const at = messages.findIndex(isContinuationMessage);
    if (at < 0) return messages;
    const block = messages[at];
    if (typeof block.content !== 'string') return messages;
    const marker = '\n## What the user said';
    const offset = block.content.indexOf(marker);
    if (offset < 0) return messages;
    const earlier = this.continuation.matchingHistory(activeRequestText(messages, 'newest-first'));
    if (!earlier.length) return messages;
    const view = messages.slice();
    const lines = earlier.map(text => '- ' + JSON.stringify(text)).join('\n');
    view[at] = { ...block, content: block.content.slice(0, offset)
      + '\n## Earlier user history (archived, may have been superseded)\n' + lines + '\n' + block.content.slice(offset) };
    return this.requestTokens(view) <= budget ? view : messages;
  }

  /** The model's context window this manager budgets for, in tokens. */
  get contextWindow(): number {
    return this.MAX_TOKENS;
  }

  /** The last request's budget: what it held, what gave way, whether it was sent. Null before the first request. */
  lastRequest: RequestRecord | null = null;

  recordRequest(record: RequestRecord, messages?: Message[]): void {
    // The request may be smaller than retained history after fitting or
    // source projection. Calibrate against what the provider actually saw.
    if (messages) this.lastSentEstimate = this.estimateTokens(messages);
    this.lastRequest = record;
  }

  private toolCallTokens = new WeakMap<object, {
    calls: Array<{ id: string; type: string; name: string; args: string; extra: string | undefined }>;
    tokens: number;
  }>();

  /** Tokens the messages take in a request: their content, the tool calls they carry, and each message's framing. */
  requestTokens(messages: Message[]): number {
    let total = 0;
    for (const m of messages) {
      total += this.countMessageTokens(m) + MESSAGE_FRAMING_TOKENS;
      const calls = (m as { tool_calls?: unknown[] }).tool_calls;
      if (calls?.length) {
        const key = calls as unknown as object;
        let hit = this.toolCallTokens.get(key);
        // Arguments are immutable strings, even when their enclosing call mutates. Comparing
        // protocol fields avoids copying/tokenizing large unchanged arguments on every pressure
        // check. Opaque provider metadata can be nested, so compare its serialized value too.
        const snapshot = (m.tool_calls ?? []).map(call => ({
          id: call.id, type: call.type, name: call.function.name, args: call.function.arguments,
          extra: call.extra_content === undefined ? undefined : JSON.stringify(call.extra_content),
        }));
        const unchanged = hit && hit.calls.length === snapshot.length && snapshot.every((call, i) => {
          const prior = hit!.calls[i];
          return prior.id === call.id && prior.type === call.type && prior.name === call.name
            && prior.args === call.args && prior.extra === call.extra;
        });
        if (!unchanged) {
          hit = { calls: snapshot, tokens: countTokens(JSON.stringify(calls)) };
          this.toolCallTokens.set(key, hit);
        }
        total += hit!.tokens;
      }
    }
    return total;
  }

  /**
   * Fit `messages` into `budget` request tokens at the request boundary (record 50 step 6c), cheapest loss first:
   * blocks that are rebuilt anyway (the repo map, restored files, nudges), then old tool results, then a summary of
   * older turns and a bounded continuation. If the latest exchange cannot fit, retain labelled, archive-backed
   * excerpts. Human instructions and paired calls stay intact. Refuse a request that still exceeds the limit.
   */
  async fitWithin(messages: Message[], budget: number, signal?: AbortSignal): Promise<{ messages: Message[]; tokens: number; steps: string[] }> {
    this.adoptCarriedContinuation(messages);
    signal?.throwIfAborted();
    const steps: string[] = [];
    let out = messages;
    const fits = (): boolean => this.requestTokens(out) <= budget;
    if (!fits()) {
      const kept = out.filter((m) => !this.isRebuiltLater(m));
      if (kept.length !== out.length) { out = kept; steps.push('removed the repo map and restored files, which are rebuilt later'); }
    }
    // When the latest batch alone is too large, throwing away small earlier
    // receipts cannot make the request fit. Keep them if the latest evidence
    // can still use at least half of the available message budget.
    const excerptLatest = () => {
      const view = this.fitLatestExchange(out, budget);
      if (view !== out) {
        out = view;
        steps.push('excerpted oversized tool results with archive references');
      }
    };
    const fitOversizedBatch = () => {
      const { start, end } = latestBatch(out);
      const batch = this.requestTokens(out.slice(start, end));
      if (batch > budget && this.requestTokens(out) - batch <= budget / 2) excerptLatest();
    };
    if (!fits()) fitOversizedBatch();
    const beforeDrain = out;
    if (!fits()) {
      const drained = this.reactiveDrain(out);
      if (drained.changed) { out = drained.messages; steps.push('cleared old tool results'); }
    }
    // The recent-results reserve may itself exceed the wire budget. Preserve the
    // latest parallel exchange, then try archiving older bodies before summarizing.
    if (!fits()) {
      const { start, end } = latestBatch(out);
      if (end > start && end - start < this.KEEP_RECENT_TOOL_RESULTS) {
        const drained = this.microCompact(out, end - start);
        if (this.requestTokens(drained) < this.requestTokens(out)) {
          out = drained;
          steps.push('archived earlier tool results');
        }
      }
    }
    // An oversized batch will still need excerpts after every prior exchange
    // has gone. Recalculate the space after draining: earlier reads may now
    // be tiny archive receipts carrying the only matches for this request.
    if (out !== beforeDrain && !fits()) fitOversizedBatch();
    const recent = !fits() && this.hasSummaryBacklog(out) ? this.summaryTail(out, budget) : undefined;
    if (recent) {
      // This path has already discarded rebuilt files to meet a concrete wire budget.
      const compacted = await this.compact(out, signal, false, recent);
      if (compacted !== out && this.requestTokens(compacted) < this.requestTokens(out)) { out = compacted; steps.push('summarized older turns'); }
    }
    if (!fits()) {
      const trimmed = this.moveOldestTurnsOut(out, budget);
      if (trimmed !== out) { out = trimmed; steps.push('moved the oldest turns into the continuation state'); }
    }
    if (!fits()) {
      const shortened = this.shortenContinuation(out, budget);
      if (shortened !== out) { out = shortened; steps.push('shortened the continuation state, archiving the rest'); }
    }
    if (!fits()) excerptLatest();
    signal?.throwIfAborted();
    return { messages: out, tokens: this.requestTokens(out), steps };
  }

  fitLatestExchange(messages: Message[], budget: number): Message[] {
    if (budget <= 0) return messages;
    const view = fitLatestResults(messages, budget, this.requestTokens(messages) - budget, text => this.archive(text));
    return view !== messages && this.requestTokens(view) <= budget ? view : messages;
  }

  private isRebuiltLater(m: Message): boolean {
    if (typeof m.content !== 'string') return false;
    const content = m.content;
    if (content.startsWith('[RepoMap]')) return m.role === 'system' || (m.role === 'user' && m.origin !== 'human' && m.origin !== 'steering');
    return m.role === 'system' && ['[Post-Compact Restoration', '[TurnContext]', '[ContextManager]'].some((prefix) => content.startsWith(prefix));
  }

  /** Trim whole exchanges, including earlier rounds of a single long request. */
  private moveOldestTurnsOut(messages: Message[], budget: number): Message[] {
    const system = messages.filter(m => m.role === 'system' && !isContinuationMessage(m));
    const tail = messages.filter(m => m.role !== 'system');
    const active = new Set(activeHumanMessages(tail));
    // Steering or an engine observation may follow the newest parallel results.
    let lastTool = tail.length - 1;
    while (lastTool >= 0 && tail[lastTool].role !== 'tool') lastTool--;
    const leaving: Message[] = [];
    const kept: Message[] = [];
    let inTask = false;
    let tokens = this.requestTokens(system) + this.requestTokens(tail);
    for (let start = 0; start < tail.length;) {
      let end = start + 1;
      while (end < tail.length && tail[end].role === 'tool') end++;
      const owner = tail[start];
      if (active.has(owner)) inTask = true;
      const group = tail.slice(start, end);
      // Preserve current instructions, assistant prose, and the newest evidence.
      // Only retire completed older calls inside the active task.
      const removable = !inTask || (end <= lastTool && owner.role === 'assistant' &&
        owner.tool_calls?.length === group.length - 1 && group.length > 1);
      if (removable) {
        leaving.push(...group);
        tokens -= this.requestTokens(group);
        if (tokens <= budget) {
          this.continuation.absorb(leaving, text => this.archive(text));
          leaving.length = 0;
          const notes = this.continuationMessages();
          if (tokens + this.requestTokens(notes) <= budget) return [...system, ...notes, ...kept, ...tail.slice(end)];
        }
      } else kept.push(...group);
      start = end;
    }
    if (kept.length === tail.length) return messages;
    if (leaving.length) this.continuation.absorb(leaving, text => this.archive(text));
    return [...system, ...this.continuationMessages(), ...kept];
  }

  /** Re-render the continuation state short enough for the request to fit, when it is what stands in the way. */
  private shortenContinuation(messages: Message[], budget: number): Message[] {
    const at = messages.findIndex((m) => isContinuationMessage(m));
    if (at < 0) return messages;
    const over = this.requestTokens(messages) - budget;
    const blockTokens = this.requestTokens([messages[at]]);
    const [shortened] = this.continuationMessages(Math.max(0, (blockTokens - over) * 3));
    if (!shortened || shortened.content === messages[at].content) return messages;
    const out = [...messages];
    out[at] = shortened;
    return out;
  }

  /**
   * The residency ledger (record 47 §3.5): ids of the admitted, current evidence spans whose text is in `messages` — a
   * recall block and the memories it was built from, a restored file, a tool output named by its archive handle.
   */
  residentEvidence(messages: Message[]): string[] {
    const contents = messages.map((m) => (typeof m.content === 'string' ? m.content : contentToText(m.content)));
    const exact = new Set(contents);
    const handles = new Set<string>();
    for (const content of contents) for (const handle of content.match(/archive:[0-9a-f]{32}/g) ?? []) handles.add(handle);
    const resident = new Set<string>();
    for (const span of this.evidence.all()) {
      if (this.evidence.isStale(span.id)) continue;
      const locator = span.locator;
      const present = (span.rawHandle !== undefined && handles.has(span.rawHandle) && span.text.length > 0 && contents.some(content => content.includes(span.text)))
        || (locator.kind === 'derived' && exact.has(span.text))
        || (locator.kind === 'file' && contents.some((content) => content.startsWith(`[Post-Compact Restoration — ${locator.path} —`) && span.text.length > 0 && content.includes(span.text)));
      if (!present) continue;
      resident.add(span.id);
      for (const dep of span.derivedFrom) {
        if (!dep.sourceId.startsWith('span:')) continue;
        const source = this.evidence.get(dep.sourceId.slice('span:'.length));
        if (source && !this.evidence.isStale(source.id) && source.text.length > 0
          && contents.some(content => content.includes(source.text))) resident.add(source.id);
      }
    }
    return [...resident];
  }

  /** Reactive recovery: fires when the API rejects a request as too long. Cuts the window hard. */
  async reactiveCompact(messages: Message[], error: any): Promise<Message[]> {
    this.adoptCarriedContinuation(messages);
    // Match everything classifyStreamError treats as a context overflow (413s, "too large",
    // provider codes), not just two message spellings — a mismatch here meant the agent loop
    // decided "compact and retry" but this guard rethrew, killing the turn instead.
    const msg = String(error?.message || '');
    const isContextOverflow =
      /too long|too large|maximum context|context length|context window/i.test(msg) ||
      error?.code === 'prompt_too_long' || error?.code === 'context_length_exceeded' ||
      error?.status === 413;
    if (isContextOverflow) {
      Logger.warn(`[ContextManager] Reactive compact triggered by API error: ${error.message}`);
      this.compactionEpoch++;
      this.currentTokens = this.MAX_TOKENS; // force it
      // Same transient strip as compact() (C6) — an overflow caused by accreted summaries/
      // restorations must actually SHRINK here, or the retry 413s again and the turn dies.
      // Exception: keep the newest [Previous Context Summary] — no new summary is generated on
      // this path, so dropping it would erase everything the session learned before the overflow.
      const durableSystem = messages.filter(m => m.role === 'system' && !this.isTransientSystem(m));
      const lastSummary = [...messages].reverse().find(m =>
        this.isTransientSystem(m) && (m.content as string).startsWith('[Previous Context Summary]'));
      const recentMessages = retainRecentHistory(messages, 5);
      this.continuation.absorb(messages.filter(m => m.role !== 'system' && !recentMessages.includes(m)), (text) => this.archive(text));
      return [
        ...durableSystem,
        ...(lastSummary ? [lastSummary] : []),
        ...this.continuationMessages(),
        { role: 'system', content: '[Older messages aggressively compacted due to API context limits]' } as Message,
        ...recentMessages,
      ];
    }
    throw error;
  }
}
