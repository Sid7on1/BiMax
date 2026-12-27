import { ReportInventory } from '../context/report.evidence';
import { WorkerQueue } from './subagent.queue';
import { BackgroundResults } from '../context/background.results';
import { canonicalArgs } from './loop-detector';
import { CheckExamples } from './check.scope';
import { FailedVerificationCache } from './failed.verification';
import { hashFileText } from '../memory/file-state-cache';
import type { LLMProvider, Message } from './llm.provider';
import { GeneratedSourceNavigator } from './generated.source';
import { ComponentNavigation } from './component.navigation';
import type { EditEvidence } from '../tools/edit.evidence';
import { decodeReadPaths } from '../tools/read.arguments';
import { isHumanRequest } from '../context/history';
import { numberSourceLines } from '../tools/read.preview';

/**
 * The bookkeeping of one AgentLoop run: its limits, and the counters and flags that bound every retry and nudge so no
 * failure mode can spin the loop. It used to be twenty-odd `let`s at the top of a 1,230-line generator; as one object
 * it can be handed to the loop's phases, each of which is now a method (flaw list C14).
 *
 * Every counter is bounded by the limit next to it. A limit names the thing it bounds; none of them is a CPU or
 * memory budget (AGENTS.md).
 */
export class RunState {
  // One observation, consumed on the immediately following provider projection only.
  reflexObservation?: { id: string; tool: string; frame: unknown; owner: Message };
  overview?: import('../context/repository.overview').Overview;
  fileScope?: 'read' | 'edit' | 'recall';
  readonly reportInventory = new ReportInventory();
  readonly backgroundResults = new BackgroundResults();
  // Preserve each still-offered tool's position across discovery. Reuse
  // names only, never a prior grant, definition or scope.
  private readonly schemaOrder = new Map<string, number>();
  orderSchemas(schemas: { name: string }[]): void {
    // Indexing can finish while the first request is waiting. On a
    // transport retry delay newly discovered schemas until the next step,
    // but always honor removals, current constraints and schema updates.
    if (this.headerStalls && this.schemaOrder.size) {
      for (let i = schemas.length - 1; i >= 0; i--) {
        if (schemas[i].name !== 'SpawnSubagentTool' && !this.schemaOrder.has(schemas[i].name)) schemas.splice(i, 1);
      }
    }
    for (const { name } of schemas) {
      if (name !== 'SpawnSubagentTool' && !this.schemaOrder.has(name)) this.schemaOrder.set(name, this.schemaOrder.size);
    }
    const rank = (name: string) => this.schemaOrder.get(name) ?? this.schemaOrder.size;
    schemas.sort((a, b) => rank(a.name) - rank(b.name));
  }

  checkpointError?: string;
  get checkpointBlocked(): boolean { return !!this.checkpointError; }
  discovery: 'reading' | 'edited' | 'settled' = 'reading';
  readonly revisitedFiles = new Set<string>();
  // A compacted read can no longer authorize an edit. Keep only fingerprints
  // for recognizing repeated investigation across a lost context window.
  private readonly readCounts = new Map<string, number>();
  observeRead(read: EditEvidence): number {
    const key = hashFileText(JSON.stringify([read.file, read.hash, read.firstLine ?? 1, hashFileText(read.text)]));
    const count = (this.readCounts.get(key) ?? 0) + 1;
    // A revisit after eviction also matters: the caller just paid for a
    // fresh read. Protect the most recently reacquired files during discovery.
    if (count > 1 && this.discovery === 'reading') this.noteRevisit(read.file);
    this.readCounts.delete(key);
    this.readCounts.set(key, count);
    if (this.readCounts.size > 256) this.readCounts.delete(this.readCounts.keys().next().value!);
    return count;
  }
  noteRevisit(file: string): void {
    this.revisitedFiles.delete(file);
    this.revisitedFiles.add(file);
    if (this.revisitedFiles.size > 4) this.revisitedFiles.delete(this.revisitedFiles.values().next().value!);
  }
  // Different shell commands can display the same source after compaction.
  // Count overlap for orientation only. Never skip a command, infer a file
  // revision or retain source in this bounded, turn-local index.
  private readonly inspectionLines = new Set<string>();
  get hasInspectedSources(): boolean { return this.readCounts.size > 0 || this.inspectionLines.size > 0; }
  repeatedInspections = 0;
  reporting = false;
  // A standalone progress call cannot move the task forward. Offer the
  // optional update tool again only after a round with actual work.
  progressOnly = false;
  /** Turn-local scope derived from a human request. A failed edit may need fresh source. */
  editTarget?: { path: string; initialRead: string; needsRead: boolean; finish?: boolean };
  throttled = false;
  inspectionOverlap(text: string) {
    const lines = new Set(text.split('\n').filter(line => line.trim().length >= 20).map(line => hashFileText(line)));
    let repeated = 0;
    for (const hash of lines) {
      if (this.inspectionLines.delete(hash)) repeated++;
      this.inspectionLines.add(hash);
      if (this.inspectionLines.size > 4096) this.inspectionLines.delete(this.inspectionLines.values().next().value!);
    }
    if (repeated && repeated * 2 >= lines.size) this.repeatedInspections++;
    return repeated ? { repeated, distinct: lines.size } : undefined;
  }
  readonly checkExamples: CheckExamples;
  private previousScope?: { revision: string; message: Message; content: string; receipt: string };

