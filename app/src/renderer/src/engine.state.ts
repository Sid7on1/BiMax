import { assistantStreamPosition, presentationParts, TOOL_PROGRESS_LIMIT, type AssistantStreamPosition, type EngineNotice, type ToolProgress } from '../../../../src/protocol/protocol';
import {
  Outbound, RequestMsg, CompletionItem, MessageEntry, ToolCallEntry, UiSnapshot, SubAgentClaim,
  ReviewSnapshot, REVIEW_STATUS_PREFIX,
} from './protocol';
import { supportsProtocolMajor } from '../../shared/protocol.compat';
import { withoutTalkHint } from '../../shared/talk';
import type { ThreadHistoryView } from '../../shared/threads';
import {
  normalizeUiSnapshot, normalizeReviewSnapshot, normalizeSubAgents, normalizeTodos,
} from './protocol.normalize';

/**
 * The renderer's engine state machine, as a PURE module.
 *
 * Split out of useEngine.ts so it can be unit-tested. The hook calls `window.bimax.*`, and importing
 * that file from a test drags the whole preload bridge into the type graph — which is why the
 * Desktop suites could never cover the reducer, the exact place a cross-task transcript leak lived.
 * Nothing here touches `window`, React, or IPC: state in, state out.
 */
/**
 * The renderer's engine state machine: consumes protocol Outbound messages from the preload
 * bridge and folds them into one UI state object. This is the App-side equivalent of the Go
 * TUI's model.go update loop, reduced to the foundation feature set.
 */

export type TranscriptItem =
  | { kind: 'msg'; msg: MessageEntry; menuChosen?: string; thought?: string; deferredThought?: boolean }
  | { kind: 'tool'; call: ToolCallEntry };

export const transcriptItemKey = (item: TranscriptItem): string => item.kind === 'tool'
  ? `tool:${item.call.activityId ?? item.call.id}` : `message:${item.msg.id}`;

/** Reconcile a bounded engine replay with a saved Desktop transcript from the same session. */
function mergeResumedItems(saved: TranscriptItem[], replay: TranscriptItem[], queued: Set<string>): TranscriptItem[] {
  const positions = new Map(saved.map((item, index) => [transcriptItemKey(item), index]));
  const merged: TranscriptItem[] = [];
  const missing: TranscriptItem[] = [];
  let cursor = 0;
  for (const item of replay) {
    const key = transcriptItemKey(item);
    const position = positions.get(key);
    if (position === undefined) {
      missing.push(item);
      positions.set(key, -1);
      continue;
    }
    if (position < cursor) continue;
    for (; cursor < position; cursor++) merged.push(saved[cursor]);
    merged.push(...missing.splice(0));
    const previous = saved[cursor++];
    const confirmedTool = previous.kind === 'tool' && item.kind === 'tool' && !!item.call.endTime
      && (previous.call.status === 'running' || !previous.call.endTime && previous.call.status === 'error');
    const confirmedText = previous.kind === 'msg' && item.kind === 'msg'
      && previous.msg.segment === 'interrupted' && item.msg.segment === 'response';
    const confirmedApproval = previous.kind === 'msg' && item.kind === 'msg' && previous.msg.uiComponent === 'approval-activity'
      && ['waiting', 'interrupted'].includes(previous.msg.payload?.state)
      && ['approved', 'declined', 'answered'].includes(item.msg.payload?.state);
    merged.push(confirmedTool || confirmedText || confirmedApproval ? item : previous);
  }
  const pending: TranscriptItem[] = [];
  for (; cursor < saved.length; cursor++) {
    const item = saved[cursor];
    (item.kind === 'msg' && queued.has(item.msg.id) ? pending : merged).push(item);
  }
  merged.push(...missing, ...pending);
  return merged.length === saved.length && merged.every((item, index) => item === saved[index]) ? saved : merged;
}

