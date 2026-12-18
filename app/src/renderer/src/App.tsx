import { isContextDepth, type ContextDepth } from './protocol';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Group, Panel, Separator, type GroupImperativeHandle } from 'react-resizable-panels';
import { panelTrackWidth, useDockedPane } from './pane.flight';
import { prefersReducedMotion } from './components/ui/motion';
import { createHoverIntent } from './hover.intent';
import { sidebarTransitionStyle } from './sidebar.motion';
import { applyMotionPreference } from './motion.preference';
import { useEngine } from './useEngine';
import { useSupervisor } from './useSupervisor';
import { useGit } from './useGit';
import { useWindowChrome } from './useWindowChrome';
import { ArtifactHandoff, CanvasChrome, InspectorToggle, SidebarToggle } from './components/TitleBar';
import { SidebarRail } from './components/SidebarRail';
import { TaskSidebar } from './components/TaskSidebar';
import { EngineStatusBanner } from './components/EngineStatusBanner';
import { CommandPalette } from './components/CommandPalette';
import { Transcript } from './components/Transcript';
import { isVisibleTranscriptItem } from './engine.state';
import { RunTimeline } from './components/RunTimeline';
import { ArtifactSelection } from './components/ArtifactSelection';
import { Composer } from './components/Composer';
import { ApprovalPrompt, quickApproval, RequestModal } from './components/RequestModal';
import type { WorkspaceSheetTab } from './components/WorkspaceSheet';
import { dropEditorBuffer, saveEditorBuffer, openEditorSearch } from './editor.buffers';
import { closeTabs, cycleTab, neighbourAfterClose } from './workbench.tabs';
import { HomeView } from './components/HomeView';
import { ProjectWelcome } from './components/ProjectWelcome';
import { SignInScreen } from './components/SignInScreen';
import { WorkspaceView } from './components/WorkspaceView';
import { useWorkspaceThreadList } from './components/WorkspaceActivity';
import { hasProjectDraft, projectChats } from './project.chats';
import { workspaceResumeTarget, type WorkspaceRun } from './workspace.activity';
import { Appearance, applyAppearance, savedAppearance } from './appearance';
import { inspectorTabs, resolveWorkbenchTab, type InspectorTabId, type WorkbenchTab } from './inspector.model';
import { useReviewRevision } from './useReviewRevision';
import { usePhase9 } from './usePhase9';
import type { AccountState, AccountUser } from '../../shared/account';

const Inspector = React.lazy(() => import('./components/Inspector').then(module => ({ default: module.Inspector })));
const SettingsDialog = React.lazy(() => import('./components/SettingsDialog').then(module => ({ default: module.SettingsDialog })));
const WorkspaceSheet = React.lazy(() => import('./components/WorkspaceSheet').then(module => ({ default: module.WorkspaceSheet })));
const GalleryView = React.lazy(() => import('./components/GalleryView').then(module => ({ default: module.GalleryView })));
const MachineHealthDialog = React.lazy(() => import('./components/MachineHealthDialog').then(module => ({ default: module.MachineHealthDialog })));
const ModelDialog = React.lazy(() => import('./components/ModelDialog').then(module => ({ default: module.ModelDialog })));
const SIDEBAR_MIN = 136;
const SIDEBAR_MAX = 260;
const INSPECTOR_MIN = 180;
const INSPECTOR_MAX_PERCENT = 65;
const TASK_MIN_PERCENT = 34;
type SidePaneWidths = { sidebar?: number; inspector?: number };

/**
 * Bimax for Mac — one calm task workspace.
 *
 * Left: projects and task threads. Centre: the current task — transcript, its one state and
 * progress, and the composer. Right: a single contextual evidence inspector whose lanes appear
 * only once the task has produced that kind of evidence. Terminal: a drawer, on request. Trust
 * Center and workspace knowledge: sheets, on request.
 *
 * That layout is `04_FRONTEND_PLAN.md`'s information architecture, and it removes the two shapes
 * `examples/CURRENT_BIMAX_UI.md` recorded as defects: a sidebar mixing navigation with six
 * implementation tools, and a right side that was both an icon rail and a full dock.
 */

function useVisited(open: boolean): boolean {
  const [visited, setVisited] = useState(open);
  if (open && !visited) setVisited(true);
  return visited || open;
}

export function App(): React.ReactElement {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const api = window.bimax.account;
    if (!api) { setFailed(true); return undefined; }
    let live = true;
    let received = false;
    const unsubscribe = api.onState(value => { received = true; if (live) setAccount(value); });
    void api.state().then(state => {
      if (live && !received) setAccount(state);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; unsubscribe(); };
  }, [attempt]);

  const signedIn = Boolean(account?.user);
  useEffect(() => {
    return signedIn ? undefined : applyAppearance(savedAppearance());
  }, [signedIn]);

  if (!account) {
    return <main className="bimax-sign-in-screen">
      {failed && <div className="text-center text-sm">
        <p role="alert">Bimax could not load sign-in.</p>
        <button type="button" className="mt-3 underline" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>Try again</button>
      </div>}
    </main>;
  }
  if (!account.user) return <SignInScreen error={account.error} />;
  return <WorkspaceApp user={account.user} />;
}