  // Retain the command's actual output. Only a superseded static annotation
  // is redundant, and only while that exact message is still in context.
  replaceCheckScope(history: Message[], message: Message, revision: string, receipt: string): void {
    const previous = this.previousScope;
    if (previous?.revision === revision && previous.message.content === previous.content &&
        previous.receipt.length < previous.content.length) {
      const index = history.lastIndexOf(previous.message);
      if (index >= 0) history[index] = { ...previous.message, content: previous.receipt };
    }
    this.previousScope = typeof message.content === 'string'
      ? { revision, message, content: message.content, receipt } : undefined;
  }
  // Scoped to this turn. Never mint a new receipt from a previous observation.
  // A model retry is not a new permission decision. Retain only a digest
  // of the exact shell request, and only for this turn.
  readonly deniedCommands = new Set<string>();
  shiftCheckDeclined = false;
  // A retry may refer to an assignment which is already running. Keep the
  // observation, not a second copy of the prompt or a cross-turn cache.
  readonly workerQueue = new WorkerQueue();
  readonly assignments = new Map<string, import('../context/background.results').WorkerObservation>();
  readonly passedChecks = new Map<string, { revision: string; generation: number }>();
  // Distinguish a request for another view of a report from an actual retry.
  readonly displayChecks = new WeakSet<object>();
  readonly failedReports = new Map<string, { revision: string; generation: number; id: string; exit: number; hash: string }>();
  readonly failedChecks = new FailedVerificationCache();
  readonly failedCheckActivities = new Map<string, string[]>();
  readonly editEvidence = new Map<string, EditEvidence[]>();
  private readonly resultHashes = new WeakMap<Message, { content: string; hash: string }>();

  resultHash(message: Message): string | undefined {
    const content = message.content;
    if (typeof content !== 'string') return undefined;
    const cached = this.resultHashes.get(message);
    if (cached?.content === content) return cached.hash;
    const hash = hashFileText(content);
    this.resultHashes.set(message, { content, hash });
    return hash;
  }

  // Only an executed, successful search can be shared. Bind the key to
  // the actual message so an archive stub cannot stand in for its results.
  private readonly searchOutputs = new WeakMap<Message, { key: string; hash: string }>();

  rememberSearch(message: Message, name: string, args: string): void {
    if (name !== 'GrepTool' && name !== 'GlobTool' && name !== 'CodeSearchTool') return;
    if (!message.tool_call_id || typeof message.content !== 'string' || message.content.length < 256) return;
    const hash = this.resultHash(message)!;
    // Identical excerpts can come from a different revision. Never hide
    // fresh edit evidence behind a reference to a prior version.
    const revisions = this.editEvidence.get(message.tool_call_id)?.map(e => e.hash);
    this.searchOutputs.set(message, { key: JSON.stringify([name, args, revisions]), hash });
  }

