import { groupProblem, readPaths, toolProblem } from '../protocol';
import type {} from '../global';
import { StreamPlayout, visibleStreamEnd } from '../stream.playout';
import {ConversationMessage} from './ConversationMessage';
import { ThinkingIndicator } from './ThinkingIndicator';
import React, { createContext, memo, useCallback, useContext, useLayoutEffect, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Virtuoso } from 'react-virtuoso';
import {
  Loader, CircleCheck, CircleX, CircleAlert, CircleStop, ChevronRight, Pencil, SearchCode, ArrowDown,
  Copy, Check, X, Volume2, ThumbsUp, ThumbsDown, ShieldCheck,
} from 'lucide-react';
import { isVisibleTranscriptItem, transcriptItemKey, type TranscriptItem } from '../engine.state';
import { EngineStore } from '../engine.store';
import { useEngineDomain } from '../useEngineDomain';
import { MessageEntry, ToolCallEntry, type SubAgentClaim } from '../protocol';
import { Markdown } from '../markdown';
import { copyText } from '../copy.text';
import { Dashboard } from './Dashboards';
import { cn } from '../lib/cn';
import type { RunSummary } from '../run.summary.model';
import { toolDisplayName, computerUseActivity } from '../tool.display';
import type { ThreadHistoryView } from '../../../shared/threads';
import { providerAccessMessage } from '../../../../../src/protocol/protocol';
import { Button } from './ui/button';
import { prefersReducedMotion } from './ui/motion';

/**
 * Transcript v2 — virtualized scrollback (day-long sessions stay smooth), consecutive tool
 * calls folded into activity chips ("Edited 3 files · 5 edits"), dashboards, menus, and a
 * "Thought for Ns" expander holding the turn's actual reasoning text.
 */

type ActivityKind = 'edit' | 'explore' | 'command' | 'mixed' | 'turn';
type ActivityRun = { kindOf: ActivityKind; parent: string; first: ToolCallEntry; entries: TranscriptItem[] };

type Row =
  | { kind: 'msg'; key: string; item: Extract<TranscriptItem, { kind: 'msg' }> }
  | { kind: 'tool'; key: string; call: ToolCallEntry }
  | { kind: 'group'; key: string; kindOf: ActivityKind; entries: TranscriptItem[] }
  | { kind: 'summary'; key: string; summary: RunSummary };

const MUTATING = /edit|^write|patch/i;
const READONLY = /read|grep|glob|search|graph|list|^ls$|find|related|map|impact/i;

function classify(name: string): ActivityKind {
  if (/^(?:bash|shell|terminal|command)(?:Tool)?$/i.test(name)) return 'command';
  if (MUTATING.test(name)) return 'edit';
  if (READONLY.test(name)) return 'explore';
  return 'mixed';
}

/** A stream position identifies a turn, not its final answer. Only the
 * engine's response boundary can fold activity, including on history replay. */
export function buildRows(items: TranscriptItem[]): Row[] {
  const rows: Row[] = [];
  let start = 0;
  let commentaryTurn: string | undefined;
  const append = (end: number, answer?: string) => {
    if (start === end) return;
    if (commentaryTurn && commentaryTurn !== answer) answer = undefined;
    const section = items.slice(start, end);
    start = end;
    if (!answer) {
      rows.push(...activityRows(section));
      return;
    }
    const entries: TranscriptItem[] = [];
    const hasTools = section.some(item => item.kind === 'tool');
    for (const item of section) {
      if (item.kind === 'msg') {
        const { msg } = item;
        if (!isVisibleTranscriptItem(item)) continue;
        if (msg.role === 'assistant' && msg.segment === 'commentary' && msg.turnId === answer) continue;
        if (!hasTools || msg.uiComponent !== 'approval-activity' || msg.payload?.state !== 'approved') {
          rows.push({ kind: 'msg', key: msg.id, item });
          continue;
        }
      }
      if (!entries.length) rows.push({ kind: 'group', key: 'calls-' + answer, kindOf: 'turn', entries });
      entries.push(item);
    }
  };
  items.forEach((item, index) => {
    if (item.kind !== 'msg' || item.msg.role === 'system') return;
    const { msg } = item;
    if (msg.role === 'assistant' && msg.segment === 'commentary') {
      if (commentaryTurn && commentaryTurn !== msg.turnId) append(index);
      commentaryTurn = msg.turnId;
      return;
    }
    append(index, msg.segment === 'response' ? msg.turnId : undefined);
    commentaryTurn = undefined;
    start = index + 1;
    rows.push({ kind: 'msg', key: msg.id, item });
  });
  append(items.length);
  return rows;
}

/** Group adjacent calls from one agent, leaving rich results directly accessible. */
function activityRows(items: TranscriptItem[]): Row[] {
  const rows: Row[] = [];
  let run: ActivityRun | null = null;

  const flush = (run: ActivityRun | null): void => {
    if (!run) return;
    const first = run.first;
    const key = `t-${first.activityId ?? first.id}`;
    if (run.entries.length >= 2) {
      rows.push({ kind: 'group', key, kindOf: run.kindOf, entries: run.entries });
    } else {
      rows.push({ kind: 'tool', key, call: first });
    }
  };

  for (const it of items) {
    if (it.kind === 'tool') {
      if (it.call.parts?.length) {
        flush(run);
        run = null;
        rows.push({ kind: 'tool', key: `t-${it.call.activityId ?? it.call.id}`, call: it.call });
        continue;
      }
      const kindOf = classify(it.call.toolName);
      const parent = it.call.parentId || '';
      if (run && run.parent === parent) {
        if (run.kindOf !== kindOf) run.kindOf = 'mixed';
        run.entries.push(it);
        continue;
      }
      flush(run);
      run = { kindOf, parent, first: it.call, entries: [it] };
    } else {
      // "Conversation cleared", "checkpoint created" and friends are confirmations, and
      // DESIGN_LANGUAGE.md is explicit that those do not belong in scrollback: "The best status
      // message is none… Only turn-relevant content enters the transcript." Warnings and errors are
      // turn-relevant, so those stay.
      if (!isVisibleTranscriptItem(it)) continue;
      // A completed approval belongs with the action. Keep pending approvals and decisions
      // that blocked the run visible alongside commentary and other actionable messages.
      if (run && !run.parent && it.msg.uiComponent === 'approval-activity'
          && it.msg.payload?.state === 'approved') {
        run.entries.push(it);
        continue;
      }
      flush(run);
      run = null;
      rows.push({ kind: 'msg', key: it.msg.id, item: it });
    }
  }
  flush(run);
  return rows;
}

function fileOf(input: string): string | null {
  const m = (input || '').match(/[\w@~./\\-]+\.[A-Za-z]\w{0,5}/);
  return m ? m[0] : null;
}

