import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, MessageSquare, Search, Trash2 } from 'lucide-react';
import type { ProjectHistory, ThreadBinUndo, ThreadSummary } from '../../../shared/threads';
import type { SessionMetaRecord } from '../global';
import { hasProjectDraft, projectChatTitle } from '../project.chats';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function chatDate(time: number): string {
  return Number.isFinite(time) ? dateFormat.format(time) : '';
}

function legacyTitle(session: SessionMetaRecord): string {
  const title = session.summary?.trim() || session.title.trim();
  return title && title !== '(no messages yet)' && title.toLowerCase() !== 'untitled' ? title : '';
}

export function GalleryView({
  project, chats, undoBin, archiveCount, onOpenChat, onResume, onBack,
}: {
  project: string;
  chats: ThreadSummary[];
  undoBin?: ThreadBinUndo;
  archiveCount?: number;
  onOpenChat: (id: string) => Promise<void>;
  onResume: (id: string) => void;
  onBack: () => void;
}): React.ReactElement {
  const [legacySessions, setLegacySessions] = useState<SessionMetaRecord[] | null>();
  const [artifactOwners, setArtifactOwners] = useState<ReadonlySet<string> | null>();
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [removal, setRemoval] = useState<{ id: string; title: string; legacy: boolean; archived?: boolean; sessionId?: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [removed, setRemoved] = useState<typeof removal>(null);

  const deleteChat = async (): Promise<void> => {
    if (!removal || pending) return;
    setPending(true);
    setError('');
    try {
      const result = await window.bimax.threads.binProjectChat(project, removal.id, removal.legacy, removal.archived);
      if (!result.ok) throw new Error(result.error || 'Could not move the chat to the Bin.');
      const session = removal.legacy ? removal.id : removal.sessionId;
      if (session) setLegacySessions(rows => rows?.filter(row => row.id !== session) ?? rows);
      setRemoved(removal);
      setRefresh(n => n + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not move the chat to the Bin.');
    } finally {
      setRemoval(null);
      setPending(false);
    }
  };

  const undoRemoval = async (): Promise<void> => {
    if (!undoBin || pending) return;
    setPending(true);
    setError('');
    try {
      const result = await window.bimax.threads.undoBin(undoBin.id);
      if (!result.ok) throw new Error(result.error || 'Could not restore the chat.');
      setRemoved(null);
      setRefresh(n => n + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not restore the chat.');
    } finally { setPending(false); }
  };

  useEffect(() => {
    let cancelled = false;
    void window.bimax.sessionsMeta().then(rows => {
      if (!cancelled) setLegacySessions(rows);
    }, () => { if (!cancelled) setLegacySessions(null); });
    void window.bimax.outputs?.list().then(outputs => {
      if (!cancelled) setArtifactOwners(new Set(outputs.map(output => output.ownerThreadId)));
    }, () => { if (!cancelled) setArtifactOwners(null); });
    return () => { cancelled = true; };
  }, [project]);

  const q = search.trim().toLocaleLowerCase();
  const [result, setResult] = useState<{ key: string; value: ProjectHistory | null }>();
  const [refresh, setRefresh] = useState(0);
  const key = JSON.stringify([project, q, archiveCount, refresh, chats.map(c => [c.id, c.lastMessageAt, c.title, c.status])]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void window.bimax.threads.projectHistory(project, q).then(value => {
        if (live) setResult({ key, value });
      }, () => { if (live) setResult({ key, value: null }); });
    }, q ? 150 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [key, project, q]);
  const history = result?.key === key ? result.value : undefined;
  const ids = new Set(history?.current);
  const archived = history?.archived.filter(item => !chats.some(chat => chat.id === item.id)) ?? [];
  async function restore(id: string) {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const restored = await window.bimax.threads.unarchive(id, project);
      if (!restored?.ok) throw new Error(restored?.error || 'Could not restore the chat.');
      setRefresh(n => n + 1);
      await onOpenChat(id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not restore the chat.');
    } finally { setPending(false); }
  }

  const matches = (text: string): boolean => text.toLocaleLowerCase().includes(q);
  const projectName = project.split('/').filter(Boolean).at(-1);
  const visibleChats = chats.filter(chat => (matches(projectChatTitle(chat)) || ids.has(chat.id))
    && (!chat.empty || hasProjectDraft(chat) || artifactOwners === null || artifactOwners?.has(chat.id)))
    .sort((a, b) => (b.lastMessageAt ?? b.updatedAt) - (a.lastMessageAt ?? a.updatedAt));
  const linked = new Set([...chats.map(chat => chat.sessionId), ...(history?.linked ?? [])]);
  const olderChats = (history ? legacySessions ?? [] : []).filter(session => session.id && !linked.has(session.id) && (legacyTitle(session) || session.messageCount > 0));
  const visibleOlder = olderChats.filter(session => matches(legacyTitle(session) || 'Chat without a title') || matches(chatDate(Date.parse(session.startedAt))));

  return (
    <main className="quiet-scrollbar min-h-0 flex-1 overflow-y-auto" aria-labelledby="chat-library-heading">
      <div className="mx-auto max-w-3xl px-4 pb-8 pt-4 sm:px-7">
        <button type="button" onClick={onBack}
          className="inline-flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-xs text-dim hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ember">
          <ArrowLeft size={14} aria-hidden /> Back to chat
        </button>
        <h1 id="chat-library-heading" className="mt-3 text-2xl font-semibold tracking-tight text-ink">Browse chats</h1>
        <p className="mt-1 truncate text-sm text-dim" title={project}>{projectName}</p>

        <label className="mt-5 flex items-center gap-2 rounded-lg border border-line bg-raise px-3 py-2.5">
          <Search size={15} className="shrink-0 text-faint" aria-hidden />
          <input ref={searchRef} autoFocus value={search} onChange={event => setSearch(event.target.value)} aria-label="Search chats"
            maxLength={200} placeholder="Search titles and messages" className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-faint" />
        </label>

        {error && <p role="alert" className="mt-3 text-sm text-rust">{error}</p>}
        {removed && <div role="status" className="mt-3 flex items-center justify-between gap-2 text-xs text-dim">
          <span className="min-w-0 truncate">Moved “{removed.title}” to the Bin.</span>
          {!removed.legacy && undoBin?.id === removed.id
            && <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => void undoRemoval()}>Undo</Button>}
        </div>}

        {visibleChats.length > 0 && <ul className="mt-4 divide-y divide-line/65 overflow-hidden rounded-lg border border-line">
          {visibleChats.map(chat => <li key={chat.id}>
            <ChatRow title={projectChatTitle(chat)} time={chat.lastMessageAt || chat.updatedAt} onOpen={() => void onOpenChat(chat.id)}
              onDelete={() => setRemoval({ id: chat.id, title: projectChatTitle(chat), legacy: false, sessionId: chat.sessionId })} />
          </li>)}
        </ul>}

        {history === undefined && <p role="status" className="mt-4 text-sm text-dim">Searching saved chats…</p>}
        {history === null && <p role="alert" className="mt-4 text-sm text-rust">Could not search saved chats. <button onClick={() => setRefresh(n => n + 1)}>Retry</button></p>}
        {!!history?.skipped && <p role="status" className="mt-4 text-sm text-dim">Some archived chats could not be read.</p>}
        {archived.length > 0 && <section aria-labelledby="archive-heading" className="mt-6">
          <h2 id="archive-heading" className="mb-2 text-sm font-semibold text-ink">Archived chats</h2>
          <ul className="divide-y divide-line/65 overflow-hidden rounded-lg border border-line">
            {archived.map(chat => <li key={chat.id}>
              <ChatRow title={projectChatTitle(chat)} time={chat.lastMessageAt || chat.updatedAt} detail="Restore and open"
                disabled={pending} onOpen={() => void restore(chat.id)}
                onDelete={() => setRemoval({ id: chat.id, title: projectChatTitle(chat), legacy: false, archived: true, sessionId: chat.sessionId })} />
            </li>)}
          </ul>
        </section>}

        {visibleOlder.length > 0 && <section aria-labelledby="older-chats-heading" className="mt-6">
          <h2 id="older-chats-heading" className="mb-2 text-sm font-semibold text-ink">Older sessions</h2>
          <ul className="divide-y divide-line/65 overflow-hidden rounded-lg border border-line">
            {visibleOlder.map(session => <li key={session.id}>
              <ChatRow title={legacyTitle(session) || 'Chat without a title'} time={Date.parse(session.startedAt)}
                detail={`${session.messageCount} message${session.messageCount === 1 ? '' : 's'}`}
                onOpen={() => onResume(session.id)} onExport={() => window.bimax.sessionExportMenu(session.id)}
                onDelete={() => setRemoval({ id: session.id, title: legacyTitle(session) || 'Chat without a title', legacy: true })} />
            </li>)}
          </ul>
        </section>}

        {legacySessions === undefined && <p role="status" className="mt-4 text-sm text-dim">Loading older sessions…</p>}
        {legacySessions === null && <p role="status" className="mt-4 text-sm text-dim">Could not load older sessions.</p>}
        {history && !archived.length && legacySessions && !visibleChats.length && !visibleOlder.length && <p className="mt-4 text-sm text-dim">
          {q ? 'No chats match this search.' : 'No saved chats in this project yet.'}
        </p>}
      </div>
      <Dialog open={removal !== null} onOpenChange={open => { if (!open && !pending) setRemoval(null); }}>
        <DialogContent locked={pending} className="approval-rules-dialog" onCloseAutoFocus={event => {
          event.preventDefault();
          searchRef.current?.focus();
        }}>
          <DialogTitle className="text-base font-semibold">Delete chat?</DialogTitle>
          <DialogDescription className="mt-2 break-words text-sm text-dim">Move “{removal?.title}” to the Bin.</DialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setRemoval(null)}>Cancel</Button>
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void deleteChat()}>Move to Bin</Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}

