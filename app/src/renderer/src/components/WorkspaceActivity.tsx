import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, CircleAlert, Clock3, Folder, GitCompareArrows, Play, Timer } from 'lucide-react';
import type { ThreadList } from '../../../shared/threads';
import { workspaceRuns, type WorkspaceGroup, type WorkspaceRun } from '../workspace.activity';
import { Button } from './ui/button';

const SECTIONS = [
  { id: 'attention', title: 'Needs attention', icon: CircleAlert },
  { id: 'active', title: 'In progress', icon: Timer },
  { id: 'recent', title: 'Recent work', icon: Clock3 },
] as const;

const ACTIONS = {
  approval: { label: 'View approval', icon: ArrowUpRight },
  resume: { label: 'Resume', icon: Play },
  review: { label: 'Review', icon: GitCompareArrows },
  open: { label: 'Open chat', icon: ArrowUpRight },
};

export function useWorkspaceThreadList(): ThreadList | null | undefined {
  const [list, setList] = useState<ThreadList | null>();
  useEffect(() => {
    let current = true;
    let receivedUpdate = false;
    const off = window.bimax.threads.onList(next => {
      receivedUpdate = true;
      if (current) setList(next);
    });
    void window.bimax.threads.list().then(initial => {
      if (current && !receivedUpdate) setList(initial);
    }).catch(() => { if (current && !receivedUpdate) setList(null); });
    return () => { current = false; off(); };
  }, []);
  return list;
}

export function WorkspaceActivity({ list, onOpen, compact = false, promotedId, disabled = false }: {
  list: ThreadList | null | undefined;
  onOpen: (entry: WorkspaceRun) => Promise<void>;
  compact?: boolean;
  promotedId?: string;
  disabled?: boolean;
}): React.ReactElement | null {
  const [expanded, setExpanded] = useState<Partial<Record<WorkspaceGroup, boolean>>>({});
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const rows = useMemo(() => workspaceRuns(list?.threads ?? []).filter(row => row.thread.id !== promotedId), [list?.threads, promotedId]);

  async function open(entry: WorkspaceRun): Promise<void> {
    if (disabled || pending.current) return;
    pending.current = true;
    setOpening(entry.thread.id);
    setError('');
    try { await onOpen(entry); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Bimax could not open this run.'); }
    finally { pending.current = false; setOpening(null); }
  }

  const sections = SECTIONS.filter(section => !compact || section.id !== 'recent');
  if (!rows.some(row => !compact || row.group !== 'recent')) {
    if (compact) return null;
    return <p className="rounded-xl border border-line bg-raise/40 px-4 py-4 text-sm text-dim">
      {list === null ? 'Project activity is temporarily unavailable.' : list ? 'Project runs will appear here when you start a task.' : 'Loading project activity…'}
    </p>;
  }

  return <div className="min-w-0 space-y-5" aria-label="Project activity">
    {error && <p role="alert" className="rounded-lg border border-rust/25 bg-rust/10 px-3 py-2 text-sm text-rust [overflow-wrap:anywhere]">{error}</p>}
    {sections.map(({ id, title, icon: Icon }) => {
      const entries = rows.filter(row => row.group === id);
      if (!entries.length) return null;
      const visible = expanded[id] ? entries : entries.slice(0, 6);
      return <section key={id} aria-labelledby={`workspace-${id}`} className="min-w-0">
        <h2 id={`workspace-${id}`} className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-ink">
          <Icon size={15} aria-hidden className={id === 'attention' ? 'text-amber' : 'text-faint'} />
          {title}<span className="text-xs font-normal tabular-nums text-faint">{entries.length}</span>
        </h2>
        <ul className="min-w-0 divide-y divide-line/65 overflow-hidden rounded-xl border border-line bg-raise/45">
          {visible.map(entry => <ActivityRow key={entry.thread.id} entry={entry} opening={opening === entry.thread.id} compact={compact}
            disabled={disabled || opening !== null} onOpen={() => void open(entry)} />)}
        </ul>
        {entries.length > 6 && <Button variant="ghost" size="sm" className="mt-1" aria-expanded={!!expanded[id]}
          onClick={() => setExpanded(value => ({ ...value, [id]: !value[id] }))}>
          {expanded[id] ? 'Show fewer' : `Show ${entries.length - 6} more`}
        </Button>}
      </section>;
    })}
  </div>;
}

function ActivityRow({ entry, opening, disabled, onOpen, compact }: {
  entry: WorkspaceRun; opening: boolean; disabled: boolean; onOpen: () => void; compact: boolean;
}): React.ReactElement {
  const { thread, action, status } = entry;
  const { label, icon: Icon } = ACTIONS[action];
  const folder = thread.root.split('/').filter(Boolean).at(-1) || thread.root;
  return <li className="group grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2.5">
    <div className="min-w-0">
      <div className="truncate text-[13px] font-medium text-ink" title={thread.title}>{thread.title}</div>
      <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 text-[11px] text-dim">
        <span className="inline-flex min-w-0 items-center gap-1" title={thread.root}>
          <Folder size={12} className="shrink-0" aria-hidden /><span className="truncate">{folder}</span>
        </span>
        <span className={entry.group === 'attention' ? 'text-amber' : undefined}>{status}</span>
      </div>
    </div>
    <Button variant={action === 'approval' && !compact ? 'accent' : 'outline'} size="sm" disabled={disabled} aria-busy={opening}
      aria-label={`${label} for ${thread.title} in ${folder}`} onClick={onOpen} className="min-h-8">
      <Icon size={13} aria-hidden />{opening ? 'Opening…' : label}
    </Button>
  </li>;
}