/** The engine can no longer settle activity left pending at process exit. */
export function interruptTranscript({ items, streaming, streamPosition }: Pick<EngineUiState, 'items' | 'streaming' | 'streamPosition'>): TranscriptItem[] {
  const settled = items.map((item): TranscriptItem => {
    if (item.kind === 'tool' && item.call.commandRunning)
      return { kind: 'tool', call: { ...item.call, commandRunning: undefined, status: 'error', output: 'The run ended before the background result was confirmed.' } };
    if (item.kind === 'tool' && item.call.activityId && item.call.status === 'running')
      return { kind: 'tool', call: { ...item.call, status: 'error', output: 'The run ended before this tool returned a result.' } };
    if (item.kind === 'msg' && item.msg.uiComponent === 'approval-activity' && item.msg.payload?.state === 'waiting')
      return { ...item, msg: { ...item.msg, payload: { state: 'interrupted' } } };
    return item;
  });
  if (streamPosition && streaming.trim() && !settled.some(item => item.kind === 'msg' && item.msg.id === streamPosition.itemId)) {
    const { itemId: id, turnId, sequence, timestamp } = streamPosition;
    settled.push({ kind: 'msg', msg: { id, turnId, sequence, timestamp, role: 'assistant', segment: 'interrupted', content: streaming } });
  }
  return settled;
}

export function isVisibleTranscriptItem(item: TranscriptItem): boolean {
  if (item.kind === 'tool' || item.msg.role !== 'system') return true;
  if (isWorkerFailure(item.msg) || terminalShellTask(item.msg)) return false;
  const { payload, level, uiComponent } = item.msg;
  return !payload?.capabilityStatus && (level === 'warn' || level === 'error' || Boolean(uiComponent));
}

export interface DiagnosticEntry {
  id: string;
  level: 'info' | 'warn' | 'error';
  text: string;
  timestamp: string;
}

export interface CapabilityNotice {
  id: string; label: string; state: 'degraded' | 'unavailable' | 'ready';
  reason: string; impact: string; action: string; observedAt: string;
}

/**
 * A per-call tool failure (`tool:DocumentTool` after one refused write) or the "model never invoked the
 * requested tool" gate describes ONE turn, not an outage — the tool card in the transcript already shows
 * it. Treating those as standing alerts is how a single blocked write became a banner that never went
 * away. They clear when the next turn starts; subsystem outages stay until the engine reports ready.
 */
export const isTurnScopedCapability = (id: string): boolean => id.startsWith('tool:') || id === 'tool-activation';
export interface EngineUiState {
  threadId?: string;
  /** A project notification arrived before the selected conversation snapshot. */
  selectingThread?: boolean;
  history?: ThreadHistoryView;
  items: TranscriptItem[];
  streaming: string;            // in-flight assistant reply (stream_token accumulation)
  streamPosition?: AssistantStreamPosition;
  discardedStream?: Pick<AssistantStreamPosition, 'turnId' | 'sequence'>;
  thinking: string;             // reasoning-channel text for the current turn
  spinner: { state: string; message: string };
  status: string;
  snapshot: UiSnapshot | null;
  todos: { content?: string; status?: string }[];
  subagents: SubAgentClaim[];
  request: RequestMsg | null;   // pending approval/ask modal
  completions: { id: number; items: CompletionItem[] };
  engine: { state: string; detail: string };
  protocolMismatch: number | null; // engine's protocol version when it differs from ours
  mode: string;
  tier: string;
  streamedChars: number;
  project: string;
  diagnostics: DiagnosticEntry[];
  notices?: Record<string, EngineNotice>;
  capabilities: Record<string, CapabilityNotice>;
  review: ReviewSnapshot | null;   // the engine's per-thread review state (review_update)
  /**
   * True between a transcript clear and the start of the next user turn.
   *
   * `/clear force` empties `items` instantly, but the engine turn that was already running does not
   * stop mid-flight: its remaining `stream_token`, `thinking`, `tool_call` and `tool_call_result`
   * events keep arriving and, because every one of those cases appends unconditionally, they landed
   * in the FRESH transcript. Measured: a new task showed the previous task's `find` and `Deleted`
   * tool lines plus its half-finished assistant sentence. `upsertTool` made it worse — a result
   * whose originating call had just been wiped matches nothing, so it appends as a brand-new item.
   *
   * Between a clear and the user's next turn there is nothing the assistant can legitimately say,
   * so anything in that window belongs to the discarded turn and is dropped.
   */
  awaitingNewTurn: boolean;
}