  // ToolSearch already installed these contracts in the native tools array.
  // Elide a duplicate only if the complete block still matches THIS request.
  // A missing/changed definition, clipped receipt or different scope stays intact.
  shareToolDefinitions(
    messages: Message[], schemas: readonly { name: string; description: string; input_schema?: unknown }[],
  ): Message[] {
    let contracts: Map<string, string> | undefined;
    const searches = new Set<string>();
    let projected = messages;
    for (const [i, message] of messages.entries()) {
      for (const call of message.tool_calls ?? []) {
        if (call.function.name === 'ToolSearchTool') searches.add(call.id);
      }
      const body = message.content;
      if (message.role !== 'tool' || !message.tool_call_id || !searches.has(message.tool_call_id) ||
          typeof body !== 'string' || !body.startsWith('Loaded ') || !body.endsWith('\n</functions>')) continue;
      const lines = body.split('\n');
      const count = lines.length - 3;
      if (count < 1 || lines[0] !== 'Loaded ' + count + ' tool(s) — now callable directly:' || lines[1] !== '<functions>') continue;
      if (!contracts) {
        contracts = new Map();
        for (const { name, description, input_schema } of schemas) {
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || !description || description.length > 4096) continue;
          contracts.set('<function>' + JSON.stringify({ name, description, input_schema }) + '</function>', name);
        }
      }
      const names = lines.slice(2, -1).map(line => contracts?.get(line));
      if (names.some(name => !name)) continue;
      if (projected === messages) projected = messages.slice();
      projected[i] = { ...message, content: lines[0] + ' ' + names.join(', ') };
    }
    return projected;
  }

  // Project overlapping single and grouped reads only after fitting. If a
  // prior copy goes away the next one automatically carries its full text.
  // Reconstruct exact sections from the call, never parse headers in a file.
  shareReadOutput(messages: Message[]): Message[] {
    const seen = new Map<string, EditEvidence>();
    const reads = new Map<string, string>();
    const searches = new Map<string, string>();
    let projected = messages;
    for (const [index, m] of messages.entries()) {
      if (isHumanRequest(m)) { seen.clear(); reads.clear(); searches.clear(); }
      for (const call of m.tool_calls ?? []) {
        if (call.function.name === 'ReadFileTool') reads.set(call.id, call.function.arguments);
      }
      const search = this.searchOutputs.get(m);
      if (search && typeof m.content === 'string' && this.resultHash(m) === search.hash) {
        if (searches.get(search.key) === search.hash) {
          if (projected === messages) projected = messages.slice();
          const note = '[Same search results as above, unchanged.]';
          const content = m.content.startsWith('<untrusted source="')
            ? m.content.slice(0, m.content.indexOf('\n') + 1) + note + '\n</untrusted>' : note;
          projected[index] = { ...m, content };
        }
        searches.set(search.key, search.hash);
        continue;
      }
      const id = m.tool_call_id;
      if (m.role !== 'tool' || !id || !reads.has(id) || typeof m.content !== 'string') continue;
      const parts = this.editEvidence.get(id);
      if (!parts?.length || parts.some(p => p.lineage || p.visibleDiff || p.writtenPath ||
        !p.resultHash || p.resultHash !== this.resultHash(m))) continue;
      let args;
      try { args = JSON.parse(reads.get(id)!); } catch { continue; }
      if (!args) continue;
      const ranged = args.startLine !== undefined || args.endLine !== undefined;
      if (parts.some(p => !!p.firstLine !== ranged)) continue;
      const paths = args.paths !== undefined ? decodeReadPaths(args.paths)
        : Array.isArray(args.relatedPaths) ? [args.path, ...args.relatedPaths] : [args.path];
      if (!paths || paths.length !== parts.length) continue;
      const grouped = paths.length > 1 || Array.isArray(args.relatedPaths);
      const headers = paths.map((file: string) => grouped ? '--- ' + file + ' ---\n' : '');
      const sections = parts.map(p => p.firstLine
        ? p.text.split('\n').map((line, i) => (p.firstLine! + i) + ': ' + line).join('\n') : p.text);
      let full = sections.map((section, i) => headers[i] + section).join('\n\n');
      // Never shorten a partial read, a diagnostic, or a navigation hint.
      if (!m.content.startsWith('<untrusted source="') || !m.content.endsWith('\n</untrusted>')) continue;
      const body = m.content.slice(m.content.indexOf('\n') + 1, -'\n</untrusted>'.length);
      // The desktop numbers complete single files for navigation. Verify
      // that exact rendering before sharing with a group or a path alias.
      // Keep the original evidence and the on-disk revision untouched.
      let displayed = parts;
      const matches = (text: string) => body === text || body.startsWith(text + '\n\n[Same excerpt at this revision returned ') &&
        /^\n\n\[Same excerpt at this revision returned \d+ times this turn\.\]$/.test(body.slice(text.length));
      if (body !== full && !grouped && !ranged && parts.length === 1) {
        const numbered = numberSourceLines(parts[0].text);
        if (numbered && matches(numbered)) {
          sections[0] = full = numbered;
          displayed = [{ ...parts[0], firstLine: 1 }];
        }
      }
      if (!matches(full)) continue;
      const shortened = displayed.map((p, i) => {
        const prior = seen.get(p.file);
        let note: string | undefined;
        // An explicitly requested numbered view is new navigation evidence
        // if only unnumbered text was seen before.
        if (prior?.hash === p.hash && (!ranged || prior.firstLine)) {
          // A complete read and a numbered excerpt can carry the same
          // bytes. Keep offsets absolute, including for grouped windows
          // that extend an earlier range. Only omit exact whole lines.
          const start = p.firstLine ?? 1;
          const lines = p.text.split('\n');
          const previous = prior.text.split('\n');
          const first = Math.max(start, prior.firstLine ?? 1);
          const end = Math.min(start + lines.length, (prior.firstLine ?? 1) + previous.length);
          const n = end - first;
          const pos = first - start;
          const old = first - (prior.firstLine ?? 1);
          if (n > 0 && lines.slice(pos, pos + n).every((line, j) => line === previous[old + j])) {
            const same = '[Lines ' + first + '–' + (end - 1) + ' unchanged in the earlier excerpt.]';
            if (n === lines.length) {
              note = p.firstLine || prior.firstLine ? same : '[Unchanged since the identical read above.]';
            } else {
              const visible = sections[i].split('\n');
              visible.splice(pos, n, same);
              note = visible.join('\n');
              // Extend the visible evidence for sliding windows. The map
              // is rebuilt from actual excerpts after every eviction.
              if (p.firstLine) seen.set(p.file, p);
            }
          }
        }
        if (note && note.length < sections[i].length) return headers[i] + note;
        seen.set(p.file, p);
        return headers[i] + sections[i];
      }).join('\n\n');
      if (shortened !== full) {
        if (projected === messages) projected = messages.slice();
        projected[index] = { ...m, content: m.content.slice(0, m.content.indexOf('\n') + 1) + shortened + '\n</untrusted>' };
      }
    }
    return projected;
  }

  // Compaction can replace a result in place, or remove a read that a later
  // patch depends on. Release those source buffers before preparing more edits.
  pruneEditEvidence(messages: Message[]): void {
    if (!this.editEvidence.size) return;
    const visible = new Map<string, Message>();
    for (const m of messages) {
      if (m.role === 'tool' && m.tool_call_id && typeof m.content === 'string') visible.set(m.tool_call_id, m);
    }
    const digest = (id: string) => {
      const m = visible.get(id);
      return m && this.resultHash(m);
    };
    for (const [id, items] of this.editEvidence) {
      const remaining = items.filter(item => item.resultHash && item.resultHash === digest(id) &&
        !item.lineage?.some(link => digest(link.id) !== link.hash));
      if (!remaining.length) this.editEvidence.delete(id);
      else if (remaining.length !== items.length) this.editEvidence.set(id, remaining);
    }
  }

  readonly generatedSource = new GeneratedSourceNavigator();
  readonly components = new ComponentNavigation();
  // ── limits ───────────────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * Rounds per run. An env override for headless/benchmark runs: a hard task can legitimately need hundreds of rounds,
   * and there the wall clock (container/task timeout) is the real budget, not this.
   */
  readonly maxIter: number;
  /**
   * General retries for transient model errors. Strict Desktop mode only
   * retries transport failures and admission waits on the selected model.
   */
  readonly MAX_TRANSIENT_RETRIES: number;
  /** Passes through the graded context-recovery ladder (drain, compact, truncate) for one rejection. */
  readonly MAX_CONTEXT_RECOVERIES = 3;
  /**
   * Auto-continues after an output-token cutoff. Long code-writing answers legitimately need several rounds, but a
   * model stuck re-emitting the ceiling forever must not spin the loop. Headless runs depend on this — there is no
   * user there to say "continue".
   */
  readonly MAX_TRUNCATION_CONTINUES: number;
  /**
   * The highest per-call output budget the loop will ask for. An override above the model's own max-output limit can
   * be rejected outright, so escalation stays conservative; operators may lower it.
   */
  readonly MAX_OUTPUT_TOKENS_CEILING: number;
  readonly MAX_REASONING_ESCALATIONS = 3;
  /** "Keep going while todos are open": bounded so a model that refuses to finish can't spin the loop forever. */
  readonly MAX_PERSISTENCE_NUDGES = 4;
  readonly MAX_REQUIRED_TOOL_NUDGES = 2;
  readonly MAX_COMPLETION_NUDGES = 2;
  /** The provider's configured output budget, or 4096. */
  readonly configuredBudget: number;

  // ── counters and flags ───────────────────────────────────────────────────────────────────────────────────────────
  /** A DocumentTool draft receipt is not a delivered file; the turn may not end on one. */
  documentDraftPending = false;
  /** Clarifications already answered in this user run; never an input approval cache. */
  readonly answeredQuestions = new Map<string, string>();
  /** One shared correction for a missing answer. Only the next dispatch gets the hint. */
  answerRetry?: 'empty' | 'filler' | 'fragment' | 'promise' | 'edit' | 'spent';
  /** Re-asks spent on transient errors, counted CONSECUTIVELY: a clean round resets it. */
  transientRetries = 0;
  // Per exchange. A rotated key does not grant another full header wait.
  headerStalls = 0;
  headerWaitMs = 0;
  poolPauses = 0;
  canFinalizeAfterThrottle = false;
  usedReportReserve = false;
  rateWaitSpentMs = 0;
  retriedDesktopStream = false;
  readonly investigation = new Investigation();
  readonly diagnostics = new DiagnosticSeries();

  contextRecoveries = 0;
  // Local to this run. A clean reply resets retries, not what we learned
  // about the provider's usable input window.
  rejectedInput = Infinity;
  promptOverhead = 0;
  truncationContinues = 0;
  /** A raised output budget for the next call only (a pure-reasoning cutoff), then back to the configured one. */
  nextOutputTokenBudget: number | undefined = undefined;
  reasoningEscalations = 0;
  persistenceNudges = 0;
  requiredToolUsed = false;
  requiredToolNudges = 0;
  /**
   * The activation gate proves the model CAN call the capability; it does not prove the operation was attempted —
   * `requiredToolUsed` flips on the first call of any kind, so a single target-acquisition verb satisfies it and the
   * model is free to stop and narrate (measured 2026-08-18: "send hi to my mom using Messages" called open once, then
   * answered with text lifted off the screen). This tracks whether anything ADVANCED the operation.
   */
  sawAdvancingAction = false;
  lastCapabilitySucceeded = false;
  completionNudges = 0;
  /**
   * Armed only after an unresolved operation round returned prose/emptiness instead of acting. The next request then
   * names the required function explicitly; successful action rounds return to auto so AskUserTool stays reachable.
   */
  forceRequiredToolNextRound = false;
  /**
   * Once a required capability proves a terminal native stop, the next round is answer-only: removing schemas enforces
   * the transition even when a small controller ignores prose nudges.
   */
  operationTerminalBlocker: string | null = null;
  terminalBlockerNudged = false;
  llmRounds = 0;
  gapReview?: { id: string; revision: string; evidence: string; hasExamples: boolean;
    source?: { file: string; path: string; hash: string };
    cases?: import('./check.invariants').ComparisonCases;
    variation?: import('./check.invariants').Finding;
    command?: string; retry?: string; probe?: 'unknown' | 'observed' };
  previousProbe?: { command: string; revision: string; request: string; variation?: import('./check.invariants').Finding;
    cases?: import('./check.invariants').ComparisonCases; source?: { file: string; path: string } };
  siblingReview?: { before: import('./verification.inputs').VerificationInputs; revision: string; request: string };
  gapReviewUsed = false;
  /** Hard-loop rounds without abandoning the offending pattern; circuit breaker stops immediately. */
  hardLoopRounds = 0;

  constructor(llm: LLMProvider, maxIterations: number | undefined, env: NodeJS.ProcessEnv = process.env,
    session?: object, readonly project?: import('./project.context').ProjectReader) {
    this.checkExamples = session ? CheckExamples.forTurn(session) : new CheckExamples();
    this.maxIter = maxIterations ?? (parseInt(env.BIMAX_MAX_ITERATIONS || '', 10) || 500);
    this.MAX_TRANSIENT_RETRIES = String(env.BIMAX_DESKTOP_STRICT_MODEL || '').trim() ? 0 : 2;
    this.MAX_TRUNCATION_CONTINUES = parseInt(env.BIMAX_MAX_CONTINUES || '', 10) || 12;
    this.MAX_OUTPUT_TOKENS_CEILING = parseInt(env.BIMAX_MAX_OUTPUT_CEILING || '', 10) || 16384;
    const providerConfiguredBudget = Number((llm as LLMProvider & { maxTokens?: number }).maxTokens);
    this.configuredBudget = Number.isFinite(providerConfiguredBudget) && providerConfiguredBudget > 0
      ? Math.floor(providerConfiguredBudget)
      : 4096;
  }
}

