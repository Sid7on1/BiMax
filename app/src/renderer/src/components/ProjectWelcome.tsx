import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, FolderOpen, History, MessageSquare } from 'lucide-react';
import type { ThreadList, ThreadSummary } from '../../../shared/threads';
import { BrandMark } from './BrandMark';

function projectName(project: string): string {
  return project.split('/').filter(Boolean).pop() || project;
}

function parentPath(project: string): string {
  const parts = project.split('/').filter(Boolean);
  return parts.length > 1 ? `/${parts.slice(0, -1).join('/')}` : project;
}

/**
 * First-run / no-project experience. Bimax used to silently boot against $HOME, which looked
 * superficially usable but broke Git, graph, genome, and project-scoped memory. This gate makes
 * workspace selection an explicit product decision and provides a fast path back to recent work.
 */
export function ProjectWelcome(): React.ReactElement {
  const [recents, setRecents] = useState<string[]>([]);
  const [opening, setOpening] = useState<string | 'picker' | null>(null);
  const [error, setError] = useState('');
  const [interrupted, setInterrupted] = useState<ThreadSummary[]>([]);

  useEffect(() => {
    let live = true;
    void window.bimax.recentProjects()
      .then((projects) => { if (live) setRecents(projects); })
      .catch(() => { if (live) setRecents([]); });
    return () => { live = false; };
  }, []);

  // The ⌘2 bar's shortcut, which can be changed from the menu bar (backlog N14).
  const [shortcut, setShortcut] = useState({ label: '⌘2', available: true });
  useEffect(() => {
    let live = true;
    let receivedUpdate = false;
    const adopt = (list: ThreadList): void => {
      if (!live) return;
      setShortcut({ label: list.shortcut ?? '⌘2', available: list.shortcutAvailable });
      setInterrupted(list.threads.filter(thread =>
        thread.origin === 'project' && thread.status === 'stopped' && thread.outcome === 'interrupted'));
    };
    const off = window.bimax.threads.onList(list => { receivedUpdate = true; adopt(list); });
    void window.bimax.threads.list().then(list => { if (!receivedUpdate) adopt(list); }).catch(() => undefined);
    return () => { live = false; off(); };
  }, []);

  const visibleRecents = useMemo(() => recents.slice(0, 6), [recents]);

  // Threads live in the sidebar, which only exists once a project is open: this is the way in from here (backlog N14).
  const startTask = async (): Promise<void> => {
    setOpening('task');
    setError('');
    try {
      await window.bimax.threads.startInFolder();
    } catch {
      setError('Bimax could not open the ⌘2 bar. Try again.');
    } finally {
      setOpening(null);
    }
  };

  const chooseFolder = async (): Promise<void> => {
    setOpening('picker');
    setError('');
    try {
      await window.bimax.pickFolder();
    } catch {
      setError('Bimax could not open the project picker. Try again.');
    } finally {
      setOpening(null);
    }
  };

  const openRecent = async (project: string): Promise<void> => {
    setOpening(project);
    setError('');
    try {
      const opened = await window.bimax.openProject(project);
      if (!opened) {
        setRecents((items) => items.filter((item) => item !== project));
        setError('That project is no longer available. Choose its new location.');
      }
    } catch {
      setError('Bimax could not open that project.');
    } finally {
      setOpening(null);
    }
  };

  const resumeInterrupted = async (id: string): Promise<void> => {
    setOpening(id);
    setError('');
    try {
      if (!await window.bimax.threads.start(id)) setError('Bimax could not resume that conversation.');
    } catch {
      setError('Bimax could not resume that conversation.');
    } finally {
      setOpening(null);
    }
  };

  return (
    <main className="project-welcome home-canvas relative flex min-h-0 flex-1 overflow-y-auto">
      <div className="workspace-home-content">
        <div className="anim-fade-up flex items-center gap-3">
          <BrandMark className="text-[13px]" />
          <span className="text-xs font-medium tracking-[0.12em] text-faint uppercase">Welcome to BiMAX</span>
        </div>
        {/* Fix list item 20: "Great work starts here" could have headed any tool. What Bimax does that is
            its own is the evidence — the diff, the commands it ran, whether its check passed — so the
            welcome says that, and says only what the product does today. */}
        <h1 className="anim-fade-up font-display mt-4 max-w-[650px] text-[40px] leading-[1.06] font-semibold tracking-[-0.04em] text-ink" style={{ animationDelay: '50ms' }}>
          Work you can verify.
        </h1>
        <p className="anim-fade-up mt-4 max-w-[620px] text-[14px] leading-relaxed text-dim" style={{ animationDelay: '90ms' }}>
          Bimax changes your project, runs its checks, and shows you exactly what changed and whether it passed. Open a project to begin.
        </p>

        <div className="anim-fade-up mt-8 flex flex-wrap gap-2.5" style={{ animationDelay: '130ms' }}>
          <button
            onClick={() => void chooseFolder()}
            disabled={opening !== null}
            className="flex cursor-pointer items-center gap-2 rounded-xl bg-ember px-4 py-2.5 text-[13px] font-semibold text-bg shadow-[0_10px_28px_rgba(0,0,0,0.16)] transition hover:-translate-y-0.5 hover:bg-ember-bright disabled:cursor-wait disabled:opacity-60"
          >
            <FolderOpen size={16} />
            {opening === 'picker' ? 'Opening…' : 'Open project'}
          </button>
          <span className="flex items-center px-1 text-xs text-faint">or press ⌘O anywhere</span>
        </div>

        <div className="anim-fade-up mt-3 flex flex-wrap items-center gap-2.5" style={{ animationDelay: '150ms' }}>
          <button
            onClick={() => void startTask()}
            disabled={opening !== null}
            className="flex cursor-pointer items-center gap-2 rounded-xl border border-line bg-raise/55 px-4 py-2.5 text-[13px] font-medium text-ink transition hover:-translate-y-0.5 hover:bg-hover disabled:cursor-wait disabled:opacity-60"
          >
            <MessageSquare size={16} />
            {opening === 'task' ? 'Choosing a folder…' : 'Start a task in a folder'}
          </button>
          {!shortcut.available && (
            <span className="flex items-center px-1 text-xs text-faint">
              {shortcut.label} is used by another app. Choose another shortcut from Bimax in the menu bar.
            </span>
          )}
        </div>
        {shortcut.available && <QuickBarLesson shortcut={shortcut.label} />}
        <p className="anim-fade-up mt-2 max-w-[620px] text-xs leading-relaxed text-faint" style={{ animationDelay: '170ms' }}>
          For everyday work in any folder, like sorting Downloads or renaming photos. A task asks before it changes anything.
        </p>

        {error && (
          <div className="anim-fade-up mt-4 max-w-[620px] rounded-lg border border-rust/30 bg-rust/10 px-3 py-2 text-xs text-rust">
            {error}
          </div>
        )}

        {interrupted.length > 0 && (
          <section aria-label="Interrupted conversations" className="mt-8">
            <h2 className="mb-3 text-sm font-medium text-ink">Interrupted conversations</h2>
            <ul className="max-h-48 space-y-2 overflow-y-auto">
              {interrupted.map(thread => (
                <li key={thread.id}>
                  <button
                    type="button"
                    disabled={opening !== null}
                    onClick={() => void resumeInterrupted(thread.id)}
                    className="flex w-full items-center gap-3 rounded-xl border border-line bg-raise/55 px-4 py-3 text-left hover:border-ember/35 disabled:opacity-60"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">{thread.title}</span>
                      <span className="block truncate text-xs text-faint">{thread.root}</span>
                    </span>
                    <span className="text-xs text-ember">Resume</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="anim-fade-up mt-12" style={{ animationDelay: '180ms' }}>
          <div className="mb-3 flex items-center gap-2 text-[11px] font-medium tracking-[0.1em] text-faint uppercase">
            <History size={13} /> Recent projects
          </div>
          {visibleRecents.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {visibleRecents.map((project, index) => (
                <button
                  key={project}
                  onClick={() => void openRecent(project)}
                  disabled={opening !== null}
                  className="anim-fade-up group flex min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-line bg-raise/55 px-4 py-3 text-left transition hover:border-ember/35 hover:bg-hover disabled:cursor-wait disabled:opacity-60"
                  style={{ animationDelay: `${210 + index * 35}ms` }}
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-ember/15 bg-ember/10 text-ember">
                    <FolderOpen size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-ink">{projectName(project)}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-faint">{parentPath(project)}</span>
                  </span>
                  <ArrowRight size={14} className="shrink-0 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ember" />
                </button>
              ))}
            </div>
          ) : (
            <div className="max-w-[620px] rounded-xl border border-dashed border-line bg-raise/30 px-4 py-4 text-xs leading-relaxed text-faint">
              Your recent projects will appear here after you open the first one.
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

const LESSON_KEY = 'bimax:lesson:quick-bar';

function lessonLearned(): boolean {
  try { return localStorage.getItem(LESSON_KEY) === 'done'; } catch { return false; }
}

/**
 * Teaching ⌘2 by doing it (fix list item 21).
 *
 * The ⌘2 bar is the app's core loop and a learned behaviour, and the welcome screen taught it with a
 * grey hint line nobody acts on. This asks for the key press and watches for the bar to open (main
 * broadcasts `threads:quick-shown`); the moment it does, the lesson is done — it says so once and does
 * not come back. "Not now" dismisses it for good as well.
 */
export function QuickBarLesson({ shortcut, initial }: { shortcut: string; initial?: 'waiting' | 'learned' }): React.ReactElement | null {
  const [state, setState] = useState<'waiting' | 'learned' | 'dismissed'>(() => initial ?? (lessonLearned() ? 'dismissed' : 'waiting'));
  useEffect(() => {
    if (state !== 'waiting') return undefined;
    return window.bimax.threads.onQuickShown?.(() => {
      try { localStorage.setItem(LESSON_KEY, 'done'); } catch { /* shown again next time: harmless */ }
      setState('learned');
    });
  }, [state]);
  if (state === 'dismissed') return null;
  return (
    <div className="quick-lesson anim-fade-up mt-4 flex max-w-[620px] items-center gap-3 rounded-xl px-4 py-3" role="status" aria-live="polite" style={{ animationDelay: '160ms' }}>
      {state === 'learned' ? (
        <>
          <Check size={16} className="shrink-0 text-moss" aria-hidden />
          <span className="min-w-0 flex-1 text-[12.5px] text-ink">
            That’s the {shortcut} bar. It opens over any app, in the folder you are looking at. Esc puts it away.
          </span>
        </>
      ) : (
        <>
          <kbd className="glass-key shrink-0 rounded-md px-2 py-1 text-[13px] text-ink">{shortcut}</kbd>
          <span className="min-w-0 flex-1 text-[12.5px] text-dim">
            <span className="text-ink">Try it now: press {shortcut}.</span> It opens a task bar from any app — no need to come back here.
          </span>
          <button
            type="button"
            onClick={() => { try { localStorage.setItem(LESSON_KEY, 'done'); } catch { /* ignore */ } setState('dismissed'); }}
            className="shrink-0 cursor-pointer rounded-md px-2 py-1 text-[11px] text-faint hover:bg-hover hover:text-ink"
          >
            Not now
          </button>
        </>
      )}
    </div>
  );
}