/** Test seam: the reducer and its initial state are pure, so task isolation is unit-testable. */
export const initialEngineState: EngineUiState = {
  items: [],
  streaming: '',
  thinking: '',
  spinner: { state: 'idle', message: '' },
  status: '',
  snapshot: null,
  todos: [],
  subagents: [],
  request: null,
  completions: { id: 0, items: [] },
  engine: { state: 'idle', detail: '' },
  protocolMismatch: null,
  mode: '',
  tier: '',
  streamedChars: 0,
  project: '',
  diagnostics: [],
  notices: {},
  capabilities: {},
  review: null,
  awaitingNewTurn: false,
};

type Action =
  | { type: 'outbound'; msg: Outbound; threadId?: string }
  | { type: 'engineState'; state: string; detail: string; threadId?: string }
  | { type: 'project'; dir: string }
  | { type: 'restoreThread'; state: EngineUiState }
  | { type: 'localUser'; text: string; inputId?: string }
  | { type: 'turnStarted' }
  | { type: 'closeRequest'; threadId?: string; id?: number; approvalToken?: string }
  | { type: 'statusClear' }
  | { type: 'menuChosen'; id: string; value: string }
  | { type: 'clearCompletions' };

const workerResultPrefix = 'subagent-result-';

function isWorkerFailure(msg: MessageEntry): boolean {
  return msg.role === 'system' && typeof msg.id === 'string' && msg.id.startsWith(workerResultPrefix)
    && (msg.level === 'error' || !!msg.payload?.workerFailure);
}

// A worker may finish after the answer, or before its launch receipt arrives.
// Older saved chats have only the task ID in the engine's launch receipt.
function settleWorkerFailures(items: TranscriptItem[]): TranscriptItem[] {
  const activities = new Map<string, MessageEntry>();
  const legacy = new Map<string, MessageEntry>();
  for (const item of items) {
    if (item.kind !== 'msg' || !isWorkerFailure(item.msg)) continue;
    const id = item.msg.payload?.workerFailure?.activityId;
    if (typeof id === 'string') activities.set(id, item.msg);
    else legacy.set(item.msg.id.slice(workerResultPrefix.length), item.msg);
  }
  if (!activities.size && !legacy.size) return items;
  const matched = new Set<string>();
  const settled = items.map((item): TranscriptItem => {
    if (item.kind !== 'tool' || item.call.toolName !== 'SpawnSubagentTool' || item.call.status === 'running') return item;
    const { call } = item;
    const task = legacy.size && call.output?.startsWith('TASK_QUEUED:')
      ? / as (subagent-[\da-f-]+)\.(?: ⚠.*)?$/i.exec(call.output)?.[1] : undefined;
    const notice = (call.activityId && activities.get(call.activityId)) || (task && legacy.get(task));
    if (!notice) return item;
    matched.add(notice.id);
    const output = notice.payload?.workerFailure ? notice.content
      : notice.content.includes('timed out after') ? 'Sub-agent timed out before returning a report.'
      : 'Sub-agent stopped without returning a report.';
    return { kind: 'tool', call: { ...call, status: 'error',
      outcome: notice.payload?.workerFailure?.notStarted ? 'blocked' : 'error', output,
      endTime: notice.timestamp || call.endTime } };
  });
  return settled.filter(item => item.kind !== 'msg' || !matched.has(item.msg.id));
}

// Background results belong to Tool calls, even while waiting for their row.
function terminalShellTask(msg: MessageEntry) {
  const task = msg.role === 'system' ? msg.payload?.shellTask : undefined;
  return typeof task?.id === 'string' && task.id &&
    ['completed', 'failed', 'failed-resumable', 'cancelled'].includes(task.state) ? task : undefined;
}

