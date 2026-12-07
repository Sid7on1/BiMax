import {ConversationMessage} from './ConversationMessage';
import { ThinkingIndicator } from './ThinkingIndicator';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, VirtuosoHandle } from 'react-virtuoso';
import {
  Loader, CircleCheck, CircleX, CircleAlert, CircleStop, ChevronRight, ChevronDown, Pencil, SearchCode, ArrowDown,
  Copy, Check, X, Volume2, ThumbsUp, ThumbsDown,
} from 'lucide-react';
import { TranscriptItem } from '../engine.state';
import { EngineStore } from '../engine.store';
import { useEngineDomain } from '../useEngineDomain';
import { MessageEntry, ToolCallEntry } from '../protocol';
import { Markdown } from '../markdown';
import { copyText } from '../copy.text';
import { Dashboard } from './Dashboards';
import { cn } from '../lib/cn';
import type { RunSummary } from '../run.summary.model';
import { toolDisplayName, computerUseActivity } from '../tool.display';
import type { ThreadHistoryView } from '../../../shared/threads';

/**
 * Transcript v2 — virtualized scrollback (day-long sessions stay smooth), consecutive tool
 * calls folded into activity chips ("Edited 3 files · 5 edits"), dashboards, menus, and a
 * "Thought for Ns" expander holding the turn's actual reasoning text.
 */

type Row =
  | { kind: 'msg'; key: string; item: Extract<TranscriptItem, { kind: 'msg' }> }
  | { kind: 'tool'; key: string; call: ToolCallEntry }
  | { kind: 'group'; key: string; kindOf: 'edit' | 'explore'; calls: ToolCallEntry[] }
  | { kind: 'summary'; key: string; summary: RunSummary };

const MUTATING = /edit|write|patch/i;
const READONLY = /read|grep|glob|search|graph|list|^ls$|find|related|map|impact/i;

function classify(name: string): 'edit' | 'explore' | null {
  if (MUTATING.test(name)) return 'edit';
  if (READONLY.test(name)) return 'explore';
  return null;
}

