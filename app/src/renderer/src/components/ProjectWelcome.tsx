import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Folder, FolderOpen, GitFork, KeyRound, LayoutGrid, Settings2 } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { workspaceRuns, type WorkspaceRun } from '../workspace.activity';
import type { ThreadList } from '../../../shared/threads';
import { Button } from './ui/button';

function projectName(project: string): string {
  return project.split('/').filter(Boolean).at(-1) || project;
}

function parentPath(project: string): string {
  return project.slice(0, project.lastIndexOf('/')) || '/';
}

export function ProjectWelcome({ list, onOpenRun, onOpenWorkspace, onOpenSettings, onOpenProviders, scrollPosition }: {
  list: ThreadList | null | undefined;
  onOpenRun: (entry: WorkspaceRun) => Promise<void>;
  onOpenWorkspace: () => void;
  onOpenSettings: () => void;
  onOpenProviders: () => void;
  scrollPosition: React.MutableRefObject<number>;
}): React.ReactElement {
  const [recents, setRecents] = useState<string[] | null>();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const canvas = useRef<HTMLElement>(null);
  const originalScroll = useRef(scrollPosition.current);
  const scrollRestored = useRef(originalScroll.current === 0);
  const primaryButton = useRef<HTMLButtonElement>(null);
  const runs = workspaceRuns(list?.threads ?? []).filter(run => !unavailable.includes(run.thread.id));
  const recent = recents?.[0];
  const continuing = runs.find(run => run.action === 'approval')
    ?? runs.find(run => run.action === 'resume')
    ?? runs.find(run => run.action === 'review' && run.group === 'attention')
    ?? runs.find(run => run.group === 'active')
    ?? runs.find(run => run.group === 'attention');
  const primaryLabel = continuing?.action === 'approval' ? 'Review approval'
    : continuing?.action === 'resume' ? 'Resume mission'
      : continuing?.group === 'active' ? 'View run'
        : continuing?.group === 'attention' ? continuing.action === 'review' ? 'Open Tool calls' : 'Open chat'
          : recent ? 'Continue project' : 'Open project';

  useEffect(() => {
    let live = true;
    heading.current?.focus({ preventScroll: true });
    void window.bimax.recentProjects()
      .then(projects => { if (live) setRecents(projects); })
      .catch(() => { if (live) setRecents(null); });
    return () => { live = false; };
  }, []);

  useLayoutEffect(() => {
    if (scrollRestored.current || !canvas.current || recents === undefined) return;
    canvas.current.scrollTop = originalScroll.current;
    scrollRestored.current = true;
  }, [recents]);

  async function open(key: string, action: () => Promise<void>, failure: string, trigger: HTMLButtonElement): Promise<void> {
    if (pending.current) return;
    pending.current = true;
    setOpening(key);
    setError('');
    try { await action(); }
    catch { setError(failure); }
    finally {
      pending.current = false;
      setOpening(null);
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) {
          (trigger.isConnected ? trigger : primaryButton.current)?.focus({ preventScroll: true });
        }
      });
    }
  }

  async function chooseProject(): Promise<void> {
    await window.bimax.pickFolder();
  }

  async function openRecent(project: string): Promise<void> {
    if (await window.bimax.openProject(project, true)) return;
    setRecents(items => items?.filter(item => item !== project));
    setError(`Bimax could not find ${project}. Choose Open project to locate the folder.`);
  }

  async function advance(): Promise<void> {
    if (!continuing) { await (recent ? openRecent(recent) : chooseProject()); return; }
    try { await onOpenRun(continuing); }
    catch {
      setUnavailable(ids => [...ids, continuing.thread.id]);
      if (continuing.thread.root === recent) setRecents(items => items?.filter(item => item !== recent));
      setError(`Bimax could not open ${continuing.thread.root}. Choose Open project or find the saved chat in Workspace.`);
    }
  }

  const project = continuing?.thread.root ?? recent;
  const otherProjects = recents?.filter(folder => folder !== project);
  const recentName = project ? projectName(project) : undefined;
  return (
    <main ref={canvas} className="project-welcome home-canvas min-h-0 flex-1 overflow-y-auto" aria-labelledby="welcome-heading"
      onScroll={event => { if (scrollRestored.current) scrollPosition.current = event.currentTarget.scrollTop; }}>
      <div className="welcome-layout">
        <header className="welcome-top">
          <BrandMark className="text-lg" />
          <nav className="welcome-links" aria-label="Welcome navigation">
            <Button variant="ghost" size="sm" onClick={onOpenWorkspace} disabled={opening !== null}>
              <LayoutGrid size={15} aria-hidden /> Workspace
            </Button>
            <Button variant="ghost" size="sm" onClick={onOpenSettings}>
              <Settings2 size={15} aria-hidden /> Settings
            </Button>
          </nav>
        </header>

        <section className="welcome-hero" data-empty={!project || undefined} aria-labelledby="welcome-heading">
          <div className="min-w-0">
            <h1 id="welcome-heading" ref={heading} tabIndex={-1}>{recentName ?? 'Welcome to Bimax'}</h1>
            {continuing && <p className="welcome-intro">{continuing.status} · {continuing.thread.title}</p>}
            {project && !continuing && <p className="welcome-intro" title={project}>{parentPath(project)}</p>}
            {!project && <p className="welcome-intro">Open a project folder to start a chat. You can describe a problem without knowing which files to change.</p>}
          </div>
          <div className="welcome-actions">
            <Button ref={primaryButton} variant="accent" size="lg" className="welcome-action-primary" disabled={opening !== null}
              aria-busy={opening === "primary"} onClick={event => void open("primary", advance,
                "Bimax could not open the project. Try again.", event.currentTarget)}>
              {project ? <ArrowRight size={16} aria-hidden /> : <FolderOpen size={17} aria-hidden />}
              {opening === "primary" ? "Opening…" : primaryLabel}
            </Button>
            {project ? <Button variant="ghost" onClick={event => void open("picker", chooseProject,
              "Bimax could not open the project picker. Try again.", event.currentTarget)} disabled={opening !== null}>Open project</Button>
              : <Button variant="ghost" onClick={onOpenProviders} disabled={opening !== null}><KeyRound size={15} aria-hidden /> Set up a model</Button>}
          </div>
        </section>

        {project && project === recent && !continuing && <div className="welcome-isolation">
          <div><strong>Work in an isolated copy</strong><p>Start from the last commit in a separate Git checkout.</p></div>
          <Button variant="outline" size="sm" disabled={opening !== null} onClick={event => void open('isolated', async () => {
            const result = await window.bimax.openIsolatedProject(project);
            if (!result.ok) setError(result.error ?? 'Bimax could not open the isolated copy.');
          }, 'Bimax could not open the isolated copy.', event.currentTarget)}><GitFork size={15} aria-hidden />Open isolated copy</Button>
        </div>}

        {error && <p role="alert" className="mt-4 text-sm text-rust [overflow-wrap:anywhere]">{error}</p>}

        {otherProjects?.length ? (
          <section aria-labelledby="welcome-recents" className="welcome-recents">
            <h2 id="welcome-recents" className="welcome-section-title">Recent projects</h2>
            <ul className="welcome-projects">
              {otherProjects.map(folder => (
                <li key={folder}>
                  <button type="button" className="welcome-project-row" disabled={opening !== null} aria-busy={opening === folder}
                    title={folder} onClick={event => void open(folder, () => openRecent(folder), "Bimax could not open the project.", event.currentTarget)}>
                    <Folder size={17} className="text-dim" aria-hidden />
                    <span className="min-w-0">
                      <span className="welcome-project-name">{projectName(folder)}</span>
                      <span className="welcome-project-path">{parentPath(folder)}</span>
                    </span>
                    <ArrowRight size={15} className="welcome-project-arrow" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : recents === null ? <p className="welcome-recent-status" role="status">Recent projects could not be loaded.</p>
          : recents === undefined ? <p className="welcome-recent-status" role="status">Loading recent projects…</p> : null}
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
 * The Shortcuts page asks for the key press and watches for the bar to open (main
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
    <div className="quick-lesson flex items-center gap-3 rounded-xl px-4 py-3" role="status" aria-live="polite">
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