// A launch and its terminal event can arrive in either order. Match the
// registry id, never a command title (two identical jobs can overlap).
function settleShellTasks(items: TranscriptItem[]): TranscriptItem[] {
  const done = new Map<string, { state: string; exitCode?: number; diagnostic?: string }>();
  for (const item of items) {
    if (item.kind !== 'msg') continue;
    const task = terminalShellTask(item.msg);
    if (task) done.set(task.id, task);
  }
  if (!done.size) return items;
  const matched = new Set<string>();
  const settled = items.map((item): TranscriptItem => {
    if (item.kind !== 'tool' || item.call.toolName !== 'BashTool') return item;
    let result;
    try { result = JSON.parse(item.call.output); } catch { return item; }
    const id = result?.taskId;
    const task = done.get(id);
    if (!task) return item;
    const ok = task.state === 'completed' && task.exitCode === 0;
    const exitCode = Number.isInteger(task.exitCode) ? task.exitCode : undefined;
    if (!item.call.commandRunning) {
      // Older snapshots saved the settled row and a separate warning. Only
      // restore a missing diagnostic, never change an existing verdict.
      if (result.state !== task.state || result.exitCode !== exitCode || item.call.exitCode !== exitCode ||
          item.call.status !== (ok ? 'success' : 'error')) return item;
      try { if (JSON.parse(item.call.input)?.background !== true) return item; } catch { return item; }
      matched.add(id);
      if (!task.diagnostic || result.diagnostic) return item;
      return { kind: 'tool', call: { ...item.call,
        output: JSON.stringify({ ...result, diagnostic: task.diagnostic }, null, 2) } };
    }
    matched.add(id);
    return { kind: 'tool', call: { ...item.call, commandRunning: undefined, exitCode,
      output: JSON.stringify({ taskId: id, state: task.state, exitCode, diagnostic: task.diagnostic }, null, 2),
      status: ok ? 'success' : 'error', outcome: ok ? 'ok' : 'error' } };
  });
  // The tool row now carries the result. Keep standalone notifications
  // for jobs that were launched elsewhere or arrive before their row.
  return settled.filter(item => item.kind !== 'msg' || !matched.has(terminalShellTask(item.msg)?.id));
}

// Resolve only attempts explicitly linked by the engine. Keep their original
// exit, output and status intact for anyone inspecting the expanded history.
function markRecovered(items: TranscriptItem[], receipt: ToolCallEntry): TranscriptItem[] {
  if (!Array.isArray(receipt.recoveredActivityIds) || !receipt.recoveredActivityIds.length ||
      receipt.toolName !== 'BashTool' || receipt.status !== 'success' || receipt.exitCode !== 0 ||
      receipt.verificationProblem || receipt.commandRunning || receipt.outcome !== 'ok') return items;
  const ids = new Set(receipt.recoveredActivityIds);
  return items.map(item => {
    if (item.kind !== 'tool') return item;
    const { call } = item;
    if (call.toolName !== 'BashTool' || !call.activityId || !ids.has(call.activityId) ||
        call.commandRunning || call.outcome === 'blocked' || call.outcome === 'rejected') return item;
    return { ...item, call: { ...call, recovered: true } };
  });
}

function upsertTool(items: TranscriptItem[], call: ToolCallEntry): TranscriptItem[] {
  const key = call.activityId ?? call.id;
  const idx = items.findIndex(it => it.kind === 'tool' && (it.call.activityId ?? it.call.id) === key);
  if (idx === -1) return [...items, { kind: 'tool', call: { ...call, parts: presentationParts(call.parts) } }];
  const previous = items[idx];
  if (call.activityId && previous.kind === 'tool' && previous.call.status !== 'running') return items;
  const next = items.slice();
  next[idx] = { kind: 'tool', call: { ...call, parts: presentationParts(call.parts) } };
  return next;
}

/**
 * Events that belong to a specific assistant turn. After a clear these are, by definition, the
 * discarded turn's — the next turn cannot have produced anything before the user has spoken.
 * Everything else (`status`, `spinner_state`, `ui_snapshot`, `log`, config/mode changes, and the
 * engine's own system messages) is session-level and keeps flowing.
 */
const TURN_SCOPED_EVENTS = new Set(['stream_token', 'stream_discard', 'thinking', 'tool_call', 'tool_call_result', 'tool_progress']);

