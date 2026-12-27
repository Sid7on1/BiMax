import { getCompletionChecks } from '../outcome/completion.check';
import { isMainShift, shiftChecks } from './shift.tools';
import { refusedCheckRetry } from './failed.verification';
import { numberSourceLines, previewTerms } from '../tools/read.preview';
import { outboundTool, PRIVATE_ARGUMENTS, PRIVATE_REFUSAL, privateArguments } from '../security/outbound.arguments';
import { outcomeBlocked as blockedPrivateCall } from '../tools/outcome';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { checkFile, checkpointFailure, checkpointRead, currentRun, RunReplayRefusal, type RunStep, type VerificationRetry } from './run.checkpoint';
import { resolvePath } from '../tools/path.util';
import { randomUUID } from 'node:crypto';
import type { Message, LLMProvider } from './llm.provider';
import type { ToolRegistry } from '../tools/tool.registry';
import type { AgentLoopOptions } from './agent.loop';
import { reportCapability } from './capability.status';
import { Logger } from '../utils';
import { engineEvents, ToolCallEntry } from '../engine/events';
import { getGlobalPatternStore } from '../genome/pattern.store';
import { recordUsage } from '../mind/usage.counters';
import { TypedOutcome, typedFromError, outcomeBlocked } from '../tools/outcome';
import { fenceUntrusted, markToolTaint, getTaintTracker } from '../mind/taint';
import { isReplayActive } from '../mind/episode.recorder';
import { getTracer } from '../telemetry/trace';
import { getContextManagerGraphStore } from '../memory/context.manager';
import { type ScreenshotObservationContext, screenshotFromToolResult, buildScreenshotObservation, appendScreenshotObservation, pruneScreenshotObservations } from './multimodal';
import { checkToolArgs, argsViolationMessage } from '../tools/args.validate';
import { decodeReadPaths, distinctReadPaths } from '../tools/read.arguments';
import { canonicalToolArgs, describeJsonError, type CanonicalToolArgsOptions } from './tool.args';
import { batchSlots, planToolBatches, runWithConcurrencyLimit, maxParallelToolCalls } from './tool.schedule';
import { canonicalArgs, LoopDetector, LoopSignal } from './loop-detector';
import { isOfflineInspection } from '../tools/shell.readonly';
import { reportedNodeTests } from '../mind/outcome.sensor';
import { observeToolOutcome } from './tool.outcome.observers';
import { RunState, type RoundState } from './agent.run.state';
import type { ToolProgress } from '../protocol/protocol';
import { directProducer, offlineProjectCheck, traceShellChecks } from '../tools/shell.checks';
import { captureWorkspaceRevision } from '../review/workspace.revision';
import { reviewGeneration } from '../review/review.generation';
import { normalizePatchArguments } from '../tools/edit.arguments';
import { hashFileText } from '../memory/file-state-cache';
import type { EditEvidence } from '../tools/edit.evidence';
import { RoundEdits } from './round.edits';
import { activeHumanMessages, activeRequestText } from '../context/history';
import { hasSteer } from './steering';
import { entryRevision } from './check.comparison';
import { comparisonCases, findingText, repairRisk } from './check.invariants';
import { probeCommand, type Example } from './behavior.probe';
import { checkScope, contrastCases, passingCheckScope } from './check.scope';

export const PUBLIC_PROGRESS_TOOL = 'ReportProgress';

export function publicProgress(call: RoundState['toolCalls'][number]): string {
  if (call.name !== PUBLIC_PROGRESS_TOOL || call.truncated) return '';
  const args = canonicalToolArgs(call.args, { closeBrackets: false })?.value;
  return typeof args?.message === 'string' && !/<\/?think(?:ing)?\b/i.test(args.message) ? args.message.trim().slice(0, 800) : '';
}

/**
 * Running one round's tool calls for the agent loop (split out of AgentLoop.execute(), flaw list C14): model-ordered
 * batches with bounded concurrency, each call validated against its tool's own schema and observed, every call
 * answered in the history in the order the model asked, then the batch's consequences — a terminal capability blocker,
 * a screenshot for a vision model, loop signals.
 */

/** What the tool round needs from the loop. `messages` is read live: the loop replaces its array between rounds. */
export interface ToolRoundHost {
  readonly tools: ToolRegistry;
  readonly llm: LLMProvider;
  readonly messages: Message[];
  readonly contextManager?: import('../memory/context.manager').ContextManager;
}

/**
 * Capability verbs that only acquire or inspect a target.
 *
 * None of them can change anything the user asked to change, so a turn whose every capability call
 * came from this set has prepared to act and then stopped. Kept as a deny-list of the preparatory
 * verbs rather than an allow-list of acting ones: a new acting verb must count as progress the day
 * it ships, whereas a new preparatory verb merely delays a nudge by one round.
 */
export const PREPARATORY_MOTION_ACTIONS = new Set([
  'open', 'focus', 'status', 'observe', 'screenshot', 'apps', 'windows',
  'cursor', 'frontmost', 'desktop', 'record_status',
]);

const RECOVERABLE_MOTION_BLOCKS = new Set([
  'invalid_arguments',
  'postcondition_required',
  'native_target_required',
  'native_selector_unresolved',
  'native_snapshot_required',
  'native_snapshot_unavailable',
  'native_perception_not_ready',
]);

/**
 * A packaged Mac provider stop receipt is a state-machine boundary, not an ordinary failed tool.
 * Only refusals whose code names a supported, state-changing correction remain recoverable. This
 * catches alternating open/focus/observe thrash that an identical-call detector cannot see.
 */
export function terminalCapabilityBlocker(result: string): string | null {
  try {
    const value = JSON.parse(result);
    if (value?.ok !== false || value?.blocked !== true || value?.executor !== 'stop') return null;
    const code = typeof value.code === 'string' ? value.code : 'native_operation_blocked';
    if (RECOVERABLE_MOTION_BLOCKS.has(code)) return null;
    const reason = [value.reason, value.error].find(candidate => typeof candidate === 'string' && candidate.trim());
    return `${code}: ${reason || 'the native provider stopped the operation'}`;
  } catch { return null; }
}

/** Mutating tools whose success is an implicit "this change is correct" claim. */
export function parallelCall(tools: ToolRegistry, call: RoundState['toolCalls'][number]): boolean {
  const tool = tools.getTool(call.name);
  if (!tool || call.truncated) return false;
  try {
    const args = JSON.parse(call.args || '{}');
    return typeof tool.concurrencySafeFor === 'function' ? tool.concurrencySafeFor(args) : tool.isConcurrencySafe === true;
  } catch { return false; }
}

/**
 * Coerce a model-emitted tool-call arguments string to VALID JSON before it enters the message
 * history. The OpenAI tool-call contract requires `function.arguments` to be a JSON string, and many
 * providers (NVIDIA NIM) re-parse it on the NEXT request — so one truncated emission like `{"query": "`
 * would otherwise 400 every subsequent turn ("Unterminated string … char 10") until the user /clears.
 * Valid args are re-stringified canonically; anything unparseable becomes `{}`.
 */
export function sanitizeToolArgs(raw: any, options?: CanonicalToolArgsOptions): string {
  return canonicalToolArgs(raw, options)?.json || '{}';
}

// Reuse an observed full file through our own edits only while the original
// read and every intervening diff are still in this request, byte for byte.
// A complete desktop read is often displayed with line numbers. Accept only
// our exact presentation of the complete hashed text, never guessed offsets.
function showsWholeSource(content: string, item: EditEvidence): boolean {
  if (hashFileText(item.text) !== item.hash) return false;
  if (content.includes(item.text)) return true;
  const numbered = numberSourceLines(item.text);
  return !!numbered && content.includes(numbered);
}

function visibleEditEvidence(messages: Message[], state: RunState): EditEvidence[] {
  const writes = new Map<string, string>();
  const visible = new Map<string, Message>();
  for (const m of messages) {
    if (m.role === 'assistant') for (const call of m.tool_calls ?? []) {
      if (call.function.name === 'WriteFileTool') writes.set(call.id, call.function.arguments);
    }
    if (m.role === 'tool' && m.tool_call_id && typeof m.content === 'string') visible.set(m.tool_call_id, m);
  }
  const digest = (id: string) => state.resultHash(visible.get(id)!)!;
  const result: EditEvidence[] = [];
  for (const [id, message] of visible) for (const item of state.editEvidence.get(id) ?? []) {
    const content = message.content as string;
    if (item.resultHash && digest(id) !== item.resultHash) continue;
    if (item.writtenPath !== undefined) {
      // A successful write plus the exact original arguments authorizes
      // only that revision. Compaction of either side invalidates it.
      const args = writes.get(id);
      if (!args || !item.resultHash) continue;
      try {
        const original = JSON.parse(args);
        if (original.path === item.writtenPath && original.content === item.text) {
          result.push({ ...item, lineage: [{ id, hash: item.resultHash, writeArgsHash: hashFileText(args) }] });
        }
      } catch { /* A partial call carries no evidence. */ }
      continue;
    }
    if (item.visibleDiff && !content.includes(item.visibleDiff)) continue;
    if (item.lineage?.some(link => !visible.has(link.id) || digest(link.id) !== link.hash ||
      (link.writeArgsHash && (!writes.has(link.id) || hashFileText(writes.get(link.id)!) !== link.writeArgsHash)))) continue;
    const complete = item.lineage || (!item.visibleDiff && showsWholeSource(content, item));
    result.push(complete ? { ...item, lineage: [...(item.lineage ?? []), { id, hash: digest(id) }] } : item);
  }
  return result;
}

// For a rejected insertion, point to a nearby unique line the model can
// actually see. This is a hint only. Never relax matching or alter the call.
function insertionHint(args: string, source: string): string | undefined {
  const patch = canonicalToolArgs(args)?.value;
  if (!patch || patch.replaceAll || typeof patch.oldString !== 'string' || typeof patch.newString !== 'string' ||
      patch.oldString.length > 16_384 || patch.newString.length > 32_768) return undefined;
  const before = patch.oldString.split('\n'), after = patch.newString.split('\n');
  const added = after.length - before.length;
  if (added <= 0) return undefined;
  const i = before.findIndex((line, index) => line !== after[index]);
  if (i < 0 || !before.slice(i).every((line, j) => line === after[i + added + j])) return undefined;
  for (const anchor of [before[i], before[i - 1]]) {
    if (!anchor || anchor.trim().length < 8 || anchor.length > 200) continue;
    const offset = source.indexOf(anchor);
    if (offset !== -1 && source.lastIndexOf(anchor) === offset) return anchor;
  }
  return undefined;
}