/** One tool call as the model emitted it. `truncated`: cut off at the output-token ceiling mid-arguments. */
export interface ToolCallDraft { id: string; name: string; args: string; truncated?: boolean; extra?: unknown }

/** What one model round produced, and how the loop is to treat it. Fresh for every round. */
export class RoundState {
  /** `truncated` is set when the model hit the output-token ceiling while still writing a call's arguments. */
  toolCalls: ToolCallDraft[] = [];
  currentContent = '';
  /**
   * Kimi K3 requires its exact out-of-band reasoning to accompany the assistant tool-call message on the next request.
   * Most models do not, so the adapter marks only required chunks replayable; ordinary hidden thinking is never
   * persisted into provider history.
   */
  replayableReasoning = '';
  /** The partial round must be discarded and re-asked (after context recovery or a transient-error retry). */
  discardTurn = false;
  retryingProvider = false;
  /** The model hit the output-token ceiling (finish_reason: length); handled after the stream ends. */
  reasoningChars = 0;
  turnTruncated = false;
  reasoningBudgeted = false;
  /** The opening of the reply, held until it contains a space or outgrows a word, so a stray fragment never shows. */
  heldFragment = '';
  releasedText = false;
  brokenBoundary = false;
  /** The provider error that ended the round, if any — for the chat span. */
  chatErrorMsg: string | undefined = undefined;
}

