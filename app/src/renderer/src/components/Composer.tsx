import { CONTEXT_DEPTHS, type ContextDepth } from '../protocol';
import { depthOptions } from '../context.options';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp, AudioLines, Square, FunctionSquare, FileText, Shield, Zap, LoaderCircle,
  ChevronDown, ChevronUp, ChevronRight, Plus, X, CornerDownRight, Folder, GitBranch, AtSign, SquareSlash as SlashSquare,
} from 'lucide-react';
import { CompletionItem, ControlsMsg, UiSnapshot } from '../protocol';
import { cn } from '../lib/cn';
import { FileTile, type Attachment } from './FileTile';
import { MicButton } from './MicButton';
import { useDictation } from '../useDictation';
import { BASIC_VOICE_TIP, talkIsStatus, talkLine, useTalk } from '../useTalk';
import { Button } from './ui/button';
import { SeedMenu, SeedMenuItem, SeedMenuSeparator } from './ui/morph/SeedMenu';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import type { SupervisorStatus } from '../global';
import {
  emptyDraft, readDraft, saveDraft, composeMessage, mentionAt, replaceMention,
  completionInsert, slashCommand, commandPrefix, readHistory, pushHistory,
  shouldAttachPaste, pastedFileName, CLIPBOARD_IMAGE_TYPES, CONTEXT_VERBS, COMPOSER_MAX_HEIGHT, composerOverflow,
  approvalLevel, type ComposerDraft,
} from '../composer.model';

/**
 * Shared task composer for the main project chat.
 */

const APPROVAL_OPTIONS = [
  { id: 'ask', level: 'ask', short: 'Ask me first', label: 'Ask before changes', desc: 'Review each file edit before it applies.' },
  { id: 'auto', level: 'auto', short: 'Approvals', label: 'Work automatically in this project', desc: 'Create files and make precise edits. Ask before deletes, overwrites and commands that may change or share data.' },
  { id: 'turbo', level: 'turbo', short: 'Turbo', label: 'Turbo', desc: 'Allow local edits and overwrites. Ask before deletion or possible data sharing.' },
  { id: 'plan', level: 'readOnly', short: 'Read-only', label: 'Read-only', desc: 'Inspect files and propose changes without applying edits.' },
  { id: 'full', level: 'unattended', short: 'Unattended', label: 'Unattended', desc: 'Skip diff previews and the Governor budget. Project safety checks still apply.' },
] as const;

const WORK_STYLES = [
  { id: 'general', label: 'Balanced' },
  { id: 'explore', label: 'Research only' },
  { id: 'sketch', label: 'Plan first' },
  { id: 'code', label: 'Build and verify' },
  { id: 'beast', label: 'Parallel team' },
] as const;

type WorkStyle = typeof WORK_STYLES[number]['id'];
type ApprovalChoice = typeof APPROVAL_OPTIONS[number]['id'];
type RulesDraft = { mode: WorkStyle; autonomy: ApprovalChoice };