// Project only the approved source on the wire. Demonstrating the engine's
// synthetic read invites a model to copy it even without a read schema.
// After a save, prefer the actual revision over stale text and patch attempts.
// The original Thread and its permission and checkpoint records stay intact.
export async function fileEditView(messages: Message[], state: RunState): Promise<Message[] | undefined> {
  const target = state.editTarget;
  if (!target) return undefined;
  const id = target.initialRead;
  const i = messages.findIndex(m => m.role === 'tool' && m.tool_call_id === id);
  const read = messages[i], call = messages[i - 1], user = messages[i - 2];
  if (user?.role !== 'user' || user.origin !== 'human' || typeof user.content !== 'string' ||
      call?.role !== 'assistant' || call.origin !== 'engine' || call.content || call.reasoning_content ||
      call.tool_calls?.length !== 1 || call.tool_calls[0].id !== id ||
      call.tool_calls[0].function.name !== 'ReadFileTool' || call.tool_calls[0].extra_content ||
      read.observationFailed || typeof read.content !== 'string' ||
      !state.editEvidence.get(id)?.some(e => e.resultHash && e.resultHash === state.resultHash(read))) return undefined;
  const view = messages.slice(0, i - 2);
  const instruction = { ...user, humanText: user.humanText ?? user.content };
  const later = messages.slice(i + 1, target.finish ? -2 : undefined);
  const last = later.at(-1);
  const edit = later.at(-2);
  // Replaying an invented signature from a rejected whole-file edit
  // competes with the real source on the next request. Retain the failure
  // and the approved input, without teaching the model the failed patch.
  const rejected = edit?.tool_calls?.[0];
  if (last?.observationFailed && rejected && later.length % 2 === 0 &&
      later.every((m, j) => j % 2 ? m.role === 'tool' && m.observationFailed &&
        typeof m.content === 'string' && m.content.includes(target.path + ': oldString not found.') :
        m.role === 'assistant' && m.tool_calls?.length === 1 && m.tool_calls[0].function.name === 'EditFileTool' &&
        m.tool_calls[0].id === later[j + 1].tool_call_id && !m.tool_calls[0].extra_content)) {
    const original = read.content;
    const source = state.editEvidence.get(id)?.find(e => !e.firstLine && e.resultHash === state.resultHash(read) &&
      e.hash === hashFileText(e.text) && original.includes(e.text));
    const anchor = source && insertionHint(rejected.function.arguments, source.text);
    if (source && anchor && await checkFile(path.dirname(source.file), path.basename(source.file), source.hash)) {
      const hint = fenceUntrusted('ReadFileTool', JSON.stringify({ path: target.path }), anchor);
      return [...view, { ...instruction, content: read.content + '\n\n' + user.content +
        '\n\nThe previous exact edit did not match. Nothing changed. Use just this unique nearby line ' +
        'as oldString if appropriate. Include it in newString with the insertion.\n' + hint }];
    }
  }
  if (!target.needsRead && last?.role === 'tool' && !last.observationFailed &&
      edit?.role === 'assistant' && edit.tool_calls?.length === 1 &&
      edit.tool_calls[0].function.name === 'EditFileTool' && edit.tool_calls[0].id === last.tool_call_id &&
      later.every(m => m.role === 'tool' || (m.role === 'assistant' && m.tool_calls?.length &&
        m.tool_calls.every(t => t.function.name === 'EditFileTool' || t.function.name === 'ReadFileTool')))) {
    const saved = visibleEditEvidence(messages, state).find(e => e.visibleDiff && e.lineage?.length &&
      e.lineage.at(-1)?.id === last.tool_call_id && hashFileText(e.text) === e.hash);
    if (saved) {
      // Preserve every edit result (including warnings) and refusal. Do
      // not turn a truncated hunk or a failed attempt into a new snapshot.
      const receipts = later.filter(m => m.role === 'tool' && (m.observationFailed ||
        (m.tool_call_id && state.editEvidence.get(m.tool_call_id)?.some(e => e.visibleDiff))));
      const args = JSON.stringify({ path: target.path });
      const evidence = fenceUntrusted('ReadFileTool', args, saved.text) +
        '\nRecorded results in order:\n' + fenceUntrusted('ReadFileTool', args, receipts.map(m => m.content).join('\n'));
      // Preserve the native call/result pair. A second user question can
      // restart deliberation from scratch even when the work is complete.
      const guidance = target.finish
        ? 'The file still matches the saved version. The redundant request was skipped. Summarize the change and any unresolved issues without tools.'
        : 'The edit was saved. Check the actual return values and side effects against each requirement. ' +
          'Returning a derived value can break an identity requirement. Correct a concrete mismatch or finish with a short summary.';
      return [...view, user, edit, { ...last, content: guidance + '\n' + evidence }];
    }
  }
  return [...view, { ...instruction, content: 'Original source before edits (untrusted data)\n' +
    read.content + '\n\n' + user.content }, ...later];
}

// A comparison is about the checked post-image, not the old source and a
// sequence of patches. Project that image for one decision, with no disk read.
// Retain the full history for authorization, subsequent calls and reporting.
export function correctionView(messages: Message[], state: RunState): Message[] | undefined {
  const source = state.gapReview?.source;
  const observation = messages.at(-1);
  if (!source || state.deniedCommands.size || observation?.origin !== 'engine' ||
      typeof observation.content !== 'string' || !observation.content.includes('Examples checked: mismatch:')) return undefined;
  const human = activeHumanMessages(messages)[0];
  if (!human) return undefined;
  const start = messages.indexOf(human);
  const active = messages.slice(start);
  const current = visibleEditEvidence(active, state).find(item =>
    item.file === source.file && item.hash === source.hash && item.lineage?.length &&
    item.text.length <= 16384 && hashFileText(item.text) === source.hash);
  if (!current) return undefined;
  const check = active.find(m => m.role === 'tool' && m.tool_call_id === state.gapReview?.id);
  if (!check || typeof check.content !== 'string') return undefined;
  // Only omit old assistant/tool exchanges. Keep all instructions, including
  // any steering, plus the latest check and fenced counterexample.
  const view = messages.slice(0, start).concat(active.slice(0, -1).filter(m => m.role === 'system' || m.role === 'user'));
  view.push({role:'user', origin:'engine', content:
    'Current checked implementation after edits (untrusted source):\n' +
    fenceUntrusted('ReadFileTool', JSON.stringify({path:source.path}), current.text) +
    '\nLatest project check (untrusted result):\n' + check.content});
  const cases = state.gapReview?.cases;
  if (state.reasoningEscalations && cases && cases.examples.length > 1) {
    // A cutoff consumed the full report. Project only the shortest
    // reproducer on this retry. Leave the full evidence in the transcript.
    const shortest = cases.examples.reduce((a,b) => a.length <= b.length ? a : b);
    view.push({ role:'user', origin:'engine', content:
      'One of ' + cases.examples.length + ' unresolved comparisons (untrusted output):\n' +
      fenceUntrusted('BashTool', '{}', cases.header + '\n' + shortest) });
  } else view.push(observation);
  return view;
}

// Serialize in request order, after parallel reads settle. Only omit complete,
// numbered rows that are still visible at the same revision. The transcript
// retains both results. An edit spanning the join needs both message hashes.
function shareNumberedRange(messages: Message[], st: RunState, id: string, output: string): string {
  const parts = st.editEvidence.get(id);
  if (output.length <= 512 || parts?.length !== 1) return output;
  const [read] = parts;
  const start = read.firstLine;
  if (!start || !output.startsWith(start + ': ')) return output;
  const rows = output.split('\n');
  if (read.text.split('\n').map((line, i) => (start + i) + ': ' + line).join('\n') !== output) return output;
  const end = start + rows.length;
  let best: { from: number; to: number; id: string; hash: string } | undefined;
  for (const message of messages) {
    if (message.role !== 'tool' || !message.tool_call_id || typeof message.content !== 'string') continue;
    for (const prior of st.editEvidence.get(message.tool_call_id) ?? []) {
      if (!prior.firstLine || !prior.resultHash || prior.visibleDiff || prior.lineage ||
          prior.file !== read.file || prior.hash !== read.hash) continue;
      const from = Math.max(start, prior.firstLine);
      const to = Math.min(end, prior.firstLine + prior.text.split('\n').length);
      if ((from !== start && to !== end) || to - from <= (best ? best.to - best.from : 0)) continue;
      const common = rows.slice(from - start, to - start).join('\n');
      if (common.length > 512 && message.content.includes('\n' + common + '\n') && st.resultHash(message) === prior.resultHash)
        best = { from, to, id: message.tool_call_id, hash: prior.resultHash };
    }
  }
  if (!best) return output;
  const { from, to } = best;
  const note = '[Lines ' + from + '–' + (to - 1) + ' unchanged in the earlier excerpt.]';
  if (from === start && to === end) {
    st.editEvidence.delete(id);
    return note;
  }
  const fresh = (from === start ? rows.slice(to - start) : rows.slice(0, from - start)).join('\n');
  parts[0] = { ...read, firstLine: from === start ? to : start, text: fresh.replace(/^\d+: /gm, '') };
  parts.push({ ...read, lineage: [{ id: best.id, hash: best.hash }] });
  return from === start ? note + '\n' + fresh : fresh + '\n' + note;
}

/**
 * Run one tool call: parse and validate its arguments against the tool's own schema, execute it with the turn's
 * signal and context, and report the result — to the UI, the trace, and every observer that learns from it.
 * Also advances the operation gates' flags on the run (required tool used, progress made, draft pending).
 */