/** Detect a repeated sequence of observations, even when two ranges of
 * the same file alternate. Keep bounded digests only. A new tool result,
 * revision or request must have a chance to change the next decision. */
export class Investigation {
  private recent: string[] = [];
  private scope?: string;
  reporting = false;

  reset(): void {
    this.recent = [];
    this.scope = undefined;
    this.reporting = false;
  }

  observe(revision: string, request: string, observations: Array<[string, string, string]>): void {
    const scope = hashFileText(JSON.stringify([revision, request]));
    if (!observations.length || scope !== this.scope) this.reset();
    if (!observations.length) return;
    this.scope = scope;
    this.reporting = false;
    this.recent.push(hashFileText(JSON.stringify(observations.map(
      ([tool, args, result]) => [tool, canonicalArgs(args), hashFileText(result)]))));
    if (this.recent.length > 16) this.recent.shift();
    const h = this.recent;
    // A single reread can be needed for editing. Require at least two
    // consecutive redundant rounds with no intervening change.
    for (let width = 1; width * 2 <= h.length; width++) {
      const n = Math.max(2, width);
      if (h.length >= width + n && h.slice(-n).every((v, i) => v === h[h.length - n - width + i])) {
        this.reporting = true;
        return;
      }
    }
  }

  matches(revision: string, request: string): boolean {
    return this.scope === hashFileText(JSON.stringify([revision, request]));
  }
}