/** Fold consecutive same-category tool calls (per agent) into groups of ≥2. */
export function buildRows(items: TranscriptItem[]): Row[] {
  const rows: Row[] = [];
  let run: { kindOf: 'edit' | 'explore'; parent: string; calls: ToolCallEntry[] } | null = null;

  const flush = (): void => {
    if (!run) return;
    if (run.calls.length >= 2) {
      rows.push({ kind: 'group', key: `g-${run.calls[0].id}`, kindOf: run.kindOf, calls: run.calls });
    } else {
      run.calls.forEach((c) => rows.push({ kind: 'tool', key: `t-${c.id}`, call: c }));
    }
    run = null;
  };

  for (const it of items) {
    if (it.kind === 'tool') {
      const cat = classify(it.call.toolName);
      const parent = it.call.parentId || '';
      if (cat && run && run.kindOf === cat && run.parent === parent) {
        run.calls.push(it.call);
        continue;
      }
      flush();
      if (cat) {
        run = { kindOf: cat, parent, calls: [it.call] };
      } else {
        rows.push({ kind: 'tool', key: `t-${it.call.id}`, call: it.call });
      }
    } else {
      // "Conversation cleared", "checkpoint created" and friends are confirmations, and
      // DESIGN_LANGUAGE.md is explicit that those do not belong in scrollback: "The best status
      // message is none… Only turn-relevant content enters the transcript." Warnings and errors are
      // turn-relevant, so those stay.
      const chatter = it.msg.role === 'system'
        && it.msg.level !== 'warn'
        && it.msg.level !== 'error'
        && !it.msg.uiComponent;
      if (chatter) continue;
      // Capability notices belong in Support, where the current condition replaces old notices.
      if (it.msg.role === 'system' && it.msg.payload?.capabilityStatus) continue;
      flush();
      rows.push({ kind: 'msg', key: it.msg.id, item: it });
    }
  }
  flush();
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
  [/write|create.*file/i, 'Wrote'],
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

function toolVerb(name: string): string {
  if (name === 'BimaxCuTool') return toolDisplayName(name);
  for (const [pattern, verb] of TOOL_VERBS) if (pattern.test(name)) return verb;
  return name.replace(/Tool$/, '');
}

/** The one argument worth reading: a path, a command, or a query. */
function toolSubject(call: ToolCallEntry): string {
  if (call.toolName === 'BimaxCuTool') return computerUseActivity(call.input || '');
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
  return fileOf(raw) || truncate(raw.replace(/[{}"]/g, ' ').trim(), 80);
}

const TranscriptEngine = createContext<EngineStore | null>(null);

// Stable component identity: text updates must not remount the footer or virtualized rows.
function StreamFooter(): React.ReactElement {
  const store = useContext(TranscriptEngine);
  if (!store) throw new Error('Transcript engine is missing');
  const { streaming, thinking, busy, status } = useEngineDomain(store.domains.stream);
  return (
    <div className="px-4 pb-3">
      {/* While a turn is in flight and no answer text has arrived: a rotating status word, the elapsed
          time, and the tail of the reasoning as it streams. The reasoning used to be hidden outright
          because a looping model rendered its token loop ("ellsellsells…") straight into the transcript;
          ThinkingIndicator keeps the stream visible and hides it only once it has degenerated, which is
          the case that motivated hiding it. */}
      {busy && !streaming && <ThinkingIndicator thinking={thinking} status={status} />}
      {streaming && (
        <ConversationMessage id="live-response" role="assistant" content={streaming} streaming />
      )}
    </div>
  );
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
const itemKey = (item: TranscriptItem) => item.kind === 'tool' ? `tool:${item.call.id}` : `message:${item.msg.id}`;

function assembleRows(pages: TranscriptItem[][], items: TranscriptItem[]) {
  if (!pages.length) return { older: [], recent: buildRows(items) };
  // A live update to an older tool stays at its original transcript position when that page arrives.
  const live = new Map(items.map(item => [itemKey(item), item]));
  const paged = new Set<string>();
  const older = pages.flatMap(page => buildRows(page.map(item => {
    const key = itemKey(item);
    paged.add(key);
    return live.get(key) ?? item;
  })));
  return { older, recent: buildRows(items.filter(item => !paged.has(itemKey(item)))) };
}

export function Transcript({
  items, history, store, onMenuSelect, summary, onReview,
}: {
  items: TranscriptItem[];
  history?: ThreadHistoryView;
  store: EngineStore;
  onMenuSelect: (id: string, value: string) => void;
  /** What the latest run did, once it has finished (run.summary.model.ts); the conversation ends on it. */
  summary?: RunSummary | null;
  /** Open the right panel on Review. */
  onReview?: () => void;
}): React.ReactElement {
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
  const rows = useMemo<Row[]>(
    () => (summary ? [...older, ...recent, { kind: 'summary', key: summary.key, summary }] : [...older, ...recent]),
    [older, recent, summary],
  );
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState(Boolean(history?.before));
  const [atBottom, setAtBottom] = useState(true);
  const preview = opening ? recent.slice(-3).flatMap(row => row.kind === 'msg'
    && !row.item.msg.uiComponent && row.item.msg.content.length <= 16_384 ? [row.item.msg] : []) : [];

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
      <div ref={viewport} className="relative min-h-0 flex-1">
        <Virtuoso
          ref={virtuosoRef}
          data={rows}
          firstItemIndex={FIRST_TRANSCRIPT_INDEX - older.length}
          startReached={before && !error ? loadOlder : undefined}
          context={{ paged: !!history?.before, more: before > 0, loading, error, load: loadOlder }}
          computeItemKey={(_, row) => row.key}
          followOutput={(isAtBottom) => (isAtBottom ? 'auto' : false)}
          atBottomStateChange={setAtBottom}
          atBottomThreshold={48}
          initialTopMostItemIndex={Math.max(rows.length - 1, 0)}
          className={cn('h-full overscroll-contain', preview.length > 0 && 'opacity-0')}
          itemContent={(_, row) => <RowView row={row} onMenuSelect={onMenuSelect} onReview={onReview} />}
          components={transcriptComponents}
        />
        {preview.length > 0 && <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex flex-col justify-end overflow-hidden px-4 pb-3">
          {preview.map(msg => <div className="pb-5" key={msg.id}>
            <ConversationMessage id={`opening-${msg.id}`} role={msg.role} content={msg.content} level={msg.level} />
          </div>)}
        </div>}
        {!atBottom && (
          <button
            onClick={() => virtuosoRef.current?.scrollToIndex({ index: 'LAST', behavior: 'smooth' })}
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-raise px-3 py-1 text-xs text-dim shadow-lg hover:text-ink"
          >
            <ArrowDown size={12} />
            Jump to latest
          </button>
        )}
      </div>
    </TranscriptEngine.Provider>
  );
}

function RowView({ row, onMenuSelect, onReview }: {
  row: Row;
  onMenuSelect: (id: string, value: string) => void;
  onReview?: () => void;
}): React.ReactElement {
  // The gap lives here, once, so every row type is spaced identically — a message, a tool card and
  // a folded activity group used to each carry their own margin and none of them agreed.
  return (
    <div data-transcript-row className="px-4 pb-5">
      {row.kind === 'msg' && <Message item={row.item} onMenuSelect={onMenuSelect} />}
      {row.kind === 'tool' && <ToolCard call={row.call} />}
      {row.kind === 'group' && <ActivityGroup kindOf={row.kindOf} calls={row.calls} />}
      {row.kind === 'summary' && <RunSummaryRow summary={row.summary} onReview={onReview} />}
    </div>
  );
}

function Message({
  item, onMenuSelect,
}: {
  item: Extract<TranscriptItem, { kind: 'msg' }>;
  onMenuSelect: (id: string, value: string) => void;
}): React.ReactElement {
  const { msg, menuChosen, thought } = item;
  const threadId = useContext(TranscriptEngine)?.getState().threadId;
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
  return <ConversationMessage key={threadId} id={msg.id} role={msg.role} content={msg.content} reasoning={thought}
    loadReasoning={item.deferredThought && threadId ? () => window.bimax.threads.reasoning(threadId, msg.id) : undefined}
    thoughtMs={msg.thoughtMs} level={msg.level} actions={msg.role==='system'?undefined:<MessageActions text={msg.content} id={msg.id} align={msg.role==='user'?'right':'left'} rate={msg.role!=='user'}/>}/>;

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
          <span className="min-w-0 truncate text-ink/90">{summary.headline}</span>
          <ChevronRight size={12} className={cn('shrink-0 text-faint transition-transform', open && 'rotate-90')} />
        </button>
        {onReview ? (
          <button
            type="button"
            onClick={onReview}
            className="min-h-7 shrink-0 cursor-pointer rounded-md px-2 text-[11.5px] text-dim transition-colors hover:bg-hover/55 hover:text-ink"
          >
            Review
          </button>
        ) : null}
      </div>
      {summary.next ? <p className="mt-0.5 pl-[22px] text-[11.5px] text-faint">{summary.next}</p> : null}
      {open ? (
        <div className="mt-1.5 ml-[7px] space-y-0.5 border-l border-line/70 pl-3 text-[11.5px] text-dim">
          {summary.files.map((f) => (
            <div key={f.file} className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 truncate font-mono text-[11px] text-ink/85">{f.file}</span>
              <span className="shrink-0 text-faint tabular-nums">{f.edits} edit{f.edits === 1 ? '' : 's'}</span>
            </div>
          ))}
          {summary.checks.length ? summary.checks.map((c, i) => (
            <div key={`${i}-${c.command}`} className="flex min-w-0 items-center gap-1.5">
              {c.ok ? <Check size={11} className="shrink-0 text-moss" /> : <X size={11} className="shrink-0 text-rust" />}
              <span className="min-w-0 truncate font-mono text-[11px]">{c.command}</span>
              <span className={cn('shrink-0', c.ok ? 'text-faint' : 'text-rust')}>{c.ok ? 'passed' : 'failed'}</span>
            </div>
          )) : <div className="text-faint">No build or test ran during this run.</div>}
        </div>
      ) : null}
    </div>
  );
}

function ActivityGroup({ kindOf, calls }: { kindOf: 'edit' | 'explore'; calls: ToolCallEntry[] }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const files = new Set<string>();
  calls.forEach((c) => { const f = fileOf(c.input); if (f) files.add(f); });
  const running = calls.some((c) => c.status === 'running');
  const failed = calls.some((c) => c.status === 'error');
  const nested = !!calls[0].parentId;
  const settled = useJustFinished(running);

  const label = failed
    ? `${calls.filter(c => c.status === 'error').length} failed attempt${calls.filter(c => c.status === 'error').length === 1 ? '' : 's'} · ${calls.filter(c => c.status === 'success').length} succeeded`
    : running ? `${calls.length} operation${calls.length === 1 ? '' : 's'} in progress`
    : kindOf === 'edit'
    ? `Edited ${files.size || calls.length} file${(files.size || calls.length) === 1 ? '' : 's'} · ${calls.length} edit${calls.length === 1 ? '' : 's'}`
    : `Explored ${files.size || calls.length} ${files.size ? 'file' : 'location'}${(files.size || calls.length) === 1 ? '' : 's'}`;

  return (
    <div className={cn('reading-column mx-auto', nested && 'pl-[22px]')}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="-ml-1 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[12px] text-dim transition-colors hover:bg-hover/55 hover:text-ink"
      >
        <span className={cn('inline-flex shrink-0', settled && 'status-settle')}>
          {running
            ? <Loader size={12} className="animate-spin text-amber" />
            : failed
              ? <CircleX size={12} className="text-rust" />
              : kindOf === 'edit' ? <Pencil size={12} className="text-moss" /> : <SearchCode size={12} className="text-dim" />}
        </span>
        <span>{label}</span>
        {open ? <ChevronDown size={12} className="text-faint" /> : <ChevronRight size={12} className="text-faint" />}
      </button>
      {open && (
        <div className="mt-1 border-l border-line/70 pl-3">
          {calls.map((c) => <ToolCard key={c.id} call={c} inGroup />)}
        </div>
      )}
    </div>
  );
}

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

function ToolCard({ call, inGroup }: { call: ToolCallEntry; inGroup?: boolean }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const visualStatus = call.status;
  const settled = useJustFinished(visualStatus === 'running');
  const icon =
    visualStatus === 'running' ? <Loader size={13} className="animate-spin text-amber" />
    : visualStatus === 'success' ? <CircleCheck size={13} className="text-moss" />
    : <CircleX size={13} className="text-rust" />;
  const secs = call.endTime
    ? Math.max(0, (new Date(call.endTime).getTime() - new Date(call.startTime).getTime()) / 1000)
    : null;
  const subject = toolSubject(call);
  return (
    <div className={cn(inGroup && 'mb-1.5', !inGroup && 'reading-column mx-auto', !inGroup && call.parentId && 'pl-[22px]')}>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn(
          'group -ml-1 flex min-h-7 w-[calc(100%+4px)] cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px] transition-colors',
          visualStatus === 'error' ? 'text-rust hover:bg-rust/5' : 'text-dim hover:bg-hover/55',
        )}
      >
        <span className={cn('inline-flex shrink-0', settled && 'status-settle')}>{icon}</span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="shrink-0 text-dim">{call.status === 'error' ? `${toolDisplayName(call.toolName)} failed` : call.status === 'running' ? toolDisplayName(call.toolName) : toolVerb(call.toolName)}</span>
          {subject ? <span className="min-w-0 truncate font-mono text-[11px] text-ink/85">{subject}</span> : null}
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
        <div className="anim-fade-up mt-1 ml-4 space-y-1 border-l border-line/70 pl-3">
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