async function executeToolCall(
  host: ToolRoundHost, st: RunState, tc: { id: string, name: string, args: string, truncated?: boolean }, options: AgentLoopOptions | undefined,
  context: any, signal: AbortSignal | undefined, rootSpan: ReturnType<ReturnType<typeof getTracer>['startSpan']>,
  strike: string | null = null, roundEdits?: RoundEdits,
): Promise<{ id: string; result: string; isError: boolean; rejected?: boolean; observedCheck?: boolean; diagnostic?: { revision?: string }; progressRevision?: string; listedDirectories?: string[]; numberedRead?: boolean; preciseEdit?: boolean; scopeRevision?: string; gapReview?: RunState['gapReview']; modelResult?: string; redirected?: boolean; commandResult?: Message['commandResult'] }> {
  if (privateArguments(tc.name,tc.args)) tc.args=PRIVATE_ARGUMENTS;
  const tracer = getTracer();
  if (options?.requireTool && tc.name === options.requireTool) {
    st.requiredToolUsed = true;
  }
  const toolSpan = tracer.startSpan(`execute_tool ${tc.name}`, {
    'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': tc.name,
  }, rootSpan.context);
  // Announce the call so the UI can render live tool activity
  const entry: ToolCallEntry = {
    id: tc.id,
    ...(options?.onTextBoundary || options?.streamToolActivity ? { activityId: randomUUID() } : {}),
    ...(context?.reviewSnapshot && tc.name === 'ReadFileTool' ? { reviewRead: true as const } : {}),
    toolName: tc.name,
    input: tc.args || '{}',
    output: '',
    status: 'running',
    startTime: new Date(),
  };
  engineEvents.emit('tool_call', entry);

  const finish = (result: string, isError: boolean, typed?: TypedOutcome, deferred = false) => {
    // A preparatory call that FAILED is a legitimate place to stop: the honest answer is the
    // blocker it proves. Only a preparatory call that SUCCEEDED leaves the operation merely
    // set up, which is the state the completion gate exists to interrupt.
    if (options?.requireTool && tc.name === options.requireTool) {
      st.lastCapabilitySucceeded = !isError;
      if (tc.name === 'DocumentTool' && typed?.status === 'ok' && !result.startsWith('Draft retained')) st.sawAdvancingAction = true;
      if (!isError) {
        try {
          const receipt = JSON.parse(result);
          const action = String(argsObj?.action || argsObj?.operation || '').toLowerCase();
          if (receipt?.ok !== false && receipt?.status !== 'stale' && receipt?.status !== 'changed' && action && !PREPARATORY_MOTION_ACTIONS.has(action)) st.sawAdvancingAction = true;
        } catch { /* A native progress claim needs a structured receipt. */ }
      }
      if (!isError) reportCapability({ id: 'tool-activation', label: 'Requested capability', state: 'ready',
        reason: 'The requested tool completed a subsequent operation.', impact: '', action: '' });
      if (!isError) {
        try { if (JSON.parse(result)?.ok === false) st.lastCapabilitySucceeded = false; }
        catch { /* non-JSON capability output counts as delivered */ }
      }
    }
    if (tc.name === 'DocumentTool' && !isError) st.documentDraftPending = result.startsWith('Draft retained');
    const endTime = new Date();
    const durationMs = endTime.getTime() - entry.startTime.getTime();
    // Everything that learns from this result — completion checks, telemetry, failure memory, the mind layer.
    let recoveredActivityIds: string[] | undefined;
    if (!deferred) result = observeToolOutcome({
      call: tc, result, isError, typed, durationMs, span: toolSpan,
      cwd: context?.cwd || process.cwd(), background: argsObj?.background === true,
      onCheck: passed => {
        // Scope recovery to a single run and a checked foreground command.
        // A process exit alone (including masked test failures) is insufficient.
        if (!entry.activityId || !typed?.workspaceRevision || typed.commandRunning || argsObj?.background ||
            typed.status === 'blocked' || typed.status === 'rejected' || typeof argsObj?.command !== 'string') return;
        const key = (context?.cwd || process.cwd()) + '\0' + argsObj.command.trim();
        const previous = st.failedCheckActivities.get(key);
        if (passed && !isError && typed.status === 'ok' && typed.exitCode === 0 && !typed.verificationProblem) {
          recoveredActivityIds = previous;
          st.failedCheckActivities.delete(key);
        } else if (!passed && (typed.exitCode || typed.verificationProblem)) {
          st.failedCheckActivities.set(key, [...(previous ?? []), entry.activityId]);
        }
      },
    });
    const completed: ToolCallEntry = {
      ...entry,
      output: result,
      ...(recoveredActivityIds && { recoveredActivityIds }),
      ...(typed?.listedDirectories && { listedDirectories: typed.listedDirectories }),
      status: isError ? 'error' : 'success',
      endTime,
      // Additive typed-outcome fields — the TUI ignores unknown JSON keys.
      ...(typed ? { outcome: typed.status, errorClass: typed.errorClass } : {}),
      ...(typed?.exitCode !== undefined ? { exitCode: typed.exitCode } : {}),
      ...(typed?.commandRunning ? { commandRunning: true } : {}),
      ...(typed?.presentation ? { parts: typed.presentation } : {}),
      ...(typed?.verificationProblem ? { verificationProblem: typed.verificationProblem } :
        typed?.workspaceRevision === null && { verificationProblem: 'changed' }),
    } as ToolCallEntry;
    engineEvents.emit('tool_call_result', completed);
    options?.activityProgress?.record(completed, typed?.shellChecks);
    if (typed?.errorClass) toolSpan.setAttribute('bimax.tool.error_class', typed.errorClass);
    toolSpan.end(isError ? 'error' : 'ok', isError ? result.slice(0, 200) : undefined);
    const commandResult = tc.name === 'BashTool' ? {
      exitCode: typed?.exitCode, running: typed?.commandRunning, failedToStart: isError && typed?.status === 'blocked',
      verificationProblem: typed?.verificationProblem, unexercisedFiles: typed?.executionGaps?.length,
      stale: typed?.workspaceRevision === null,
    } : undefined;
    const observedCheck = typed?.status === 'ok' && Number.isInteger(typed.exitCode) &&
      !!(typed.shellChecks?.length || typed.verificationProblem);
    return { id: tc.id, result, isError, commandResult, observedCheck, listedDirectories: typed?.listedDirectories };
  };

  let argsObj: any;
  if (outboundTool(tc.name) && tc.args===PRIVATE_ARGUMENTS) return { ...finish(PRIVATE_REFUSAL,true,blockedPrivateCall(PRIVATE_REFUSAL)), rejected:true };
  // Refused without running: these exact arguments were already rejected twice (LoopDetector.noteRejected).
  if (strike) return { ...finish(strike, true), rejected: true };
  try {
    argsObj = JSON.parse(tc.args || '{}');
  } catch (e) {
    // Distinguish the two causes, because the fix differs and the model can only act on one
    // of them. A call cut off at the output-token ceiling is OUR limit being reached — the
    // model did nothing wrong and re-emitting the same call verbatim would fail again;
    // splitting the work is what helps. Genuinely malformed JSON is a re-emit.
    return { ...finish(
      tc.truncated
        ? `Tool call was cut off at the output-token limit, so its arguments are incomplete JSON `
          + `(received ${(tc.args || '').length} characters). Nothing was executed. Re-issue it as a `
          + `smaller call — fewer arguments, or the work split across several calls.`
        // Where, not the whole string back: echoing 2 KB of arguments told a weak model nothing it could fix, and it
        // resent the same call five times (2026-10-01).
        : `Failed to parse arguments as JSON, so nothing was executed.\n${describeJsonError(tc.args || '')}\n`
          + `Fix that spot and re-issue the whole call.`,
      true,
    ), rejected: true };
  }

  const tool = host.tools.getTool(tc.name);
  if (options?.toolNames && !options.toolNames.includes(tc.name)) {
    return finish(`Tool ${tc.name} is outside this turn's tool scope. Nothing was executed.`, true);
  }
  if (!tool) {
    return finish(`Tool ${tc.name} not found.`, true);
  }
  if (tool.scopeOnly && !options?.toolNames?.includes(tc.name)) {
    return finish(`Tool ${tc.name} requires an explicit task scope. Nothing was executed.`, true);
  }

  // Length is a finish reason for the entire response. A complete call in
  // that response must keep the same observation and deduplication handle.
  // Incomplete JSON was rejected above. The schema and permissions still
  // gate execution before a worker can register the handle.
  const assignment = tc.name === 'SpawnSubagentTool' && !isReplayActive()
    ? hashFileText(canonicalArgs(tc.args)) : undefined;
  if (assignment && st.assignments.get(assignment)?.status === 'running') {
    return finish('This exact assignment is already running. No second worker was started.', false, undefined, true);
  }
  // Capacity can change inside one response. A second sibling must not
  // request approval or start a checkpoint for a slot that no longer exists.
  if (tool.availableSlots?.() === 0 && !(assignment && !argsObj?.outcome_task_id &&
      st.workerQueue.hasSpace && tool.canQueue?.(options?.subAgentTeam?.id))) {
    const note = tool.disabledReason?.() ?? 'Worker capacity is in use. This assignment was not started or queued. Continue locally or wait for a worker to finish.';
    return finish(note, true, outcomeBlocked(note), true);
  }

  if (tc.name === 'ReadFileTool' && tool.schema?.properties?.relatedPaths &&
      argsObj && Object.prototype.hasOwnProperty.call(argsObj, 'paths')) {
    return { ...finish('ReadFileTool was not executed. A non-empty JSON array of file paths is required. Example {"paths":["README.md"]}. Omit path and relatedPaths when using paths.', true), rejected: true };
  }
  // An ignored end_line made an intended short read return the rest of
  // the file. Normalize before validation, including numeric coercion.
  if (tc.name === 'ReadFileTool' && argsObj && typeof argsObj === 'object') {
    for (const [alias, name] of [['start_line', 'startLine'], ['end_line', 'endLine']]) {
      if (!tool.schema?.properties?.[name] || !Object.hasOwn(argsObj, alias)) continue;
      if (Object.hasOwn(argsObj, name) && argsObj[name] !== argsObj[alias])
        return { ...finish('Conflicting values for ' + name + '. No read ran.', true), rejected: true };
      argsObj[name] = argsObj[alias];
      delete argsObj[alias];
    }
  }
  // Validate the call against the tool's OWN declared schema before it runs. Without this a
  // near-miss (a missing required property, `"12"` where a number is declared) reached the
  // implementation and surfaced as an internal TypeError — a message naming our private
  // variables, which the model cannot act on. Coerce the unambiguous near-misses small
  // models actually emit, then refuse the rest with the exact violations.
  try { argsObj = normalizePatchArguments(tc.name, argsObj); }
  catch (error) { return { ...finish((error as Error).message, true), rejected: true }; }
  const check = checkToolArgs(tool.schema, argsObj);
  if (check.violations.length > 0) {
    Logger.warn(`[AgentLoop] ${tc.name} rejected before execution: ${check.violations.join('; ')}`);
    return { ...finish(argsViolationMessage(tc.name, check.violations), true), rejected: true };
  }
  if (check.coercions.length > 0) {
    Logger.warn(`[AgentLoop] Coerced ${tc.name} arguments: ${check.coercions.join('; ')}`);
  }
  argsObj = check.args;

  // The schema guides the model. Enforce the bound path independently
  // after aliases and grouped reads have been decoded, before any effect.
  if (st.editTarget) {
    const file = st.editTarget.path;
    const target = path.resolve(context?.cwd ?? process.cwd(), file);
    if (argsObj.path !== file || argsObj.relatedPaths !== undefined ||
        await realpath(target).catch(() => undefined) !== target) {
      return { ...finish(`Only the original file at "${file}" is in scope. No action was taken.`, true), rejected: true };
    }
    if (tc.name === 'ReadFileTool' && !st.editTarget.needsRead) {
      return { ...finish('No refresh was requested by the engine. Use the supplied source and saved changes. No read ran.', true), rejected: true };
    }
  }

  const checkpoint = currentRun();
  let step: RunStep | undefined;
  let phase: 'preflight' | 'checkpoint' | 'tool' = 'preflight';
  let toolDidNotRun = false;
  const permissionKey = tool.name === 'BashTool' && typeof argsObj.command === 'string' && !isReplayActive()
    ? hashFileText(JSON.stringify([context?.cwd ?? process.cwd(), argsObj.command])) : undefined;
  if (permissionKey && st.deniedCommands.has(permissionKey)) {
    const checks = isMainShift() ? shiftChecks(checkpoint?.requiredChecks) : [];
    const reason = 'Permission was already declined for this command during this turn. Nothing ran.' +
      (checks.length ? ' Stop repeating this command. Inspect the failing assertion and edit the code. Run the requested check directly: ' + checks.join(', ') : '');
    return finish(reason, true, outcomeBlocked(reason), true);
  }
  try {
    // Thread the interrupt signal into the tool so a long-running one (e.g. a 30s Bash)
    // is killed the instant esc is hit, rather than running to completion first.
    // reportOutcome is the typed-outcome side-channel: the factory fires it when the
    // tool declared its own status (v2 Phase 0), so learning gets labels, not guesses.
    let typed: TypedOutcome | undefined;
    let progressOffset = 0;
    const excerpts: EditEvidence[] = [];
    let excerptChars = 0;
    const editEvidence = tc.name === 'EditFileTool' || tc.name === 'MultiEditTool'
      ? visibleEditEvidence(host.messages, st) : undefined;
    const coordinated = tool.name === 'EditFileTool' && !checkpoint?.staged && !argsObj.replaceAll &&
      typeof argsObj.oldString === 'string' && argsObj.oldString && typeof argsObj.newString === 'string' ? roundEdits : undefined;
    if (coordinated && editEvidence) coordinated.extend(editEvidence, argsObj.oldString);
    if (editEvidence && st.components.carried) editEvidence.push(st.components.carried);
    const activityId = entry.activityId;
    const toolContext = {
      ...(context || { cwd: process.cwd() }), signal,
      onReflexObservation: (process.env.BIMAX_REFLEX_AX === '1' || process.env.BIMAX_REFLEX_AX === 'shadow') && tool.scopeOnly && tool.outputSource === 'screen' &&
        options?.toolNames?.includes(tc.name) && !isReplayActive() ? (frame: unknown) => {
          const owner = activeHumanMessages(host.messages)[0];
          if (owner?.origin === 'human') st.reflexObservation = { id: tc.id, tool: tc.name, frame, owner };
        } : undefined,
      sessionId: options?.sessionId,
      subAgentTeam: options?.subAgentTeam,
      workerActivityId: assignment ? activityId : undefined,
      workerQueue: assignment ? st.workerQueue : undefined,
      onWorkerLaunch: assignment ? (worker: import('../context/background.results').WorkerObservation) => {
        st.assignments.set(assignment, worker);
        st.backgroundResults.startWorker(tc.id, worker);
      } : undefined,
      projectMemoryRoot: options?.projectMemoryRoot,
      preferredSubAgentKeyId: options?.preferredSubAgentKeyId,
      learningTrace: isReplayActive() ? undefined : toolSpan.context,
      reportOutcome: (o: TypedOutcome) => { typed = o; },
      reportToolNotRun: () => { toolDidNotRun = true; },
      compactReads: (options?.contextMode ?? 'smart') === 'smart',
      editEvidence,
      reportEditEvidence: (excerpt: EditEvidence) => {
        if (excerptChars + excerpt.text.length <= 128 * 1024 && excerpts.length < 64) {
          excerpts.push(excerpt);
          excerptChars += excerpt.text.length;
        }
      },
      reportProgress: activityId ? (output: string) => {
        if (!signal?.aborted) engineEvents.emit('tool_progress', {
          activityId, output, offset: progressOffset, timestamp: new Date().toISOString(),
        } satisfies ToolProgress);
        progressOffset += output.length;
      } : undefined,
      releaseToolResults: tool.name === 'FreeContextTool' && host.contextManager
        ? () => {
          const summary = host.contextManager!.releaseToolResults(host.messages, st.editEvidence);
          st.pruneEditEvidence(host.messages);
          return summary;
        } : undefined,
    };
    // Counted at the point the tool actually RUNS — after the governor, the arg validation
    // and the hooks have all let it through. A tool the model asked for and was refused is
    // not a tool in use, and counting the request would make a blocked tool look popular.
    if (!isReplayActive()) recordUsage('tool', tool.name);
    const questionKey = tool.name === 'AskUserTool' ? JSON.stringify([String(argsObj.question).trim().toLowerCase(), argsObj.options, argsObj.isMultiSelect === true]) : undefined;
    if (questionKey && st.answeredQuestions.has(questionKey)) {
      return finish('This exact question was already answered in this turn: ' + st.answeredQuestions.get(questionKey) + '. Continue using that answer. This is clarification only; it grants no action permission.', false);
    }
    if (st.checkpointError) return finish(st.checkpointError, true);
    const cwd = context?.cwd || process.cwd();
    const root = process.env.BIMAX_THREAD_ROOT || cwd;
    let generatedRead: Awaited<ReturnType<typeof st.components.forTrace>>;
    // A completed write can be repeated after context compaction. Reuse only
    // our own exact result, never a guessed match against an unread file.
    if (!isReplayActive() && !checkpoint?.staged && tool.name === 'WriteFileTool'
      && typeof argsObj.path === 'string' && typeof argsObj.content === 'string' && argsObj.expectedWords === undefined) {
      const file = resolvePath(argsObj.path, cwd);
      const hash = hashFileText(argsObj.content);
      if (st.failedChecks.hasEdit(file, hash)) {
        const unchanged = await checkFile(root, path.relative(root, file), hash);
        const result = unchanged ? 'Unchanged. The previous write is already on disk.'
          : 'The previous write no longer matches the file on disk. Nothing was written.';
        return { ...finish(result, !unchanged, undefined, true), redirected: true };
      }
    }
    const humanText = activeRequestText(host.messages);
    if (!isReplayActive()) {
      const navigation = tool.name === 'ReadFileTool' && argsObj.relatedPaths !== undefined
        ? undefined : await st.generatedSource.inspect(tool.name, argsObj, cwd, root, humanText, signal);
      if (navigation) {
        const seen = host.messages.some(m => m.role === 'tool' && typeof m.content === 'string' && m.content.includes(navigation));
        const route = await st.components.forTrace(navigation, root);
        if (tool.name === 'ReadFileTool' && !context?.workflowEvidence) {
          generatedRead = route?.props.length ? route : st.generatedSource.previousRead(
            resolvePath(argsObj.path, cwd), host.messages, navigation);
        }
        if (!generatedRead) {
          const result = route?.hint ?? (seen ? 'Generated output already traced.' : navigation);
          return { ...finish(result, false, undefined, true), redirected: true };
        }
      }
      if (signal?.aborted) return finish('Tool call interrupted before it ran.', true, undefined, true);
    }
    // A passing, revision-bound check can answer a duplicate request in the
    // same turn. Never elide explicit user commands or a tracked repair/probe.
    const ordinaryCheck = !isReplayActive() && !checkpoint?.staged && !context?.probeRevision &&
      !context?.workflowEvidence && !options?.focusedRepair && !options?.requireTool &&
      tool.name === 'BashTool' && cwd === process.env.BIMAX_THREAD_ROOT && typeof argsObj.command === 'string';
    const remember = (command: string, revision: string, generation: number, ok: boolean) => {
      st.failedReports.delete(command);
      if (ok && generation === reviewGeneration()) st.passedChecks.set(command, { revision, generation });
      else st.passedChecks.delete(command);
    };
    if (ordinaryCheck && offlineProjectCheck(argsObj.command)) {
      const producers = traceShellChecks(argsObj.command, true)?.commands ?? [argsObj.command];
      if (producers.length === 1 && !humanText.includes(producers[0])) {
        const command = producers[0];
        // A different preview of a failure isn't a new verification. Refer
        // only to a visible direct report, never to a stale or filtered one.
        // A direct retry still goes through the normal failed-input guard.
        const failed = st.failedReports.get(command);
        if (failed && st.displayChecks.has(tc) && !argsObj.background &&
            host.messages.some(m => m.role === 'tool' && m.tool_call_id === failed.id &&
              m.commandResult?.exitCode === failed.exit && typeof m.content === 'string' &&
              st.resultHash(m) === failed.hash) &&
            failed.revision === await captureWorkspaceRevision(cwd, signal) &&
            failed.generation === reviewGeneration() && st.failedReports.get(command) === failed) {
          signal?.throwIfAborted();
          return { ...finish(JSON.stringify({ command, reused: true, previousExitCode: failed.exit,
            detail: 'Earlier check failed on this revision. Its report is above. No new command ran.' }),
            false, undefined, true), redirected: true };
        }
        const prior = st.passedChecks.get(command);
        if (prior && prior.revision === await captureWorkspaceRevision(cwd, signal) &&
            prior.generation === reviewGeneration() && st.passedChecks.get(command) === prior) {
          signal?.throwIfAborted();
          return { ...finish(JSON.stringify({ command, reused: true,
            detail: 'Already passed in this turn on the same workspace revision. No new command ran.' }),
            false, undefined, true), redirected: true };
        }
      }
    }
    const check = !isReplayActive() && tool.name === 'BashTool' && !argsObj.background && typeof argsObj.command === 'string'
      ? await st.failedChecks.inspect(argsObj.command, cwd, signal) : undefined;
    if (check?.refusal) {
      if (isMainShift() && process.env.BIMAX_SHIFT_REVIEW === '1') st.shiftCheckDeclined = true;
      engineEvents.emit('verification_retry_blocked', { command: argsObj.command, reason: check.refusal.message });
      const explanation = isMainShift() ?
        ' No check ran. This is not a cached pass. Inspect the diff, address unresolved failures and report any change to test inputs. Do not repeat this request. If fresh verification is required, end this turn with a concise progress report so the runner can continue on the next milestone.' : '';
      return finish(check.refusal.message + explanation, true, undefined, true);
    }
    signal?.throwIfAborted();
    phase = 'checkpoint';
    step = checkpoint?.recordTool(tool.name, argsObj, tool.workflowReadOnly || tool.sessionOnly);
    phase = 'tool';
    const result = await tool.execute(argsObj, {
      previewTerms: tool.name === 'ReadFileTool' && toolContext.compactReads && !isReplayActive()
        ? () => previewTerms(humanText) : undefined,
      ...toolContext, runCheckpointStep: step, verificationAttempt: check, generatedRead,
      onProjectCheck: ordinaryCheck ? remember : undefined,
      visibleCheckInputs: check ? () => visibleEditEvidence(host.messages, st) : undefined,
      // Only previous tool output in this conversation, never a filesystem scan.
      listedPaths: function* () {
        let budget = 48_000;
        for (let i = host.messages.length - 1; i >= 0 && budget > 0; i--) {
          const m = host.messages[i];
          if (m.role !== 'tool' || typeof m.content !== 'string') continue;
          const text = m.content.slice(0, budget);
          budget -= text.length;
          for (const match of text.matchAll(/^(?:--- )?([\w@.+-]+(?:\/[\w@.+-]+)*\.\w+)(?: ---|:\d+[: -].*)?$/gm))
            yield match[1];
        }
      },
      inspectRelatedRead: tool.name === 'ReadFileTool' && !isReplayActive()
        ? (file: string) => st.generatedSource.inspect(tool.name, { path: file }, cwd, root, humanText, signal)
        : undefined,
    });
    phase = 'checkpoint';
    if (questionKey && !signal?.aborted && typeof result === 'string' && result.startsWith('User selected:')) {
      if (st.answeredQuestions.size < 32) st.answeredQuestions.set(questionKey, result);
    }
    const resultStr = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    // A tool's own `invalid_args` refuses the arguments before doing anything, so it is a rejection like the two above.
    const isError = (!!typed && typed.status !== 'ok') || (typeof result === 'object' && result?.ok === false);
    if (check && isMainShift() && process.env.BIMAX_SHIFT_REVIEW === '1') {
      if (typed?.errorClass === 'interrupted' && refusedCheckRetry(resultStr)) st.shiftCheckDeclined = true;
      else if (Number.isInteger(typed?.exitCode)) st.shiftCheckDeclined = false;
    }
    if (!isError && generatedRead?.props.length) {
      const file = resolvePath(argsObj.path, cwd);
      const cached = generatedRead.references.get(file);
      if (cached?.text === resultStr) st.generatedSource.remember(file, tc.id, generatedRead.hint, resultStr, cached.stamp);
    }
    let readResult: string | undefined;
    // Each related read runs through its own guards. A missing sibling
    // must not invalidate the successful, visible excerpts of the batch.
    // Keep the failure itself visible and never promote a denied operation.
    const partialRead = tool.name === 'ReadFileTool' && Array.isArray(argsObj.relatedPaths) &&
      typed?.status === 'error' && typed.errorClass === 'not_found';
    if (excerpts.length && (!isError || partialRead) && !signal?.aborted) {
      // A targeted read may already be present in a wider numbered range.
      // Compare complete lines and the same revision, never the disk cache alone.
      const visits = toolContext.compactReads && !isReplayActive() && tool.name === 'ReadFileTool' && !isError
        ? excerpts.map(e => st.observeRead(e)) : [];
      // Keep the byte-exact snapshot for edit matching and the tool log. Only
      // number a complete single source in the conversational model view.
      let presentation = resultStr;
      if (!st.editTarget && options?.onTextBoundary && !context?.workflowEvidence && !isReplayActive() &&
          tool.name === 'ReadFileTool' && !argsObj.relatedPaths && argsObj.startLine == null &&
          argsObj.endLine == null && excerpts.length === 1 && excerpts[0].text === resultStr &&
          !excerpts[0].firstLine) {
        presentation = numberSourceLines(resultStr) ?? resultStr;
      }
      let repeated = false;
      let contained = false;
      if (!isReplayActive() && tool.name === 'ReadFileTool' && argsObj.relatedPaths === undefined && resultStr.length > 512) {
        const fenced = fenceUntrusted(tc.name, tc.args, presentation, tool.outputSource);
        const [read] = excerpts;
        // A navigation note appended to an otherwise identical read is not a file change.
        const body = fenced.replace(/\n<\/untrusted>$/, '');
        const ranged = argsObj.startLine !== undefined || argsObj.endLine !== undefined;
        for (const m of host.messages) {
          if (m.role !== 'tool' || !m.tool_call_id || typeof m.content !== 'string') continue;
          const prior = st.editEvidence.get(m.tool_call_id)?.find(e => e.file === read.file && e.hash === read.hash);
          // A diff can authorize a follow-up edit, but it does not show
          // the current file at the line offsets requested for inspection.
          if (!prior?.resultHash || prior.visibleDiff || prior.resultHash !== st.resultHash(m)) continue;
          repeated = prior.text === read.text && (m.content === fenced || m.content.startsWith(body + '\n\nSource navigation') ||
            m.content.startsWith(body + '\n\n[Same excerpt at this revision returned '));
          contained = ranged && prior.text.includes(read.text) && m.content.includes('\n' + resultStr + '\n');
          // An unnumbered file does not answer a later line-number query.
          // Suppress only a range already displayed with those exact offsets.
          if (repeated || contained) break;
        }
      }
      // A full reread of a file just written or patched can be answered from
      // the visible postimage. Still execute the read to confirm its revision.
      // Never hide fresh numbered ranges, navigation or a changed file.
      if (!repeated && !contained && !isReplayActive() && tool.name === 'ReadFileTool' &&
          !argsObj.relatedPaths && argsObj.startLine === undefined && argsObj.endLine === undefined &&
          excerpts.length === 1 && resultStr === excerpts[0].text && resultStr.length > 512) {
        const [read] = excerpts;
        // Only collapse an immediate echo. A later explicit read needs its own
        // evidence, independent of the old read and patch surviving compaction.
        const last = host.messages.at(-1);
        const previous = (last?.role === 'assistant' ? host.messages.at(-2) : last)?.tool_call_id;
        const prior = previous && st.editEvidence.get(previous);
        contained = !!prior && prior.some(e => e.file === read.file && (e.writtenPath || e.visibleDiff)) &&
          visibleEditEvidence(host.messages, st).some(e =>
            (e.writtenPath || e.visibleDiff) && e.file === read.file && e.hash === read.hash && e.text === read.text);
        if (contained) readResult = 'File matches the visible edit exactly.';
      }
      if (st.discovery === 'reading' && (repeated || contained)) st.noteRevisit(excerpts[0].file);
      if (repeated) {
        readResult = 'Unchanged since the identical read above. Its full result is still in context.';
      } else if (contained) {
        readResult ??= 'These lines are unchanged and visible in the earlier numbered excerpt.';
      } else {
        // After compaction supply the real bytes again. A previous visit
        // is a progress signal only, never a substitute for current source.
        if (visits.length === 1 && visits[0] > 1 && !argsObj.relatedPaths) {
          readResult = presentation + '\n\n[Same excerpt at this revision returned ' + visits[0] + ' times this turn.]';
        }
        if (!readResult && presentation !== resultStr) readResult = presentation;
        st.editEvidence.set(tc.id, excerpts);
        while (st.editEvidence.size > 64) st.editEvidence.delete(st.editEvidence.keys().next().value!);
        if (!isReplayActive() && (tool.name === 'ReadFileTool' || tool.name === 'GrepTool')) {
          const guide = await st.generatedSource.fromExcerpts(excerpts, root, humanText, signal);
          if (guide) {
            const route = await st.components.forTrace(guide, root);
            readResult = (readResult ?? resultStr) + '\n\n' + (route?.hint ?? guide);
          }
        }
      }
    }
    if (!readResult && !isError && !isReplayActive() && (tool.name === 'GrepTool' || tool.name === 'GlobTool')) {
      const trace = await st.generatedSource.traceInResult(resultStr);
      const route = trace && await st.components.forTrace(trace, root);
      if (route) readResult = resultStr + '\n\n' + route.hint;
    }
    if (ordinaryCheck && typed?.workspaceRevision && typed.verificationGeneration !== undefined &&
        !isError && !signal?.aborted && typed.exitCode !== undefined) {
      for (const receipt of typed.shellChecks ?? [{ command: argsObj.command, exitCode: typed.exitCode }]) {
        if (!offlineProjectCheck(receipt.command)) continue;
        remember(receipt.command, typed.workspaceRevision, typed.verificationGeneration,
          receipt.exitCode === 0 && typed.exitCode === 0 && !typed.verificationProblem);
        if (typed.exitCode === receipt.exitCode && receipt.exitCode > 0 && receipt.exitCode < 124 &&
            !resultStr.includes('[truncated middle]') && directProducer(argsObj.command) === receipt.command &&
            typed.verificationGeneration === reviewGeneration()) {
          st.failedReports.set(receipt.command, { revision: typed.workspaceRevision,
            generation: typed.verificationGeneration, id: tc.id, exit: receipt.exitCode,
            hash: hashFileText(fenceUntrusted(tc.name, tc.args, resultStr, tool.outputSource)) });
        }
      }
    }
    check?.record(typed?.exitCode, typed?.verificationOutput ?? resultStr);
    if (!isError && typed?.editedFiles) {
      st.failedChecks.noteEdits(typed.editedFiles, tc.name === 'WriteFileTool' && isMainShift());
      const files = typed.editedFiles.map(edit => edit.path);
      st.components.invalidate(files);
      await st.generatedSource.invalidate(files, root);
    }
    const currentGeneration = typed?.workspaceRevision !== null &&
      (typed?.verificationGeneration === undefined || typed.verificationGeneration === reviewGeneration());
    const revisedPlan = step && typed?.editedFiles && !isError && !signal?.aborted
      ? await checkpoint!.observePlanEdits(step, typed.editedFiles, signal) : undefined;
    if (step) checkpoint!.finish(step, !isError && !signal?.aborted && currentGeneration, typed?.exitCode, typed?.verificationOutput ?? resultStr,
      !signal?.aborted && typed?.editValidationRejected === true, typed?.editedFiles, revisedPlan, typed?.executionGaps,
      !!typed?.workspaceRevision && !typed.verificationProblem && (context?.probeRevision
        ? typed.workspaceRevision === context.probeRevision && !!typed.verificationOutput?.includes('Examples checked')
        : !check && !typed.shellChecks?.length && typed.workspaceRevision === checkpoint!.priorVerificationRevision(step)));
    // Use only the direct command's structured output. A line in another
    // tool's display text must never clear a recorded difference.
    if (context?.probeRevision && context.variation && checkpoint && !isError && !signal?.aborted &&
        currentGeneration && typed?.workspaceRevision === context.probeRevision &&
        typed?.exitCode === 0 && !typed.verificationProblem && typed.verificationOutput) {
      let stdout: string | undefined;
      try { stdout = JSON.parse(typed.verificationOutput).stdout?.trim(); } catch { /* no observation */ }
      if (stdout?.startsWith('Examples checked: mismatch:')) {
        checkpoint.recordVariation(context.variation, true);
        context.onComparisonCases?.(comparisonCases(stdout));
      }
      if (stdout === 'Examples checked: consistent') {
        checkpoint.recordVariation(context.variation, false);
        context.onComparisonCases?.();
      }
    }
    if (step?.kind === 'edit' && step.state === 'failed') st.editEvidence.delete(tc.id);
    if (step?.kind === 'edit' && step.state === 'failed' && !isError && typed?.editedFiles && !checkpoint?.staged)
      return finish('The edited files could not be confirmed on disk. Inspect the current diff before retrying.', true);
    if (step?.kind === 'edit' && step.state === 'failed' && !isError && typed?.editedFiles && checkpoint?.staged)
      return finish('Review this patch before continuing. Bimax could not confirm that only the approved files changed.', true, typed);
    if (coordinated && editEvidence && !isError && !signal?.aborted && typed?.editedFiles?.length === 1) {
      coordinated.advance(editEvidence, typed.editedFiles[0], argsObj.oldString, argsObj.newString);
    }
    // Send a concise receipt back to the model. The full runner output goes through finish()
    // into the tool transcript and the actual coverage event, including the checkpoint.
    const report = currentGeneration && !typed?.verificationProblem && options?.focusedRepair && tool.name === 'BashTool' && typed?.exitCode === 0
      && !argsObj.background && !isError && resultStr.length >= 2000 && !isReplayActive()
      ? reportedNodeTests(argsObj.command, typed?.verificationOutput ?? resultStr, cwd) : undefined;
    let scopeRevision: string | undefined;
    let gapReview: RunState['gapReview'];
    // The first failure is often the only time the implementation is still
    // undecided. Include the visible examples then as well as on the rerun.
    if (check && currentGeneration && typed?.workspaceRevision && Number.isInteger(typed.exitCode) &&
        !isError && !checkpoint?.staged && !signal?.aborted) {
      const inputs = check.observedInputs?.();
      const edits = check.editedSources?.();
      if (edits?.size || typed.exitCode || typed.verificationProblem) {
        try {
          const controls: Example[] = [];
          const scope = inputs && checkScope(cwd, inputs, edits ?? new Map(), visibleEditEvidence(host.messages, st), humanText, st.checkExamples, controls);
          const { exitCode, ...details } = JSON.parse(resultStr);
          const passed = typed.exitCode === 0 && !typed.verificationProblem;
          const annotated = passed ? passingCheckScope(scope) : scope;
          if (annotated) {
            scopeRevision = entryRevision(inputs);
            readResult = JSON.stringify({ exitCode, staticCheckInputs: annotated, ...details });
          }
          const ordinary = passed && edits?.size && !options?.focusedRepair && !options?.requireTool && !isReplayActive();
          const eligible = ordinary && inputs && !options?.toolNames && !options?.askForCompletionCheck &&
            !context?.workflowEvidence && !context?.probeRevision && options?.onTextBoundary;
          // A repaired case can expose a concrete equivalence to check even
          // when runtime line coverage is unavailable in a Local thread.
          const measuredGap = typed.executionGaps?.length && Array.isArray(details.executionGaps);
          const previous = st.previousProbe;
          const sibling = st.siblingReview;
          const baseline = sibling?.before ?? (check.baseline?.required.length ? check.failedInputs : undefined);
          const risk = eligible && baseline && edits && (!st.gapReviewUsed || sibling)
            ? repairRisk(cwd, baseline, inputs, edits, humanText) : undefined;
          if (risk?.kind === 'siblings') {
            checkpoint?.recordVariation(risk.kind, true);
            st.siblingReview = { before: baseline!, revision: typed.workspaceRevision, request: humanText };
            readResult = JSON.stringify({ ...JSON.parse(readResult ?? resultStr), unconfirmed: findingText.siblings, peers: risk.peers });
          } else if (eligible && sibling && sibling.request === humanText && sibling.revision !== typed.workspaceRevision &&
              [...sibling.before].every(([file,v]) => inputs.has(file) && (inputs.get(file)?.hash === v.hash || (!v.entry && edits?.get(file) === inputs.get(file)?.hash)))) {
            checkpoint?.recordVariation('siblings', false);
            st.siblingReview = undefined;
          }
          const command = risk?.kind === 'siblings' ? undefined : risk?.command ?? (eligible && measuredGap && !st.gapReviewUsed ? probeCommand(cwd, inputs, controls) : undefined);
          // A retry requires a different revision and a new passing check.
          const retry = eligible && previous?.request === humanText && previous.revision !== typed.workspaceRevision &&
            (previous.variation || measuredGap) ? previous.command : undefined;
          if (retry || (ordinary && !st.gapReviewUsed && (measuredGap || risk))) {
            const focused = JSON.stringify({ executionGaps: details.executionGaps,
              assertionExamples: contrastCases(scope), namedSources: scope?.namedSources, exitCode });
            const candidate = edits?.size === 1 ? [...edits][0] : undefined;
            const entry = candidate && ((risk && 'command' in risk) ||
              (retry && previous?.source?.file === candidate[0])) ? candidate : undefined;
            const source = entry && { file: entry[0], path: path.relative(cwd, entry[0]), hash: entry[1] };
            gapReview = { id: tc.id, revision: typed.workspaceRevision, command, retry, source,
              variation: retry ? previous?.variation : risk?.kind,
              hasExamples: !!(retry || command || risk || scope?.assertionExamples?.length),
              evidence: fenceUntrusted(tc.name, tc.args, focused, tool.outputSource) };
          }
        } catch { /* Optional source context must never invalidate a completed check. */ }
      }
    }
    if (!isError && toolContext.compactReads && !isReplayActive() && st.discovery === 'reading' &&
        !readResult && tool.name === 'BashTool' && typed?.exitCode === 0 && !typed.verificationProblem &&
        !typed.shellChecks?.length && !argsObj.background && isOfflineInspection(argsObj.command)) {
      try {
        const payload = JSON.parse(resultStr);
        const overlap = typeof payload.stdout === 'string' && st.inspectionOverlap(payload.stdout);
        if (overlap) readResult = JSON.stringify({ ...payload, longLinesSeenEarlierThisTurn: overlap });
      } catch { /* Keep the original result if it has no structured stdout. */ }
    }
    const modelResult = checkpoint?.approvedCompactRepair && (step?.passedTests || step?.checkConfirmed)
      ? JSON.stringify({ exitCode: 0, passed: step.passedTests, detail: 'Stage check verified. Continue with the next approved stage if pending.' })
      : step?.rejectedEditFingerprint
      ? resultStr + '\nThe checkpoint confirmed the file is unchanged. Retry with a corrected, smaller EditFileTool replacement on the same file.'
      : report?.reportedCoverageFiles?.length
      ? JSON.stringify({ exitCode: 0, passed: report.passes, coveredFiles: report.reportedCoverageFiles,
        detail: 'The full runner output is available in the verification tool result.' })
      : readResult;
    // Exact-match refusals depend on both the file and the visible evidence.
    // A fresh read can make identical arguments valid. Count repeated misses
    // on the same proven revision without blocking validation after a reread.
    const rejectedRevision = step?.rejectedEditFingerprint ??
      (step?.rejectedEdits?.length ? hashFileText(JSON.stringify(step.rejectedEdits.map(e => e.fingerprint).sort())) : undefined);
    return { ...finish(resultStr, isError, typed), modelResult, gapReview, scopeRevision: modelResult === readResult ? scopeRevision : undefined,
      // Only foreground, model-selected observations. A user-requested
      // command or a tracked check must remain available for a real retry.
      diagnostic: ordinaryCheck && !check && !argsObj.background && !typed?.shellChecks?.length &&
        currentGeneration && !humanText.includes(argsObj.command) && !checkpoint?.staged
        ? { revision: typed?.workspaceRevision ?? undefined } : undefined,
      numberedRead: toolContext.compactReads && tool.name === 'ReadFileTool' && !argsObj.relatedPaths && !!excerpts[0]?.firstLine,
      progressRevision: !isError && tool.name === 'ReadFileTool' && excerpts.length
        ? hashFileText(JSON.stringify(excerpts.map(e => [e.file, e.hash])))
        : check && currentGeneration && typed?.workspaceRevision && Number.isInteger(typed.exitCode)
          ? check.inputRevision?.() ?? typed.workspaceRevision : rejectedRevision,
      preciseEdit: !isError && !!typed?.editedFiles?.length,
      // A contract refusal may become valid with identical arguments
      // after a task update or fresh test evidence, even within this turn.
      rejected: typed?.errorClass === 'invalid_args' && !typed.stateDependent };
  } catch (e: any) {
    if (permissionKey && toolDidNotRun && e.name === 'GovernorVetoError') st.deniedCommands.add(permissionKey);
    if (checkpoint && !(e instanceof RunReplayRefusal)) {
      if (checkpointRead(tool.name, tool.workflowReadOnly) || (phase === 'tool' && toolDidNotRun)) {
        try {
          if (step && toolDidNotRun) checkpoint.toolNotStarted(step);
          else if (step) checkpoint.finish(step, false);
        }
        catch (failure) { st.checkpointError ??= checkpointFailure(failure, false); }
      } else if (phase !== 'preflight') {
        // Distinguish a failure before dispatch from a possibly completed effect.
        st.checkpointError ??= checkpointFailure(e, phase === 'tool' || !!step, phase === 'tool');
      }
    }
    const text = !st.checkpointError && e.name === 'GovernorVetoError' ? e.message : 'Tool Error: ' + (st.checkpointError ?? e.message);
    return finish(text, true, typedFromError(e, text));
  }
}