/**
 * A tool call as a sentence: what happened, and to what.
 *
 * The old row printed `ReadFileTool` next to 120 characters of raw JSON arguments, which is the
 * engine's vocabulary, not the user's — and the argument blob pushed the one useful token (the
 * file, the command, the pattern) off the end of the line. Verb plus subject puts it first.
 */
const TOOL_VERBS: Array<[RegExp, string]> = [
  [/multiedit|edit|patch/i, 'Edited'],
  [/^write|create.*file/i, 'Wrote'],
  [/delete|remove/i, 'Deleted'],
  [/createdirectory|mkdir/i, 'Created folder'],
  [/read|cat/i, 'Read'],
  [/grep|search.*text/i, 'Searched for'],
  [/glob|find|^ls$|listdir/i, 'Listed'],
  [/bash|shell|terminal|command/i, 'Ran'],
  [/websearch/i, 'Searched the web for'],
  [/webfetch|fetch/i, 'Fetched'],
  [/browser/i, 'Browsed'],
  [/todo|task/i, 'Updated the plan'],
  [/git/i, 'Ran git'],
  [/test/i, 'Ran tests in'],
  [/graph|related|impact|map|symbol/i, 'Analysed'],
];

function toolVerb(call: ToolCallEntry): string {
  const name = call.toolName;
  if (name === 'ReadFileTool' && call.listedDirectories?.length) return readPaths(call).length ? 'Explored' : 'Listed';
  if (name === 'BimaxCuTool') return toolDisplayName(name);
  for (const [pattern, verb] of TOOL_VERBS) if (pattern.test(name)) return verb;
  return name.replace(/Tool$/, '');
}