// Distinct shell wrappers can produce the same report, or repeat the
// entire previous report with one more line. Keep digests only. This is
// a scheduling signal, never a test result, a cache hit or a permission.
class DiagnosticSeries {
  private last?: { revision: string; request: string; exit: number; digest: string; length: number };
  private repeats = 0;
  private extensions = 0;

  get focus(): boolean { return this.repeats >= 2 || this.extensions >= 3; }

  reset(): void {
    this.last = undefined;
    this.repeats = this.extensions = 0;
  }

  matches(revision: string, request: string): boolean {
    return this.last?.revision === revision && this.last.request === hashFileText(request);
  }

  observe(revision: string, request: string, exit: number, stdout: string, stderr: string): void {
    // Never compare a prefix of a truncated result or a bare status.
    if (!revision || stdout.length + stderr.length > 16384 || (stdout && stderr)) {
      this.reset();
      return;
    }
    const report = (stdout || stderr).trimEnd();
    if (report.length < 48 || !report.includes('\n') || report.includes('[truncated middle]')) {
      this.reset();
      return;
    }
    const text = (stdout ? 'out:' : 'err:') + report;
    const last = this.last;
    if (last && last.exit === exit && this.matches(revision, request) &&
        hashFileText(text.slice(0, last.length)) === last.digest &&
        (text.length === last.length || text[last.length] === '\n')) {
      this.repeats = text.length === last.length ? this.repeats + 1 : 0;
      this.extensions++;
    } else this.reset();
    this.last = { revision, request: hashFileText(request), exit, length: text.length, digest: hashFileText(text) };
  }
}