function onEvent(state: EngineUiState, name: string, args: any[]): EngineUiState {
  if (state.awaitingNewTurn) {
    if (TURN_SCOPED_EVENTS.has(name)) return state;
    // An assistant message is turn-scoped too, but `message` also carries system/user entries that
    // must still render, so it is filtered by role rather than by name.
    const message = name === 'message' ? args[0] as MessageEntry | undefined : undefined;
    if (message?.role === 'assistant' || message?.uiComponent === 'approval-activity') return state;
  }
  switch (name) {
    case 'thread_user': return engineReducer(state, { type: 'localUser', text: String(args[0]), inputId: args[1] });
    // The thread stopped waiting on a question: answered in another view (the approval popup, a notification), or gone
    // with its turn. Only that question closes; a newer one stays.
    case 'request_closed':
      return state.request && state.request.id === (args[0] as { id?: unknown } | undefined)?.id ? { ...state, request: null } : state;
    case 'log': {
      const raw = args[0];
      const text = String(typeof raw === 'object' && raw ? raw.text ?? '' : raw ?? '')
        // Terminal adapters may include ANSI color escapes; the desktop renderer should not.
        // eslint-disable-next-line no-control-regex
        .replace(/\u001b\[[0-9;]*m/g, '')
        .trim();
      if (!text) return state;
      const rawLevel = typeof raw === 'object' && raw ? String(raw.level ?? 'info') : 'info';
      const level: DiagnosticEntry['level'] = rawLevel === 'error' ? 'error' : rawLevel === 'warn' ? 'warn' : 'info';
      const entry: DiagnosticEntry = {
        id: String((typeof raw === 'object' && raw?.id) || `${Date.now()}-${state.diagnostics.length}`),
        level,
        text,
        timestamp: String((typeof raw === 'object' && raw?.timestamp) || new Date().toISOString()),
      };
      return { ...state, diagnostics: [...state.diagnostics, entry].slice(-100) };
    }
    case 'message': {
      const incoming = args[0] as MessageEntry;
      if (!incoming) return state;
      // A spoken turn is echoed with talk mode's hint for the model; only what was said is shown, so it also adopts
      // the bubble already on screen instead of adding a second one.
      const msg = incoming.role === 'user' && typeof incoming.content === 'string'
        ? { ...incoming, content: withoutTalkHint(incoming.content) }
        : incoming;
      if (isWorkerFailure(msg))
        return { ...state, items: settleWorkerFailures([...state.items, { kind: 'msg', msg }]) };
      if (msg.role === 'system' && msg.payload?.shellTask)
        return { ...state, items: settleShellTasks([...state.items, { kind: 'msg', msg }]) };
      const notice = msg.role === 'system' ? msg.payload?.capabilityStatus : undefined;
      if (notice && typeof notice.id === 'string' && ['degraded', 'unavailable', 'ready'].includes(notice.state)
        && ['label', 'reason', 'impact', 'action', 'observedAt'].every(key => typeof notice[key] === 'string')) {
        const capabilities = { ...state.capabilities };
        if (notice.state === 'ready') delete capabilities[notice.id];
        else capabilities[notice.id] = notice;
        state = { ...state, capabilities };
      }
      // The engine echoes the user's turn as its own `message` event (that echo is what the session
      // file persists). The composer already painted an instant local bubble — adopt the engine's
      // entry into it instead of appending a duplicate.
      if (msg.role === 'user') {
        const exact = state.items.findIndex(it => it.kind === 'msg' && it.msg.role === 'user' && it.msg.id === msg.id);
        // Pre-identity snapshots and engines can only be matched by their oldest pending display text.
        const index = exact >= 0 ? exact : state.items.findIndex(it => it.kind === 'msg'
          && it.msg.role === 'user' && it.msg.id.startsWith('local-') && it.msg.content === msg.content);
        if (index >= 0) {
          const items = state.items.slice();
          items[index] = { kind: 'msg', msg };
          return { ...state, items };
        }
      }
      if (msg.uiComponent === 'approval-activity') {
        const index = state.items.findIndex(item => item.kind === 'msg' && item.msg.id === msg.id);
        if (index >= 0) {
          const old = state.items[index];
          if (old.kind !== 'msg' || old.msg.payload?.state !== 'waiting') return state;
          const items = state.items.slice();
          items[index] = { kind: 'msg', msg };
          return { ...state, items };
        }
      }
      if (msg.segment && state.items.some(item => item.kind === 'msg' && item.msg.id === msg.id)) return state;
      const settlesStream = msg.role === 'assistant' && (!state.streamPosition || !msg.segment || state.streamPosition.itemId === msg.id);
      const thought = settlesStream && msg.segment !== 'commentary' && state.thinking ? state.thinking : undefined;
      return { ...state, items: [...state.items, { kind: 'msg', msg, thought }],
        ...(settlesStream ? { streaming: '', streamPosition: undefined, thinking: '' } : {}) };
    }
    case 'stream_token': {
      const chunk = String(args[0] ?? '');
      const at = assistantStreamPosition(args[1]);
      if (!at) return args[1] === undefined && !state.streamPosition ? { ...state, streaming: state.streaming + chunk } : state;
      const previous = state.streamPosition;
      if (previous && previous.itemId !== at.itemId) return state;
      const discarded = state.discardedStream;
      if (discarded?.turnId === at.turnId && at.sequence <= discarded.sequence) return state;
      if (!previous && state.items.some(item => item.kind === 'msg' && item.msg.id === at.itemId)) return state;
      if (at.offset !== state.streaming.length) return state;
      return { ...state, streaming: state.streaming + chunk, streamPosition: previous ?? at };
    }
    case 'stream_discard': {
      const at = assistantStreamPosition(args[0]);
      return at && state.streamPosition?.itemId === at.itemId
        ? { ...state, streaming: '', streamPosition: undefined, discardedStream: { turnId: at.turnId, sequence: at.sequence }, thinking: '' } : state;
    }
    case 'tool_call':
    case 'tool_call_result': {
      if (!args[0]) return state;
      const items = markRecovered(upsertTool(state.items, args[0]), args[0]);
      if (args[0].toolName === 'SpawnSubagentTool' && name === 'tool_call_result')
        return { ...state, items: settleWorkerFailures(items) };
      const shellResult = args[0].toolName === 'BashTool' && (args[0].commandRunning || name === 'tool_call_result');
      return { ...state, items: shellResult ? settleShellTasks(items) : items };
    }
    case 'tool_progress': {
      const progress = args[0] as ToolProgress | undefined;
      if (!progress?.activityId || typeof progress.output !== 'string') return state;
      const index = state.items.findIndex(item => item.kind === 'tool' && item.call.activityId === progress.activityId);
      const row = state.items[index];
      if (row?.kind !== 'tool' || row.call.status !== 'running' || row.call.output.length !== progress.offset) return state;
      const items = state.items.slice();
      items[index] = { kind: 'tool', call: { ...row.call, output: (row.call.output + progress.output).slice(0, TOOL_PROGRESS_LIMIT) } };
      return { ...state, items };
    }
    case 'thinking':
      return { ...state, thinking: state.thinking + String(args[0] ?? '') };
    case 'thinking_clear':
      return { ...state, thinking: '' };
    case 'spinner_state': {
      const spinner = { state: String(args[0] ?? 'idle'), message: String(args[1] ?? '') };
      return { ...state, spinner, ...(spinner.state === 'idle' ? {
        streaming: '', streamPosition: undefined, thinking: '',
        status: state.status.startsWith(REVIEW_STATUS_PREFIX) ? '' : state.status,
      } : {}) };
    }
    case 'engine_notice': {
      const notice = args[0] as unknown as EngineNotice;
      if (!notice || typeof notice.id !== 'string' || notice.id.length > 200 || typeof notice.text !== 'string' || notice.text.length > 2000 || !['pricing', 'configuration'].includes(notice.category)) return state;
      return { ...state, notices: { ...state.notices, [notice.id]: notice } };
    }
    case 'status':
      return { ...state, status: String(args[0] ?? '') };
    case 'clear':
      // A clear starts a NEW TASK, so every field scoped to the old one resets — not just the
      // transcript. Previously only `items`/`streaming`/`thinking`/`streamedChars` were cleared and
      // the rest leaked into the fresh task: its todo list, its sub-agent claims, its review lane,
      // a stale spinner and status line, and — worst — `request`, a pending APPROVAL MODAL from the
      // discarded turn left on screen, inviting approval of a tool call for a task that no longer
      // exists. Session-level state (project, engine, mode, tier, snapshot, diagnostics) is
      // deliberately kept: it describes the workspace, not the task.
      return {
        ...state,
        items: [], history: undefined, streaming: '', streamPosition: undefined, discardedStream: undefined, thinking: '', streamedChars: 0,
        todos: [], subagents: [], review: null, request: null,
        spinner: { state: 'idle', message: '' }, status: '',
        completions: { id: 0, items: [] },
        // Arm the fence: the turn that was running when this arrived is now discarded, and its
        // in-flight events are still on their way.
        awaitingNewTurn: true,
      };
    case 'session_restore': {
      const payload = args[0] as { id?: string; entries?: any[]; preserveTranscript?: boolean; queuedIds?: string[] } | undefined;
      if (payload?.preserveTranscript === true && !Array.isArray(payload.entries)) {
        return { ...state, streaming: '', streamPosition: undefined, discardedStream: undefined, thinking: '', awaitingNewTurn: false };
      }
      // True resume: rebuild the transcript from the saved thread's entries (messages + tool
      // lines) — the engine restored its context from the same file, so both sides agree.
      const entries = Array.isArray(payload?.entries) ? payload!.entries! : [];
      let items: TranscriptItem[] = [];
      for (const e of entries) {
        if (!e || typeof e !== 'object') continue;
        if (e.role === 'tool') {
          items = markRecovered(items, e);
          items.push({
            kind: 'tool',
            call: {
              id: String(e.id ?? `replay-${items.length}`),
              activityId: typeof e.activityId === 'string' ? e.activityId : undefined,
              toolName: String(e.toolName ?? 'tool'),
              input: String(e.input ?? ''),
              output: String(e.output ?? ''),
              status: e.status === 'error' ? 'error' : 'success',
              ...(['ok', 'error', 'rejected', 'blocked'].includes(e.outcome) ? { outcome: e.outcome } : {}),
              ...(['empty', 'missing', 'changed', 'failed'].includes(e.verificationProblem) ? { verificationProblem: e.verificationProblem } : {}),
              ...(Number.isInteger(e.exitCode) ? { exitCode: e.exitCode } : {}),
              ...(e.commandRunning === true ? { commandRunning: true as const } : {}),
              startTime: String(e.startTime ?? e.timestamp ?? ''),
              endTime: e.endTime ? String(e.endTime) : undefined,
              parentId: e.parentId ? String(e.parentId) : undefined,
              agentLabel: e.agentLabel ? String(e.agentLabel) : undefined,
            },
          });
        } else if (e.role === 'user' || e.role === 'assistant' || e.role === 'system') {
          // Replayed menus are inert (their engine-side handlers died with the original process).
          // The sentinel must not equal any option's value — '' would light up "Skip"-style options.
          // A spoken turn was saved with talk mode's hint for the model; the transcript shows only what was said.
          const entry = e as MessageEntry;
          const shown = entry.role === 'user' && typeof entry.content === 'string' ? { ...entry, content: withoutTalkHint(entry.content) } : entry;
          items.push({ kind: 'msg', msg: shown, menuChosen: e.uiComponent === 'menu' ? '__replayed__' : undefined });
        }
      }
      const restored = payload?.preserveTranscript ? mergeResumedItems(state.items, items, new Set(payload.queuedIds)) : items;
      return { ...state, items: settleWorkerFailures(settleShellTasks(restored)),
        streaming: '', streamPosition: undefined, discardedStream: undefined, thinking: '', awaitingNewTurn: false };
    }
    // Every structured payload is normalized at the boundary rather than trusted downstream — see
    // protocol.normalize.ts. A `ui_snapshot` missing `models` used to reach the composer as a
    // truthy object and blank the window.
    case 'ui_snapshot': {
      const snapshot = normalizeUiSnapshot(args[0]);
      return snapshot ? { ...state, snapshot } : state;
    }
    case 'review_update':
      return { ...state, review: normalizeReviewSnapshot(args[0]) };
    case 'todo_update':
      return { ...state, todos: normalizeTodos(args[0]) };
    case 'subagent_update':
      return { ...state, subagents: normalizeSubAgents(args[0]) };
    case 'mode_change':
      return { ...state, mode: String(args[0] ?? '') };
    case 'model_tier':
      return { ...state, tier: String(args[0]?.tier ?? '') };
    case 'cost_update':
      return { ...state, streamedChars: state.streamedChars + Number(args[0] ?? 0) };
    default:
      return state; // log, graph_changed, config_changed, … — no transcript rendering needed yet
  }
}

export function engineReducer(state: EngineUiState, action: Action): EngineUiState {
  // IPC actions retain their owner through dispatch, including session_restore. Its payload id is
  // an engine session id (also used by /branch), not a Bimax Thread id. Internal manager folds omit
  // the envelope because the manager already selects the owning record before calling this reducer.
  if ((action.type === 'outbound' || action.type === 'engineState')
    && 'threadId' in action && action.threadId !== state.threadId) return state;
  switch (action.type) {
    case 'outbound': {
      const m = action.msg;
      switch (m.t) {
        case 'ready':
          return {
            ...state,
            engine: { state: 'ready', detail: '' },
            capabilities: {},
            protocolMismatch: !supportsProtocolMajor(m.protocol) ? m.protocol : null,
          };
        case 'event':
          return onEvent(state, m.name, m.args);
        case 'request':
          return { ...state, request: m };
        case 'queryResult':
          // Drop stale results: only the latest query id may populate the dropdown.
          return m.id >= state.completions.id
            ? { ...state, completions: { id: m.id, items: m.items } }
            : state;
        default:
          return state;
      }
    }
    case 'engineState':
      // An exited engine can never answer its own approval requests — leaving the modal up would
      // falsely show the approval as pending (and a reply would go to a process that's gone).
      return {
        ...state,
        engine: { state: action.state, detail: action.detail },
        request: action.state === 'exited' ? null : state.request,
        ...(action.state === 'exited' ? { items: interruptTranscript(state), streaming: '', streamPosition: undefined, discardedStream: undefined, thinking: '' } : {}),
      };
    case 'restoreThread': {
      const items = settleWorkerFailures(settleShellTasks(action.state.items));
      return items === action.state.items ? action.state : { ...action.state, items };
    }
    case 'project':
      return {
        ...state,
        project: action.dir,
        threadId: undefined,
        selectingThread: Boolean(action.dir && (state.threadId || state.selectingThread)),
        status: '',
        items: [],
        history: undefined,
        streaming: '',
        streamPosition: undefined,
        discardedStream: undefined,
        thinking: '',
        spinner: initialEngineState.spinner,
        completions: initialEngineState.completions,
        todos: [],
        snapshot: null,
        diagnostics: [],
        capabilities: {},
        review: null,
        request: null, // any pending approval belonged to the previous engine
        engine: action.dir ? state.engine : { state: 'idle', detail: '' },
      };
    case 'localUser': {
      if (action.inputId && state.items.some(it => it.kind === 'msg' && it.msg.id === `input-${action.inputId}`)) return state;
      const msg: MessageEntry = {
        id: action.inputId ? `input-${action.inputId}` : `local-${crypto.randomUUID()}`,
        role: 'user',
        content: action.text,
        timestamp: new Date().toISOString(),
      };
      const capabilities = Object.fromEntries(Object.entries(state.capabilities).filter(([id]) => !isTurnScopedCapability(id)));
      return { ...state, items: [...state.items, { kind: 'msg', msg }], awaitingNewTurn: false, capabilities,
        // A new instruction starts from nothing: the last run's plan and its stale retry/status line are not this one's.
        todos: [], status: '' };
    }
    case 'turnStarted':
      return state.awaitingNewTurn ? { ...state, awaitingNewTurn: false } : state;
    case 'closeRequest':
      if (action.threadId !== undefined && action.threadId !== state.threadId) return state;
      if (action.id !== undefined && action.id !== state.request?.id) return state;
      if (action.approvalToken !== undefined && action.approvalToken !== (state.request as (RequestMsg & { approvalToken?: string }) | null)?.approvalToken) return state;
      return { ...state, request: null };
    case 'statusClear':
      return { ...state, status: '' };
    case 'menuChosen':
      return {
        ...state,
        items: state.items.map((it) =>
          it.kind === 'msg' && it.msg.id === action.id ? { ...it, menuChosen: action.value } : it,
        ),
      };
    case 'clearCompletions':
      return { ...state, completions: { id: state.completions.id, items: [] } };
    default:
      return state;
  }
}