function ChatRow({ title, time, detail, disabled, onOpen, onExport, onDelete }: {
  title: string;
  time: number;
  detail?: string;
  disabled?: boolean;
  onOpen: () => void;
  onExport?: () => void;
  onDelete: () => void;
}): React.ReactElement {
  const date = chatDate(time);
  return <div className="group flex min-w-0 items-center gap-1 px-1.5 hover:bg-hover/55">
    <button type="button" disabled={disabled} onClick={onOpen}
    onContextMenu={onExport ? event => { event.preventDefault(); onExport(); } : undefined}
    className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-1.5 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ember">
    <MessageSquare size={15} aria-hidden className="shrink-0 text-faint" />
    <span className="min-w-0">
      <span className="block truncate text-[13px] font-medium text-ink" title={title}>{title}</span>
      {(date || detail) && <span className="block text-[11px] tabular-nums text-dim">{[date, detail].filter(Boolean).join(' · ')}</span>}
    </span>
    </button>
    <button type="button" disabled={disabled} aria-label={`Delete ${title}`} title="Delete chat" onClick={onDelete}
      className="workbench-tool mr-1 shrink-0 text-faint hover:text-rust focus-visible:outline-2 focus-visible:outline-ember">
      <Trash2 size={14} aria-hidden />
    </button>
  </div>;
}