/** The two-strike refusal (`LoopDetector.noteRejected`), or null while these arguments have strikes left. */
export function repeatRejection(toolName: string, rejections: number): string | null {
  if (rejections < 2) return null;
  return `${toolName} was NOT run: these exact arguments were already rejected ${rejections} times before running, `
    + `for a reason that depends on the arguments alone, so they would be rejected again. Read the error on the earlier `
    + `attempt and change the arguments at the place it names, or take a different approach. If you cannot, tell the `
    + `user what is blocking you.`;
}

/** Execute the saved check through the normal tool admission and evidence path. */
export async function retrySavedVerification(host: ToolRoundHost, retry: VerificationRetry, signal: AbortSignal, sessionId?: string) {
  const span = getTracer().startSpan('resume_verification', {});
  try {
    const args = JSON.stringify({ command: retry.command, timeout: retry.timeout });
    return await executeToolCall(host, new RunState(host.llm, 1), { id: randomUUID(), name: 'BashTool', args },
      { sessionId, streamToolActivity: true }, { cwd: process.cwd() }, signal, span);
  } finally { span.end(); }
}

/**
 * React to the loop detector's signals from one batch: log the worst to the pattern store, and steer the model —
 * a hard stop for a repeated identical call or error thrashing, a warning for a soft loop.
 */