export function Composer({
  busy, firstMessage, mode, snapshot, streamedChars, completions, project, draftKey = project, branch, threadId,
  contextDepth, onDepthChange, onSubmit, onInterrupt, onControls, onCommand, onQuery, onIngest, onClearCompletions, onOpenModels, runtime,
}: {
  busy: boolean;
  firstMessage?: boolean;
  mode: string;
  /** Absolute path used to scope composer context and saved drafts. */
  project: string;
  draftKey?: string;
  threadId?: string;
  branch: string | null;
  snapshot: UiSnapshot | null;
  streamedChars: number;
  completions: CompletionItem[];
  onSubmit: (threadId: string | undefined, inputId: string, text: string, engineText: string) => Promise<void>;
  onInterrupt: () => void;
  onControls: (controls: Omit<ControlsMsg, 't'>) => void;
  onCommand: (cmd: string) => void;
  onQuery: (text: string) => void;
  /** Read an attached file into the Composer immediately. */
  onIngest: (filePath: string) => Promise<{ ok: boolean; chunks: number; reason: string }>;
  onClearCompletions: () => void;
  /** Opens the model window. Configuration never goes through the transcript. */
  onOpenModels: () => void;
  contextDepth?: ContextDepth;
  onDepthChange?: (next: ContextDepth) => Promise<void>;
  runtime: SupervisorStatus | null;
}): React.ReactElement {
  const [savingDepth, setSavingDepth] = useState(false);
  const [depthError, setDepthError] = useState(false);
  const [draft, setDraft] = useState<ComposerDraft>(() => readDraft(draftKey));
  const [queued, setQueued] = useState<{ draft: ComposerDraft; attachments: Attachment[] } | null>(null);
  const text = draft.text;
  const setText = (value: string | ((previous: string) => string)): void => {
    if (sendingRef.current) return;
    setSendError('');
    setDraft(current => ({ output: current.output, text: typeof value === 'function' ? value(current.text) : value }));
  };
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState('');
  const [sendError, setSendError] = useState(draft.inputId ? 'Retry this draft to finish sending.' : '');
  const [sel, setSel] = useState(0);
  const [caret, setCaret] = useState(0);
  // What the pill last sent. Only an engine too old to report its gates is described by this; a current
  // one is read from the snapshot (`approvalLevel`), so a remount can no longer make the pill lie.
  const [permission, setPermission] = useState<'ask' | 'auto' | 'turbo'>('ask');
  const [rulesDraft, setRulesDraft] = useState<RulesDraft | null>(null);
  const permissionTrigger = useId();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pickingFiles, setPickingFiles] = useState(false);
  const pickingFilesRef = useRef(false);
  const [dropDepth, setDropDepth] = useState(0);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  const historyRef = useRef<string[]>(readHistory(draftKey));
  const histIdxRef = useRef(-1);
  const mounted = useRef(true);
  const draftEpoch = useRef(0);
  const ingestJobs = useRef(new Map<string, symbol>());
  const submissionLock = useRef(false);
  const activeMention = mentionAt(text, caret);
  // Typing `/` asks for commands; typing `@` asks for context. Command suggestions used to be
  // filtered out of this list unconditionally and `onCommand` was never called, so every slash
  // command the engine offers was unreachable from the one input the product points people at.
  const activeCommand = commandPrefix(text, caret);
  const visibleCompletions = [
    ...completions,
  ]
    .filter(item => (activeCommand !== null ? item.kind === 'command' : item.kind !== 'command'))
    .slice(0, 8);
  const showDropdown = (!!activeMention || activeCommand !== null) && visibleCompletions.length > 0;
  const activeMode = WORK_STYLES.find(style => style.id === mode.toLowerCase()) ?? WORK_STYLES[0];
  const readOnlyMode = ['PLAN', 'EXPLORE', 'SKETCH'].includes((mode || '').toUpperCase());
  const engineLevel = approvalLevel(snapshot?.approvals);
  const level = engineLevel ?? (readOnlyMode ? 'readOnly' : permission);
  const activeApproval = APPROVAL_OPTIONS.find(option => option.level === level) ?? APPROVAL_OPTIONS[0];
  const modelLabel = shortModel(snapshot?.models.coding);
  const modelTitle = snapshot?.models.coding ?? 'Choose a model';
  const ctxPct = snapshot && snapshot.contextWindow > 0
    ? Math.min(100, Math.round(((snapshot.tokensBaseline + streamedChars / 4) / snapshot.contextWindow) * 100)) : null;
  const available = runtime?.phase === 'ready' || runtime?.phase === 'degraded';
  // The host can save an ordinary message and queue that conversation's worker.
  const canSendMessage = available || Boolean(threadId);
  const unread = attachments.some(a => a.state !== 'read');
  const pendingCommand = attachments.length ? null : slashCommand(text);
  const submissionAvailable = pendingCommand ? available : canSendMessage;
  const queuedAvailable = canSendMessage;
  const canSubmit = !!text.trim() && submissionAvailable && !unread && !queued && !sending && !(busy && sendError);
  const canSendHeld = Boolean(queued && queuedAvailable && !busy && !sending);
  const holding = busy && !pendingCommand && !queued && !sendError;
  const action = sending ? 'Sending…' : sendError ? 'Retry send' : queued ? 'Send now'
    : pendingCommand ? 'Run command' : holding ? 'Hold' : 'Send';

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearTimeout(debounceRef.current); ingestJobs.current.clear(); };
  }, []);
  useEffect(() => { setSaved(saveDraft(draftKey, draft)); }, [draftKey, draft]);
  useEffect(() => { setSel(0); }, [completions]);
  useEffect(() => { submissionLock.current = false; }, [text, busy, available]);

  // Explicit task navigation resets the composer through its keyed parent. An automatic engine
  // restore in this conversation keeps its draft. An explicit clear discards that draft.
  useEffect(() => window.bimax.onMessage?.((msg, sourceThreadId) => {
    if (sourceThreadId !== threadId) return;
    if (msg.t !== 'event' || msg.name !== 'clear') return;
    draftEpoch.current++;
    ingestJobs.current.clear();
    setQueued(null); setAttachments([]); setDraft(emptyDraft()); setError(''); setSendError('');
    // History survives a task boundary. Clearing the transcript resets the ENGINE's context; what
    // the person typed is theirs, and ↑ after New Task is how a similar request gets restarted.
    historyRef.current = readHistory(draftKey); histIdxRef.current = -1;
    onClearCompletions();
  }), [onClearCompletions, draftKey, threadId]);

  useEffect(() => {
    const insert = (event: Event): void => {
      const value = String((event as CustomEvent).detail ?? '');
      if (!value || sendingRef.current || queued) return;
      setQueued(null);
      setText(current => current ? `${current.trimEnd()} ${value}` : value);
      taRef.current?.focus();
    };
    window.addEventListener('bimax:compose-insert', insert);
    return () => window.removeEventListener('bimax:compose-insert', insert);
  }, [queued]);
  // The field is as tall as its text, up to a cap, and scrolls only past the cap — never for the
  // placeholder (composer.model.ts, `composerOverflow`). Refitted when the text changes AND when the
  // column's width does: narrowing the chat panel rewraps the same text onto more lines.
  const fitField = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    const full = ta.scrollHeight;
    const maxHeight = Math.min(COMPOSER_MAX_HEIGHT, Math.floor(window.innerHeight * 0.28));
    ta.style.height = Math.min(full, maxHeight) + 'px';
    ta.style.overflowY = composerOverflow(ta.value, full, maxHeight);
  }, []);
  useLayoutEffect(fitField, [text, fitField]);
  useEffect(() => {
    const ta = taRef.current;
    if (!ta || typeof ResizeObserver === 'undefined') return undefined;
    let width = ta.clientWidth;
    // Width only: fitting writes the HEIGHT, so reacting to every resize would observe its own write.
    const observer = new ResizeObserver(() => {
      if (ta.clientWidth === width) return;
      width = ta.clientWidth;
      fitField();
    });
    observer.observe(ta);
    window.addEventListener('resize', fitField);
    return () => { observer.disconnect(); window.removeEventListener('resize', fitField); };
  }, [fitField]);

  const queryAt = (value: string, position: number): void => {
    setCaret(position);
    clearTimeout(debounceRef.current);
    onClearCompletions();
    if (!available) return;
    const command = commandPrefix(value, position);
    const mention = command === null ? mentionAt(value, position) : null;
    const request = command ?? mention?.query;
    if (request !== undefined) debounceRef.current = setTimeout(() => onQuery(request), 120);
  };
  const change = (value: string, position = value.length): void => {
    setText(value); setError(''); histIdxRef.current = -1;
    queryAt(value, position);
  };
  const send = async (next: ComposerDraft, files: Attachment[]): Promise<boolean> => {
    if (sendingRef.current) return false;
    const epoch = draftEpoch.current;
    const inputId = draft.inputId ?? crypto.randomUUID();
    const submitted = { ...next, inputId };
    sendingRef.current = true; setSending(true); setSendError('');
    // Retain the same identity across an IPC retry or a visit to another conversation.
    setDraft(submitted);
    setSaved(saveDraft(draftKey, submitted));
    try {
      const message = composeMessage(next, files.map(file => file.path));
      const display = composeMessage(next) + (files.length ? `\n\nAttached: ${files.map(f => f.name).join(', ')}` : '');
      await onSubmit(threadId, inputId, display, message);
      if (readDraft(draftKey).inputId === inputId) saveDraft(draftKey, emptyDraft());
      const history = pushHistory(draftKey, next.text);
      if (!mounted.current || draftEpoch.current !== epoch) return true;
      historyRef.current = history;
      onClearCompletions();
      window.dispatchEvent(new CustomEvent('bimax:chat-message-accepted', { detail: threadId }));
      return true;
    } catch (error) {
      if (mounted.current && draftEpoch.current === epoch) {
        setSendError((error as Error).message || 'Bimax could not accept your message. Your draft is still here.');
      }
      return false;
    } finally { sendingRef.current = false; if (mounted.current) setSending(false); }
  };
  const submit = async (): Promise<void> => {
    if (!canSubmit || submissionLock.current) return;
    submissionLock.current = true;
    // A slash command is an instruction to the application, not a turn for the model. It runs now
    // — including mid-task, which is the whole point of `/clear` and `/model` — and is never held
    // back for review the way a follow-up message is.
    if (pendingCommand) {
      onCommand(pendingCommand);
      historyRef.current = pushHistory(draftKey, pendingCommand);
      histIdxRef.current = -1;
      setDraft(emptyDraft());
      onClearCompletions();
      submissionLock.current = false;
      return;
    }
    if (busy) {
      // This is a reviewable follow-up, never silently replayed after a crash or a task switch.
      setQueued({ draft: { ...draft }, attachments: [...attachments] });
      return;
    }
    const epoch = draftEpoch.current;
    if (!await send(draft, attachments)) { submissionLock.current = false; return; }
    if (!mounted.current || draftEpoch.current !== epoch) return;
    setDraft(emptyDraft()); setAttachments([]);
    ingestJobs.current.clear(); histIdxRef.current = -1;
  };
  const sendQueued = async (): Promise<void> => {
    if (!queued || busy || !queuedAvailable || submissionLock.current) return;
    submissionLock.current = true;
    const epoch = draftEpoch.current;
    if (await send(queued.draft, queued.attachments)) {
      if (!mounted.current || draftEpoch.current !== epoch) return;
      setQueued(null); setDraft(emptyDraft()); setAttachments([]);
    } else submissionLock.current = false;
  };
  const focusCaret = (position: number): void => {
    requestAnimationFrame(() => { taRef.current?.focus(); taRef.current?.setSelectionRange(position, position); });
  };
  const accept = (item?: CompletionItem): void => {
    if (!item || item.disabled) return;
    if (item.kind === 'command') {
      // `commandPrefix` only matches when everything before the caret IS the command name, so the
      // command replaces exactly that and whatever the user typed after the caret is preserved.
      const name = item.value.trim();
      const next = `${name} ${text.slice(caret).replace(/^ /, '')}`;
      setText(next); setCaret(name.length + 1); onClearCompletions();
      focusCaret(name.length + 1);
      return;
    }
    const result = replaceMention(text, caret, completionInsert(item));
    setText(result.text); setCaret(result.caret); onClearCompletions();
    focusCaret(result.caret);
  };
  const ingest = (path: string): void => {
    if (!available || queued) return;
    const job = Symbol(path);
    ingestJobs.current.set(path, job);
    setAttachments(current => current.map(a => a.path === path ? { ...a, state: 'reading', reason: '' } : a));
    void onIngest(path).then(result => {
      if (!mounted.current || ingestJobs.current.get(path) !== job) return;
      setAttachments(current => current.map(a => a.path === path
        ? { ...a, state: result.ok ? 'read' : 'failed', chunks: result.chunks, reason: result.reason } : a));
    }).catch(() => {
      if (!mounted.current || ingestJobs.current.get(path) !== job) return;
      setAttachments(current => current.map(a => a.path === path ? { ...a, state: 'failed', reason: 'Could not read this file' } : a));
    });
  };
  const addPaths = (paths: string[]): void => {
    if (sendingRef.current) return;
    if (!available || queued) { setError('Wait until Bimax is ready, then attach your files.'); return; }
    const usable = [...new Set(paths.filter(Boolean))].filter(path => !ingestJobs.current.has(path));
    if (!usable.length) return;
    setDraft(current => ({ text: current.text, output: current.output }));
    setSendError('');
    setAttachments(current => [...current, ...usable.map(path => ({ path, name: path.split('/').pop() || path, size: 0, state: 'reading' as const }))]);
    usable.forEach(ingest);
  };
  const removeAttachment = (path: string): void => {
    if (queued || sendingRef.current) return;
    setDraft(current => ({ text: current.text, output: current.output }));
    setSendError('');
    ingestJobs.current.delete(path);
    setAttachments(current => current.filter(a => a.path !== path));
  };
  const attach = async (): Promise<void> => {
    if (pickingFilesRef.current) return;
    pickingFilesRef.current = true;
    setPickingFiles(true);
    try {
      const paths = await window.bimax.pickFiles();
      if (mounted.current && paths.length) addPaths(paths);
    } catch {
      if (mounted.current) setError('The file picker could not open. Try again.');
    } finally {
      pickingFilesRef.current = false;
      if (mounted.current) {
        setPickingFiles(false);
        taRef.current?.focus();
      }
    }
  };
  const onDragOver = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = available && !queued ? 'copy' : 'none';
  };
  const onDragEnter = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes('Files') || !available || queued) return;
    e.preventDefault(); setDropDepth(d => d + 1);
  };
  const onDragLeave = (): void => setDropDepth(d => Math.max(0, d - 1));
  const onDrop = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); setDropDepth(0);
    const paths = Array.from(e.dataTransfer.files).map(file => window.bimax.pathForFile(file));
    if (paths.some(path => !path)) setError('Some dropped files have no local path. Save them locally and attach again.');
    addPaths(paths);
  };

  /**
   * Paste.
   *
   * A screenshot on the clipboard is a File with no path (`pathForFile` returns ''), and a pasted
   * log is not a file at all — so before this, the composer's only sources of context were the
   * picker and drag-and-drop, and pasting a screenshot into the prompt did nothing whatsoever.
   * Clipboard bytes are written out by main and then take exactly the same route a dropped file
   * takes: attached, read at attach time, and blocking send until they have actually been read.
   */
  const insertAtCaret = (value: string): void => {
    // Read the LIVE field, not the render-time `text`: this runs after an await, and someone who
    // kept typing while the clipboard was being written out must not have that typing overwritten.
    const ta = taRef.current;
    if (!ta) { setText(current => current + value); return; }
    const start = ta.selectionStart;
    const next = ta.value.slice(0, start) + value + ta.value.slice(ta.selectionEnd);
    change(next, start + value.length);
    focusCaret(start + value.length);
  };
  const stashBytes = async (name: string, bytes: Uint8Array): Promise<string> => {
    // Optional on the bridge: a renderer can run against an older packaged main process, and the
    // caller must be able to say what it could not do rather than throw on a keystroke.
    const stash = window.bimax.stashPaste;
    if (!stash) return '';
    return stash(name, bytes).catch(() => '');
  };
  const onPaste = (e: React.ClipboardEvent): void => {
    if (queued) return;
    const files = Array.from(e.clipboardData.files ?? []);
    if (files.length) {
      e.preventDefault();
      if (!available) { setError('Wait until Bimax is ready, then paste again.'); return; }
      void (async () => {
        const paths: string[] = [];
        const refused: string[] = [];
        for (const file of files) {
          const onDisk = window.bimax.pathForFile(file);
          if (onDisk) { paths.push(onDisk); continue; }
          const extension = CLIPBOARD_IMAGE_TYPES[file.type];
          if (!extension) { refused.push(file.type || 'unknown type'); continue; }
          const stashed = await stashBytes(
            pastedFileName('image', new Date(), extension),
            new Uint8Array(await file.arrayBuffer()),
          );
          if (stashed) paths.push(stashed); else refused.push(file.name || 'pasted image');
        }
        if (!mounted.current) return;
        // Never silent: a paste that produced no attachment has to say so, or the user believes
        // the screenshot is in the prompt and asks a question about something nothing can see.
        if (refused.length) setError(`Could not attach ${refused.join(', ')}. Save it to a file and attach it instead.`);
        if (paths.length) addPaths(paths);
      })();
      return;
    }
    const pasted = e.clipboardData.getData('text/plain');
    if (!shouldAttachPaste(pasted) || !available) return;
    e.preventDefault();
    void (async () => {
      const stashed = await stashBytes(pastedFileName('text'), new TextEncoder().encode(pasted));
      if (!mounted.current) return;
      // A failed stash must not eat the clipboard: the text goes into the prompt as it would have.
      if (stashed) addPaths([stashed]); else insertAtCaret(pasted);
    })();
  };

  // Dictation: the mic button or hold right ⌥; words land at the cursor as they are heard (useDictation.ts).
  const dictation = useDictation({
    get: () => ({ text: taRef.current?.value ?? text, caret: taRef.current?.selectionStart ?? text.length }),
    set: (value, caret) => { setText(value); requestAnimationFrame(() => taRef.current?.setSelectionRange(caret, caret)); },
  });
  // Talk mode: a spoken conversation with this project. It listens, answers out loud, and listens again (useTalk.ts).
  const talk = useTalk();

  const keyDown = (e: React.KeyboardEvent): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || pickingFilesRef.current) return;
    // Talking, Esc ends the conversation, and right ⌥ dictation stays off: the microphone is talk mode's.
    if (talk.active && e.key === 'Escape') { e.preventDefault(); talk.end(); return; }
    if (!talk.active && dictation.onKeyDown(e)) { e.preventDefault(); return; }
    // Enter while dictating stops listening (the last words settle); Enter again sends.
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && dictation.state !== 'idle') { e.preventDefault(); dictation.stop(); return; }
    if (showDropdown) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, visibleCompletions.length - 1)); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.metaKey)) {
        e.preventDefault();
        accept(visibleCompletions[sel]);
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); onClearCompletions(); return; }
    }
    // ↑/↓ recall past prompts when the input is empty or already navigating history.
    const hist = historyRef.current;
    if (e.key === 'ArrowUp' && hist.length && (text === '' || histIdxRef.current !== -1)) {
      e.preventDefault();
      histIdxRef.current = histIdxRef.current === -1 ? hist.length - 1 : Math.max(0, histIdxRef.current - 1);
      setText(hist[histIdxRef.current]);
      return;
    }
    if (e.key === 'ArrowDown' && histIdxRef.current !== -1) {
      e.preventDefault();
      histIdxRef.current = histIdxRef.current >= hist.length - 1 ? -1 : histIdxRef.current + 1;
      setText(histIdxRef.current === -1 ? '' : hist[histIdxRef.current]);
      return;
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (!e.shiftKey && !showDropdown))) {
      e.preventDefault();
      if (queued) void sendQueued();
      else void submit();
      return;
    }
    if (e.key === 'Escape' && busy) {
      e.preventDefault();
      onInterrupt();
    }
  };

  return (
    <div className="composer-dock" data-chat-composer data-composer-busy={busy || undefined}>
      {showDropdown && (
        <div id="composer-suggestions" role="listbox" aria-label="Context suggestions" className="absolute bottom-full left-1/2 z-20 mb-1 w-[min(860px,calc(100%-48px))] -translate-x-1/2 overflow-hidden rounded-[10px] border border-line bg-raise shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
          {visibleCompletions.slice(0, 8).map((c, i) => (
            <button
              key={c.value + i}
              id={`composer-option-${i}`}
              role="option"
              aria-selected={i === sel}
              disabled={c.disabled}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setSel(i)}
              onClick={() => accept(c)}
              className={cn(
                'flex w-full cursor-pointer items-baseline gap-2.5 px-3 py-[7px] text-left text-[12.5px]',
                i === sel && 'bg-ember/15',
                c.disabled && 'opacity-40',
              )}
            >
              <span className="w-4 shrink-0 text-ember">
                {/* A context verb arrives as `kind: 'path'` because it rides mid-prompt like one,
                    but `@diff` is not a file and a document icon would say it was. */}
                {c.kind === 'command' ? <SlashSquare size={13} />
                  : CONTEXT_VERBS.includes(c.value) ? <AtSign size={13} />
                    : c.kind === 'symbol' ? <FunctionSquare size={13} /> : <FileText size={13} />}
              </span>
              <span className="font-mono">{c.label}</span>
              <span className="truncate text-faint">{c.disabled ? c.disabledReason || c.desc : c.desc}</span>
            </button>
          ))}
        </div>
      )}

      <div className="composer-column mx-auto">
      <div
        onDragOver={onDragOver}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={cn(
          'launch-console relative min-w-0 border transition-colors',
          dropDepth > 0 && 'border-ember/70',
        )}
      >
        {(sending || sendError || queued) && (
          <div className="composer-delivery">
            {sending ? <p role="status">Sending to Bimax…</p>
              : sendError ? <div role="alert"><strong>Draft retained</strong><p>{sendError}</p></div>
                : <div role="status"><strong>Held for your review</strong>
                  <p>{busy ? 'Send when the current reply finishes.' : 'Ready to send when you are.'}</p></div>}
            {queued && !sending && <Button variant="ghost" size="sm" onClick={() => {
              setQueued(null); submissionLock.current = false; taRef.current?.focus();
            }}>Edit draft</Button>}
          </div>
        )}
        {/*
          * The corpus readout. Two jobs: tell the user what the agent is actually working from, and
          * — the important one — surface what could NOT be read. Silence about a failed attachment
          * is the worst outcome available: the user believes the file was read and acts on an answer
          * that never saw it.
          */}
        {snapshot?.composer && (snapshot.composer.session + snapshot.composer.library) > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-2.5 text-[11px] text-faint">
            <span className="inline-flex items-center gap-1.5">
              <FileText size={11} />
              {snapshot.composer.session + snapshot.composer.library} document
              {snapshot.composer.session + snapshot.composer.library === 1 ? '' : 's'}
              {' · '}
              {snapshot.composer.passages} passage{snapshot.composer.passages === 1 ? '' : 's'}
              {snapshot.composer.facts > 0 && ` · ${snapshot.composer.facts} measurement${snapshot.composer.facts === 1 ? '' : 's'}`}
            </span>
            {snapshot.composer.library > 0 && (
              <span className="text-faint/80">{snapshot.composer.library} in library</span>
            )}
            {!!snapshot.composer.lastIngest?.skipped.length && (
              <span
                className="text-ember"
                title={snapshot.composer.lastIngest.skipped
                  .map((skip) => `${skip.name} — ${skip.reason}`)
                  .join('\n')}
              >
                {snapshot.composer.lastIngest.skipped.length} could not be read
              </span>
            )}
          </div>
        )}

        {dropDepth > 0 && <div className="composer-drop-hint" aria-hidden="true">Drop files to attach</div>}
        {attachments.length > 0 && (
          <div className="composer-attachments flex flex-wrap gap-2 px-4 pt-3">
            {attachments.map((file) => (
              <FileTile key={file.path} file={file} compact locked={!!queued} onRemove={() => removeAttachment(file.path)} onRetry={file.state === 'failed' ? () => ingest(file.path) : undefined} />
            ))}
          </div>
        )}

        {talk.active && (
          <div className="composer-talk-strip flex items-center gap-2.5 px-4 pt-3" role="status" aria-live="polite">
            <span className="talk-orb" data-state={talk.view.state} style={{ '--talk-level': talk.view.level.toFixed(2) } as React.CSSProperties} aria-hidden />
            <span className={cn('min-w-0 flex-1 truncate text-[13px]', talkIsStatus(talk.view) ? 'text-faint' : 'text-ink')}>{talkLine(talk.view)}</span>
            {talk.view.voice ? (
              <span className="shrink-0 text-[11px] text-faint" title={talk.view.voice.quality === 'default' ? BASIC_VOICE_TIP : undefined}>
                {talk.view.voice.name}{talk.view.voice.quality === 'default' ? ' · basic voice' : ''}
              </span>
            ) : null}
            {talk.view.state === 'thinking' || talk.view.state === 'speaking' || talk.view.state === 'waiting' ? (
              <button type="button" onClick={talk.interrupt} title="Stop and listen" className="shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-[11.5px] text-dim transition-colors hover:bg-hover hover:text-ink">Stop</button>
            ) : null}
            <button type="button" onClick={talk.end} title="End the conversation (Esc)" className="shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-[11.5px] text-dim transition-colors hover:bg-hover hover:text-ink">End</button>
          </div>
        )}

        <div className="composer-editor" aria-busy={sending}>
          <textarea
            ref={taRef}
            rows={1}
            value={text}
            aria-label="Describe what you want Bimax to do"
            data-bimax-composer=""
            placeholder={busy ? 'Write a follow-up…' : firstMessage ? 'Describe what happens and what you expected…' : 'Message Bimax…'}
            readOnly={!!queued || sending}
            aria-describedby="composer-help"
            aria-controls={showDropdown ? 'composer-suggestions' : undefined}
            aria-expanded={showDropdown}
            aria-autocomplete="list"
            aria-activedescendant={showDropdown ? `composer-option-${sel}` : undefined}
            onChange={(e) => change(e.target.value, e.target.selectionStart)}
            onSelect={e => { const position = e.currentTarget.selectionStart; if (position !== caret) queryAt(text, position); }}
            onKeyDown={keyDown}
            onPaste={onPaste}
            className="composer-input min-w-0 flex-1 resize-none overflow-y-hidden border-none bg-transparent font-display text-[14.5px] leading-relaxed outline-none placeholder:text-faint"
          />
        </div>

        {dictation.error ? <p role="status" className="px-4 pb-1 text-[11px] text-amber">{dictation.error}</p> : null}
        {talk.error ? <p role="status" className="px-4 pb-1 text-[11px] text-amber">{talk.error}</p> : null}
        {depthError && <p role="alert" className="px-4 pb-1 text-[11px] text-amber">Couldn’t save the context mode. Try again.</p>}
        <div className="composer-toolbar">
          <button
            type="button"
            title="Attach files"
            aria-label="Attach files"
            disabled={!available || !!queued || sending || pickingFiles}
            onClick={() => void attach()}
            className="composer-attach flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-faint transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
          >
            <Plus size={17} aria-hidden />
          </button>

          <SeedMenu
            label="Approvals" className="composer-morph"
            triggerId={permissionTrigger}
            width={315}
            trigger={(open) => <ComposerPill open={open} icon={level === 'turbo' ? <Zap size={13} className="text-orange-500" /> : <Shield size={13} />}
              tone={level === 'turbo' ? 'turbo' : 'default'} label={activeApproval.short} title={activeApproval.label} />}
          >
            {(close) => (
              <>
                {[APPROVAL_OPTIONS[0], APPROVAL_OPTIONS[1], APPROVAL_OPTIONS[2]].map((option) => (
                  <SeedMenuItem
                    key={option.id}
                    checked={option.id === activeApproval.id}
                    label={option.id === 'turbo' ? <span className="text-orange-500 font-semibold">Turbo</span> : option.label}
                    desc={option.id === 'turbo' ? 'Asks for deletion or possible data sharing' : undefined}
                    trailing={option.id === 'turbo' ? <Zap size={15} className="text-orange-500" aria-hidden /> : undefined}
                    onClick={() => {
                      onControls({ autonomy: option.id });
                      setPermission(option.id);
                      close();
                    }}
                  />
                ))}
                <SeedMenuSeparator />
                <SeedMenuItem label="Custom rules…" trailing={<ChevronRight size={13} aria-hidden />}
                  onClick={() => {
                    close();
                    setRulesDraft({ mode: activeMode.id, autonomy: activeApproval.id });
                  }} />
              </>
            )}
          </SeedMenu>

          <span className="flex-1" />

          {/* Context only speaks up once it is worth knowing. A meter pinned at 8% all day is
              furniture; one that appears at 60% is a warning. */}
          {ctxPct !== null && ctxPct >= 60 && (
            <span
              className={cn('composer-context shrink-0 text-[10px] tabular-nums', ctxPct >= 85 ? 'text-rust' : 'text-amber')}
              title={`Context ~${ctxPct}% of ${snapshot!.contextWindow.toLocaleString()} tokens`}
            >
              {ctxPct}%<span className="composer-pill-label"> context</span>
            </span>
          )}

          <button type="button" aria-label={`Choose model, ${modelLabel}`} aria-haspopup="dialog" title={modelTitle}
            className="composer-model focus-visible:outline-2 focus-visible:outline-ember" onClick={onOpenModels}>
            <span>{modelLabel}</span><ChevronDown size={12} aria-hidden />
          </button>
          {contextDepth && onDepthChange && (
            <SeedMenu label={`Context mode, ${depthOptions[contextDepth][0]}`} width={284}
              triggerClassName="composer-model composer-depth"
              trigger={() => <><span>{depthOptions[contextDepth][0]}</span>
                {savingDepth ? <LoaderCircle size={12} className="animate-spin" /> : <ChevronDown size={12} />}</>}>
              {close => <>{CONTEXT_DEPTHS.map(value => (
                <SeedMenuItem key={value} label={depthOptions[value][0]} desc={depthOptions[value][1]}
                  checked={value === contextDepth} disabled={savingDepth}
                  onClick={() => {
                    close();
                    setDepthError(false);
                    if (value === contextDepth) return;
                    setSavingDepth(true);
                    void onDepthChange(value).catch(() => setDepthError(true)).finally(() => setSavingDepth(false));
                  }} />
              ))}</>}
            </SeedMenu>
          )}
          <div className="composer-voice">
            <MicButton dictation={dictation} disabled={!!queued || sending || talk.active} className="composer-icon" />
            {dictation.available && <button type="button" className="composer-icon composer-talk" aria-pressed={talk.active}
              aria-label={talk.active ? 'End talk' : 'Talk'} title={talk.active ? 'End the conversation (Esc)' : 'Talk with Bimax'}
              disabled={sending || !!queued} onMouseDown={event => event.preventDefault()}
              onClick={() => talk.active ? talk.end() : talk.start()}>
              {talk.active ? <X size={16} aria-hidden /> : <AudioLines size={16} aria-hidden />}
            </button>}
          </div>
          {busy && (
            <Button variant="ghost" size="icon" className="composer-stop ml-1 size-8 shrink-0 rounded-full" aria-label="Stop current task" title="Stop current task" onClick={onInterrupt}>
              <Square size={11} fill="currentColor" />
            </Button>
          )}
          <Button variant="accent" size="sm" className={cn('composer-send h-8 shrink-0 gap-1.5 px-2.5', action === 'Send' && 'composer-send--standard')}
            aria-label={action === 'Send' ? 'Send message' : action === 'Hold' ? 'Hold next message for review' : action}
            title={unread ? 'Wait for files to finish reading, or retry/remove failed files'
              : pendingCommand ? `Run ${pendingCommand.split(/\s/)[0]} now`
                : holding ? 'Hold next message for review' : action}
            disabled={queued ? !canSendHeld : !canSubmit} onClick={queued ? sendQueued : submit}>
            {sending ? <LoaderCircle className="motion-safe:animate-spin" size={14} aria-hidden />
              : holding ? <CornerDownRight size={14} aria-hidden /> : <ArrowUp size={16} strokeWidth={2.4} aria-hidden />}
            {action !== 'Send' && <span aria-hidden="true" className="composer-action-label">{action}</span>}
          </Button>
        </div>
      </div>
        {/* The permanent "Enter to send · ⇧⏎ new line · @ context · / commands" line is gone from
            the screen, but NOT from the accessibility tree: every one of those four affordances is
            discoverable by typing the character, which is no help at all to someone who cannot see
            the result. It stays as the textarea's description, read on focus and rendered nowhere.

            What is still drawn is only the three things that are actual state — a blocked send, a
            slash command about to run instead of a message, and drafts not persisting — and the row
            is absent entirely when none of them is true, rather than sitting there empty. */}
        <span id="composer-help" className="sr-only">Enter to send · ⇧⏎ new line · @ context · / commands</span>
        {(unread || pendingCommand || !saved) && (
          <div className="mt-2 flex flex-wrap justify-between gap-x-3 gap-y-1 px-2 text-[11px] text-faint [overflow-wrap:anywhere]">
            {unread ? <span>Files must finish reading. Retry or remove any failed files.</span>
              : pendingCommand ? <span>Enter runs ${pendingCommand.split(/\s/)[0]}.</span> : null}
            {!saved && <span className="text-amber">Draft storage unavailable. Keep this window open.</span>}
          </div>
        )}
        {error && <p role="alert" className="mt-2 px-2 text-[12px] text-rust [overflow-wrap:anywhere]">{error}</p>}
      </div>
      <Dialog open={rulesDraft !== null} onOpenChange={open => { if (!open) setRulesDraft(null); }}>
        <DialogContent className="approval-rules-dialog" onCloseAutoFocus={event => {
          event.preventDefault();
          document.getElementById(permissionTrigger)?.focus();
        }}>
          <div className="space-y-1.5">
            <DialogTitle className="text-[17px] font-semibold">Custom rules</DialogTitle>
            <DialogDescription className="text-[12px] text-dim">Apply to this conversation.</DialogDescription>
          </div>
          {rulesDraft && (
            <form className="grid gap-4" onSubmit={event => {
              event.preventDefault();
              if (rulesDraft.mode !== activeMode.id || rulesDraft.autonomy !== activeApproval.id) onControls(rulesDraft);
              if (rulesDraft.autonomy === 'ask' || rulesDraft.autonomy === 'auto' || rulesDraft.autonomy === 'turbo') setPermission(rulesDraft.autonomy);
              setRulesDraft(null);
            }}>
              <label className="approval-rules-style">
                <span>Work style</span>
                <select value={rulesDraft.mode} onChange={event => {
                  const next = event.target.value as WorkStyle;
                  setRulesDraft({ mode: next, autonomy: next === 'explore' || next === 'sketch' ? 'plan' : rulesDraft.autonomy });
                }}>
                  {WORK_STYLES.map(style => <option key={style.id} value={style.id}>{style.label}</option>)}
                </select>
              </label>
              <fieldset className="min-w-0">
                <legend className="mb-1.5 text-[12px] font-semibold">Approvals</legend>
                {APPROVAL_OPTIONS.map(option => (
                  <label key={option.id} className="approval-rules-choice">
                    <input type="radio" name="approval" value={option.id} checked={rulesDraft.autonomy === option.id}
                      onChange={() => setRulesDraft({
                        mode: option.id !== 'plan' && (rulesDraft.mode === 'explore' || rulesDraft.mode === 'sketch') ? 'general' : rulesDraft.mode,
                        autonomy: option.id,
                      })} />
                    <span>
                      <span className={cn('block font-medium', option.id === 'turbo' && 'text-orange-500')}>{option.label}</span>
                      <span className="block text-[11.5px] leading-snug text-dim">{option.desc}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setRulesDraft(null)}>Cancel</Button>
                <Button type="submit" variant="accent" size="sm">Apply rules</Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * The composer strip's control shape — and, since the model menu became a Seed Morph, the shape a
 * surface has to grow out of.
 *
 * Exported so the Motion Lab can seed a real morph from the real control rather than from a copy of
 * its classes: the seed's corner radius and box are measured off this element, so a harness that
 * reproduced the markup would be verifying its own reproduction.
 */
export function ComposerPill({
  open, icon, label, mono = false, tone = 'default', title, testId,
}: {
  open: boolean;
  icon?: React.ReactNode;
  label: string;
  mono?: boolean;
  tone?: 'default' | 'mac' | 'turbo';
  title?: string;
  testId?: string;
}): React.ReactElement {
  return (
    <span
      title={title}
      data-bimax-pill={testId}
      className={cn(
        // `min-w-0 overflow-hidden`: the toolbar lets every control shrink before it wraps, and a pill that
        // could not shrink with it painted its chevron over the send button in a ~240px chat column.
        'flex min-w-0 max-w-[190px] items-center gap-1.5 overflow-hidden rounded-xl px-2.5 py-1.5 text-[10.5px] transition-colors',
        tone === 'turbo' ? 'bg-orange-500/10 text-orange-500' : open ? 'bg-ember/12 text-ember'
          : tone === 'mac' ? 'bg-amber/10 text-amber' : 'text-dim hover:bg-hover hover:text-ink',
      )}
    >
      {icon ? <span className={open ? 'text-ember' : 'text-faint'}>{icon}</span> : null}
      <span className={cn('composer-pill-label truncate', mono && 'font-mono text-[9.5px]')}>{label}</span>
      <ChevronUp size={9} className={cn('composer-pill-chevron shrink-0 text-faint transition-transform', open && 'rotate-180')} />
    </span>
  );
}

function shortModel(id?: string): string {
  if (!id) return 'Model';
  const tail = (id.split('/').pop() || id)
    .replace(/[:@].*$/, '')
    .replace(/-(preview|latest|instruct|chat)$/i, '')
    .replace(/-\d{6,8}$/, '');
  if (tail.length <= 18) return tail;
  // Cut at a separator so the label reads as a name — `nemotron-3.5…`, never `nemotron-3.5-lightnin…`.
  const cut = tail.slice(0, 18);
  const seam = Math.max(cut.lastIndexOf('-'), cut.lastIndexOf('.'));
  return (seam > 7 ? cut.slice(0, seam) : cut) + '…';
}
