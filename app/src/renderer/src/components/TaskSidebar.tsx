import React, { useCallback, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, PenLine, LayoutGrid, Search } from 'lucide-react';
import { ThreadsList } from './ThreadsList';
import { PaneDots } from './PaneDots';
import { cn } from '../lib/cn';
import type { ThreadSummary } from '../../../shared/threads';
import { hasProjectDraft, projectChatTitle } from '../project.chats';

const SIDEBAR_PAGES = [{ id: 'home', label: 'Home' }, { id: 'threads', label: 'Threads' }] as const;

/**
 * The left panel: navigation, and only navigation.
 *
 * Two rules produced this shape.
 *
 * *Nothing here reports state.* The previous panel carried a status orb, a branch/architecture
 * string, live counts, an "active" flag and a machine-health strip — six live readings in the one
 * surface whose job is to move you somewhere. Each of those facts already has a home next to the
 * evidence it describes (`TaskHeader`, the inspector lanes, Settings), so a second copy here
 * could only ever be a copy that disagrees. The single exception is the attention marker on
 * Permissions, which is a *destination* cue — it says where to go, not what is happening.
 *
 * *Features live in named, collapsible groups.* The old panel ran out of room because every feature
 * was a top-level row, so each new one made the panel longer and the whole list harder to scan.
 * Groups fix the scaling problem: a new feature is one entry in `GROUPS` below, and it costs the
 * user nothing until they open the group it belongs to. Collapse state persists per group.
 */

interface NavItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  /** Keyboard shortcut, rendered as an engraved keycap. */
  keys?: string;
  onSelect: () => void;
  /** Draws the attention marker — a destination worth visiting, never a live metric. */
  marked?: boolean;
}

interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

/** Collapse state outlives the session: a group the user closed stays closed on the next launch. */
function useCollapsed(id: string, initial: boolean): [boolean, () => void] {
  const key = `bimax:sidebar:${id}`;
  const [open, setOpen] = useState(() => {
    const saved = localStorage.getItem(key);
    return saved === null ? initial : saved === 'open';
  });
  // The write happens here rather than inside the state updater: an updater must be pure, and
  // React re-invokes it (twice, under StrictMode) whenever it likes.
  const toggle = useCallback(() => {
    const next = !open;
    localStorage.setItem(key, next ? 'open' : 'closed');
    setOpen(next);
  }, [key, open]);
  return [open, toggle];
}