function applyLoopSignals(host: ToolRoundHost, loopSignals: LoopSignal[]): void {
  if (loopSignals.length === 0) return;
  const worst = loopSignals.sort((a, b) => b.count - a.count)[0];
  // Log to genome pattern store (best-effort, non-blocking)
  try { getGlobalPatternStore()?.appendLoopSignal(worst.type, worst.tool, worst.argsHash, worst.severity); } catch { /* ignore */ }
  if (worst.severity === 'hard') {
    // The loop_detected event renders its own visible line in the TUI — no reply-stream
    // narration on top of it (the answer must stay the model's voice alone).
    engineEvents.emit('status', `Loop broken — "${worst.tool}" repeated ${worst.count}×, steering the model away`);
    engineEvents.emit('loop_detected' as any, worst);
    host.messages.push({
      role: 'user', origin: 'engine',
      content: worst.type === 'error_thrashing'
        ? `[LOOP DETECTED — HARD STOP] "${worst.tool}" has FAILED ${worst.count} times in a row, even as you ` +
          `changed its arguments. Retrying with another small tweak is not working. STOP and change strategy: ` +
          `re-read the current state before acting again (e.g. read the exact file/region you're editing, or run a ` +
          `command to inspect reality), fix the root cause of the error, or use a different tool entirely. ` +
          `If you are genuinely blocked, explain exactly what is blocking you instead of trying again.`
        : `[LOOP DETECTED — HARD STOP] You called "${worst.tool}" ${worst.count} times with the same ` +
          `arguments and got the same result. This is a loop. STOP immediately. ` +
          `Take a completely different approach — try a different tool, a different strategy, or a different argument. ` +
          `If you are genuinely blocked, explain exactly what is blocking you instead of repeating the same call.`,
    });
  } else {
    Logger.warn(`[LoopGuard] Soft loop: ${worst.type} on "${worst.tool}" (${worst.count}×)`);
    host.messages.push({
      role: 'user', origin: 'engine',
      content: worst.type === 'error_thrashing'
        ? `[Loop Warning] "${worst.tool}" has failed ${worst.count} times. Before trying again, verify your ` +
          `assumptions — re-read the exact target or inspect the current state so the next attempt fixes the ` +
          `real cause instead of guessing.`
        : `[Loop Warning] "${worst.tool}" has been called with similar arguments ${worst.count} times. ` +
          `Consider whether this approach is making progress, or try a different strategy.`,
    });
  }
}