function WorkspaceApp({ user }: { user: AccountUser }): React.ReactElement {
  const {
    state, store, submit, interrupt, setControls, sendCommand, query, ingestAttachment, reply, menuSelect,
    clearCompletions, configGet, configSet, catalogGet,
  } = useEngine();
  const [runEvidence, setRunEvidence] = useState<{ threadId: string; command?: string; recordedCheck: boolean; interrupted: boolean } | null>(null);
  const currentRunEvidence = runEvidence?.threadId === state.threadId ? runEvidence : null;
  const pendingCheck = currentRunEvidence?.command;
  const onRunEvidence = useCallback((threadId: string, command: string | undefined, recordedCheck: boolean, interrupted: boolean) => {
    setRunEvidence(current => command || recordedCheck || interrupted
      ? { threadId, command, recordedCheck, interrupted }
      : current?.threadId === threadId ? null : current);
  }, []);
  const { status: supervisorStatus, act: supervisorAct } = useSupervisor();
  const { status: gitStatus, refresh: refreshGit } = useGit(state.project);
  const phase9 = usePhase9(state.project);
  const { fullScreen } = useWindowChrome();
  const busy = state.spinner.state !== 'idle' && state.spinner.state !== '';

  /**
   * The sidebar has TWO independent reasons to be visible, and collapsing them into one boolean is
   * what made hover behave like a latch:
   *   `sidebarPinned` — the user clicked. Sticky until they click again.
   *   `sidebarPeek`   — the user is pointing at it. Ends when the pointer leaves the panel.
   * A peek renders as an overlay rather than a layout panel, so merely brushing the control never
   * reflows the transcript underneath it.
   */
  const [sidebarPinned, setSidebarPinned] = useState(true);
  const [sidebarPeek, setSidebarPeek] = useState(false);
  // Only the window edge can open the peek. Moving over the rail can keep an existing peek open.
  const peekIntent = useMemo(() => createHoverIntent(setSidebarPeek), []);
  useEffect(() => () => peekIntent.dispose(), [peekIntent]);
  const togglePinned = useCallback(() => { setSidebarPinned((v) => !v); peekIntent.close(); }, [peekIntent]);
  const peekVisited = useVisited(sidebarPeek);
  const peekSurface = useCallback((node: HTMLDivElement | null) => {
    if (node) node.inert = !sidebarPeek;
  }, [sidebarPeek]);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const toggleInspector = useCallback(() => setInspectorOpen(open => !open), []);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const sidebarDefault = Math.min(200, Math.max(156, Math.round(windowWidth * 0.155)));
  const inspectorDefault = Math.min(320, Math.max(214, Math.round(windowWidth * 0.26)));
  useLayoutEffect(() => {
    const resize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  /**
   * Both bars collapse back into their own edge, and a panel torn out of the layout on the click
   * cannot animate anything. So each bar has a second flag that LAGS its intent: the panel stays in
   * the layout for as long as the collapse takes, and the slide reports back when it is
   * done. `…Pinned/Open` is what the user asked for; `…Mounted` is what is on screen.
   */
  const [sidebarMounted, setSidebarMounted] = useState(true);
  const [inspectorMounted, setInspectorMounted] = useState(false);
  useLayoutEffect(() => { if (sidebarPinned) setSidebarMounted(true); }, [sidebarPinned]);
  useLayoutEffect(() => { if (inspectorOpen) setInspectorMounted(true); }, [inspectorOpen]);
  // A collapsing pane's width follows its shell, and the layout is handed back only once the pane has
  // left it — so the conversation moves with the edge rather than after it. See pane.flight.ts.
  const groupEl = useRef<HTMLDivElement | null>(null);
  const groupRef = useRef<GroupImperativeHandle | null>(null);
  const resizedPanes = useRef<SidePaneWidths>({});
  const resetPaneLayout = useCallback((showSidebar: boolean, showInspector: boolean) => {
    const group = groupEl.current;
    const handle = groupRef.current;
    if (!group || !handle) return;
    const width = panelTrackWidth(group);
    if (width <= 0) return;
    const widths = resizedPanes.current;
    const sidebar = !showSidebar ? 0 : widths.sidebar ?? sidebarDefault;
    const inspector = !showInspector ? 0 : widths.inspector ?? inspectorDefault;
    const sideSpace = width * (100 - TASK_MIN_PERCENT) / 100;
    // Keep compact navigation readable when the window shrinks around a widened workbench.
    const sidebarReserve = Math.min(sidebar, sidebarDefault);
    const inspectorWidth = Math.min(inspector, width * INSPECTOR_MAX_PERCENT / 100, sideSpace - sidebarReserve);
    const sidebarWidth = Math.min(sidebar, sideSpace - inspectorWidth);
    const left = 100 * sidebarWidth / width;
    const right = 100 * inspectorWidth / width;
    handle.setLayout({ sidebar: left, task: 100 - left - right, inspector: right });
  }, [sidebarDefault, inspectorDefault]);
  const recordManualPaneWidths = useCallback((layout: Record<string, number>, change: { isUserInteraction: boolean }) => {
    if (!change.isUserInteraction || !groupEl.current) return;
    const width = panelTrackWidth(groupEl.current);
    const sidebar = layout.sidebar === undefined ? undefined : width * layout.sidebar / 100;
    const inspector = layout.inspector === undefined ? undefined : width * layout.inspector / 100;
    resizedPanes.current = {
      sidebar: sidebar !== undefined && Math.abs(sidebar - sidebarDefault) > 1 ? sidebar : undefined,
      inspector: inspector !== undefined && Math.abs(inspector - inspectorDefault) > 1 ? inspector : undefined,
    };
  }, [sidebarDefault, inspectorDefault]);
  const [artifactHandoff, setArtifactHandoff] = useState<{ from: DOMRect; toX: number } | null>(null);
  const finishArtifactHandoff = useCallback(() => setArtifactHandoff(null), []);
  /**
   * The workbench tab the user asked for: a lane or an open file, one type (`inspector.model.ts`).
   * This replaced a `requestedTab: InspectorTabId | null` that had to be NULLED to reveal the
   * editor — a second, invisible meaning for "no lane chosen" that made opening a file from the
   * Files lane look like a dead click.
   */
  const [requestedTab, setRequestedTab] = useState<WorkbenchTab | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [startSettingsAtSupport, setStartSettingsAtSupport] = useState(false);
  const [startSettingsAtUsage, setStartSettingsAtUsage] = useState(false);
  const closeSettings = (): void => {
    setSettingsOpen(false);
    setStartSettingsAtUsage(false);
    setStartSettingsAtSupport(false);
  };
  const [workspaceSheet, setWorkspaceSheet] = useState<WorkspaceSheetTab | null>(null);
  const [appearance, setAppearance] = useState<Appearance>(savedAppearance);
  const [view, setView] = useState<'chat' | 'gallery' | 'workspace'>('chat');
  const chatCanvas = useRef<HTMLDivElement>(null);
  const wasOnWelcome = useRef(false);
  const threadList = useWorkspaceThreadList();
  const chats = useMemo(() => projectChats(threadList?.threads ?? [], state.project), [threadList?.threads, state.project]);
  const [chatOpenError, setChatOpenError] = useState('');
  const [isolated, setIsolated] = useState<{ root: string; source: string | null }>();
  const [openingIsolated, setOpeningIsolated] = useState(false);
  const isIsolated = isolated?.root === state.project && isolated.source;
  useEffect(() => {
    let live = true;
    if (state.project) void window.bimax.isolatedProject?.(state.project).then(found => {
      if (live) setIsolated({ root: state.project, source: found?.source ?? null });
    }).catch(() => undefined);
    return () => { live = false; };
  }, [state.project]);
  async function openIsolated(): Promise<void> {
    setOpeningIsolated(true);
    setChatOpenError('');
    try {
      const result = await window.bimax.openIsolatedProject(state.project);
      if (!result.ok) setChatOpenError(result.error ?? 'Bimax could not open the isolated copy.');
    } catch { setChatOpenError('Bimax could not open the isolated copy.'); }
    finally { setOpeningIsolated(false); }
  }
  const welcomeScroll = useRef(0);
  const [reviewTarget, setReviewTarget] = useState<string | null>(null);
  const [runActionError, setRunActionError] = useState<{ threadId: string; message: string } | null>(null);
  const [openFiles, setOpenFiles] = useState<string[]>([]);
  /** The last file the workbench showed. Only the Files tree reads it, to mark where you are. */
  const [activeFile, setActiveFile] = useState<string | null>(null);
  /** Unsaved files. It lives here because the tab strip draws the dot and the editor causes it. */
  const [dirtyFiles, setDirtyFiles] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * The workbench filling the window between the sidebar and the right edge (owner, 2026-09-30: "it must touch the left
   * panel, occupy the complete middle panel"). The value is the flex share the panel takes while it does — everything
   * the sidebar is not — and null when it is not enlarged. See `toggleWide`.
   */
  const [wideGrow, setWideGrow] = useState<number | null>(null);
  const wide = wideGrow !== null;
  const [machineHealthOpen, setMachineHealthOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState<boolean | 'providers'>(false);
  const returnToSettings = useRef(false);
  const openModelSettings = (page: true | 'providers'): void => {
    returnToSettings.current = true;
    closeSettings();
    setModelsOpen(page);
  };
  const closeModels = (): void => {
    setModelsOpen(false);
    if (returnToSettings.current) {
      returnToSettings.current = false;
      setSettingsOpen(true);
    }
  };
  const [creatingChat, setCreatingChat] = useState(false);
  const [createChatError, setCreateChatError] = useState(false);
  const creatingChatRef = useRef(false);
  const chatToFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (creatingChat || state.selectingThread || view !== 'chat'
      || !chatToFocus.current || chatToFocus.current !== state.threadId) return;
    chatToFocus.current = null;
    document.querySelector<HTMLTextAreaElement>('[data-bimax-composer]')?.focus();
  }, [creatingChat, state.selectingThread, state.threadId, view]);
  useEffect(()=>{
    if(settingsOpen || modelsOpen || paletteOpen || machineHealthOpen || workspaceSheet || !inspectorOpen || view!=='chat') window.dispatchEvent(new Event('bimax:stop-preview'));
  },[settingsOpen,modelsOpen,paletteOpen,machineHealthOpen,workspaceSheet,inspectorOpen,view]);


  useEffect(() => {
    window.bimax.setAppearance(appearance);
    return applyAppearance(appearance);
  }, [appearance]);

  /**
   * The two settings the PAGE acts on, read whenever an engine is ready: Reduce motion (styles.css
   * answers `data-reduce-motion`) and the sound when a turn finishes. Both were saved and never read
   * (fix list items 5 and 17). Refreshed when the Settings window closes, where either may change.
   */
  const [contextDepth, setContextDepth] = useState<ContextDepth>();
  const [turnSound, setTurnSound] = useState(false);
  const engineReady = supervisorStatus?.phase === 'ready' || supervisorStatus?.phase === 'degraded';
  useEffect(() => {
    if (!engineReady || settingsOpen || modelsOpen) return undefined;
    let live = true;
    void configGet().then((config) => {
      if (!live) return;
      if (typeof config.reducedMotion === 'boolean') applyMotionPreference(config.reducedMotion);
      setContextDepth(isContextDepth(config.contextDepth) ? config.contextDepth : 'medium');
      setTurnSound(config.notificationBell === true);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [engineReady, settingsOpen, modelsOpen, configGet, state.threadId]);
  // "Sound when a task finishes": only while Bimax is in the background — a sound for a reply you are
  // watching arrive is noise.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && turnSound && !document.hasFocus()) window.bimax.beep?.();
    wasBusy.current = busy;
  }, [busy, turnSound]);

  // --- Evidence lanes, derived from the protocol the task already produced --------------------

  const freshReview = useReviewRevision(state.threadId, state.review);

  const hasProject = state.project.length > 0;
  const tabs = useMemo(() => inspectorTabs({
    review: state.review,
    gitStatus,
    hasProject,
    outputsEnabled: !!window.bimax.outputs,
  }), [state.review, gitStatus, hasProject]);
  const [outputSelection, setOutputSelection] = React.useState<{id:string;version?:string;grant?:string;nonce:number;owner?:string|null}|null>(null);
  const activeTab = resolveWorkbenchTab(tabs, requestedTab, openFiles);
  const artifactsOpen = inspectorOpen && activeTab?.kind === 'lane' && activeTab.id === 'outputs';
  useEffect(() => { if (!artifactsOpen) finishArtifactHandoff(); }, [artifactsOpen, finishArtifactHandoff]);
  const reviewVisible = inspectorOpen && activeTab?.kind === 'lane' && activeTab.id === 'review';
  const request = state.request;
  const reviewRequest = request && state.project && request.kind !== 'input' && !request.masked
    && request.options.length > 0 && (!request.isAsk || request.body) ? request : null;
  const requestKey = JSON.stringify([state.threadId, request?.id, (request as { approvalToken?: string } | null)?.approvalToken]);
  const [detailFocus, setDetailFocus] = useState(0);
  const chatPermission = reviewRequest && !reviewRequest.isAsk ? reviewRequest : null;

  React.useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!detail || typeof detail.id !== 'string') return;
      setOutputSelection({id:detail.id,version:detail.version,nonce:Date.now(),owner:state.threadId});
      setRequestedTab({kind:'lane',id:'outputs'}); setInspectorOpen(true);
    };
    const app = (event:Event) => { const part=(event as CustomEvent).detail; if(part?.kind!=='mcp-app' || typeof part.id!=='string') return; setOutputSelection({id:'',grant:part.id,nonce:Date.now(),owner:state.threadId});setRequestedTab({kind:'lane',id:'outputs'});setInspectorOpen(true); };
    const keep = async (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!state.threadId || !window.bimax.outputs || typeof detail?.content !== 'string') { detail?.complete?.('Choose a conversation before saving an artifact.');return; }
      const owner = state.threadId;
      try {
        const formats: Record<string,import('../../shared/outputs').OutputFormat> = { html:'html',jsx:'react',tsx:'react',mermaid:'mermaid',markdown:'markdown',md:'markdown',vega:'vega-lite','vega-lite':'vega-lite' };
        const language = typeof detail.language === 'string' && /^[\w+-]{1,30}$/.test(detail.language) ? detail.language : undefined;
        const format = detail.selection ? language ? 'code' : 'markdown' : formats[language ?? ''] || 'code';
        const title = typeof detail.title === 'string' && detail.title.trim() ? detail.title.trim().slice(0, 120) : `Saved ${language || 'code'} artifact`;
        const result = await window.bimax.outputs.save(owner,{key:typeof detail.key==='string' ? detail.key : crypto.randomUUID(),
          title, format, content:detail.content, language});
        if (!result) throw new Error('Artifact was not saved.');
        detail.complete?.();
        if (store.getState().threadId === owner) open(new CustomEvent('bimax:open-output',{detail:{id:result.record.id,version:result.version.id}}));
      } catch (error) { detail.complete?.(String(error)); }
    };
    window.addEventListener('bimax:open-mcp-app',app); window.addEventListener('bimax:open-output',open); window.addEventListener('bimax:keep-output',keep);
    return () => { window.removeEventListener('bimax:open-mcp-app',app); window.removeEventListener('bimax:open-output',open); window.removeEventListener('bimax:keep-output',keep); };
  }, [state.threadId, store]);

  // --- Shell actions --------------------------------------------------------------------------


  const openInspector = useCallback((tab: InspectorTabId) => {
    setRequestedTab({ kind: 'lane', id: tab });
    setInspectorOpen(true);
  }, []);
  useEffect(() => {
    if (!reviewRequest) return;
    setView('chat');
    if (!chatPermission) openInspector('review');
  }, [openInspector, reviewRequest, chatPermission]);

  /** One entry point for the strip: selecting a tab is the only state the panel has. */
  const selectTab = useCallback((tab: WorkbenchTab) => {
    setRequestedTab(tab);
    if (tab.kind === 'file') setActiveFile(tab.path);
  }, []);

  const openFile = useCallback((rel: string) => {
    setOpenFiles((files) => (files.includes(rel) ? files : [...files, rel]));
    setActiveFile(rel);
    setRequestedTab({ kind: 'file', path: rel });
    setInspectorOpen(true);
  }, []);

  const closeFile = useCallback((rel: string) => {
    // The strip owns closing now, so it owns the parked undo history that went with the tab.
    dropEditorBuffer(rel);
    setDirtyFiles((set) => {
      if (!set.has(rel)) return set;
      const next = new Set(set);
      next.delete(rel);
      return next;
    });
    setOpenFiles((files) => {
      const next = files.filter((path) => path !== rel);
      // The tab that slides under the pointer — right, or left at the end (`workbench.tabs.ts`).
      const neighbour = neighbourAfterClose(files, rel);
      setActiveFile((current) => (current === rel ? neighbour : current));
      // Closing the tab you are looking at lands on its neighbour, and closing the last one lands
      // on the file tree rather than on whatever lane happens to want attention.
      setRequestedTab((current) => {
        if (current?.kind !== 'file' || current.path !== rel) return current;
        return neighbour ? { kind: 'file', path: neighbour } : { kind: 'lane', id: 'files' };
      });
      return next;
    });
  }, []);

  const markDirty = useCallback((rel: string, dirty: boolean) => {
    setDirtyFiles((set) => {
      if (set.has(rel) === dirty) return set;
      const next = new Set(set);
      if (dirty) next.add(rel); else next.delete(rel);
      return next;
    });
  }, []);

  /** The latest unsaved set, for `closeFiles`, whose questions outlive the render that asked them. */
  const dirtyRef = useRef(dirtyFiles);
  dirtyRef.current = dirtyFiles;

  /**
   * Close tabs the way the user asked to — a tab's ✕, its menu, ⌘W (UI fix list item 8). An unsaved
   * file is shown and asked about first, on the Mac's own Save / Don't Save / Cancel sheet, and Cancel
   * stops the whole command, as in any Mac app's Close All. `closeFile` stays the no-questions close
   * for a file the editor cannot show at all.
   */
  const closeFiles = useCallback((paths: string[]) => closeTabs(paths, {
    isDirty: (path) => dirtyRef.current.has(path),
    show: (path) => selectTab({ kind: 'file', path }),
    // No sheet to ask with (an older preload) is no answer, and no answer is Cancel: never discard work silently.
    ask: (path) => window.bimax.files.confirmClose?.(path) ?? Promise.resolve('cancel' as const),
    save: saveEditorBuffer,
    close: closeFile,
  }), [closeFile, selectTab]);

  /**
   * ⌘W and ⌃Tab read the workbench as it is NOW, through a ref, so `runCommand` — which the menu bar
   * subscribes to — does not change identity on every render.
   */
  const tabKeys = useRef({ closeTab: (): void => {}, cycle: (_delta: 1 | -1): boolean => false });
  tabKeys.current = {
    // ⌘W closes the file tab in front of you, as in any tabbed app; with none in front, the window.
    closeTab: () => {
      if (inspectorOpen && activeTab?.kind === 'file') void closeFiles([activeTab.path]);
      else window.close();
    },
    cycle: (delta) => {
      const inFiles = activeTab?.kind === 'file' || (activeTab?.kind === 'lane' && activeTab.id === 'files');
      if (!inspectorOpen || !inFiles) return false;
      const next = cycleTab(openFiles, activeTab?.kind === 'file' ? activeTab.path : null, delta);
      if (next === null) return false;
      selectTab({ kind: 'file', path: next });
      return true;
    },
  };

  /**
   * Enlarge the workbench over the conversation, and give it back.
   *
   * It used to widen only as far as the layout allowed — the task column's `minSize` is 34% and the
   * panel's `maxSize` 65% — which the owner read as "it just moves the panel a little wider". Now the
   * conversation column is taken OUT of the flow in CSS (`[data-inspector-wide]` in styles.css) rather
   * than through the panel library: its layout validation would clamp the column back to 34%, and
   * changing `minSize` re-registers the panel (see pane.flight.ts). The column stays mounted — a draft,
   * the scroll position and a running task are untouched — and the library's own layout is never
   * changed, so giving the width back is exact: the attribute goes and the inline sizes resume.
   *
   * The panel's share is 100 minus the sidebar's, so the sidebar keeps its width to the pixel.
   */
  const toggleWide = useCallback(() => {
    const sidebar = groupRef.current?.getLayout().sidebar ?? 0;
    setWideGrow((grow) => (grow === null ? Math.max(1, 100 - sidebar) : null));
  }, []);

  /** Start a fresh task. One definition, because the sidebar, the palette and ⌘N must agree. */
  const newTask = useCallback(() => {
    if (creatingChatRef.current) return;
    creatingChatRef.current = true;
    chatToFocus.current = null;
    setCreatingChat(true);
    setCreateChatError(false);
    setView('chat');
    const reserved = new Set(chats.filter(hasProjectDraft).map(chat => chat.id));
    const { project, threadId } = store.getState();
    if (threadId && hasProjectDraft({ root: project, id: threadId })) reserved.add(threadId);
    void window.bimax.threads.create([...reserved]).then(id => {
      if (!id) setCreateChatError(true);
      else chatToFocus.current = id;
    }, () => setCreateChatError(true)).finally(() => {
      creatingChatRef.current = false;
      setCreatingChat(false);
    });
  }, [chats, store]);

  const resumeSession = useCallback((id: string) => {
    setCreateChatError(false);
    window.bimax.send({ t: 'resume', id });
    setView('chat');
  }, []);

  const browseChats = useCallback(() => {
    setChatOpenError('');
    setView('gallery');
  }, []);

  const openProjectChat = useCallback(async (id: string) => {
    setChatOpenError('');
    if (store.getState().threadId !== id && !await window.bimax.threads.select(id).catch(() => false)) {
      setChatOpenError('Bimax could not open this chat.');
      return;
    }
    setView('chat');
  }, [store]);

  const showWorkspace = useCallback(() => {
    setReviewTarget(null);
    setInspectorOpen(false);
    setView('workspace');
  }, []);

  const openWorkspaceRun = useCallback(async ({ thread, action }: WorkspaceRun) => {
    setReviewTarget(null);
    setRunActionError(null);
    if (store.getState().threadId !== thread.id && !await window.bimax.threads.select(thread.id).catch(() => false)) {
      throw new Error('Bimax could not open this conversation.');
    }
    setView('chat');
    if (action === 'review') setReviewTarget(thread.id);
    if (action === 'resume') {
      try {
        const target = workspaceResumeTarget(thread, await window.bimax.threads.runState(thread.id));
        if (!target) { setReviewTarget(thread.id); return; }
        const result = await window.bimax.threads.runAction(thread.id, target, 'resume');
        if (!result.ok) throw new Error(result.error || 'Bimax could not resume this run.');
        if ((await window.bimax.threads.runState(thread.id))?.status === 'needs-review') setReviewTarget(thread.id);
      } catch (cause) {
        setRunActionError({ threadId: thread.id, message: cause instanceof Error ? cause.message : 'Bimax could not resume this run.' });
      }
    }
  }, [store]);

  const workbenchOwner = useRef({ project: state.project, threadId: state.threadId });
  useLayoutEffect(() => {
    const previous = workbenchOwner.current;
    if (previous.project === state.project && previous.threadId === state.threadId) return;
    workbenchOwner.current = { project: state.project, threadId: state.threadId };
    // The pane and file buffers belong to the folder. A preview belongs to the old conversation.
    setOutputSelection(null);
    if (previous.project !== state.project) {
      setOpenFiles([]);
      setActiveFile(null);
      setDirtyFiles(new Set());
      setRequestedTab(null);
      setInspectorOpen(false);
    }
    setWideGrow(null);
    setView(current => current === 'gallery' && previous.project === state.project ? current : 'chat');
  }, [state.project, state.threadId]);

  // Commit the selected thread's Review after the previous thread's inspector has been cleared.
  useEffect(() => {
    if (!reviewTarget || reviewTarget !== state.threadId) return;
    setReviewTarget(null);
    openInspector('review');
  }, [reviewTarget, state.threadId, openInspector]);

  /**
   * Keyboard map. Every primary surface is reachable without the mouse, which is both the Terminal
   * quality bar in `04_FRONTEND_PLAN.md` and Apple's Split views guidance that a hidden pane needs
   * more than one way back.
   */
  /*
    One action per command, run by the keyboard map below AND by the menu bar (main/app.menu.ts, fix
    list item 19). The menu shows these keys without taking them, so each key has one handler, and a
    menu click runs exactly what the key runs.
  */
  const runCommand = useCallback((command: string): boolean => {
    switch (command) {
      case 'new-thread': newTask(); return true;
      case 'toggle-sidebar': togglePinned(); return true;
      case 'toggle-panel': toggleInspector(); return true;
      case 'command-palette': setPaletteOpen((v) => !v); return true;
      case 'open-project': void window.bimax.pickFolder(); return true;
      case 'workspace': showWorkspace(); return true;
      case 'terminal': openInspector('terminal'); return true;
      case 'settings': setSettingsOpen(true); return true;
      case 'app-health': setMachineHealthOpen(true); return true;
      case 'review': openInspector('review'); return true;
      case 'git': if (gitStatus) openInspector('git'); return !!gitStatus;
      case 'files': openInspector('files'); return true;
      case 'map': setWorkspaceSheet('map'); return true;
      case 'memory': setWorkspaceSheet('memory'); return true;
      case 'chats': browseChats(); return true;
      case 'toggle-wide': setInspectorOpen(true); toggleWide(); return true;
      case 'focus-composer': setView('chat'); setWideGrow(null); requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-bimax-composer]')?.focus()); return true;
      case 'stop-task': if (!busy) return false; interrupt(); return true;
      case 'models': setModelsOpen(true); return true;
      case 'quick-bar': window.bimax.threads.quickOpen(); return true;
      case 'find-file': return inspectorOpen && activeTab?.kind === 'file' && openEditorSearch();
      case 'close-file': if (!inspectorOpen || activeTab?.kind !== 'file') return false; void closeFiles([activeTab.path]); return true;
      case 'next-file': return tabKeys.current.cycle(1);
      case 'previous-file': return tabKeys.current.cycle(-1);
      case 'refresh-git': refreshGit(); return true;
      case 'close-tab': tabKeys.current.closeTab(); return true;
      default: return false;
    }
  }, [newTask, togglePinned, toggleInspector, openInspector, showWorkspace, browseChats, toggleWide, busy, interrupt, inspectorOpen, activeTab, closeFiles, refreshGit, gitStatus]);
  useEffect(() => window.bimax.onMenuCommand?.(command => { runCommand(command); }), [runCommand]);

  useEffect(() => {
    const KEYS: Record<string, string> = {
      n: 'new-thread', b: 'toggle-sidebar', j: 'toggle-panel', k: 'command-palette', o: 'open-project', t: 'terminal',
      w: 'close-tab',
    };
    const handler = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && event.shiftKey && key === 'h' && !store.getState().request) {
        event.preventDefault();
        runCommand('workspace');
        return;
      }
      if (mod && KEYS[key]) { event.preventDefault(); runCommand(KEYS[key]); return; }
      // ⌃Tab / ⌃⇧Tab step through the file tabs, as in a browser — only while they are on screen.
      if (event.ctrlKey && !event.metaKey && event.key === 'Tab' && tabKeys.current.cycle(event.shiftKey ? -1 : 1)) {
        event.preventDefault();
        return;
      }
      if (mod && key === 'e' && openFiles.length > 0) {
        event.preventDefault();
        // ⌘E is "back to what I was editing", so it has to REQUEST the file: with the lanes and
        // the files in one strip, merely opening the panel would show whichever lane was last
        // selected.
        setRequestedTab({ kind: 'file', path: activeFile ?? openFiles[openFiles.length - 1] });
        setInspectorOpen(true);
        return;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [openFiles, activeFile, runCommand, store]);

  const settingsVisited = useVisited(settingsOpen);
  const workspaceVisited = useVisited(workspaceSheet !== null);
  const modelsVisited = useVisited(!!modelsOpen);
  const healthVisited = useVisited(machineHealthOpen);

  const lastAnswer = useMemo(() => {
    const item = state.items.findLast(item => item.kind === 'msg' &&
      item.msg.role === 'assistant' && item.msg.segment === 'response' && !!item.msg.content.trim());
    return item?.kind === 'msg' ? item.msg.turnId : undefined;
  }, [state.items]);
  const hasTranscript = useMemo(() => state.items.some(isVisibleTranscriptItem), [state.items]);
  const showHome = !hasTranscript && !state.history?.before && !state.hasActiveStream && !busy;
  const composerOwner = `${state.project}#${state.threadId ?? ''}`;
  const openingChat = creatingChat || state.selectingThread;
  const centerComposer = showHome && !openingChat;
  const composerSlot = useRef<HTMLDivElement>(null);
  const pendingDock = useRef<{ owner: string; top: number } | null>(null);
  const submitChat = useCallback<typeof submit>(async (...args) => {
    const slot = composerSlot.current;
    const origin = centerComposer && slot && !prefersReducedMotion()
      ? { owner: composerOwner, top: slot.getBoundingClientRect().top } : null;
    if (origin) pendingDock.current = origin;
    try { await submit(...args); }
    catch (error) {
      if (pendingDock.current === origin) pendingDock.current = null;
      throw error;
    }
  }, [centerComposer, composerOwner, submit]);
  useLayoutEffect(() => {
    const origin = pendingDock.current;
    if (!origin) return undefined;
    if (origin.owner !== composerOwner || view !== 'chat' || openingChat) {
      pendingDock.current = null;
      return undefined;
    }
    if (centerComposer) return undefined;
    pendingDock.current = null;
    const slot = composerSlot.current;
    if (!slot || prefersReducedMotion()) return undefined;
    const offset = origin.top - slot.getBoundingClientRect().top;
    if (offset >= -1) return undefined;
    const motion = slot.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }],
      { duration: 250, easing: 'cubic-bezier(.24, .72, .3, 1)' });
    return () => motion.cancel();
  }, [centerComposer, composerOwner, openingChat, view]);
  const latestProblem = state.diagnostics.at(-1);
  const problemText = latestProblem?.text.replace(/engine/gi, 'Bimax').replace(/supervisor/gi, 'app');
  const [dismissed, setDismissed] = useState<string>();
  const problemId = latestProblem?.id;
  const problemAt = Date.parse(latestProblem?.timestamp ?? '');
  const showProblem = latestProblem?.level === 'error' && dismissed !== problemId &&
    !/^(?:Agent error:\s*)?Request cancel(?:l)?ed[.!]?$/i.test(latestProblem.text.trim()) &&
    Date.now() - problemAt < 15_000;
  useEffect(() => {
    if (!showProblem) return undefined;
    const timeout = window.setTimeout(() => setDismissed(problemId), Math.max(0, problemAt + 15_000 - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [showProblem, problemId, problemAt]);
  const sidebarInLayout = hasProject && (sidebarPinned || sidebarMounted);
  const inspectorInLayout = (hasProject || activeTab?.kind === 'lane' && activeTab.id === 'outputs') && (inspectorOpen || inspectorMounted);
  // One panel registry for the lifetime of the workspace. A resize in progress
  // must never have a different set of pivot indices from the saved layout.
  useLayoutEffect(() => {
    if (!sidebarInLayout) delete resizedPanes.current.sidebar;
    if (!inspectorInLayout) delete resizedPanes.current.inspector;
    // Without a slide, hold the sidebar at its target while the panel group
    // registers the new constraints. Otherwise its minimum width flashes first.
    const opening = wasOnWelcome.current && sidebarInLayout && !inspectorInLayout && prefersReducedMotion()
      ? groupEl.current : null;
    opening?.setAttribute('data-opening-sidebar', '');
    const release = () => opening?.removeAttribute('data-opening-sidebar');
    let frame = requestAnimationFrame(() => {
      resetPaneLayout(sidebarInLayout, inspectorInLayout);
      if (opening) frame = requestAnimationFrame(release);
    });
    return () => {
      cancelAnimationFrame(frame);
      release();
    };
  }, [resetPaneLayout, windowWidth, sidebarInLayout, inspectorInLayout]);
  useDockedPane(groupEl, groupRef, 'sidebar', sidebarPinned, sidebarInLayout, sidebarDefault, setSidebarMounted);
  useDockedPane(groupEl, groupRef, 'inspector', inspectorOpen, inspectorInLayout, inspectorDefault, setInspectorMounted);
  useLayoutEffect(() => {
    const fromWelcome = wasOnWelcome.current;
    wasOnWelcome.current = !hasProject && view === 'chat';
    if (!fromWelcome || !hasProject || view !== 'chat' || prefersReducedMotion()) return undefined;

    // The docked sidebar starts sliding on mount. Let it lead before bringing in the chat canvas.
    const entrance = chatCanvas.current?.animate(
      [{ transform: 'translateX(-22px)', opacity: 0 }, { transform: 'none', opacity: 1 }],
      { delay: 115, duration: 235, easing: 'cubic-bezier(.24, .72, .3, 1)', fill: 'backwards' },
    );
    return () => entrance?.cancel();
  }, [hasProject, view]);
  // Capture a wide pane's real starting width before bringing the conversation back into the layout.
  useLayoutEffect(() => { if (!inspectorOpen) setWideGrow(null); }, [inspectorOpen]);
  const sidebarCanPeek = hasProject && !sidebarInLayout;
  const inspectorToggleVisible = (hasProject && view !== 'workspace') || inspectorInLayout;
  const openArtifacts: React.MouseEventHandler<HTMLButtonElement> | undefined = hasProject && view !== 'workspace' && !artifactsOpen
    ? event => {
      if (!prefersReducedMotion() && groupEl.current) {
        const group = groupEl.current;
        const pane = inspectorOpen ? group.querySelector('#inspector')?.getBoundingClientRect() : null;
        setArtifactHandoff({ from: event.currentTarget.getBoundingClientRect(), toX: (pane?.left ?? group.getBoundingClientRect().right - inspectorDefault) + 34 });
      }
      openInspector('outputs');
    }
    : undefined;
  useEffect(() => { if (!sidebarCanPeek) peekIntent.close(); }, [sidebarCanPeek, peekIntent]);

  /**
   * One sidebar, rendered in two places: inside the layout when pinned, and as an overlay when
   * peeking. Building it once means a peek can never drift from the pinned version.
   */
  const sidebarNode = (
    <TaskSidebar
      chats={chats}
      activeChatId={state.threadId}
      onNewTask={newTask}
      onOpenWorkspace={showWorkspace}
      workspaceOpen={view === 'workspace'}
      onOpenChat={openProjectChat}
      onBrowseChats={browseChats}
      onOpenSearch={() => setPaletteOpen(true)}
      peek={!sidebarPinned}
    />
  );

  return (
    <div className="flex h-screen flex-col">
      <div
        className="workspace-shell relative min-h-0 flex-1"
        data-native-fullscreen={fullScreen ? '' : undefined}
        data-project-open={hasProject ? '' : undefined}
        data-sidebar-visible={hasProject && (sidebarPinned || sidebarPeek) ? '' : undefined}
        data-inspector-wide={wide ? '' : undefined}
        data-artifact-handoff={artifactHandoff && artifactsOpen ? '' : undefined}
        data-sidebar-toggle={hasProject ? '' : undefined}
        /* With no sidebar holding the window's corner, the enlarged panel's top row takes the traffic lights'
           gutter and becomes the drag area — the conversation's chrome, which did both, is out of the flow. */
        data-edge-free={wide && !(hasProject && sidebarMounted && sidebarPinned) ? '' : undefined}
        style={{
          ...sidebarTransitionStyle,
          '--sidebar-default': `${sidebarDefault}px`,
          '--inspector-wide-grow': wideGrow ?? undefined,
        } as React.CSSProperties}
      >
        {hasProject && <SidebarRail user={user} home={view === 'chat'} appearance={appearance} onAppearance={setAppearance}
          onHome={() => { setView('chat'); setInspectorOpen(false); }}
          onOpenSettings={() => { peekIntent.close(); setSettingsOpen(true); }}
          onOpenUsage={() => { peekIntent.close(); setStartSettingsAtUsage(true); setSettingsOpen(true); }}
          onOpenProviders={() => { peekIntent.close(); setModelsOpen('providers'); }}
          onEnter={() => { if (sidebarPeek) peekIntent.enter(); }}
          onLeave={() => { if (sidebarPeek) peekIntent.leave(); }} />}
        {sidebarCanPeek && (
          <>
            <div aria-hidden className="sidebar-peek-edge no-drag"
              onMouseEnter={peekIntent.enter} onMouseLeave={() => peekIntent.leave()} />
            <div className="sidebar-peek-viewport">
              <div ref={peekSurface} className="sidebar-peek shadow-2xl"
                data-open={sidebarPeek ? '' : undefined} aria-hidden={!sidebarPeek}
                onMouseEnter={() => { if (sidebarPeek) peekIntent.enter(); }}
                onMouseLeave={() => peekIntent.leave()}>
                {peekVisited && sidebarNode}
              </div>
            </div>
          </>
        )}
        <Group orientation="horizontal" className="h-full min-w-0" elementRef={groupEl} groupRef={groupRef}
          onLayoutChanged={recordManualPaneWidths}>
          <Panel id="sidebar" defaultSize={sidebarInLayout ? sidebarDefault : '0%'} minSize={sidebarInLayout ? SIDEBAR_MIN : '0%'}
            maxSize={sidebarInLayout ? SIDEBAR_MAX : '0%'} groupResizeBehavior="preserve-pixel-size">
            {sidebarInLayout && <div className="docked-pane h-full">{sidebarNode}</div>}
          </Panel>
          <Separator aria-label="Resize sidebar" disabled={!sidebarInLayout} hidden={!sidebarInLayout}
            className="no-drag w-px bg-[var(--sidebar-surface)] transition-colors hover:bg-ember/40 data-[separator-active]:bg-ember/70" />

          <Panel id="task" minSize={`${TASK_MIN_PERCENT}%`}>
            <div ref={chatCanvas} className="app-surface chat-canvas flex h-full min-w-0 flex-col"
              data-sidebar-joined={sidebarInLayout ? '' : undefined}
              data-inspector-joined={inspectorInLayout ? '' : undefined}>
              <div aria-hidden className="chat-backdrop" />
              {/* The chrome sits ON this surface, not on a bar above it. The pane therefore paints
                  from y=0 and the controls float in its first 44pt. See TitleBar.tsx's header. */}
              <CanvasChrome
                project={state.project}
                isolatedSource={isIsolated || undefined}
                onGit={gitStatus ? () => openInspector('git') : undefined}
                onIsolate={typeof window.bimax.openIsolatedProject === 'function' && isolated?.root === state.project && !isIsolated && gitStatus && !wide ? openIsolated : undefined}
                openingIsolated={openingIsolated}
                showProject={view === 'chat' && !showHome && !openingChat}
                protocolMismatch={state.protocolMismatch}
                inspectorToggleVisible={inspectorToggleVisible}
                inspectorMounted={inspectorInLayout}
                onArtifacts={wide ? undefined : openArtifacts}
              />
              {chatOpenError && <p role="alert" className="mx-4 my-1 text-xs text-rust">{chatOpenError}</p>}
              {hasProject && state.engine.state !== 'exited' && showProblem && latestProblem && (
                <div role="status" className="workspace-problem flex shrink-0 items-center gap-2 border-b border-amber/25 px-4 py-1.5 text-[12px] text-amber">
                  <span title={problemText} className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {problemText}
                  </span>
                  <button onClick={() => { setDismissed(problemId); setStartSettingsAtSupport(true); setSettingsOpen(true); }}
                    className="shrink-0 cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium hover:bg-amber/10 focus-visible:outline-2 focus-visible:outline-ember">
                    Open support
                  </button>
                  <button type="button" aria-label="Dismiss error" className="size-6 shrink-0 cursor-pointer rounded-md hover:bg-amber/10"
                    onClick={() => setDismissed(problemId)}>×</button>
                </div>
              )}
              {view === 'workspace' ? (
                <WorkspaceView list={threadList} hasProject={hasProject} onOpen={openWorkspaceRun} onOpenProject={() => { void window.bimax.pickFolder(); }}
                  onOpenArtifacts={() => openInspector('outputs')} artifactsOpen={artifactsOpen}
                  onBack={() => setView('chat')} />
              ) : !hasProject ? (
                <ProjectWelcome list={threadList} onOpenRun={openWorkspaceRun} onOpenWorkspace={showWorkspace}
                  onOpenSettings={() => setSettingsOpen(true)} onOpenProviders={() => setModelsOpen('providers')} scrollPosition={welcomeScroll} />
              ) : view === 'gallery' ? (
                <React.Suspense fallback={<div role="status" className="p-4 text-dim">Loading chats…</div>}>
                  <GalleryView key={state.project} project={state.project} chats={chats} undoBin={threadList?.undoBin} archiveCount={threadList?.archivedCount}
                    onOpenChat={openProjectChat} onResume={resumeSession} onBack={() => setView('chat')} />
                </React.Suspense>
              ) : (
                <>
                  {supervisorStatus && (
                    <EngineStatusBanner
                      status={supervisorStatus}
                      onAction={supervisorAct}
                      onOpenSupport={() => setSettingsOpen(true)}
                    />
                  )}
                  {!openingChat && state.threadId && <RunTimeline compact answeredTurn={lastAnswer} key={state.threadId} threadId={state.threadId}
                    needsInput={!!reviewRequest && !chatPermission} onReview={() => openInspector('review')} onEvidence={onRunEvidence} />}
                  {runActionError && runActionError.threadId === state.threadId && (
                    <p role="alert" className="mx-4 my-1 rounded-lg border border-rust/25 bg-rust/10 px-3 py-2 text-xs text-rust [overflow-wrap:anywhere]">{runActionError.message}</p>
                  )}
                  {createChatError && <p role="alert" className="chat-create-error">
                    Could not start a new chat. <button type="button" onClick={newTask}>Try again</button>
                  </p>}
                  <div className="chat-content" data-composer-centered={centerComposer || undefined}>
                    <div className="chat-stage" data-chat-stage>
                      {openingChat ? <p className="chat-opening" role="status">{creatingChat ? 'Opening a new chat…' : 'Opening chat…'}</p> : centerComposer ? (
                        <HomeView project={state.project} displayName={user.displayName} />
                      ) : (
                        <Transcript
                          key={`${state.threadId ?? ''}:${state.history?.revision ?? ''}`}
                          items={state.items}
                          history={state.history}
                          store={store}
                          onMenuSelect={menuSelect}
                          onReview={() => openInspector('review')}
                          onProviders={() => setModelsOpen('providers')}
                          onModels={() => setModelsOpen(true)}
                        />
                      )}
                    </div>
                    {chatPermission && !reviewVisible && !state.selectingThread && (
                      <div className="reading-column mx-auto max-h-[50vh] w-full shrink-0 overflow-y-auto px-4" aria-live="polite">
                        {quickApproval(chatPermission)
                          ? <ApprovalPrompt key={requestKey} req={chatPermission} onReply={reply}
                              onDetails={() => { setDetailFocus(value => value + 1); openInspector('review'); }} />
                          : <RequestModal key={requestKey} req={chatPermission} onReply={reply} inline />}
                      </div>
                    )}
                    {!state.selectingThread && <div ref={composerSlot} className="chat-composer-slot" hidden={creatingChat}>
                      <Composer
                        firstMessage={centerComposer}
                        key={composerOwner}
                        draftKey={composerOwner}
                        threadId={state.threadId}
                        busy={busy}
                        mode={state.mode}
                        snapshot={state.snapshot}
                        project={state.project}
                        branch={gitStatus?.branch ?? null}
                        streamedChars={state.streamedChars}
                        completions={state.completions.items}
                        onSubmit={submitChat}
                        onInterrupt={interrupt}
                        onControls={setControls}
                        onCommand={sendCommand}
                        onQuery={query}
                        onIngest={ingestAttachment}
                        onClearCompletions={clearCompletions}
                        contextDepth={engineReady ? contextDepth : undefined}
                        onDepthChange={async next => {
                          const saved = await configSet({ contextDepth: next });
                          if (saved.contextDepth !== next) throw new Error('Context depth was not saved');
                          setContextDepth(next);
                        }}
                        onOpenModels={() => setModelsOpen(true)}
                        runtime={supervisorStatus}
                      />
                    </div>}
                  </div>
                </>
              )}
            </div>
          </Panel>

          <Separator aria-label="Resize workbench" disabled={!inspectorInLayout} hidden={!inspectorInLayout}
            className="no-drag w-px bg-[var(--workbench-surface)] transition-colors hover:bg-ember/40 data-[separator-active]:bg-ember/70" />
          <Panel id="inspector" defaultSize={inspectorInLayout ? inspectorDefault : '0%'} minSize={inspectorInLayout ? INSPECTOR_MIN : '0%'}
            maxSize={inspectorInLayout ? `${INSPECTOR_MAX_PERCENT}%` : '0%'} groupResizeBehavior="preserve-pixel-size">
            {inspectorInLayout && (
              <div className="docked-pane h-full">
                <React.Suspense fallback={null}>
                  <Inspector
                    threadId={state.threadId}
                    isolated={!!isIsolated}
                    outputSelection={outputSelection?.owner===state.threadId ? outputSelection : null}
                    tabs={tabs}
                    active={activeTab}
                    onTab={selectTab}
                    onArtifacts={wide ? openArtifacts : undefined}
                    review={freshReview}
                    pendingCheck={pendingCheck}
                    recordedCheck={!!currentRunEvidence?.recordedCheck}
                    items={state.items}
                    subagents={state.subagents}
                    reviewActivity={reviewVisible && reviewRequest && !state.selectingThread &&
                      <RequestModal key={requestKey + detailFocus} req={reviewRequest} onReply={reply} inline />}
                    gitStatus={gitStatus}
                    checkpoints={state.snapshot?.checkpoints}
                    onRefreshGit={refreshGit}
                    onCommand={sendCommand}
                    project={state.project}
                    onOpenFile={openFile}
                    lastFile={activeFile}
                    openFiles={openFiles}
                    dirtyFiles={dirtyFiles}
                    onCloseFile={closeFile}
                    onCloseFiles={(paths) => { void closeFiles(paths); }}
                    onDirty={markDirty}
                    wide={wide}
                    onToggleWide={toggleWide}
                  />
                </React.Suspense>
              </div>
            )}
          </Panel>
        </Group>
        {hasProject && <SidebarToggle pinned={sidebarPinned} onToggle={togglePinned} />}
        {inspectorToggleVisible && <InspectorToggle open={inspectorOpen} onToggle={toggleInspector} />}
        {artifactHandoff && artifactsOpen && <ArtifactHandoff {...artifactHandoff} onDone={finishArtifactHandoff} />}
      </div>

      {hasProject && (
        <CommandPalette
          open={paletteOpen}
          onClose={() => { setPaletteOpen(false); clearCompletions(); }}
          onCommand={runCommand}
          available={{ busy, editor: inspectorOpen && activeTab?.kind === 'file',
            files: inspectorOpen && (activeTab?.kind === 'file' || (activeTab?.kind === 'lane' && activeTab.id === 'files')) && openFiles.length > 0 }}
        />
      )}

      {settingsVisited && <React.Suspense fallback={null}>
        <SettingsDialog
          projectRoot={state.project}
          engineAvailable={hasProject && engineReady}
          account={user}
          quickShortcut={threadList?.shortcut}
          quickShortcutAvailable={threadList?.shortcutAvailable}
          appearance={appearance}
          onAppearance={setAppearance}
          notices={Object.values(state.notices ?? {})}
          capabilityNotices={Object.values(state.capabilities)}
          open={settingsOpen}
          startAtUsage={startSettingsAtUsage}
          startAtSupport={startSettingsAtSupport}
          onClose={closeSettings}
          onOpenModels={() => openModelSettings(true)}
          onOpenProviders={() => openModelSettings('providers')}
          phase9={phase9}
          configGet={configGet}
          configSet={configSet}
          catalogGet={catalogGet}
        />
      </React.Suspense>}

      {workspaceVisited && <React.Suspense fallback={null}>
        <WorkspaceSheet open={workspaceSheet !== null} tab={workspaceSheet ?? 'map'} onTab={setWorkspaceSheet}
          onClose={() => setWorkspaceSheet(null)} snapshot={state.snapshot} onCommand={sendCommand} />
      </React.Suspense>}

      {state.request && !reviewRequest && <RequestModal req={state.request} onReply={reply} />}
      {state.threadId && !!window.bimax.outputs && <ArtifactSelection key={state.threadId} />}

      {modelsVisited && <React.Suspense fallback={null}>
        <ModelDialog open={!!modelsOpen} openProviders={modelsOpen === 'providers'} onClose={closeModels}
          configGet={configGet} configSet={configSet} catalogGet={catalogGet} engineReady={hasProject && engineReady} />
      </React.Suspense>}

      {healthVisited && <React.Suspense fallback={null}>
        <MachineHealthDialog open={machineHealthOpen} onOpenChange={setMachineHealthOpen} phase9={phase9}
          notices={Object.values(state.capabilities)} />
      </React.Suspense>}
    </div>
  );
}