export function TaskSidebar({
  chats,
  activeChatId,
  onNewTask,
  onOpenWorkspace,
  workspaceOpen,
  onOpenChat,
  onBrowseChats,
  onOpenSearch,
  peek = false,
}: {
  chats: ThreadSummary[];
  activeChatId?: string;
  onNewTask: () => void;
  onOpenWorkspace?: () => void;
  workspaceOpen?: boolean;
  onOpenChat: (id: string) => void;
  onBrowseChats: () => void;
  onOpenSearch?: () => void;
  peek?: boolean;
}): React.ReactElement {
  const active = chats.find(chat => chat.id === activeChatId);
  const saved = chats.filter(chat => chat.id !== activeChatId && (!chat.empty || hasProjectDraft(chat)));
  const visibleRecents = (active ? [active, ...saved] : saved).slice(0, 8);
  const [page, setPage] = useState<'home' | 'threads'>('home');
  const pageContent = useRef<HTMLDivElement>(null);

  const groups: NavGroup[] = [
  ];


  return (
    <nav
      /* No `glass-lens`. That pseudo-element paints an 8px ring of
         `backdrop-filter: brightness(1.12)` around the surface — a lens rim, which is right for a
         floating rounded panel and wrong for a flush, full-height, square-edged one: it renders as a
         bright frame down the join. This panel is edge-to-edge now, so it takes the material without
         the ring. */
      className="sidebar-shell flex h-full min-h-0 flex-col select-none text-[13px] text-dim"
      aria-label="Navigation"
    >
      <div className="sidebar-header flex h-11 shrink-0 items-center gap-2 pr-2">
        <span className="sidebar-title shrink-0 text-[13.5px] font-semibold tracking-[-0.01em] text-ink">Bimax</span>
        <span className={cn('h-full flex-1', !peek && 'drag-region')} />
        {onOpenSearch && (
          <button type="button" className="no-drag workbench-tool ml-auto shrink-0"
            aria-label="Search everything" title="Search everything (⌘K)" onClick={onOpenSearch}>
            <Search size={15} aria-hidden />
          </button>
        )}
      </div>
      <div className="pane-page-viewport">
        <div ref={pageContent} className="pane-page-content">
          {/* --- The one thing you do most ------------------------------------------------------ */}
          {page === 'home' && <div className="space-y-1 px-3 pb-2">
            <button
              onClick={onNewTask}
              className="glass-pill flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-semibold text-ink focus-visible:outline-2 focus-visible:outline-ember"
            >
              <PenLine size={15} />
              <span className="flex-1 text-left">New</span>
              <Keycap>⌘N</Keycap>
            </button>
            {onOpenWorkspace && <button type="button" onClick={onOpenWorkspace} aria-current={workspaceOpen ? 'page' : undefined}
              className={cn('glass-row flex min-h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-ember',
                workspaceOpen ? 'bg-hover text-ink' : 'text-dim hover:text-ink')}>
              <LayoutGrid size={14} aria-hidden />
              <span className="flex-1">Workspace</span>
              <kbd className="sidebar-shortcut text-[10px] text-faint" aria-hidden>⌘⇧H</kbd>
            </button>}
          </div>}

          {/* --- Everything else, grouped ------------------------------------------------------- */}
          <div className="quiet-scrollbar min-h-0 flex-1 space-y-0.5 overflow-y-auto px-3 py-2">
            {page === 'threads' ? <section aria-label="Threads">
              <h2 className="px-2.5 pb-2 font-semibold text-ink">Threads</h2>
              <ThreadsList />
            </section> : <Section id="recents" label="Recents" defaultOpen>
              {visibleRecents.length === 0 && <p className="px-2.5 py-1.5 text-[12px] text-faint">Nothing yet</p>}
              {visibleRecents.map(chat => (
                <button
                  key={chat.id}
                  onClick={() => onOpenChat(chat.id)}
                  data-active={chat.id === activeChatId || undefined}
                  className="glass-row group flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-ember data-[active]:font-medium data-[active]:text-ink"
                >
                  <span className="min-w-0 flex-1 truncate" title={projectChatTitle(chat)}>{projectChatTitle(chat)}</span>
                </button>
              ))}
              <button type="button" onClick={onBrowseChats}
                className="glass-row flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-ember">
                Browse chats <ArrowRight size={12} aria-hidden />
              </button>
            </Section>}

            {groups.map((group) => (
              <section key={group.id} className="pt-1.5">
                <p className="px-2.5 py-1 text-[10.5px] font-semibold tracking-[0.09em] text-faint uppercase">
                  {group.label}
                </p>
                <div className="mt-0.5 space-y-px">
                  {group.items.map((item) => <NavRow key={item.id} item={item} />)}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
      <PaneDots label="Sidebar pages" pages={SIDEBAR_PAGES} current={page} onSelect={setPage}
        contentRef={pageContent} />

    </nav>
  );
}

/** One navigation row, as the groups draw it. */
function NavRow({ item }: { item: NavItem }): React.ReactElement {
  return (
    <button
      onClick={item.onSelect}
      className="glass-row flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-ember"
    >
      {/* `dim`, not `faint`. Icons are NON-TEXT, so the floor they answer to is 3:1 (WCAG 1.4.11),
          not 4.5:1 — and `faint` only just clears it: measured 4.54:1 in moonlight but 3.12:1 in
          starlight against the solid surface, and the glass-contrast checker puts this same band at
          ~2.1:1 in starlight over windowed glass. So in the light theme these icons were under the
          floor whenever the sidebar was actually translucent.
          This is also as far as "macOS 27 restores colour to sidebar icons" can sensibly be taken
          here: the palette is achromatic on purpose — `--color-ember` and `--color-amber` are greys
          — and the sidebar has no destination taxonomy for a hue to encode. Inventing per-item
          colours would be decoration carrying no information. Undraining them is the real intent. */}
      <span className="shrink-0 text-dim">{item.icon}</span>
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.marked && (
        <span
          role="img"
          aria-label="needs attention"
          title="Needs attention"
          className="size-1.5 shrink-0 rounded-full bg-ember shadow-[0_0_6px_var(--color-ember)]"
        />
      )}
      {item.keys && <Keycap>{item.keys}</Keycap>}
    </button>
  );
}

/**
 * A collapsible group. The heading is the control — a separate chevron button would give the same
 * action two hit targets in a panel whose whole point is that rows are unambiguous.
 */
function Section({
  id, label, defaultOpen, children,
}: {
  id: string;
  label: string;
  defaultOpen: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const [open, toggle] = useCollapsed(id, defaultOpen);
  const bodyId = `sidebar-section-${id}`;
  return (
    <section className="pt-1.5 first:pt-0">
      <button
        onClick={toggle}
        aria-expanded={open}
        aria-controls={bodyId}
        className="glass-row flex min-h-6 w-full cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-left text-[10.5px] font-semibold tracking-[0.09em] text-faint uppercase hover:text-dim focus-visible:outline-2 focus-visible:outline-ember"
      >
        <ChevronRight
          size={11}
          className={cn('shrink-0 transition-transform duration-200', open ? 'rotate-90' : 'rotate-0')}
        />
        {label}
      </button>
      {open && (
        <div id={bodyId} className="mt-0.5 space-y-px">
          {children}
        </div>
      )}
    </section>
  );
}

function Keycap({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <span className="sidebar-shortcut glass-key shrink-0 rounded-[5px] px-1.5 py-px text-[9.5px] leading-[15px] tracking-tight">
      {children}
    </span>
  );
}