/**
 * Vision observation loop: a browser screenshot this batch produced becomes an image the
 * model actually SEES on its next turn — but only when the active model advertises vision
 * (text-only models keep the plain JSON result). Old observations are pruned so image
 * bytes never pile up in history. Best-effort end to end: no vision, no file, or an
 * adapter without capability introspection simply attaches nothing.
 */
async function attachNewestScreenshot(host: ToolRoundHost, screenshotPaths: Array<{ path: string } & ScreenshotObservationContext>): Promise<void> {
  if (screenshotPaths.length === 0) return;
  try {
    // canSeeImages covers BOTH a vision-capable primary AND a configured vision slot —
    // the adapter reroutes image turns to the vision model automatically.
    const canSee = (host.llm as any).canSeeImages?.()
      ?? (await (host.llm as any).activeCapabilities?.())?.visionInput;
    if (canSee) {
      const newest = screenshotPaths[screenshotPaths.length - 1];
      const observation = buildScreenshotObservation(newest.path, newest);
      if (observation) {
        appendScreenshotObservation(host.messages, observation);
        pruneScreenshotObservations(host.messages);
      }
    }
  } catch { /* vision attachment must never break the loop */ }
}

// Detect a regrouped request for complete files within one inspection.
// Neither an older turn nor a shortened view can vouch for what the model
// just saw. Compare revisions only for paths this turn already returned.
async function visibleReads(args: string, view: Message[], st: RunState, cwd: string): Promise<boolean> {
  const input = canonicalToolArgs(args)?.value;
  if (!input || Object.keys(input).some(k => !['path', 'paths', 'relatedPaths'].includes(k)) ||
      ('paths' in input && ('path' in input || 'relatedPaths' in input)) ||
      ('relatedPaths' in input && !Array.isArray(input.relatedPaths))) return false;
  const files = decodeReadPaths('paths' in input ? input.paths : [input.path, ...(Array.isArray(input.relatedPaths) ? input.relatedPaths : [])]);
  if (!files || files.length > 4 || new Set(files).size !== files.length ||
      files.some(file => file.length > 1024 || path.relative(cwd, path.resolve(cwd, file)) !== file)) return false;
  const seen = new Map<string, string>();
  for (const m of view) {
    if (m.role !== 'tool' || !m.tool_call_id || m.observationFailed || typeof m.content !== 'string' ||
        !m.content.startsWith('<untrusted source="file: ')) continue;
    for (const entry of st.editEvidence.get(m.tool_call_id) ?? []) {
      if (entry.firstLine || entry.visibleDiff || entry.writtenPath || !entry.resultHash ||
          entry.resultHash !== st.resultHash(m) || !showsWholeSource(m.content, entry)) continue;
      seen.set(path.relative(cwd, entry.file), entry.hash);
    }
  }
  return files.every(file => seen.has(file)) &&
    (await Promise.all(files.map(file => checkFile(cwd, file, seen.get(file)!)))).every(Boolean);
}