/** The one argument worth reading: a path, a command, or a query. */
function toolSubject(call: ToolCallEntry): string {
  if (call.toolName === 'BimaxCuTool') return computerUseActivity(call.input || '');
  const paths = readPaths(call, true);
  if (paths.length) return paths.length === 1 ? paths[0] : paths[0] + ' + ' + (paths.length - 1) + ' more';
  const raw = call.input || '';
  let parsed: Record<string, unknown> | null;
  try {
    const value = JSON.parse(raw);
    parsed = value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { parsed = null; }
  for (const key of ['file_path', 'path', 'filePath', 'file', 'command', 'cmd', 'pattern', 'query', 'url', 'directory']) {
    const value = parsed?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  if (Array.isArray(parsed?.todos)) return '';
  return fileOf(raw) || truncate(raw.replace(/[{}"]/g, ' ').trim(), 80);
}

const TranscriptEngine = createContext<EngineStore | null>(null);

// A final message replaces the live footer in the same commit. Carry only
// its painted position across that handoff, scoped to this transcript.
type Cursor = { id: string; end: number; at: number };
const Playback = createContext<{
  cursor: React.MutableRefObject<Cursor | undefined>;
  answer: React.ReactElement | null;
} | null>(null);

const LiveResponse = memo(function LiveResponse({ text, id, reveal }: { text: string; id?: string; reveal?: boolean }): React.ReactElement {
  const cursor = useContext(Playback)?.cursor;
  const [clock] = useState(() => new StreamPlayout());
  const [end, setEnd] = useState(0);
  const immediate = reveal || prefersReducedMotion() || typeof requestAnimationFrame === 'undefined';

  useLayoutEffect(() => {
    if (immediate || document.hidden) {
      clock.flush(text.length);
      setEnd(text.length);
    } else clock.receive(text.length, performance.now());
  }, [clock, text, immediate]);

  // Never restart a scheduled frame when packets arrive faster than paint.
  const pending = !immediate && end < text.length;
  useLayoutEffect(() => {
    if (!pending) return;
    let frame: number;
    const tick = () => {
      setEnd(clock.visible(performance.now()));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [pending, clock]);

  const shown = visibleStreamEnd(text, immediate ? text.length : end);
  useLayoutEffect(() => {
    if (cursor) cursor.current = id && !immediate ? { id, end: shown, at: performance.now() } : undefined;
  }, [cursor, id, shown, immediate]);
  const rendered = text.slice(0, shown);
  return useMemo(() => <ConversationMessage id="live-response" role="assistant" content={rendered} streaming />, [rendered]);
});

// Drain a short tail only for the *matching* finished answer. Commentary,
// interruption, actions, history and thread changes never wait on playback.
function FinishedResponse(props: React.ComponentProps<typeof ConversationMessage>) {
  const cursor = useContext(Playback)?.cursor;
  const [tail] = useState(() => {
    const last = cursor?.current;
    if (!last || last.id !== props.id || last.end >= props.content.length || prefersReducedMotion()
      || document.hidden || performance.now() - last.at > 1500) return;
    return { from: last.end, start: performance.now(), ms: Math.min(600, 80 + (props.content.length - last.end) * 4) };
  });
  const [end, setEnd] = useState(tail?.from ?? props.content.length);
  useLayoutEffect(() => {
    if (cursor?.current?.id === props.id) cursor.current = undefined;
    if (!tail) return;
    let frame: number;
    const tick = () => {
      const t = Math.min(1, (performance.now() - tail.start) / tail.ms);
      setEnd(tail.from + Math.ceil((props.content.length - tail.from) * t));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [cursor, tail, props.id, props.content.length]);
  if (!tail || end >= props.content.length) return <ConversationMessage {...props} />;
  return <ConversationMessage {...props} content={props.content.slice(0, visibleStreamEnd(props.content, end))} streaming actions={undefined} />;
}

// Keep worker activity out of the assistant's text and model history. Use
// only the scope and the latest public tool label, never the worker prompt.
export function workerActivity(agents: readonly SubAgentClaim[], items: readonly TranscriptItem[]) {
  const active = agents.filter(agent => agent.status === 'running' && agent.taskId);
  if (!active.length) return [];
  const latest = new Map<string, ToolCallEntry>();
  const pending = new Set(active.map(agent => agent.taskId));
  for (let i = items.length - 1; i >= 0 && pending.size; i--) {
    const item = items[i];
    if (item.kind === 'tool' && item.call.parentId && pending.delete(item.call.parentId))
      latest.set(item.call.parentId, item.call);
  }
  return active.map(agent => {
    const call = latest.get(agent.taskId);
    const file = call && readPaths(call)[0]?.split(/[/\\]/).pop();
    const action = agent.queued ? 'Waiting for a slot' : !call ? 'Starting' : call.status === 'error' ? 'Last call failed'
      : file ? (call.status === 'running' ? 'Reading' : 'Read')
      : call.toolName === 'BashTool' ? (call.status === 'running' ? 'Running a command' : 'Ran a command')
      : (call.status === 'running' ? 'Using ' : 'Used ') + toolDisplayName(call.toolName);
    const scope = agent.scope === '(unscoped)' ? agent.agentType : agent.scope;
    return { id: agent.taskId, scope: scope.length > 320 ? scope.slice(0, 319) + '…' : scope, action: file ? action + ' ' + file : action,
      count: agent.toolCalls, progress: agent.progress };
  });
}

const WorkerActivity = memo(function WorkerActivity({ store }: { store: EngineStore }) {
  const { subagents } = useEngineDomain(store.domains.task);
  const { items } = useEngineDomain(store.domains.transcript);
  const workers = useMemo(() => workerActivity(subagents, items), [subagents, items]);
  return <WorkerActivityList workers={workers} />;
});

export function WorkerActivityList({ workers }: { workers: ReturnType<typeof workerActivity> }) {
  if (!workers.length) return null;
  return <div className="reading-column mx-auto mb-1" role="list" aria-label="Active sub-agents">
    {workers.map(({ id, scope, action, count, progress }) => (
      <div key={id} role="listitem" className="text-[12px] text-dim">
        <div className="flex min-h-7 items-center gap-2">
          <span className="shrink-0 text-moss">Sub-agent</span>
          <span className="max-w-[40%] truncate text-ink" title={scope}>{scope}</span>
          <span className="min-w-0 truncate" title={action}>{action}</span>
          <span className="shrink-0 tabular-nums">· {count} {count === 1 ? 'call' : 'calls'}</span>
        </div>
        {progress && <p className="mb-1 break-words text-[13px] text-ink">{progress}</p>}
      </div>
    ))}
  </div>;
}

// Stable component identity: text updates must not remount the footer or virtualized rows.
function StreamFooter(): React.ReactElement {
  const store = useContext(TranscriptEngine);
  if (!store) throw new Error('Transcript engine is missing');
  const answer = useContext(Playback)?.answer;
  const { streaming, streamItemId, revealNow, thinking, busy, status } = useEngineDomain(store.domains.stream);
  return (<>
    {answer}
    <div
      data-stream-footer={streaming ? 'streaming' : busy ? 'busy' : 'idle'}
      className={busy && !streaming ? 'chat-row chat-progress chat-progress-tip' : 'chat-row'}>
      {/* While a turn is in flight and no answer text has arrived: a rotating status word, the elapsed
          time, and the tail of the reasoning as it streams. The reasoning used to be hidden outright
          because a looping model rendered its token loop ("ellsellsells…") straight into the transcript;
          ThinkingIndicator keeps the stream visible and hides it only once it has degenerated, which is
          the case that motivated hiding it. */}
      {busy && !streaming && <WorkerActivity store={store} />}
      {busy && !streaming && <ThinkingIndicator thinking={thinking} status={status} />}
      {streaming && <LiveResponse key={streamItemId} id={streamItemId} reveal={revealNow} text={streaming} />}
    </div>
  </>);
}

interface HistoryHeader {
  paged: boolean;
  more: boolean;
  loading: boolean;
  error: boolean;
  load: () => void;
}

const transcriptComponents = {
  Header: ({ context }: { context?: HistoryHeader }) => (
    <div className={cn('flex items-center justify-center', context?.paged ? 'h-9' : 'h-4')}>
      {context?.more && <button type="button" disabled={context.loading} onClick={context.load}
        className="cursor-pointer rounded px-2 py-1 text-xs text-dim hover:text-ink disabled:cursor-default">
        {context.loading ? 'Loading older messages…' : context.error ? 'Retry loading older messages' : 'Load older messages'}
      </button>}
    </div>
  ),
  Footer: StreamFooter,
};

const FIRST_TRANSCRIPT_INDEX = 1_000_000;
const BOTTOM_THRESHOLD = 48;
const SCROLL_INTENT_MS = 200;
// Independent of the static rail and dot alignment. Disable to restore instant follow.
const SMOOTH_ACTIVITY = true;

function assembleRows(pages: TranscriptItem[][], items: TranscriptItem[]) {
  if (!pages.length) return { older: [], recent: buildRows(items) };
  // A live update to an older tool stays at its original transcript position when that page arrives.
  const live = new Map(items.map(item => [transcriptItemKey(item), item]));
  const paged = new Set<string>();
  const older = pages.flatMap(page => page.map(item => {
    const key = transcriptItemKey(item);
    paged.add(key);
    return live.get(key) ?? item;
  }));
  const recent = items.filter(item => !paged.has(transcriptItemKey(item)));
  // Compact across page boundaries. Anchor a merged row to its newest item.
  const rows = buildRows([...older, ...recent]);
  const split = rows.findIndex(row => {
    if (row.kind === 'tool') return !paged.has(transcriptItemKey({ kind: 'tool', call: row.call }));
    if (row.kind === 'group') return !paged.has(transcriptItemKey(row.entries[row.entries.length - 1]));
    return row.kind === 'msg' && !paged.has(transcriptItemKey(row.item));
  });
  return split < 0 ? { older: rows, recent: [] } : { older: rows.slice(0, split), recent: rows.slice(split) };
}

export function Transcript({
  items, history, store, onMenuSelect, summary, onReview, onProviders, onModels,
}: {
  items: TranscriptItem[];
  history?: ThreadHistoryView;
  store: EngineStore;
  onMenuSelect: (id: string, value: string) => void;
  /** What the latest run has done, with its final verdict once the run settles. */
  summary?: RunSummary | null;
  /** Open the right panel on Review. */
  onReview?: () => void;
  onProviders?: () => void;
  onModels?: () => void;
}): React.ReactElement {
  const playback = useRef<Cursor | undefined>(undefined);
  const [pages, setPages] = useState<TranscriptItem[][]>([]);
  const [before, setBefore] = useState(history?.before ?? 0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const cursor = useRef(before);
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const loadOlder = useCallback(async () => {
    const { threadId } = store.getState();
    if (!history || !threadId || !cursor.current || pending.current) return;
    const isCurrent = () => mounted.current && store.getState().threadId === threadId
      && store.getState().history?.revision === history.revision;
    if (!isCurrent()) return;
    pending.current = true;
    setLoading(true);
    setError(false);
    try {
      // Hidden system notices can occupy a whole page. Advance through those until a row can anchor scroll.
      while (cursor.current > 0) {
        const page = await window.bimax.threads.olderMessages(threadId, history.revision, cursor.current);
        if (!isCurrent()) return;
        if (!page || page.before >= cursor.current || page.before < 0) throw new Error('The older messages could not be loaded.');
        cursor.current = page.before;
        setBefore(page.before);
        if (buildRows(page.items).length) {
          setPages(previous => [page.items, ...previous]);
          break;
        }
      }
    } catch {
      if (isCurrent()) setError(true);
    } finally {
      pending.current = false;
      if (isCurrent()) setLoading(false);
    }
  }, [history, store]);
  const { older, recent } = useMemo(() => assembleRows(pages, items), [pages, items]);
  useEffect(() => {
    if (before > 0 && !older.length && !recent.length && !error) void loadOlder();
  }, [before, older.length, recent.length, error, loadOlder]);
  const rows = useMemo<Row[]>(
    () => (summary ? [...older, ...recent, { kind: 'summary', key: summary.key, summary }] : [...older, ...recent]),
    [older, recent, summary],
  );
  // Keep the last answer in the measured footer until the next message.
  // Otherwise the footer vanishes a frame before the virtual list mounts
  // the final row, flashing a blank viewport on a tall reply.
  const last = rows.at(-1);
  const final = last?.kind === 'msg' && last.item.msg.segment === 'response' ? last : null;
  const virtualRows = useMemo(() => final ? rows.slice(0, -1) : rows, [final, rows]);
  const answer = final ? <RowView key={final.key} row={final} onMenuSelect={onMenuSelect}
    onProviders={onProviders} onModels={onModels} /> : null;
  const viewport = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState(Boolean(history?.before));
  const [atBottom, setAtBottom] = useState(true);
  const following = useRef(true);
  const lastScrollTop = useRef(0);
  const scrollIntent = useRef<{ direction: 'up' | 'down' | 'either'; until: number }>();
  const frame = useRef<number>();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const scrollToBottom = useCallback(() => {
    if (!scroller) return;
    scrollIntent.current = undefined;
    scroller.scrollTop = scroller.scrollHeight;
    lastScrollTop.current = scroller.scrollTop;
  }, [scroller]);
  // Track the *painted* tip in transcript coordinates. A stream temporarily
  // replaces the dot, and Virtuoso may correct a row's height during the slide.
  const priorTip = useRef<number>();
  const motion = useRef<{ target: number; stop: () => void }>();
  const followLayout = useCallback(() => {
    if (!following.current || !scroller) return;
    const footer = scroller.querySelector<HTMLElement>('[data-stream-footer]');
    const tip = SMOOTH_ACTIVITY && footer?.dataset.streamFooter === 'busy' && !prefersReducedMotion()
      ? footer : null;
    const scrollOffset = () => scroller.scrollTop - scroller.getBoundingClientRect().top;
    const offset = scrollOffset();
    const top = tip ? tip.getBoundingClientRect().top + offset : undefined;
    if (motion.current && top === motion.current.target) return;
    motion.current?.stop();
    const advance = top !== undefined && priorTip.current !== undefined ? top - priorTip.current : 0;
    if (footer?.dataset.streamFooter !== 'streaming') priorTip.current = top;
    const remaining = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    if (!tip || top === undefined || advance <= 1 || advance > scroller.clientHeight / 2 || remaining > scroller.clientHeight / 2) {
      if (frame.current === undefined) {
        frame.current = requestAnimationFrame(() => {
          frame.current = undefined;
          if (following.current) scrollToBottom();
        });
      }
      return;
    }

    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    const dot = tip.querySelector<HTMLElement>('.progress-dot');
    const bottom = top + 11;
    const rail = Array.from(scroller.querySelectorAll<HTMLElement>('.chat-progress > .reading-column'))
      .map(column => ({ column, end: tip.contains(column) ? bottom : column.getBoundingClientRect().bottom + offset }))
      .filter(({ end }) => end > bottom - advance);
    const start = performance.now();
    const from = scroller.scrollTop;
    const stop = () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      motion.current = undefined;
      if (dot) dot.style.translate = '';
      for (const { column } of rail) column.style.removeProperty('--rail-clip');
    };
    const move = (now: number) => {
      if (!following.current || !tip.isConnected || !tip.classList.contains('chat-progress-tip')) {
        stop();
        return;
      }
      // A second row can arrive before ResizeObserver runs for this frame.
      // Retarget from the last painted position before scrolling any farther.
      if (now !== start && tip.getBoundingClientRect().top + scrollOffset() !== top) {
        followLayout();
        return;
      }
      const lag = Math.pow(1 - Math.min(1, Math.max(0, now - start) / 190), 3);
      const end = scroller.scrollHeight - scroller.clientHeight;
      priorTip.current = top - advance * lag;
      if (dot) dot.style.translate = '0 ' + (-advance * lag) + 'px';
      for (const segment of rail) {
        const clip = segment.end - bottom + advance * lag;
        if (clip > 0) segment.column.style.setProperty('--rail-clip', clip + 'px');
        else segment.column.style.removeProperty('--rail-clip');
      }
      if (lag < 1) {
        scroller.scrollTop = end - Math.max(0, end - from) * lag;
        lastScrollTop.current = scroller.scrollTop;
      }
      if (lag) frame.current = requestAnimationFrame(move);
      else stop();
    };
    motion.current = { target: top, stop };
    move(start);
  }, [scroller, scrollToBottom]);
  const scheduleFollow = useCallback(() => {
    if (frame.current !== undefined || !following.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      followLayout();
    });
  }, [followLayout]);
  const resumeFollowing = useCallback(() => {
    motion.current?.stop();
    priorTip.current = undefined;
    following.current = true;
    setAtBottom(true);
    scrollToBottom();
    followLayout();
  }, [scrollToBottom, followLayout]);
  useEffect(() => {
    const accepted = (event: Event) => {
      if ((event as CustomEvent).detail === store.getState().threadId) resumeFollowing();
    };
    window.addEventListener('bimax:chat-message-accepted', accepted);
    return () => window.removeEventListener('bimax:chat-message-accepted', accepted);
  }, [store, resumeFollowing]);
  useEffect(() => {
    if (!scroller) return undefined;
    const observer = new ResizeObserver(followLayout);
    observer.observe(scroller);
    // Measure before paint, including when live text becomes a virtual row.
    const list = scroller.querySelector('[data-testid="virtuoso-item-list"]');
    const footer = scroller.querySelector('[data-stream-footer]');
    // Retarget immediately if a new row lands between two animation frames.
    // Only observe the list's direct children, never streaming text or styles.
    const rowsChanged = new MutationObserver(followLayout);
    if (list) {
      observer.observe(list);
      rowsChanged.observe(list, { childList: true });
    }
    if (footer) observer.observe(footer);
    return () => {
      observer.disconnect();
      rowsChanged.disconnect();
      motion.current?.stop();
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
    };
  }, [scroller, followLayout]);
  const attachScroller = useCallback((node: HTMLElement | Window | null) => {
    const element = node instanceof HTMLElement ? node : null;
    priorTip.current = undefined;
    lastScrollTop.current = element?.scrollTop ?? 0;
    setScroller(element);
  }, []);
  const onScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
    const movedUp = scrollTop < lastScrollTop.current;
    const movedDown = scrollTop > lastScrollTop.current;
    lastScrollTop.current = scrollTop;
    const nearBottom = scrollHeight - scrollTop - clientHeight <= BOTTOM_THRESHOLD;
    const intent = scrollIntent.current;
    const direction = intent && performance.now() < intent.until ? intent.direction : undefined;
    // The virtual list can move up on its own while exchanging the live footer for the final row.
    if (following.current && (!nearBottom || (movedUp && direction === 'up'))) {
      if (movedUp && (direction === 'up' || direction === 'either')) {
        following.current = false;
        setAtBottom(false);
      } else {
        followLayout();
      }
    } else if (!following.current && nearBottom && movedDown && (direction === 'down' || direction === 'either')) {
      resumeFollowing();
    }
  }, [followLayout, resumeFollowing]);
  const noteScrollIntent = (direction: 'up' | 'down' | 'either') => {
    scrollIntent.current = { direction, until: performance.now() + SCROLL_INTENT_MS };
  };
  const preview = opening ? recent.slice(-3).flatMap(row => row.kind === 'msg'
    && row.item.msg.role !== 'system' && !row.item.msg.uiComponent && row.item.msg.content.length <= 16_384 ? [row.item.msg] : []) : [];

  useEffect(() => {
    if (!preview.length) return undefined;
    let frame: number;
    const started = performance.now();
    const revealList = () => {
      // Virtuoso hides its probe rows while it measures and scrolls to the initial index.
      const row = viewport.current?.querySelector('[data-virtuoso-scroller] [data-transcript-row]');
      if ((row && getComputedStyle(row).visibility === 'visible') || performance.now() - started > 1000) {
        setOpening(false);
      } else frame = requestAnimationFrame(revealList);
    };
    frame = requestAnimationFrame(revealList);
    return () => cancelAnimationFrame(frame);
  }, [preview.length]);

  return (
    <TranscriptEngine.Provider value={store}>
      <Playback.Provider value={{ cursor: playback, answer }}>
      <section data-chat-transcript aria-label="Chat transcript" className="chat-transcript">
        <div ref={viewport} className="chat-scroll-region"
          onWheel={event => {
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) noteScrollIntent(event.deltaY < 0 ? 'up' : 'down');
          }}
          onKeyDown={event => {
            if (event.target !== scroller) return;
            if (event.key === ' ') noteScrollIntent(event.shiftKey ? 'up' : 'down');
            else if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) noteScrollIntent('up');
            else if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) noteScrollIntent('down');
          }}
          onPointerDown={event => {
            if (event.target === scroller && scroller.getBoundingClientRect().right - event.clientX <= 12) noteScrollIntent('either');
          }}>
          <Virtuoso
            skipAnimationFrameInResizeObserver
            data={virtualRows}
            firstItemIndex={FIRST_TRANSCRIPT_INDEX - older.length}
            startReached={before && !error ? loadOlder : undefined}
            context={{ paged: !!history?.before, more: before > 0, loading, error, load: loadOlder }}
            computeItemKey={(_, row) => row.key}
            scrollerRef={attachScroller}
            onScroll={onScroll}
            tabIndex={0}
            // This includes the footer as it grows and the final row replacing it.
            totalListHeightChanged={scheduleFollow}
            initialTopMostItemIndex={{ index: Math.max(virtualRows.length - 1, 0), align: 'end' }}
            style={{ overflowAnchor: 'none' }}
            className={cn('h-full overscroll-contain', preview.length > 0 && 'opacity-0')}
            itemContent={(_, row) => <RowView row={row} onMenuSelect={onMenuSelect} onReview={onReview} onProviders={onProviders} onModels={onModels} />}
            components={transcriptComponents}
          />
          {preview.length > 0 && <div aria-hidden="true" className="chat-opening-preview pointer-events-none absolute inset-0 flex flex-col justify-end overflow-hidden pb-3">
            {preview.map(msg => <div className="pb-5" key={msg.id}>
              <ConversationMessage id={`opening-${msg.id}`} role={msg.role} content={msg.content} level={msg.level} />
            </div>)}
          </div>}
          {!atBottom && (
            <div className="chat-scroll-actions"><button type="button" onClick={resumeFollowing}>
              <ArrowDown size={12} />
              Jump to latest
            </button></div>
          )}
        </div>
      </section>
      </Playback.Provider>
    </TranscriptEngine.Provider>
  );
}

function RowView({ row, onMenuSelect, onReview, onProviders, onModels }: {
  row: Row;
  onMenuSelect: (id: string, value: string) => void;
  onReview?: () => void;
  onProviders?: () => void;
  onModels?: () => void;
}): React.ReactElement {
  // Each virtual row draws its own piece of the line so it survives recycling
  // and follows the actual height of expanded tools and wrapped commentary.
  const progress = row.kind === 'tool' || (row.kind === 'group' && row.kindOf !== 'turn')
    || (row.kind === 'msg' && (row.item.msg.segment === 'commentary' || row.item.msg.uiComponent === 'approval-activity'));
  return (
    <div data-transcript-row data-artifact-text={row.kind === 'msg' ? '' : undefined}
      data-assistant-segment={row.kind === 'msg' ? row.item.msg.segment : undefined} className={progress ? 'chat-row chat-progress' : 'chat-row'}>
      {row.kind === 'msg' && <Message item={row.item} onMenuSelect={onMenuSelect} onProviders={onProviders} onModels={onModels} />}
      {row.kind === 'tool' && <ToolCard call={row.call} />}
      {row.kind === 'group' && <ActivityGroup kindOf={row.kindOf} entries={row.entries} />}
      {row.kind === 'summary' && <RunSummaryRow summary={row.summary} onReview={onReview} />}
    </div>
  );
}

function ApprovalActivity({ msg }: { msg: MessageEntry }): React.ReactElement {
  const labels = { waiting: 'Waiting for approval', approved: 'Approved', declined: 'Declined', answered: 'Decision recorded', interrupted: 'Approval interrupted' };
  const state = msg.payload?.state as keyof typeof labels;
  return <div className="reading-column mx-auto flex items-start gap-2 text-sm text-dim" data-message-id={msg.id}>
    <ShieldCheck size={15} aria-hidden className="mt-0.5 shrink-0" />
    <span>{labels[state] ?? 'Approval'} · {msg.content}</span>
  </div>;
}

function Message({
  item, onMenuSelect, onProviders, onModels,
}: {
  item: Extract<TranscriptItem, { kind: 'msg' }>;
  onMenuSelect: (id: string, value: string) => void;
  onProviders?: () => void;
  onModels?: () => void;
}): React.ReactElement {
  const { msg, menuChosen, thought } = item;
  const threadId = useContext(TranscriptEngine)?.getState().threadId;
  if (msg.uiComponent === 'approval-activity') return <ApprovalActivity msg={msg} />;
  const problem = providerProblem(msg);
  if (problem) return <div className="reading-column mx-auto chat-provider-card" data-message-id={msg.id}>
    <CircleAlert size={17} aria-hidden />
    <div className="chat-provider-body">
      <h3>{problem.title}</h3>
      <p>{problem.message}</p>
      <div className="chat-provider-actions">
        {problem.access ? onProviders && <Button variant="outline" size="sm" onClick={onProviders}>Open Providers</Button>
          : onModels && <Button variant="outline" size="sm" onClick={onModels}>Choose model</Button>}
        {problem.detail && <details><summary>Technical details</summary><p>{problem.detail}</p></details>}
      </div>
    </div>
  </div>;
  if (msg.uiComponent === 'menu' && msg.payload) {
    return <MenuCard msg={msg} chosen={menuChosen} onSelect={onMenuSelect} />;
  }
  if (msg.uiComponent && msg.uiComponent.endsWith('Dashboard')) {
    return (
      <div className="reading-column mx-auto">
        <Dashboard msg={msg} />
      </div>
    );
  }
  const Reply = msg.segment === 'response' ? FinishedResponse : ConversationMessage;
  const reply = <Reply key={threadId} id={msg.id} role={msg.role} content={msg.content} reasoning={thought}
    loadReasoning={item.deferredThought && threadId ? () => window.bimax.threads.reasoning(threadId, msg.id) : undefined}
    thoughtMs={msg.thoughtMs} level={msg.level} actions={msg.role === 'system' || msg.segment === 'commentary' ? undefined : <MessageActions text={msg.content} id={msg.id} align={msg.role==='user'?'right':'left'} rate={msg.role!=='user'}/>}/>;
  return msg.segment === 'interrupted' ? <>
    <div className="reading-column mx-auto mb-1 text-xs text-dim">Partial reply</div>
    {reply}
  </> : reply;

}

function providerProblem(msg: MessageEntry) {
  if (msg.role !== 'system' && (msg.role !== 'assistant' || !msg.content.startsWith('⚠'))) return null;
  const text = msg.content.trim().replace(/^⚠\s*/, '');
  const detail = text.replace(/^(?:The provider returned an error: |Turn failed: )/, '');
  const status = /^The provider returned an error: (401|403)\b/.exec(text)?.[1];
  if (msg.role === 'system' && msg.uiComponent === 'provider-access') {
    return { title: 'Provider access', message: text, access: true };
  }
  if (status || detail.startsWith('Provider rejected the API key') || detail.startsWith('No API key configured')) {
    return { title: 'Provider access', message: status ? providerAccessMessage(status === '401' ? 401 : 403)
      : 'Check the API key for the selected provider.', access: true, detail };
  }
  if (detail.startsWith('LLM stream timeout:')) {
    const message = detail.includes('sent no mid-stream')
      ? 'The model began responding, then its stream stalled.' : 'The selected model didn’t respond in time.';
    return { title: 'Provider timed out', message, access: false, detail };
  }
  return null;
}

/**
 * The row of actions that fades in when you point at a message.
 *
 * Copy and Read aloud are real — the clipboard and `speechSynthesis` both live in the renderer.
 * The ratings are honest about their scope: they remember your verdict locally and nothing more.
 * There is no feedback message in the engine protocol yet, so a thumb that claimed to "send
 * feedback" would be a lie told by a button.
 */
function MessageActions({
  text, id, align, rate,
}: {
  text: string;
  id: string;
  align: 'left' | 'right';
  rate?: boolean;
}): React.ReactElement {
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [vote, setVote] = useState<'up' | 'down' | null>(
    () => (localStorage.getItem(`bimax:vote:${id}`) as 'up' | 'down' | null) ?? null,
  );

  const copy = (): void => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };

  const speak = (): void => {
    if (speaking) { window.speechSynthesis.cancel(); setSpeaking(false); return; }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  const setRating = (next: 'up' | 'down'): void => {
    const value = vote === next ? null : next;
    if (value) localStorage.setItem(`bimax:vote:${id}`, value);
    else localStorage.removeItem(`bimax:vote:${id}`);
    setVote(value);
  };

  return (
    <div
      className={cn(
        // The height is reserved, so revealing the row never nudges the message above it.
        'mt-1 flex h-6 items-center gap-0.5 opacity-0 transition-opacity duration-150',
        'group-hover:opacity-100 focus-within:opacity-100',
        align === 'right' && 'justify-end',
      )}
    >
      <ActionButton label={copied ? 'Copied' : 'Copy'} onClick={copy} active={copied}>
        {copied ? <Check size={13} /> : <Copy size={13} />}
      </ActionButton>
      {rate && (
        <>
          <ActionButton label={speaking ? 'Stop reading' : 'Read aloud'} onClick={speak} active={speaking}>
            <Volume2 size={13} />
          </ActionButton>
          <ActionButton label="Good response" onClick={() => setRating('up')} active={vote === 'up'}>
            <ThumbsUp size={13} />
          </ActionButton>
          <ActionButton label="Bad response" onClick={() => setRating('down')} active={vote === 'down'}>
            <ThumbsDown size={13} />
          </ActionButton>
        </>
      )}
    </div>
  );
}

function ActionButton({
  label, onClick, active, children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        'flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors',
        'focus-visible:outline-2 focus-visible:outline-ember',
        active ? 'text-ember' : 'text-faint hover:bg-hover hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

/** "Edited 3 files · 5 edits" / "Explored 7 files" chip folding a run of tool calls. */
/**
 * True once `active` has gone from true to false while this row was on screen: a finish the person watched (UI fix
 * list item 24). A row that mounts already finished — history, or scrolled back into view — never animates.
 * Worked out during render, not in an effect, so the settle starts on the same frame the icon changes.
 */
export function useJustFinished(active: boolean): boolean {
  const tracker = useRef<((active: boolean) => boolean) | null>(null);
  tracker.current ??= finishTracker(active);
  return tracker.current(active);
}

/** The rule behind `useJustFinished`, pure: once it has seen `active` go from true to false, it answers true. */
export function finishTracker(initiallyActive: boolean): (active: boolean) => boolean {
  let previous = initiallyActive;
  let finished = false;
  return (active) => {
    if (previous && !active) finished = true;
    previous = active;
    return finished;
  };
}

const VERDICT_ICON: Record<RunSummary['verdict'], React.ReactElement> = {
  'in-progress': <Loader size={13} className="animate-spin text-amber" />,
  verified: <CircleCheck size={13} className="text-moss" />,
  failed: <CircleX size={13} className="text-rust" />,
  unchecked: <CircleAlert size={13} className="text-amber" />,
  'no-check-needed': <Check size={13} className="text-dim" />,
  stopped: <CircleStop size={13} className="text-dim" />,
};

/**
 * The line a run ends on (UI fix list item 41): what changed and whether it was checked, in words as well as an icon,
 * with what is left to do and the way to Review. The files and checks are behind the disclosure, like a tool row's
 * output — one quiet inline language, not a second card system (docs/product-reset/04_FRONTEND_PLAN.md).
 */
export function RunSummaryRow({ summary, onReview }: { summary: RunSummary; onReview?: () => void }): React.ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <div className="run-summary reading-column mx-auto" data-verdict={summary.verdict}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="-ml-1 flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px] text-dim transition-colors hover:bg-hover/55 hover:text-ink"
        >
          <span className="inline-flex shrink-0">{VERDICT_ICON[summary.verdict]}</span>
          <span className="min-w-0 [overflow-wrap:anywhere] text-ink/90">{summary.headline}</span>
          <ChevronRight size={12} className={cn('shrink-0 text-faint transition-transform', open && 'rotate-90')} />
        </button>
        {onReview ? (
          <button
            type="button"
            onClick={onReview}
            className="min-h-7 shrink-0 cursor-pointer rounded-md px-2 text-[11.5px] text-dim transition-colors hover:bg-hover/55 hover:text-ink"
          >
            Tool calls
          </button>
        ) : null}
      </div>
      {summary.next ? <p className="mt-0.5 pl-[22px] text-[11.5px] text-faint">{summary.next}</p> : null}
      {open ? (
        <div className="activity-details mt-1.5 ml-[7px] space-y-0.5 border-l border-line/70 pl-3 text-[11.5px] text-dim">
          {summary.files.map((f) => (
            <div key={f.file} className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 [overflow-wrap:anywhere] font-mono text-[11px] text-ink/85">{f.file}</span>
              <span className="shrink-0 text-faint tabular-nums">{f.edits} edit{f.edits === 1 ? '' : 's'}</span>
            </div>
          ))}
          {summary.checks.length ? summary.checks.map((c, i) => (
            <div key={`${i}-${c.command}`} className="flex min-w-0 items-center gap-1.5">
              {c.stale ? null : !c.ok ? <X size={11} className="shrink-0 text-rust" />
                : c.reportedPasses !== undefined ? <CircleAlert size={11} className="shrink-0 text-amber" />
                : <Check size={11} className="shrink-0 text-moss" />}
              <span className="min-w-0 [overflow-wrap:anywhere] font-mono text-[11px]">{c.command}</span>
              <span className={cn('ml-auto shrink-0 tabular-nums', c.stale ? 'text-faint' : !c.ok ? 'text-rust'
                : c.reportedPasses !== undefined ? 'text-amber' : 'text-moss')}>
                {c.revisionUnknown ? 'unconfirmed' : c.stale ? 'out of date' : !c.ok ? 'failed'
                  : c.reportedPasses !== undefined ? `${c.reportedPasses} passed · reported` : 'passed'}
              </span>
            </div>
          )) : <div className="text-faint">No build or test result recorded.</div>}
        </div>
      ) : null}
    </div>
  );
}

const ActivityGroup = memo(function ActivityGroup({ kindOf, entries }: { kindOf: ActivityKind; entries: TranscriptItem[] }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const calls = entries.flatMap(item => item.kind === 'tool' ? [item.call] : []);
  const runningCount = calls.filter((c) => c.status === 'running').length;
  const running = runningCount > 0;
  const failed = groupProblem(calls);
  const background = calls.filter(c => c.commandRunning).length;
  const active = calls.find(c => c.status === 'running');
  const files = new Set(calls.flatMap(c => c.toolName === 'ReadFileTool' ? readPaths(c, true) : [fileOf(c.input)]).filter(Boolean));
  const locations = files.size || calls.length;
  const nested = kindOf !== 'turn' && !!calls[0].parentId;
  const settled = useJustFinished(running);
  const allSucceeded = !failed && !running && !background;

  let label = `${calls.length} tool calls`;
  if (kindOf === 'command') label = allSucceeded ? `Ran ${calls.length} commands` : `${calls.length} commands`;
  if (allSucceeded && kindOf === 'edit') label = `Edited ${locations} file${locations === 1 ? '' : 's'} · ${calls.length} edits`;
  if (allSucceeded && kindOf === 'explore') {
    const noun = files.size && !calls.some(c => c.listedDirectories?.length) ? 'file' : 'location';
    label = `Explored ${locations} ${noun}${locations === 1 ? '' : 's'}`;
  }
  if (kindOf === 'turn') label = calls.length === 1 ? '1 tool call' : label;
  else if (calls.length === 1) {
    const [call] = calls;
    label = `${allSucceeded ? toolVerb(call) : toolDisplayName(call.toolName)} ${toolSubject(call)}`.trim();
  } else if (active) label = `${calls.length - runningCount}/${calls.length} · ${toolDisplayName(active.toolName)} ${toolSubject(active)}`.trim();
  if (allSucceeded && kindOf === 'explore' && calls.every(call => call.reviewRead))
    label = `Loaded ${locations} file${locations === 1 ? '' : 's'} for review`;

  return (
    <div data-tool-activity className={cn('reading-column mx-auto', nested && 'pl-[22px]')}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={detailsId}
        className="-ml-1 flex min-h-7 max-w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px] text-dim tabular-nums transition-colors hover:bg-hover/55 hover:text-ink"
      >
        <span className={cn('inline-flex shrink-0', settled && 'status-settle')}>
          {running
            ? <Loader size={12} className="animate-spin text-amber" />
            : failed
              ? <CircleX size={12} className="text-rust" />
              : background ? <Loader size={12} className="text-amber" />
              : kindOf === 'edit' ? <Pencil size={12} className="text-moss" />
                : kindOf === 'explore' ? <SearchCode size={12} /> : <CircleCheck size={12} />}
        </span>
        {nested && <span className="shrink-0 text-moss">Sub-agent</span>}
        <span className="min-w-0 truncate" title={label}>{label}</span>
        {allSucceeded && calls.some(c => c.recovered) && <span className="shrink-0 text-moss">Passed on retry</span>}
        {failed && <span className="shrink-0 text-rust">{failed}</span>}
        {background > 0 && <span className="shrink-0 text-amber">{background} in background</span>}
        {running && <span className="shrink-0 text-amber">{runningCount} running</span>}
        <ChevronRight size={12} className={cn('shrink-0 text-faint transition-transform', open && 'rotate-90')} />
      </button>
      <div id={detailsId} hidden={!open} className="activity-details mt-1 border-l border-line/70 pl-3">
        {open && entries.map(item => item.kind === 'tool'
          ? <ToolCard key={transcriptItemKey(item)} call={item.call} inGroup initialOpen={calls.length === 1} />
          : <ApprovalActivity key={transcriptItemKey(item)} msg={item.msg} />)}
      </div>
    </div>
  );
}, (before, after) => before.kindOf === after.kindOf && before.entries.length === after.entries.length
  && before.entries.every((item, index) => item === after.entries[index]));

function MenuCard({
  msg, chosen, onSelect,
}: {
  msg: MessageEntry;
  chosen?: string;
  onSelect: (id: string, value: string) => void;
}): React.ReactElement {
  const { id, title, options } = msg.payload as {
    id?: string; title: string; options: { label: string; value: string; desc?: string }[];
  };
  // Reply with the id the ENGINE keyed its menu registry on. That lives in the payload; `msg.id` is
  // only a transcript key and matched nothing engine-side, so every menu with a real `onSelect`
  // (model picker, /undo, rule delete, goals) fell through to "dispatch the value as a command" and
  // an option whose value isn't a command silently did nothing. Fall back for older payloads.
  const replyId = id ?? msg.id;

  // Once answered, a menu is history, not a control surface. Collapse it to the one line that still
  // carries meaning — leaving the full list of dead buttons on screen is the terminal's behaviour,
  // where nothing can be redrawn after it is printed.
  if (chosen !== undefined) {
    const picked = (options || []).find((o) => o.value === chosen);
    return (
      <div className="reading-column mx-auto flex items-center gap-2 text-[12.5px] text-dim">
        <Check size={13} className="shrink-0 text-moss" />
        <span className="truncate">
          {title}
          <span className="text-faint"> · </span>
          <span className="text-ink/80">
            {picked ? picked.label : chosen === '__replayed__' ? 'no longer active' : 'dismissed'}
          </span>
        </span>
      </div>
    );
  }

  return (
    <div className="reading-column mx-auto rounded-[10px] border border-line bg-raise p-3">
      <div className="mb-2.5 font-semibold">{title}</div>
      {(options || []).map((o, i) => (
        <button
          key={i}
          onClick={() => onSelect(replyId, o.value)}
          className={cn(
            'mb-1.5 flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-lg border border-line px-3 py-2 text-left',
            'hover:border-ember hover:bg-ember/15',
          )}
        >
          <span className="font-medium">{o.label}</span>
          {o.desc ? <span className="text-xs text-dim">{o.desc}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function ToolCard({ call, inGroup, initialOpen = false }: { call: ToolCallEntry; inGroup?: boolean; initialOpen?: boolean }): React.ReactElement {
  const [open, setOpen] = useState(initialOpen);
  const issue = toolProblem(call);
  const visualStatus = call.recovered ? 'success' : issue ? 'error' : call.commandRunning ? 'background' : call.status;
  const settled = useJustFinished(visualStatus === 'running');
  const icon =
    visualStatus === 'running' ? <Loader size={13} className="animate-spin text-amber" />
    : visualStatus === 'background' ? <Loader size={13} className="text-amber" />
    : visualStatus === 'success' ? <CircleCheck size={13} className="text-moss" />
    : <CircleX size={13} className="text-rust" />;
  const secs = call.endTime
    ? Math.max(0, (new Date(call.endTime).getTime() - new Date(call.startTime).getTime()) / 1000)
    : null;
  const subject = toolSubject(call);
  const label = call.recovered ? issue + ' · Passed on retry' : issue ? `${toolDisplayName(call.toolName)} · ${issue}`
    : call.commandRunning ? 'Background' : call.status === 'success' ? toolVerb(call) : toolDisplayName(call.toolName);
  return (
    <div className={cn(inGroup && 'mb-1.5', !inGroup && 'reading-column mx-auto', !inGroup && call.parentId && 'pl-[22px]')}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn(
          'group -ml-1 flex min-h-7 w-[calc(100%+4px)] cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px] transition-colors',
          visualStatus === 'error' ? 'text-rust hover:bg-rust/5' : 'text-dim hover:bg-hover/55',
        )}
      >
        <span className={cn('inline-flex shrink-0', settled && 'status-settle')}>{icon}</span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className={cn('max-w-[65%] truncate', issue && !call.recovered ? 'text-rust' : 'text-dim')}>{label}</span>
          {subject ? <span title={subject} className="min-w-0 truncate font-mono text-[11px] text-ink/85">{subject}</span> : null}
        </span>
        {call.agentLabel ? (
          <span className="shrink-0 text-[10px] text-faint">
            {call.agentLabel}
          </span>
        ) : null}
        {secs !== null && secs >= 0.1 ? (
          <span className="shrink-0 text-[10.5px] text-faint tabular-nums">{secs < 10 ? secs.toFixed(1) : Math.round(secs)}s</span>
        ) : null}
        <ChevronRight size={12} className={cn('shrink-0 text-faint transition-transform', open && 'rotate-90')} />
      </button>
      {!!call.parts?.length && <div className="tool-presentation">{call.parts.map(part => part.kind === 'output' ? <button key={part.id} onClick={() => window.dispatchEvent(new CustomEvent('bimax:open-output',{detail:{id:part.outputId,version:part.versionId}}))}>Open {part.title}</button> : part.kind === 'image' ? <img key={part.id} className="rich-image" src={`data:${part.mimeType};base64,${part.data}`} alt="Tool result" /> : part.kind === 'data' ? <details key={part.id}><summary>Structured result</summary><pre>{JSON.stringify(part.value,null,2)}</pre></details> : part.kind === 'resource' ? <details key={part.id}><summary>{part.title || part.uri}</summary>{part.text ? <Markdown text={part.text} /> : <p>{part.mimeType || 'Resource metadata'} · {part.uri}</p>}</details> : <button key={part.id} onClick={() => window.dispatchEvent(new CustomEvent('bimax:open-mcp-app',{detail:part}))}>Open tool interface</button>)}</div>}
      {/* Everything below the one-line summary is behind the disclosure. A screenshot, a receipt
          table and an output dump used to render unconditionally, so a single tool call could take
          over the conversation before you had decided you cared about it. */}
      {open && (
        <div className="activity-details mt-1 ml-4 space-y-1 border-l border-line/70 pl-3">
          <pre className="max-h-[280px] overflow-auto rounded-md bg-well/70 px-3 py-2.5 font-mono text-[11px] leading-normal whitespace-pre-wrap text-dim">
            {call.input ? `» ${call.input}\n\n` : ''}
            {call.output || (call.status === 'running' ? 'running…' : '(no output)')}
          </pre>
        </div>
      )}
    </div>
  );
}

function truncate(s: string, n: number): string {
  const one = (s || '').replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}