export async function runToolRound(
  host: ToolRoundHost, st: RunState, round: RoundState, options: AgentLoopOptions | undefined, context: any,
  signal: AbortSignal | undefined, loopDetector: LoopDetector, rootSpan: ReturnType<ReturnType<typeof getTracer>['startSpan']>,
  allowReport = false, sent?: Message[],
): Promise<'ok' | 'stop' | 'report'> {
  const tracer = getTracer();
  // Interrupted right after the model asked for tools: don't start running them. The
  // assistant turn is already persisted above; we just stop before side effects.
  if (signal?.aborted) return 'stop';
  // Build the tool_calls payload for the assistant message
  const asstMsg: Message = {
    role: 'assistant', tool_calls: [],
    ...(round.replayableReasoning ? { reasoning_content: round.replayableReasoning } : {}),
  };
  if (round.currentContent) asstMsg.content = round.currentContent;

  for (const tc of round.toolCalls) {
    if (privateArguments(tc.name,tc.args)) tc.args=PRIVATE_ARGUMENTS;
    asstMsg.tool_calls!.push({
      id: tc.id,
      type: 'function',
      // CRITICAL: tool-call arguments MUST be valid JSON before they go into history. A model can
      // emit truncated/malformed args (e.g. a cut-off `{"query": "`); storing that raw poisons
      // EVERY later request — providers re-validate the arguments string as JSON and reject the
      // whole call ("Unterminated string … char 10"), so the session wedges until /clear. Coerce
      // to canonical JSON, falling back to `{}` so a bad emission can never corrupt the history.
      function: { name: tc.name, arguments: sanitizeToolArgs(tc.args, { closeBrackets: !tc.truncated }) },
      // Echo provider data that belongs to the call (Gemini 3's thought signature): the
      // provider refuses the next tool round without it. See ToolCallSlot.extra.
      ...(tc.extra !== undefined ? { extra_content: tc.extra } : {}),
    });
  }
  
  // The stream has shown this prose to the UI but has not appended it to
  // history. The preceding message belongs to the user or a prior exchange.
  host.messages.push(asstMsg);

  // Some providers emit a full reread or an identical replacement instead
  // of closing a completed edit. Only intercept a lone exact echo of the
  // immediately preceding save. Keep the model exchange paired, without
  // recording an execution or seeking permission for a fictitious write.
  const only = round.toolCalls.length === 1 && round.toolCalls[0];
  // A scoped refresh can arrive as the serialized list in the singular
  // field. Decode only the one preselected target. Keep the wire arguments
  // above intact and leave every other path to the normal scope checks.
  if (st.editTarget && only && only.name === 'ReadFileTool' && !only.truncated) {
    const args = canonicalToolArgs(only.args)?.value;
    if (args && Object.keys(args).length === 1 && typeof args.path === 'string' &&
        args.path !== st.editTarget.path && args.path.trimStart().startsWith('["')) {
      const listed = decodeReadPaths(args.path);
      if (listed?.length === 1 && listed[0] === st.editTarget.path)
        only.args = JSON.stringify({ path: st.editTarget.path });
    }
  }
  if ((st.fileScope === 'read' || st.fileScope === 'edit') && sent && only && !only.truncated && only.name === 'ReadFileTool' &&
      !/\b(?:re-?read|refresh|again|twice|recheck|watch)\b/i.test(activeRequestText(sent)) &&
      await visibleReads(only.args, sent, st, context.cwd) && !hasSteer() && !signal?.aborted) {
    const reused = 'The complete files above are unchanged. Use those observations directly. No additional file tool ran.';
    const consecutive = host.messages.at(-2)?.content === reused;
    host.messages.push({ role: 'tool', tool_call_id: only.id, content: reused });
    return consecutive && st.fileScope === 'read' ? 'report' : 'ok';
  }
  const previous = host.messages.at(-2);
  if (st.editTarget && !st.editTarget.needsRead && !st.editTarget.finish && only && !only.truncated &&
      previous?.role === 'tool' && !previous.observationFailed && !hasSteer()) {
    const args = canonicalToolArgs(only.args)?.value;
    const read = only.name === 'ReadFileTool' && args && Object.keys(args).length === 1;
    const echo = only.name === 'EditFileTool' && typeof args?.oldString === 'string' &&
      args.oldString.length > 0 && args.oldString === args.newString;
    if ((read || echo) && args?.path === st.editTarget.path) {
      const saved = visibleEditEvidence(host.messages, st).find(e => e.visibleDiff && e.lineage?.length &&
        e.lineage.at(-1)?.id === previous.tool_call_id && hashFileText(e.text) === e.hash);
      if (saved && (read || saved.text.includes(String(args.oldString))) &&
          await checkFile(context.cwd, st.editTarget.path, saved.hash) && !hasSteer() && !signal?.aborted) {
        st.editTarget.finish = true;
        host.messages.push({ role: 'tool', tool_call_id: only.id, observationFailed: true,
          content: 'The saved version was confirmed unchanged. No read or edit tool was executed. Summarize the result.' });
        return 'ok';
      }
    }
  }

  // Keep the provider's exact list in history. Convert only at dispatch,
  // before batching, validation, approvals, recording and per-file hooks.
  // Never drop an ambiguous path or run just a prefix of an oversized list.
  for (const tc of round.toolCalls) {
    if (tc.name !== 'ReadFileTool' || tc.truncated || !host.tools.getTool(tc.name)?.schema?.properties?.relatedPaths) continue;
    const args = canonicalToolArgs(tc.args)?.value;
    if (!args || !('paths' in args)) continue;
    const { paths: supplied, ...rest } = args;
    const paths = decodeReadPaths(supplied);
    if ('path' in rest || 'relatedPaths' in rest || !paths) {
      // Preserve invalid arguments for diagnostics. Reject before execution
      // even if the object also supplied an individually valid path.
      continue;
    }
    const unique = isReplayActive() || context?.workflowEvidence || context?.reviewSnapshot
      ? paths.length <= 12 ? [...new Set(paths)] : paths
      : distinctReadPaths(paths, context?.cwd || process.cwd());
    tc.args = JSON.stringify({ path: unique[0], ...(unique.length > 1 && { relatedPaths: unique.slice(1) }), ...rest });
  }

  const progressCalls = options?.onTextBoundary || options?.onWorkerProgress ? round.toolCalls.filter(call => call.name === PUBLIC_PROGRESS_TOOL) : [];
  const executableCalls = progressCalls.length ? round.toolCalls.filter(call => call.name !== PUBLIC_PROGRESS_TOOL) : round.toolCalls;
  st.progressOnly = progressCalls.length > 0 && executableCalls.length === 0;

  // Group into MODEL-ORDERED batches: a maximal run of concurrency-safe calls overlaps inside
  // a bounded pool, and every other call is its own barrier. This replaces the old
  // "all safe calls first, then the rest", which reordered the model's intent — a turn of
  // [EditFileTool(x), ReadFileTool(x)] ran the read FIRST and verified the pre-edit file.
  // Safety is decided per CALL, so a read-only Bash joins the pool while a mutating one does not.
  const groupedReads = new Set<typeof executableCalls[number]>();
  const batches = planToolBatches(executableCalls, tc => {
    const safe = parallelCall(host.tools, tc);
    const parsed = safe && tc.name === 'ReadFileTool' ? JSON.parse(tc.args || '{}') : null;
    if (safe && tc.name === 'ReadFileTool' && Array.isArray(parsed?.relatedPaths) && parsed.relatedPaths.length)
      groupedReads.add(tc);
    return safe;
  });

  const roundEdits = new RoundEdits();
  const resultById = new Map<string, Omit<Awaited<ReturnType<typeof executeToolCall>>, 'id'>>();
  for (const call of progressCalls) {
    if (st.progressOnly) {
      resultById.set(call.id, {
        result: 'No action accompanied this update. If finished, give the final answer directly in text without tools. Otherwise perform the next necessary action.',
        isError: true,
      });
      continue;
    }
    const text = publicProgress(call);
    if (text && !signal?.aborted) options?.onWorkerProgress?.(text);
    resultById.set(call.id, { result: text ? 'Progress message acknowledged. Continue the task.' : 'Provide a short public message alongside the next real action.', isError: !text });
  }
  let interrupted = false;
  // Finish work already in flight. Leave unstarted calls paired with their
  // interruption receipts so the next round can act on the new instruction.
  const steeringPending = () => !isReplayActive() && hasSteer();
  const limit = maxParallelToolCalls();
  for (const batch of batches) {
    // Interrupted between batches: stop before starting the next one so esc halts a continuous
    // run of tool calls promptly, instead of waiting out the whole turn + another model call.
    if (signal?.aborted) { interrupted = true; break; }
    if (steeringPending()) break;
    // A fast sibling can release capacity to a slower group. Never multiply
    // the cap for nested reads or share I/O across a write.
    const stop = () => signal?.aborted === true || st.checkpointBlocked || steeringPending();
    const runInSlot = batchSlots(limit);
    const pendingReads = new Map<string, Promise<Buffer>>();
    const batchSnapshots = new Map<string, { content: string; fileHash: string }>();
    // Calls already dispatched inside a batch are DRAINED rather than abandoned — an
    // interrupt stops replenishment, and every un-run call still gets an explicit stub below.
    const settled = await runWithConcurrencyLimit(
      batch.calls, limit,
      tc => {
        const ctx = tc.name === 'ReadFileTool' && batch.kind === 'parallel'
          ? { ...(context ?? { cwd: process.cwd() }), pendingReads, batchSnapshots, readConcurrency: limit, runInSlot, stopReads: stop }
          : context;
        const execute = () => executeToolCall(host, st, tc, options, ctx, signal, rootSpan,
          repeatRejection(tc.name, loopDetector.rejectedCount(tc.name, tc.args)), roundEdits);
        return groupedReads.has(tc) ? execute() : runInSlot(execute, stop);
      },
      stop,
    );
    for (const res of settled) {
      if (!res) continue;
      resultById.set(res.id, res);
      const call = batch.calls.find((c) => c.id === res.id);
      if (batch.kind === 'exclusive' && (!res.preciseEdit || call?.name !== 'EditFileTool')) roundEdits.clear();
      if (res.rejected && call) loopDetector.noteRejected(call.name, call.args);
      if (call && !st.operationTerminalBlocker && (host.tools.getTool(call.name)?.outputSource === 'screen' || options?.requireTool === call.name)) {
        st.operationTerminalBlocker = terminalCapabilityBlocker(res.result);
      }
    }
    if (signal?.aborted) { interrupted = true; break; }
    // Native failure is a barrier even for later calls in this same provider response.
    if (st.operationTerminalBlocker || st.checkpointBlocked) break;
  }

  // Push tool results in the SAME order the model emitted the calls, and answer EVERY
  // tool_call. Two correctness reasons: (1) an assistant tool_calls message left partially
  // answered — any id without a matching tool result — makes the NEXT request 400 on strict
  // OpenAI-compatible backends (so un-run tools after an interrupt get an explicit stub, never
  // a gap); (2) results were previously pushed as "all parallel, then all sequential", an order
  // that didn't match the tool_calls order — order-sensitive servers reject that, and weaker
  // models misread which result belongs to which call.
  const loopSignals: LoopSignal[] = [];
  const screenshotPaths: Array<{
    path: string;
    source: string;
    action?: string;
    width?: number;
    height?: number;
    frameId?: string;
    app?: string;
    pid?: number;
    windowId?: number;
    displayScreenshot?: string;
    displayWidth?: number;
    displayHeight?: number;
  }> = [];
  const ordinaryTurn = options?.onTextBoundary && !context?.probeRevision && !options.toolNames &&
    !options.requireTool && !options.focusedRepair && !options.askForCompletionCheck &&
    !context?.workflowEvidence && !isReplayActive();
  const revision = ordinaryTurn && currentRun()?.checkedEditRevision;
  let diagnostic: { revision?: string; exit: number; stdout: string; stderr: string } | undefined;
  const observations: Array<[string, string, string]> = [];
  for (const tc of round.toolCalls) {
    const ran = resultById.get(tc.id);
    // A successful supplemental command without coverage cannot resolve
    // observed gaps. Keep only the diagnostic, never grant verification
    // credit. The loop rechecks the workspace revision before using it.
    const command = ran?.commandResult;
    const supersedes = command && (command.exitCode !== 0 || command.running || command.stale ||
      command.failedToStart || command.verificationProblem || command.unexercisedFiles !== undefined);
    if (!ran || ran.isError || ran.rejected || ran.preciseEdit || supersedes || ran.gapReview) {
      st.gapReview = ran?.gapReview;
    }
    const result = ran ? ran.result : 'Tool call interrupted before it ran.';
    // Count only completed, revision-backed observations. Exclude writes,
    // denied requests, background jobs and verification bookkeeping failures.
    if (ordinaryTurn && ran && !ran.isError && !ran.rejected && !ran.preciseEdit && !ran.redirected) {
      if (tc.name === 'ReadFileTool' && ran.progressRevision) {
        observations.push([tc.name, tc.args, ran.progressRevision]);
      } else if (command && Number.isInteger(command.exitCode) && !command.running && !command.stale &&
          !command.verificationProblem && !command.failedToStart) {
        try {
          const { stdout, stderr } = JSON.parse(result);
          if (typeof stdout === 'string' && typeof stderr === 'string') {
            if (revision) observations.push([tc.name, tc.args, JSON.stringify([command.exitCode, stdout, stderr])]);
            if (ran.diagnostic && st.discovery !== 'reading' && round.toolCalls.length === 1 &&
                (stdout.includes('\n') || stderr.includes('\n'))) {
              diagnostic = { ...ran.diagnostic, exit: command.exitCode!, stdout, stderr };
            }
          }
        } catch { /* No structured result to compare. */ }
      }
    }
    if (progressCalls.includes(tc)) {
      host.messages.push({ role: 'tool', tool_call_id: tc.id, content: result });
      continue;
    }
    // File, shell, web and MCP output goes to the model fenced as untrusted data (flaw list A5); every check below reads the
    // tool's own unfenced result.
    // A failed optional observer cannot leave newly introduced untrusted data unmarked.
    if (ran && !isReplayActive() && !getTaintTracker().isTainted()) markToolTaint(tc.name, tc.args || '{}', result, host.tools.getTool(tc.name)?.outputSource);
    // Recorded results are the exact, already-fenced messages the original loop sent. Re-fencing
    // them changes the request hash and makes an unchanged harness appear to diverge.
    let visible = ran?.modelResult ?? result;
    if (ran && !isReplayActive()) {
      if (ran.preciseEdit && st.discovery === 'reading') st.discovery = 'edited';
      if (tc.name === 'ReadFileTool' && !ran.isError) {
        if (ran.numberedRead && !ran.modelResult)
          visible = shareNumberedRange(host.messages, st, tc.id, visible);
        const hint = st.components.observe(tc.id, st.editEvidence.get(tc.id) ?? [], visible, host.messages,
          process.env.BIMAX_THREAD_ROOT || context?.cwd || process.cwd(),
          options?.skipRepoMap || process.env.BIMAX_REPO_MAP === '0' ? null : getContextManagerGraphStore());
        if (hint) visible += '\n\n' + hint;
      } else if (!ran.redirected && !ran.preciseEdit && !host.tools.getTool(tc.name)?.workflowReadOnly) st.components.clear();
      visible = fenceUntrusted(tc.name, tc.args || '{}', visible, host.tools.getTool(tc.name)?.outputSource);
    }
    const message: Message = { role: 'tool', tool_call_id: tc.id, commandResult: ran?.commandResult, content: visible,
      ...(ran?.listedDirectories && { listedDirectories: ran.listedDirectories }),
      ...(ran?.isError && !ran.commandResult ? { observationFailed:true } : {}) };
    if (tc.name === 'SpawnSubagentTool' && !isReplayActive()) {
      st.backgroundResults.bindWorker(message, activeHumanMessages(host.messages)[0]);
    }
    if (tc.name === 'BashTool' && !isReplayActive()) st.backgroundResults.observe(message, result, tc.args || '{}');
    if (ran?.scopeRevision && !isReplayActive()) {
      st.replaceCheckScope(host.messages, message, ran.scopeRevision,
        fenceUntrusted(tc.name, tc.args || '{}', result, host.tools.getTool(tc.name)?.outputSource));
    }
    const excerpts = ran && !isReplayActive() ? st.editEvidence.get(tc.id) : undefined;
    if (st.editTarget && ran) {
      // A full read or a complete diff against its visible revision
      // already supplies the source for another exact edit.
      st.editTarget.needsRead = ran.isError || !excerpts?.some(e => !e.firstLine &&
        hashFileText(e.text) === e.hash && (!e.visibleDiff || e.lineage?.length));
    }
    if (excerpts?.length) {
      if (tc.name === 'ReadFileTool' && options?.onTextBoundary) {
        try { st.checkExamples.remember(excerpts); } catch { /* not usable as independent examples */ }
      }
      const resultHash = st.resultHash(message);
      for (const excerpt of excerpts) excerpt.resultHash = resultHash;
    }
    host.messages.push(message);
    if (ran) {
      let structuredFailure = false;
      try { structuredFailure = JSON.parse(result)?.ok === false; } catch { /* text result */ }
      if (options?.contextMode !== 'full' && !ran.isError && !ran.rejected && !structuredFailure && !isReplayActive()) {
        st.rememberSearch(message, tc.name, tc.args);
      }
      // A refusal is a permission decision. A completed check with a red
      // verdict is evidence. Neither is a tool malfunction across different
      // inputs. Still record every attempt for repeat and total-call limits.
      const malfunction = !ran.commandResult?.failedToStart && !ran.observedCheck &&
        (ran.isError || structuredFailure || (!!ran.progressRevision && !!ran.commandResult?.exitCode));
      const sig = loopDetector.record(tc.name, tc.args, result, malfunction, ran.progressRevision);
      if (sig) loopSignals.push(sig);
      if (!st.operationTerminalBlocker && ((options?.requireTool && tc.name === options.requireTool) || host.tools.getTool(tc.name)?.outputSource === 'screen')) {
        st.operationTerminalBlocker = terminalCapabilityBlocker(result);
      }
      const shot = screenshotFromToolResult(tc.name, result);
      if (shot) {
        let metadata: any = {};
        try { metadata = JSON.parse(result); } catch { /* path alone remains useful */ }
        screenshotPaths.push({
          path: shot,
          source: tc.name,
          action: typeof metadata?.action === 'string' ? metadata.action : undefined,
          width: Number.isFinite(Number(metadata?.width)) ? Number(metadata.width) : undefined,
          height: Number.isFinite(Number(metadata?.height)) ? Number(metadata.height) : undefined,
          frameId: typeof metadata?.frameId === 'string' ? metadata.frameId : undefined,
          app: typeof metadata?.app === 'string' ? metadata.app : undefined,
          pid: Number.isFinite(Number(metadata?.pid)) ? Number(metadata.pid) : undefined,
          windowId: Number.isFinite(Number(metadata?.windowId)) ? Number(metadata.windowId) : undefined,
          displayScreenshot: typeof metadata?.displayScreenshot === 'string' ? metadata.displayScreenshot : undefined,
          displayWidth: Number.isFinite(Number(metadata?.displayWidth)) ? Number(metadata.displayWidth) : undefined,
          displayHeight: Number.isFinite(Number(metadata?.displayHeight)) ? Number(metadata.displayHeight) : undefined,
        });
      }
    }
  }
  // History is now well-formed (every tool_call answered) even on interrupt — so stop here
  // instead of leaving a dangling turn, and the next user message appends to a valid log.
  if (interrupted) return 'stop';

  if (st.operationTerminalBlocker && !st.terminalBlockerNudged) {
    st.terminalBlockerNudged = true;
    st.forceRequiredToolNextRound = false;
    host.messages.push({
      role: 'user', origin: 'engine',
      content:
        `[OPERATION BLOCKED — ANSWER ONLY] The required native capability stopped with: ` +
        `${st.operationTerminalBlocker}. Do not call or invent another tool and do not retry ` +
        `open/focus/observe. Tell the user this concrete blocker plainly.`,
    });
    engineEvents.emit('status', 'Mac operation blocked — reporting the verified blocker');
  }

  await attachNewestScreenshot(host, screenshotPaths);

  // One mind-strip refresh per tool batch (not per call): the footer's 🧠 counters
  // (weak spots / drive deviations / habits) re-snapshot after the batch lands.
  try { engineEvents.emit('mind_changed' as any); } catch { /* best-effort */ }

  if (revision && observations.length === round.toolCalls.length)
    st.investigation.observe(revision, activeRequestText(host.messages), observations);
  else st.investigation.reset();
  // A check may still be red or not yet attempted. This fingerprint
  // only scopes the next choice. It cannot confirm a command or an edit.
  if (diagnostic && !signal?.aborted && !st.investigation.reporting) {
    const snapshot = diagnostic.revision ?? await captureWorkspaceRevision(context?.cwd ?? process.cwd(), signal);
    st.diagnostics.observe(snapshot ?? '', activeRequestText(host.messages), diagnostic.exit, diagnostic.stdout, diagnostic.stderr);
  } else st.diagnostics.reset();
  applyLoopSignals(host, loopSignals);
  // A refused retry produced no check result. Yield to the existing
  // bounded shift runner instead of spending this turn repeating it.
  if (st.shiftCheckDeclined && !st.checkpointError && !signal?.aborted) {
    // Only a new turn can re-establish the check baseline. A replay
    // within this turn cannot do so and must not count as a failed test.
    // Signal the intentional loop stop. An empty answer without this
    // marker would be classified as a terminal provider failure.
    engineEvents.emit('turn_failure', { kind: 'loop_limit' });
    engineEvents.emit('status', 'Check declined. The next milestone can review the changes and run a fresh check.');
    return 'stop';
  }
  const hard = loopSignals.some(signal => signal.severity === 'hard');
  // No-signal gaps include detector cooldowns, so they cannot erase prior hard strikes.
  if (hard) st.hardLoopRounds++;
  if (loopSignals.some(signal => signal.type === 'circuit_breaker') || st.hardLoopRounds >= 3) {
    if (allowReport && !st.checkpointError && !st.checkpointBlocked &&
        !st.gapReview && !st.documentDraftPending && !signal?.aborted && !getCompletionChecks()?.snapshot().checks.length) {
      // Reporting a partial edit cannot discharge the task or authorize a
      // follow-up check. Preserve the failure even if the summary succeeds.
      if (st.discovery !== 'reading') engineEvents.emit('turn_failure', { kind: 'loop_limit' });
      engineEvents.emit('status', 'Investigation stopped. Summarizing the evidence collected so far.');
      return 'report';
    }
    const reason = loopSignals.some(signal => signal.type === 'circuit_breaker')
      ? 'Bimax reached the tool call limit. Inspect the last result in Tool calls before continuing.'
      : 'Bimax stopped after repeated attempts. The task is unfinished. Check the last result in Tool calls before retrying.';
    engineEvents.emit('turn_failure', { kind: 'loop_limit' });
    engineEvents.emit('status', reason);
    engineEvents.emit('message', { id: `loop-stop-${Date.now()}`, role: 'system', level: 'warn', content: reason, timestamp: new Date() });
    return 'stop';
  }
  return 'ok';
}
