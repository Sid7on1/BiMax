import { serveCheckPage } from './check.browser';
import { cancelVerification, pendingRunCheck, readRunCheckpoint, reconcileRun, recoverVerification,
  retireVerification, runCheckpointFile, TokenLedger, validTokenLimits, verificationBootId, writeRunCheckpoint,
  captureWorkspaceRevision, type RunCheckpoint, type RunTimeline, type VerificationJob } from '../../../src/engine/desktop.state.api';
import { OutputsStore } from './outputs.store';
import { outputBinding } from './outputs.service';
import { combineEmbeddedTools } from './embedded.tools';
import { CalculatorPreview, STOP_CALCULATOR_ACCELERATOR } from './mac-cua.desktop';
import { OutputPreview } from './outputs.preview';
import type { TokenUsageView } from '../shared/token.usage';
import { CapabilityReplay } from './capability.replay';
import { app, BrowserWindow, clipboard, ipcMain, dialog, shell, session, systemPreferences, powerMonitor, net, nativeTheme, globalShortcut, screen, Menu, Notification, Tray, nativeImage, safeStorage, webContents as electronWebContents } from 'electron';
import { DesktopAccount } from './account';
import type { AccountProvider, AccountResult, AccountState, AccountUsage } from '../shared/account';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRetiredComputerRequest, ThreadManager } from './thread.manager';
import type { RealEngineAdapter } from './responder/adapter';
import { threadCapabilityEnvironment, threadIndexEnvironment, threadVoiceEnvironment, workerCapacityEnvironment, spendLedgerEnvironment } from './thread.environment';
import { ThreadStorage } from './thread.storage';
import { ThreadHistoryPages } from './thread.history.pages';
import { verifyWelcomeSample } from './welcome.sample';
import { checkpointReceiptState, hasRecordedRunWork, recoveredReview, runAvailability } from './run.availability';
import { PROJECT_FINISH_ALERT, type WelcomeEvidence, type WelcomeProject, type WelcomeSample } from '../shared/welcome';
import { recoveryExportAction } from './thread.recovery.export';
import { ThreadBinRecovery, BIN_UNDO_MS } from './thread.bin.recovery';
import { threadBinActions } from './thread.bin.actions';
import { createThreadBroker } from './thread.broker';
import { finderContext } from './finder.context';
import type { QuickAttachment, QuickContext, QuickThread, ThreadApproval, ThreadHistoryPage, ThreadSummary } from '../shared/threads';
import { isMessageInputId, threadNotice } from '../shared/threads';
import { QUICK_BAR, quickBarBounds, quickBarOrigin } from './quick.bar';
import { changeHistory, changesSince, journalFile, lastUndoable, threadStateEnvironment, threadStateRoot, touchedSince, undoBackTo, undoChange, undoLast } from './thread.undo';
import { insideFolder, needsFolder, PICTURE_EXTENSIONS, screenshotName, validAttachments, withContext } from './quick.context';
import { nextQuickThread, trayEntries, trayTitle, trayTooltip } from './thread.tray';
import { modelMenuItems, quickModelFor, recordTurn, type CatalogModel, type ModelMenuItem, type ModelTime } from './thread.models';
import { cleanRules, rulesEnvironment } from './folder.rules';
import { helperArguments, localeArguments, talkHelper, VoiceSessions, voiceHelperPath, voiceSupported } from './voice';
import { TALK_TURN_HINT, TalkSession, talkModel, type TalkView } from './talk.session';
import { talkTrayTitle } from '../shared/talk';
import { describeSchedule, newSchedule, type Cadence } from './schedules';
import { loadSchedules, removeSchedule, runSchedules, saveSchedules, scheduleMenu, setScheduleRunnerHost } from './schedule.runner';
import { appMenuTemplate } from './app.menu';
import {
  ARRIVAL_KINDS, FolderTriggers, MAX_TRIGGERS, arrivalLabel, changeListNote, changesDuring, describeTrigger, newTrigger, runMessage,
  triggerFolderProblem, validTriggers, type FolderEntry, type FolderTrigger, type StartResult,
} from './folder.triggers';
import { Wakes, type CiState } from './wakes';
import { sessionFile } from './thread.export';
import { exportMenuItems, sessionConversation, setConversationShareHost, threadConversation } from './conversation.share';
import { installQuickAction, openedFilesContext, quickActionPath, QUICK_ACTION_NAME } from './finder.action';
import { onlyBasicVoices, parseVoiceList, pickerVoices, speakingArguments, SPEECH_RATES, validRate, validVoice } from './voice.settings';
import { PUSH_TALK_CHOICES, PushToTalk, pushTalkAnswer, pushTalkChoice, spokenSummary, type PushTalkAnswer, type PushTalkChoice } from './push.talk';
import { shouldSpeakUpdate, spokenUpdate } from './spoken.updates';
import { alreadyARule, confirmedRule, correctionRule, sampleApplications, withRule, type RuleOffer } from './teach';
import { applyReport, cleanGoal, filesToCheck, forgetGone, outcomeEnvironment, outcomeQueue, outcomeTaskWords, queueLine, validOutcomes, type FolderOutcome } from './folder.outcomes';
import { isRevision, revisionHint } from './organize.plan';
import { hideOrganizePreview, loadOrganizeHistory, organizeWebContentsId, receiveOrganizePlan, registerOrganizeIpc, setOrganizeHost } from './organize.window';
import { afterNightTurn, dailyCapUsd, isNightShift, nightShiftBudget, nightShiftIds, setNightRunnerHost, startNightShift } from './night.runner';
import { saveSkill, skillDraft, skillName, type SkillDraft } from './skill.capture';
import { DesktopSkills } from './skills.settings';
import { unavailableExtensions, type ExtensionResult } from '../shared/extensions';
import { ExtensionMarket } from './extension.market';
import { readLocalSkillPack } from './extension.skill-packs';
import { desktopExtensionVault } from './extension.credentials';
import type { ExtensionUpdate, MarketAction } from '../shared/extension.market';
import type { McpSettingsRequest, McpSettingsResponse } from '../../../src/engine/api';
import { MCP_SETTINGS_QUERY, draftMcpSpec, extensionIdentity, importedMcpSpecs, loadMcpServers, mcpSettingsRevision,
  readExtensionSecret, validMcpName, vaultFile, writeExtensionSecret, type McpSecrets } from '../../../src/engine/desktop.extensions.api';
import { arrivalsSince, cleanBookmark, whereWasI } from './where.was.i';
import { randomUUID } from 'node:crypto';
import { macBin } from './bin';
import { answerFromNotification, notificationChoices, popupDecisions } from './approval.notification';
import { linkConfirmation, parseTaskLink } from './bimax.link';
import { DEFAULT_SHORTCUT, SHORTCUT_CHOICES, chosenShortcut, shortcutLabel, switchShortcut } from './quick.shortcut';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { readFileSync, writeFileSync, renameSync, mkdirSync, realpathSync, existsSync, appendFileSync, statSync, watch as watchFolder } from 'node:fs';
import fsp from 'node:fs/promises';
import {
  spawnEngine, prewarmEnginePath, recentEngineLog, engineProcessProvenance,
} from './engine';
import { registerDiagnosticsIpc } from './diagnostics.ipc';
import { DesktopEvidenceStore } from './evidence.store';
import type { WindowChromeState } from '../shared/window.chrome';
import { EngineSupervisor } from './supervisor/supervisor';
import { CrashJournal } from './supervisor/journal';
import { SupervisorStatus } from './supervisor/types';
import { desktopJobs } from './job.scheduler';
import { ENGINE_BUDGET_BYTES } from './thread.budget';
import { availableMemoryBytes } from './supervisor/resources';
import { watchProject, ProjectWatch } from './files';
import { killAllPtys } from './pty';
import { registerWorkspaceIpc } from './workspace.ipc';
import { ProjectFiles, configureProjectFileHelper } from './project.files';
import { pickInitialProject, loadSettings, recordProject, recentProjects, isRealProject, saveSettings } from './settings';
import { createIsolatedProject } from './isolated.project';
import { handoffError, prepareHandoff, previewHandoff, publishHandoff, type HandoffTarget } from './isolated.handoff';
import type { HandoffPreview, HandoffResult } from '../shared/isolated.handoff';
import {
  REQUIRED_WEB_PREFERENCES, RENDERER_CSP, RENDERER_IMAGE_SOURCES, InvalidPayloadError,
  accountChannelAllowed, isTrustedSender, isAllowedNavigation, isAllowedPermission,
  asPastedFileName, asPastedBytes,
  isProtocolFrame,
  type SenderIdentity, type TrustedRenderer,
} from './security';
import {
  AdaptiveRuntimePolicy, renderingPolicy,
  type AdaptiveDecision, type RuntimeSignals, type ThermalState,
} from '../phase9/adaptive.policy';
import {
  inspectAlchemistCapabilities, inspectEnvironmentCapabilities,
  type AlchemistCapabilitySnapshot, type EnvironmentCapabilitySnapshot,
} from '../phase9/workspace.capabilities';
import {
  configureProviderCredential, loadProviderCredentials, providerCredentialEnvironment,
  providerCredentialStatuses, removeProviderKey,
} from './provider.credentials';

/**
 * Bimax desktop shell. One window, ONE authoritative EngineSupervisor owning the engine child
 * lifecycle (spawn/monitor/recover/resume — see supervisor/supervisor.ts). The renderer never
 * touches Node — everything crosses the contextBridge in preload/index.ts:
 *   renderer → main:  'engine:send' (protocol Inbound msg), 'app:pick-folder',
 *                     'supervisor:*' (typed recovery actions + diagnostics),
 *                     git:/files:/pty: (Electron-native Review/Files/Terminal subsystems)
 *   main → renderer:  'engine:msg' (protocol Outbound msg), 'engine:state' (legacy 3-state),
 *                     'supervisor:status' (full typed lifecycle), 'app:project',
 *                     'files:changed', 'pty:data', 'pty:exit'
 */

// A development run must not BE the installed app. `productName` is "Bimax" in both, so both
// resolved userData to the same ~/Library/Application Support/Bimax — with two consequences that
// look nothing alike. The single-instance lock below is keyed on that directory, so starting
// `npm run dev` while the installed Bimax was open took the `!ownsSingleInstance` branch and
// quit: the dev process exited 0 having printed nothing after "starting electron app...", which
// reads as a broken electron-vite rather than a refusal. And on the runs where dev DID own the
// lock, it read and wrote the user's real threads, settings, provider credentials and
// engine.log — the same hazard the jest suite had when it blanked the configured model, one
// level up and with no BIMAX_BREAKGLASS_DIR in the path.
//
// Separating the directory fixes both. It must happen before requestSingleInstanceLock (which is
// keyed on it) and before anything resolves a path under userData, so it lives here at the top of
// module scope rather than in an app-ready handler.
if (!app.isPackaged) {
  const devUserData = path.join(app.getPath('appData'), 'Bimax (dev)');
  mkdirSync(devUserData, { recursive: true });
  app.setPath('userData', devUserData);
}

let win: BrowserWindow | null = null;
let supervisor: EngineSupervisor | null = null;
// Bimax Threads: one engine, history and approval namespace per folder-bound conversation (thread.manager.ts).
let threads: ThreadManager;
let threadStorage: ThreadStorage;
let binRecovery: ThreadBinRecovery;
let mobileAdapter: RealEngineAdapter | null = null;
let stopMobileResponder: (() => Promise<void>) | null = null;
let threadBroker: Awaited<ReturnType<typeof createThreadBroker>>;
let quickWindow: BrowserWindow | null = null;
let approvalWindow: BrowserWindow | null = null;
let quickContext: QuickContext = { root: null, source: 'Choose a folder' };
let shortcutAvailable = false;
/** The shortcut chosen for the ⌘2 bar (quick.shortcut.ts), kept even while another app holds it. */
let wantedShortcut = DEFAULT_SHORTCUT;
const shortcutRegistry = {
  register: (accelerator: string, callback: () => void): boolean => globalShortcut.register(accelerator, callback),
  unregister: (accelerator: string): void => globalShortcut.unregister(accelerator),
};
let listTimer: ReturnType<typeof setTimeout> | undefined;
// The ⌘2 bar's own conversation, where the user last put it, and how tall it currently is.
let quickThreadId: string | null = null;
let quickDraftGeneration = 0;
let quickAnchor: { x: number; y: number } | null = null;
let quickHeight: number = QUICK_BAR.collapsedHeight;
let quickMoving = false;
// A folder picker opened from the bar takes focus; that blur must not hide the bar it was opened from.
let quickPicking = false;
const recoveringRuns = new Map<string, { runId: string; job?: VerificationJob }>();
const threadHistoryPages = new ThreadHistoryPages();
let welcomeSampleWork: Promise<WelcomeSample> | undefined;
const projectFinishAlerts = new Map<string, string>();
const revisionReads = new Map<string, Promise<string | null>>();

function currentWorkspaceRevision(root: string): Promise<string | null> {
  const pending = revisionReads.get(root);
  if (pending) return pending;
  const read = captureWorkspaceRevision(root).finally(() => revisionReads.delete(root));
  revisionReads.set(root, read);
  return read;
}

function checkpointPath(id: string): string {
  return runCheckpointFile(path.join(app.getPath('userData'), 'run-checkpoints'), id);
}

function matchingCheckpoint(thread: ThreadSummary): RunCheckpoint | null {
  if (!thread.lastInputId) return null;
  const checkpoint = readRunCheckpoint(checkpointPath(thread.id), thread.root);
  return checkpoint?.id === thread.lastInputId ? checkpoint : null;
}

// Settled runs often appear in repeated list broadcasts. Cache the affordance, including absence,
// until the dispatched input changes or the worker/main reports another durable save.
const idleRunActions = new Map<string, Pick<ThreadSummary, 'root' | 'lastInputId' | 'runAction'>>();

function withRunAction(thread: ThreadSummary): ThreadSummary {
  if (thread.origin !== 'project' || !thread.lastInputId
    || (thread.status !== 'stopped' && thread.status !== 'idle')
    || recoveringRuns.has(thread.id) || threads.continuationWaiting(thread.id, thread.lastInputId)) return thread;
  const cached = idleRunActions.get(thread.id);
  if (cached?.lastInputId === thread.lastInputId && cached.root === thread.root) {
    return cached.runAction ? { ...thread, runAction: cached.runAction } : thread;
  }
  let runAction: ThreadSummary['runAction'];
  try {
    const checkpoint = matchingCheckpoint(thread);
    if (checkpoint) {
      const { status, canResume } = runAvailability(checkpoint, thread, false, false);
      const needsReview = status === 'needs-review' && hasRecordedRunWork(checkpoint);
      if ((canResume || needsReview) && statSync(thread.root).isDirectory()) runAction = canResume ? 'resume' : 'review';
    }
  } catch { /* Unreadable checkpoints and missing folders cannot advertise a Home action. */ }
  idleRunActions.set(thread.id, { root: thread.root, lastInputId: thread.lastInputId, runAction });
  return runAction ? { ...thread, runAction } : thread;
}

async function verifiedCheckpoint(checkpoint: RunCheckpoint | null, id?: string): Promise<boolean> {
  return !!id && checkpoint?.id === id && checkpoint.status === 'completed' && await checkpointReceiptState(checkpoint, currentWorkspaceRevision) === 'current';
}

async function welcomeEvidence(): Promise<WelcomeEvidence> {
  const library = threads.list().filter(thread => thread.origin === 'project');
  const indexed = new Set<string>();
  const facts = new Map<string, number>();
  const revisions = new Map<string, Promise<string | null>>();
  const readRevision = (root: string) => {
    const pending = revisions.get(root);
    if (pending) return pending;
    const read = currentWorkspaceRevision(root);
    revisions.set(root, read);
    return read;
  };
  let verified = 0;
  for (const [index, thread] of library.entries()) {
    if (index % 8 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    let current;
    try { current = threads.get(thread.id); } catch { continue; }
    const snapshot = current.state.snapshot;
    if (snapshot?.graph && snapshot.graph.fileCount > 0 && (snapshot.graph.aiGraphBuilt || snapshot.tools?.graphReady)) indexed.add(thread.root);
    const savedFacts = snapshot?.composer?.facts;
    if (typeof savedFacts === 'number' && Number.isSafeInteger(savedFacts) && savedFacts >= 0 && !facts.has(thread.root)) {
      facts.set(thread.root, savedFacts);
    }
    if (!thread.lastInputId || thread.check === 'tests-edited' || current.summary.lastInputId !== thread.lastInputId) continue;
    try {
      const checkpoint = matchingCheckpoint(thread);
      if (checkpoint?.status === 'completed' && await checkpointReceiptState(checkpoint, readRevision) === 'current') verified++;
    }
    catch { /* a missing or unreadable receipt never counts */ }
  }
  const sample = loadSettings().welcomeSample ?? null;
  return { sample, verified: verified + Number(Boolean(sample)), indexed: indexed.size,
    facts: [...facts.values()].reduce((total, count) => total + count, 0) };
}

function threadList() {
  const undoBin = binRecovery?.latest();
  const library = threads?.list() ?? [];
  if (idleRunActions.size > library.length + 64) {
    const ids = new Set(library.map(thread => thread.id));
    for (const id of idleRunActions.keys()) if (!ids.has(id)) idleRunActions.delete(id);
  }
  return {
    activeId: threads?.activeId ?? null, threads: library.map(withRunAction), shortcutAvailable, shortcut: shortcutLabel(wantedShortcut),
    memoryBudget: threads?.memoryBudget(),
    archivedCount: threadStorage?.archivedCount() ?? 0,
    recovery: threadStorage?.recoverable() ?? [],
    savingError: threadStorage?.lastError() ?? null,
    undoBin,
  };
}
function threadChanged(): void {
  if (listTimer) return;
  listTimer = setTimeout(() => {
    listTimer = undefined;
    broadcast('threads:list', threadList());
    void mobileAdapter?.notifyStatusChanged().catch(() => {});
    updateTray();
    if (quickWindow && !quickWindow.isDestroyed()) quickWindow.webContents.send('threads:quick-activity', quickActivity());
    if (approvalWindow && !approvalWindow.isDestroyed()) {
      approvalWindow.webContents.send('threads:approvals', popupApprovals());
      if (!popupApprovals().length) approvalWindow.hide();
    }
  }, 100);
}
/**
 * Native Liquid Glass (macOS 26+, via `electron-liquid-glass`), or null where it is unavailable — an older
 * macOS, another platform, or the add-on failing to load — in which case the panels use `hud` vibrancy.
 */
interface LiquidGlass { addView(handle: Buffer, options?: { cornerRadius?: number; tintColor?: string; opaque?: boolean }): number }
let liquidGlassModule: LiquidGlass | null | undefined;
function liquidGlass(): LiquidGlass | null {
  if (liquidGlassModule !== undefined) return liquidGlassModule;
  liquidGlassModule = null;
  if (process.platform !== 'darwin') return null;
  try {
    const loaded = require('electron-liquid-glass');
    liquidGlassModule = (loaded?.default ?? loaded) as LiquidGlass;
  } catch (error) {
    console.warn('[threads] Liquid Glass unavailable; using system vibrancy:', (error as Error).message);
  }
  return liquidGlassModule;
}

/**
 * The ⌘2 bar and the approval popup: frameless floating glass panels, dragged by their header and footer
 * (styles.css `.quick-drag`), and limited to their own IPC channels.
 */
function auxiliaryWindow(kind: 'quick' | 'approval' | 'organize'): BrowserWindow {
  const mac = process.platform === 'darwin';
  const glass = liquidGlass();
  const window = new BrowserWindow({
    width: kind === 'quick' ? QUICK_BAR.width : kind === 'organize' ? 760 : 520,
    height: kind === 'quick' ? QUICK_BAR.collapsedHeight : kind === 'organize' ? 620 : 380,
    show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: true,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
    alwaysOnTop: true, roundedCorners: true,
    ...(mac ? { type: 'panel' as const } : {}),
    ...(mac && !glass ? { vibrancy: 'hud' as const, visualEffectState: 'active' as const } : {}),
    title: kind === 'quick' ? 'Bimax Threads' : kind === 'organize' ? 'Organize preview' : 'Bimax needs your decision',
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), ...REQUIRED_WEB_PREFERENCES },
  });
  let glassMode: 'native' | 'vibrancy' = 'vibrancy';
  if (glass) {
    try {
      glass.addView(window.getNativeWindowHandle(), { cornerRadius: kind === 'quick' ? 28 : 22 });
      glassMode = 'native';
    } catch (error) {
      console.warn('[threads] Liquid Glass failed to attach; using system vibrancy:', (error as Error).message);
      if (mac) window.setVibrancy('hud');
    }
  }
  window.setAlwaysOnTop(true, 'floating');
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('close', event => { event.preventDefault(); window.hide(); });
  if (kind === 'quick') {
    // A drag the user made is remembered; the bar resizing itself to its content is not a drag.
    window.on('moved', () => {
      if (quickMoving) return;
      const [x, y] = window.getPosition();
      quickAnchor = { x, y };
      saveSettings({ quickBar: quickAnchor });
    });
    // Like Spotlight, an empty bar goes away when you click elsewhere. One running a task stays up.
    window.on('blur', () => { if (!quickThreadId && !quickPicking && window.isVisible()) window.hide(); });
    // Hiding the bar must not strand a question its task is waiting on: it moves to the approval popup.
    window.on('hide', () => {
      voice.stop(window.webContents.id);
      // FL11: talking goes on in the background; the menu bar shows it and can stop it. A forgotten conversation still
      // ends by itself after two minutes of silence (talk.session.ts QUIET_END_MS).
      if (talkOwner === 'quick' && talk.active) { talkLog('the ⌘2 bar was hidden: talking goes on in the background'); updateTray(); }
      if (quickThreadId && threads.approvals().some(a => a.threadId === quickThreadId)) showThreadApproval();
    });
    // FL11: back on screen, the bar shows the conversation again, so the menu bar goes back to the tasks.
    window.on('show', () => { if (talkOwner === 'quick' && talk.active) updateTray(); });
  }
  const query = { surface: kind, glass: glassMode };
  const url = process.env.ELECTRON_RENDERER_URL;
  if (url) void window.loadURL(`${url}?${new URLSearchParams(query)}`);
  else void window.loadFile(path.join(__dirname, '../renderer/index.html'), { query });
  return window;
}
function quickThreadSnapshot(): QuickThread | null {
  if (!quickThreadId) return null;
  try {
    const { summary, state } = threads.get(quickThreadId);
    const activity = quickActivity();
    return { id: summary.id, title: summary.title, root: summary.root, state, queued: activity?.queued ?? 0, notice: activity?.notice ?? null };
  } catch {
    quickThreadId = null; quickDraftGeneration++;
    return null;
  }
}
/** The ⌘2 bar's footer: how many messages its task has queued, and why it is waiting (backlog N12). */
function quickActivity(): { id: string; queued: number; notice: string | null } | null {
  if (!quickThreadId) return null;
  try {
    const summary = threads.summary(quickThreadId);
    return { id: summary.id, queued: summary.queued ?? 0, notice: threadNotice(summary) };
  } catch {
    return null;
  }
}
function sendQuickThread(): void {
  if (quickWindow && !quickWindow.isDestroyed()) quickWindow.webContents.send('threads:quick-thread', quickThreadSnapshot());
}
/** Size the bar to its content, growing from where the user put it (see quick.bar.ts). */
function applyQuickBounds(requestedHeight: number): void {
  if (!quickWindow || quickWindow.isDestroyed()) return;
  const current = quickWindow.getBounds();
  const anchor = quickAnchor ?? { x: current.x, y: current.y };
  const area = screen.getDisplayMatching({ ...current, ...anchor }).workArea;
  const next = quickBarBounds(anchor, requestedHeight, area);
  if (next.x === current.x && next.y === current.y && next.width === current.width && next.height === current.height) return;
  quickHeight = next.height;
  quickMoving = true;
  // Animated only for a real change of shape (pill to conversation); streaming growth is a few pixels at a time.
  quickWindow.setBounds(next, process.platform === 'darwin' && Math.abs(next.height - current.height) > 48);
  setTimeout(() => { quickMoving = false; }, 250);
}
/** `context`: a folder chosen in Bimax itself (the welcome screen), used instead of Finder's; it never hides the bar. */
async function showQuickBar(context?: QuickContext): Promise<void> {
  if (waitingForAccount) { revealMainWindow(); return; }
  if (quickWindow?.isVisible() && !context) { quickWindow.hide(); return; }
  // Freeze the Finder folder BEFORE taking keyboard focus, so the bar never reads its own window. A bar that
  // is already running a task keeps that task's folder.
  if (context) quickContext = context;
  else if (!quickThreadId) quickContext = await finderContext();
  if (waitingForAccount) return;
  if (!quickWindow || quickWindow.isDestroyed()) quickWindow = auxiliaryWindow('quick');
  const cursorArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  quickAnchor = quickBarOrigin(loadSettings().quickBar, screen.getAllDisplays().map(d => d.workArea), cursorArea);
  applyQuickBounds(quickHeight);
  quickWindow.webContents.send('threads:context', quickContext);
  sendQuickThread();
  quickWindow.show(); quickWindow.focus();
  // The welcome screen's ⌘2 lesson waits for this: the bar opening IS the lesson (fix list item 21).
  broadcast('threads:quick-shown');
}
/** The Work model in Bimax's own settings, for the "Same as Bimax" menu entry. */
function bimaxModel(): string {
  try { return String(JSON.parse(readFileSync(path.join(os.homedir(), '.breakglass', 'config.json'), 'utf8')).model || ''); } catch { return ''; }
}
// How long turns have taken with each model on this Mac: a running average over the last 20 turns, kept in settings.
const modelTimes = new Map<string, ModelTime>();
let modelTimesLoaded = false;
function loadModelTimes(): Record<string, ModelTime> {
  if (!modelTimesLoaded) { for (const [model, time] of Object.entries(loadSettings().modelTimes ?? {})) modelTimes.set(model, time); modelTimesLoaded = true; }
  return Object.fromEntries(modelTimes);
}
/** A finished turn's time, and whether it failed (FL9: a model that fails often is not "handling tools well"). */
function recordModelTime(id: string, tookMs: number | undefined): void {
  const { summary } = threads.get(id);
  const failed = summary.outcome === 'failed';
  if (!failed && (!tookMs || tookMs < 500)) return;
  loadModelTimes();
  const model = summary.model || bimaxModel();
  if (!model) return;
  modelTimes.set(model, recordTurn(modelTimes.get(model), tookMs ?? 0, failed));
  saveSettings({ modelTimes: Object.fromEntries(modelTimes) });
}
/** The model a new ⌘2 task starts with (FL9: "fastest measured" resolves to a model here). */
function quickModel(): string | undefined {
  return quickModelFor(loadSettings().quickModel, modelCatalog, loadModelTimes());
}
// The provider's model list, asked of a running thread engine (catalogGet) and remembered for when none is running.
let modelCatalog: CatalogModel[] = [];
const catalogWaiters = new Map<number, (models: CatalogModel[]) => void>();
let catalogRequest = 1_000_000_000;
function refreshModelCatalog(): Promise<CatalogModel[]> {
  const running = [quickThreadId, threads.activeId, ...threads.list().map((t) => t.id)].find((id): id is string => !!id && !!threads.engine(id));
  if (!running) return Promise.resolve(modelCatalog);
  const id = ++catalogRequest;
  return new Promise((resolve) => {
    catalogWaiters.set(id, resolve);
    setTimeout(() => { if (catalogWaiters.delete(id)) resolve(modelCatalog); }, 8000);
    threads.send(running, { t: 'catalogGet', id, refresh: false });
  });
}
/** The ⌘2 bar's model menu (thread.models.ts): choose this task's model, or answer again with another. */
async function showModelMenu(mode: 'switch' | 'retry'): Promise<void> {
  const id = quickThreadId;
  if (!id || !quickWindow || quickWindow.isDestroyed()) return;
  loadModelTimes();
  const models = await refreshModelCatalog();
  const items: ModelMenuItem[] = modelMenuItems({
    models, current: threads.get(id).summary.model ?? null, bimaxModel: bimaxModel(),
    quickDefault: loadSettings().quickModel ?? null, times: Object.fromEntries(modelTimes), mode,
  });
  const template: Electron.MenuItemConstructorOptions[] = items.map((item) => {
    if (item.kind === 'separator') return { type: 'separator' };
    if (item.kind === 'header') return { label: item.label, enabled: false };
    if (item.kind === 'default') return { label: item.label, type: 'checkbox', checked: item.checked, click: () => saveSettings({ quickModel: item.model ?? undefined }) };
    return {
      label: item.label, type: mode === 'switch' ? 'checkbox' : 'normal', checked: item.checked,
      click: () => {
        try { if (mode === 'retry') threads.retryWith(id, item.model); else threads.setModel(id, item.model); }
        catch (error) { void dialog.showMessageBox({ type: 'info', message: (error as Error).message }); }
      },
    };
  });
  Menu.buildFromTemplate(template).popup({ window: quickWindow });
}
/** Bring a ⌘2 task back into the bar — from the menu bar, a notification, or ⌘[ / ⌘]. */
function showQuickThread(id: string): void {
  if (waitingForAccount) { revealMainWindow(); return; }
  if (talkOwner === 'quick' && talk.threadId && talk.threadId !== id) talk.end();
  quickThreadId = id;
  if (quickWindow?.isVisible()) { sendQuickThread(); quickWindow.focus(); return; }
  void showQuickBar();
}
/** Open a thread where it lives: a ⌘2 task in the bar, a project in the main window. */
function openThread(id: string): void {
  if (waitingForAccount) { revealMainWindow(); return; }
  if (threads.get(id).summary.origin === 'project') { selectThread(id); revealMainWindow(); }
  else showQuickThread(id);
}
/** N9: say a finished task out loud, when the person turned spoken updates on and is not looking at it. */
function speakFinished(id: string): void {
  if (waitingForAccount) return;
  const { summary, state } = threads.get(id);
  const onScreen = (id === quickThreadId && !!quickWindow?.isVisible()) || (id === threads.activeId && !!win?.isFocused());
  if (!shouldSpeakUpdate({ enabled: loadSettings().speakUpdates === true, onScreen, talking: talk.active, listening: pushTalk.listening })) return;
  const answer = [...state.items].reverse().find((item) => item.kind === 'msg' && item.msg.role === 'assistant');
  speakAloud(spokenUpdate(summary, answer && answer.kind === 'msg' ? answer.msg.content : ''));
}
/** A task finished while it was not on screen: say so, with the start of its answer. */
async function notifyFinished(id: string, force = false): Promise<void> {
  if (waitingForAccount || !Notification.isSupported()) return;
  const { summary, state } = threads.get(id);
  if (summary.origin === 'project' && !force) {
    const runId = projectFinishAlerts.get(id);
    projectFinishAlerts.delete(id);
    if (!runId || runId !== summary.lastInputId || (threads.activeId === id && win?.isFocused())) return;
    let valid = false;
    try { valid = summary.check !== 'tests-edited' && await verifiedCheckpoint(readRunCheckpoint(checkpointPath(id), summary.root), runId); }
    catch { /* review remains available */ }
    const body = valid ? PROJECT_FINISH_ALERT.passed : summary.outcome === 'completed'
      ? PROJECT_FINISH_ALERT.completed : PROJECT_FINISH_ALERT.incomplete;
    const note = new Notification({ title: 'Bimax', body });
    note.on('click', () => openThread(id));
    note.show();
    return;
  }
  const onScreen = (id === quickThreadId && quickWindow?.isVisible()) || (id === threads.activeId && win?.isFocused());
  if (onScreen && !force) return;
  const answer = [...state.items].reverse().find((item) => item.kind === 'msg' && item.msg.role === 'assistant');
  const body = answer && answer.kind === 'msg' ? answer.msg.content.replace(/\s+/g, ' ').trim().slice(0, 160) : 'Finished.';
  // The subtitle says what the completion check found (F3), not just that the model stopped.
  const verdict = summary.outcome === 'time-limit' ? 'Stopped at its time limit' : summary.check === 'failed' ? 'Check failed' : summary.check === 'unchecked' ? 'Finished, not checked,' : summary.check === 'passed' ? 'Done, check passed,' : summary.check === 'tests-edited' ? 'Check passed after test edits' : 'Done';
  const note = new Notification({ title: summary.title, subtitle: `${verdict} in ${path.basename(summary.root)}`, body: body || 'Finished.' });
  note.on('click', () => openThread(id));
  note.show();
}
/** Dictation (voice.ts): one on-device helper per dictation; its events go only to the window that started it. */
const voiceHelper = (): string => voiceHelperPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() });
const voice = new VoiceSessions({
  spawn: (args) => {
    const child = spawn(voiceHelper(), args, { stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdout.setEncoding('utf8');
    return child;
  },
  send: (owner, event) => {
    if (owner === PUSH_TALK_OWNER) { pushTalk.onEvent(event); return; }
    const target = electronWebContents.fromId(owner);
    if (target && !target.isDestroyed()) target.send('voice:event', event);
    else voice.cancel(owner);
  },
});
/**
 * Talk mode (talk.session.ts): a spoken conversation through one warm on-device helper, in the ⌘2 bar's task or in the
 * project open in the main window, whichever window started it. The engine it talks to writes replies to be heard
 * (BIMAX_THREAD_VOICE) and answers with a quick model (talkModel): a ⌘2 talk task has both from the start, a project
 * only while talking (ThreadManager.setTalk).
 */
let talkRoot: string | null = null;
let talkModelChoice: string | undefined;
let talkOwner: 'quick' | 'main' = 'quick';
let talkShown: { state: string; error: string | null } = { state: 'off', error: null };
/** Talk mode's own trail (userData/talk.log): its states, errors and why it ended. Never what was said. */
function talkLog(line: string): void {
  try {
    const file = path.join(app.getPath('userData'), 'talk.log');
    if (existsSync(file) && statSync(file).size > 512_000) renameSync(file, `${file}.1`);
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch { /* the trail must never get in the way of talking */ }
}
const talkWindow = (): BrowserWindow | null => (talkOwner === 'main' ? win : quickWindow);
const talk = new TalkSession({
  spawn: (onEvent, onExit) => {
    const context = ['Bimax', ...(talkRoot ? [path.basename(talkRoot)] : [])];
    // N7: the voice and speed chosen in Settings → Voice.
    const args = [...helperArguments('--talk', { locales: app.getPreferredSystemLanguages(), context }), ...speakingArguments(loadSettings()),
      ...(loadSettings().talkBargeIn === true ? ['--barge-in'] : [])];
    const child = spawn(voiceHelper(), args, { stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdout.setEncoding('utf8');
    // A command written just as the helper exits must not become an uncaught EPIPE in the main process.
    child.stdin.on('error', () => {});
    child.on('exit', (code, signal) => talkLog(`helper exited code=${code} signal=${signal ?? '-'}`));
    talkLog(`helper starts for the ${talkOwner === 'main' ? 'main window' : '⌘2 bar'}`);
    return talkHelper(child, (event) => {
      if (event.event !== 'partial' && event.event !== 'level') {
        const detail = event.event === 'utterance' ? ` (${String(event.text ?? '').length} chars)`
          : event.event === 'error' ? `: ${event.message}`
          : event.event === 'ready' ? ` voice=${event.voice} quality=${event.quality} locale=${event.locale}` : '';
        talkLog(`helper ${event.event}${detail}`);
      }
      onEvent(event);
    }, onExit);
  },
  openThread: () => {
    if (talkOwner === 'main') {
      const id = threads.activeId;
      if (!id) throw new Error('Open a project to talk about it.');
      threads.setTalk(id, true, talkModelChoice);
      threads.start(id);
      return id;
    }
    // Talking again in the bar's talk task carries on that conversation; otherwise a new task starts in the bar's folder.
    if (!talkRoot) throw new Error('Choose a folder for this task first.');
    const shown = quickThreadSnapshot();
    const id = shown && shown.root === talkRoot && threads.get(shown.id).summary.voice
      ? shown.id
      : threads.create(talkRoot, '', 'quick', talkModelChoice, true);
    quickThreadId = id;
    threads.start(id);
    sendQuickThread();
    return id;
  },
  submit: (id, words, engineText) => threads.submit(id, engineText, words),
  answer: (id, requestId, text) => {
    const pending = threads.approvals().find((a) => a.threadId === id && a.request.id === requestId);
    if (!pending) throw new Error('That question has expired.');
    threads.send(id, { t: 'reply', id: requestId, value: text, approvalToken: pending.token });
    // A window closes a card it answered itself; one answered by voice is closed from the thread's own state.
    if (talkOwner === 'main' && id === threads.activeId) threads.select(id);
    else if (id === quickThreadId) sendQuickThread();
  },
  interrupt: (id) => threads.send(id, { t: 'interrupt' }),
  show: (view) => {
    if (view.state !== talkShown.state || view.error !== talkShown.error) talkLog(`state ${view.state}${view.error ? ` (${view.error})` : ''}`);
    const stateChanged = view.state !== talkShown.state;
    talkShown = { state: view.state, error: view.error };
    // FL11: the menu bar follows the conversation while the bar is hidden.
    if (stateChanged && talkOwner === 'quick' && !quickWindow?.isVisible()) updateTray();
    const target = talkWindow();
    if (target && !target.isDestroyed()) target.webContents.send('talk:state', view);
  },
  // A project goes back to its own model and style once the talking is over.
  closed: (id) => {
    talkLog(`ended${id ? ` in thread ${id}` : ''}`);
    updateTray();
    if (!id || talkOwner !== 'main') return;
    try { threads.setTalk(id, false); } catch { /* the thread is gone */ }
  },
});
/** Threads that were busy when their folder's rules changed: they restart on the new rules when their turn ends. */
const rulesStale = new Set<string>();
/** The rule a correction offered in the ⌘2 bar (N10), until it is saved or another offer replaces it. */
let teachOffer: RuleOffer | null = null;
/** Save a folder's rules; idle engines there restart on them now (resuming their conversation), busy ones after their turn. */
function saveFolderRules(root: string, rules: { text: string; protect: string[] }, note: string): void {
  const all = { ...(loadSettings().folderRules ?? {}) };
  if (rules.text || rules.protect.length) all[root] = rules;
  else delete all[root];
  saveSettings({ folderRules: all });
  restartThreadsIn(root);
  if (quickThreadId && threads.get(quickThreadId).summary.root === root) threads.addNote(quickThreadId, note);
}
/** A folder's settings changed: idle engines there restart on them now (resuming their conversation), busy ones after their turn. */
function restartThreadsIn(root: string): void {
  for (const thread of threads.list()) {
    if (thread.root !== root || !threads.engine(thread.id)) continue;
    if (!threads.restartIfIdle(thread.id)) rulesStale.add(thread.id);
  }
}
/** The folder whose rules the bar is editing — fixed when the editor opens, so a save cannot land on another folder. */
let rulesEditingRoot: string | null = null;
/** The words the user first gave a task — what a repeat of it asks again. */
function firstPrompt(id: string): string | null {
  const item = threads.get(id).state.items.find((entry) => entry.kind === 'msg' && entry.msg.role === 'user');
  return item && item.kind === 'msg' ? item.msg.content.trim() || null : null;
}
/** Watches folders for their triggers while Bimax is open; created once threads exist. */
let folderTriggers: FolderTriggers | null = null;
/** Wakes tasks asked for (backlog F4, wakes.ts): a time, a folder change, a CI result. Armed once threads load. */
let wakes: Wakes | null = null;

/** The CI runs for one commit, from the GitHub CLI in the task's folder (F4). */
function ciRunsFor(root: string, sha: string): Promise<CiState> {
  return new Promise((resolve) => {
    execFile('gh', ['run', 'list', '--commit', sha, '--json', 'name,status,conclusion,url', '--limit', '30'], { cwd: root, timeout: 20_000 }, (error, stdout, stderr) => {
      if (error) { resolve({ state: 'error', message: (stderr || error.message).trim().split('\n')[0].slice(0, 200) }); return; }
      try {
        const runs = JSON.parse(stdout) as Array<{ name?: string; status?: string; conclusion?: string; url?: string }>;
        if (!runs.length || runs.some((run) => run.status !== 'completed')) { resolve({ state: 'waiting' }); return; }
        resolve({ state: 'done', runs: runs.map((run) => ({ name: String(run.name ?? 'run'), status: String(run.status), conclusion: String(run.conclusion ?? ''), url: run.url })) });
      } catch {
        resolve({ state: 'error', message: 'gh returned something that is not a list of runs' });
      }
    });
  });
}
const loadTriggers = (): FolderTrigger[] => validTriggers(loadSettings().folderTriggers, os.homedir());
function saveTriggers(list: FolderTrigger[]): void {
  saveSettings({ folderTriggers: list });
  updateTray();
  void folderTriggers?.sync(list);
}
const removeTrigger = (id: string): void => saveTriggers(loadTriggers().filter((t) => t.id !== id));
/** Resuming counts from now, like a schedule: files that arrived while it was paused are not run. */
const setTriggerEnabled = (id: string, enabled: boolean): void =>
  saveTriggers(loadTriggers().map((t) => (t.id === id ? { ...t, enabled, pausedReason: undefined } : t)));
/**
 * One run of a folder trigger (folder.triggers.ts, backlog FL1): a new ⌘2 task on the files that arrived, which asks
 * before changing anything like every task. 'busy' (four tasks running, or a task working in or around the folder)
 * creates nothing, so the files wait; a run never shares its folder, so the undo journal's entries are its own.
 */
function startTriggered(trigger: FolderTrigger, files: string[], followUp: boolean): StartResult {
  const running = threads.list().filter((t) => ['working', 'starting', 'needs-you'].includes(t.status));
  if (running.length >= 4 || running.some((t) => insideFolder(t.root, trigger.root) || insideFolder(trigger.root, t.root))) return 'busy';
  try {
    const id = threads.create(trigger.root, '', 'quick', trigger.model || quickModel());
    threads.addNote(id, `${describeTrigger(trigger)} · folder trigger${followUp ? ' · these files appeared while its last run was working' : ''}`);
    const { text, display } = runMessage(trigger, files);
    threads.submit(id, text, display, true);
    if (Notification.isSupported()) {
      const what = files.length === 1 ? path.basename(files[0]) : `${files.length} new files`;
      const note = new Notification({ title: `Started: ${trigger.title}`, subtitle: `${what} in ${path.basename(trigger.root)}`, body: 'It will ask before it changes anything.' });
      note.on('click', () => openThread(id));
      note.show();
    }
    return { threadId: id };
  } catch (error) {
    return { error: (error as Error).message };
  }
}
// ── Folders with an outcome (backlog FL1 part 2, folder.outcomes.ts) ─────────────────────────────
const loadOutcomes = (): Record<string, FolderOutcome> => validOutcomes(loadSettings().folderOutcomes, os.homedir());
function saveOutcomes(all: Record<string, FolderOutcome>): void {
  saveSettings({ folderOutcomes: all });
  updateTray();
}
/** Set or change a folder's outcome. Its trigger runs the outcome's words on every arrival; tasks there restart on it. */
function setOutcome(root: string, goal: string): string | null {
  const problem = triggerFolderProblem(root, os.homedir());
  if (problem) return problem;
  const all = loadOutcomes();
  const existing = all[root];
  if (!existing && Object.keys(all).length >= 20) return 'Bimax already keeps 20 folders ready.';
  const triggers = loadTriggers();
  const current = existing ? triggers.find((t) => t.id === existing.triggerId) : undefined;
  if (!current && triggers.length >= MAX_TRIGGERS) return `Bimax already watches ${MAX_TRIGGERS} folders.`;
  const title = `Keep ${path.basename(root)} ready`;
  const trigger = current ? { ...current, title, prompt: outcomeTaskWords(goal) }
    : newTrigger({ id: randomUUID(), title, root, prompt: outcomeTaskWords(goal), kind: 'any', now: Date.now() });
  saveTriggers([...triggers.filter((t) => t.id !== trigger.id), trigger]);
  all[root] = { root, goal, createdAt: existing?.createdAt ?? Date.now(), triggerId: trigger.id, items: existing?.items ?? {} };
  saveOutcomes(all);
  restartThreadsIn(root);
  return null;
}
function clearOutcome(root: string): void {
  const all = loadOutcomes();
  const outcome = all[root];
  if (!outcome) return;
  delete all[root];
  saveOutcomes(all);
  removeTrigger(outcome.triggerId);
  restartThreadsIn(root);
}
/** A task on the files already in the folder, so the queue does not wait for new arrivals. */
async function checkOutcomeNow(root: string): Promise<string | null> {
  const outcome = loadOutcomes()[root];
  if (!outcome) return 'This folder has no outcome.';
  const running = threads.list().filter((t) => ['working', 'starting', 'needs-you'].includes(t.status));
  if (running.length >= 4 || running.some((t) => insideFolder(t.root, root) || insideFolder(root, t.root))) return 'A task is already working in this folder; check again when it is done.';
  const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
  const files = filesToCheck(entries.filter((entry) => entry.isFile()).map((entry) => entry.name), root);
  if (!files.length) return 'There are no files directly in this folder to check.';
  const id = threads.create(root, '', 'quick', quickModel());
  const folder = path.basename(root);
  threads.submit(id, `${outcomeTaskWords(outcome.goal)}\n\n[Check the files already in ${folder}:]\n${files.map((file) => `- ${file}`).join('\n')}`,
    `Check ${files.length} file${files.length === 1 ? '' : 's'} in ${folder} against: ${outcome.goal}`, true);
  showQuickThread(id);
  return null;
}
/** The menu bar's folders with an outcome: what needs you (click to show the file), how many are ready. */
function outcomeMenu(): Electron.MenuItemConstructorOptions[] {
  const all = Object.values(loadOutcomes());
  const header: Electron.MenuItemConstructorOptions[] = [{ label: 'Keep a Folder Ready…', click: () => void pickOutcomeFolder() }];
  if (!all.length) return [...header, { type: 'separator' }];
  return [
    ...all.map((stored): Electron.MenuItemConstructorOptions => {
      const outcome = forgetGone(stored, (file) => existsSync(file));
      const queue = outcomeQueue(outcome);
      return { label: `${path.basename(outcome.root)}: ${queueLine(queue)}`, submenu: [
        { label: outcome.goal.length > 90 ? `${outcome.goal.slice(0, 89)}…` : outcome.goal, enabled: false },
        ...(queue.needsYou.length ? [{ type: 'separator' as const }, { label: 'Needs you', enabled: false },
          ...queue.needsYou.slice(0, 15).map((item): Electron.MenuItemConstructorOptions => ({
            label: `${item.path} — ${item.reason}`.slice(0, 100), click: () => shell.showItemInFolder(path.join(outcome.root, item.path)),
          }))] : []),
        ...(queue.ready.length ? [{ label: `${queue.ready.length} ready`, enabled: false }] : []),
        { type: 'separator' },
        { label: 'Check the Files Here Now', click: () => { void checkOutcomeNow(outcome.root).then((problem) => { if (problem) void dialog.showMessageBox({ type: 'info', message: problem }); }); } },
        { label: 'Change the Outcome…', click: () => void openOutcomeEditor(outcome.root) },
        { label: 'Open Folder', click: () => void shell.openPath(outcome.root) },
        { label: 'Stop Keeping It Ready', click: () => clearOutcome(outcome.root) },
      ] };
    }),
    ...header,
    { type: 'separator' },
  ];
}
let outcomeEditingRoot: string | null = null;
async function openOutcomeEditor(root: string): Promise<void> {
  outcomeEditingRoot = root;
  if (!quickWindow?.isVisible() || (quickThreadSnapshot()?.root ?? quickContext.root) !== root) { quickThreadId = null; quickDraftGeneration++; await showQuickBar({ root, source: 'Selected folder' }); }
  quickWindow?.webContents.send('threads:open-outcome');
}
async function pickOutcomeFolder(): Promise<void> {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: 'Choose a folder to keep ready', buttonLabel: 'Choose' });
  if (result.canceled || !result.filePaths[0]) return;
  await openOutcomeEditor(await fsp.realpath(result.filePaths[0]));
}
// ── A preview you can rearrange (backlog FL2, organize.plan.ts) ──────────────────────────────────
// The Organize preview (backlog FL2) lives in organize.window.ts; this is what it needs from here.
setOrganizeHost({
  createWindow: () => auxiliaryWindow('organize'),
  summary: (id) => threads.get(id).summary,
  addNote: (id, text) => threads.addNote(id, text),
  protectedIn: (root) => loadSettings().folderRules?.[root]?.protect ?? [],
});

// Night shift (backlog FL5) runs in night.runner.ts; this is what it needs from here.
setNightRunnerHost({
  threads: () => threads,
  quickModel: () => quickModel(),
  showQuickThread: (id) => showQuickThread(id),
  openThread: (id) => openThread(id),
});

// ── Muscle memory (backlog FL6, skill.capture.ts) ────────────────────────────────────────────────
/** The draft a "Save as a Skill" card is editing; only its name and description come back from the bar. */
let skillEditing: { threadId: string; draft: SkillDraft } | null = null;
/** Threads already told "its check passed — save it as a skill", so a follow-up does not repeat it. */
const skillHinted = new Set<string>();
function draftSkill(id: string): SkillDraft {
  const { summary, state } = threads.get(id);
  const first = state.items.find((item) => item.kind === 'msg' && item.msg.role === 'user');
  const since = first && first.kind === 'msg' ? Date.parse(String(first.msg.timestamp)) || 0 : 0;
  const touched = touchedSince(threadStateRoot(app.getPath('userData'), summary.root, summary.origin), since, summary.id);
  return skillDraft({ title: summary.title, request: firstPrompt(id) ?? summary.title, items: state.items, touched });
}
function openSkillCard(id: string): void {
  const draft = draftSkill(id);
  skillEditing = { threadId: id, draft };
  quickWindow?.webContents.send('threads:open-skill', draft);
}

/** The bar's night shift card: the folder it would work on, and the cap to warn about. */
let nightEditingRoot: string | null = null;

/** The menu bar's "Folder triggers": each with why it is paused, Pause/Resume and Stop watching. */
function triggerMenu(): Electron.MenuItemConstructorOptions[] {
  const list = loadTriggers();
  if (!list.length) return [];
  return [
    { label: 'Folder triggers', submenu: list.map((t): Electron.MenuItemConstructorOptions => ({
      label: `${t.enabled ? '' : 'Paused · '}${t.title.slice(0, 48)} — ${describeTrigger(t)}`,
      submenu: [
        { label: t.enabled ? 'Watching while Bimax is open' : (t.pausedReason ?? 'Paused').slice(0, 90), enabled: false },
        { label: t.enabled ? 'Pause' : 'Resume', click: () => setTriggerEnabled(t.id, !t.enabled) },
        { type: 'separator' },
        { label: 'Stop watching', click: () => removeTrigger(t.id) },
      ],
    })) },
    { type: 'separator' },
  ];
}
/**
 * ⋯ in the ⌘2 bar: repeat this task on a schedule (schedules.ts), run it when files arrive (folder.triggers.ts), or edit
 * this folder's rules (folder.rules.ts).
 */

// Export or share a conversation (backlog N4) lives in conversation.share.ts; this is the state it reads.
setConversationShareHost({
  parentWindow: () => (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible() ? quickWindow : win),
  thread: (id) => { const { summary, state } = threads.get(id); return { summary, items: state.items }; },
  addNote: (id, text) => threads.addNote(id, text),
  projectDir: () => projectDir(),
});

function showMoreMenu(): void {
  if (!quickWindow || quickWindow.isDestroyed()) return;
  const snapshot = quickThreadSnapshot();
  const root = snapshot?.root ?? quickContext.root ?? null;
  const prompt = snapshot ? firstPrompt(snapshot.id) : null;
  const template: Electron.MenuItemConstructorOptions[] = [];
  const existing = snapshot && prompt ? loadSchedules().find((s) => s.root === snapshot.root && s.prompt === prompt) : undefined;
  if (snapshot && prompt && existing) {
    template.push(
      { label: `Repeats ${describeSchedule(existing).replace(/^Every/, 'every')}`, enabled: false },
      { label: 'Stop repeating', click: () => { removeSchedule(existing.id); threads.addNote(snapshot.id, 'This task no longer repeats.'); } },
    );
  } else if (snapshot && prompt) {
    template.push({ label: 'Repeat this task', enabled: false });
    const now = new Date();
    for (const cadence of ['daily', 'weekdays', 'weekly'] as Cadence[]) {
      const draft = newSchedule({ id: randomUUID(), title: snapshot.title, root: snapshot.root, prompt, model: threads.get(snapshot.id).summary.model, cadence, now });
      template.push({ label: describeSchedule(draft), click: () => {
        saveSchedules([...loadSchedules(), draft]);
        threads.addNote(snapshot.id, `Repeats ${describeSchedule(draft).replace(/^Every/, 'every')}. Each run starts a new task in ${path.basename(snapshot.root)} and asks before changing anything. Manage it from Bimax in the menu bar.`);
      } });
    }
  } else {
    template.push({ label: 'Repeat this task', enabled: false, sublabel: 'Send a task first' });
  }
  if (snapshot && prompt) {
    const watching = loadTriggers().find((t) => t.root === snapshot.root && t.prompt === prompt);
    template.push({ type: 'separator' });
    if (watching) {
      template.push(
        { label: `Runs ${describeTrigger(watching).replace(/^When/, 'when')}`, enabled: false },
        { label: 'Stop watching', click: () => { removeTrigger(watching.id); threads.addNote(snapshot.id, 'This task no longer runs when files arrive.'); } },
      );
    } else {
      const refusal = triggerFolderProblem(snapshot.root, os.homedir())
        ?? (loadTriggers().length >= MAX_TRIGGERS ? `Bimax already watches ${MAX_TRIGGERS} folders` : null);
      template.push({ label: `Run this task when files arrive in ${path.basename(snapshot.root)}`, enabled: false, ...(refusal ? { sublabel: refusal } : {}) });
      if (!refusal) {
        for (const kind of ARRIVAL_KINDS) {
          const draft = newTrigger({ id: randomUUID(), title: snapshot.title, root: snapshot.root, prompt, model: threads.get(snapshot.id).summary.model, kind, now: Date.now() });
          template.push({ label: arrivalLabel(kind), click: () => {
            saveTriggers([...loadTriggers(), draft]);
            threads.addNote(snapshot.id, `${describeTrigger(draft)}, Bimax runs this task on the new files while it is open. Each run starts a new task, asks before changing anything, and ends with a list of what it changed. Manage it from Bimax in the menu bar.`);
          } });
        }
      }
    }
  }
  template.push({ type: 'separator' });
  template.push(root
    ? { label: `Rules for ${path.basename(root)}…`, click: () => quickWindow?.webContents.send('threads:open-rules') }
    : { label: 'Rules for this folder…', enabled: false, sublabel: 'Choose a folder first' });
  // FL6: keep what worked as a skill.
  if (snapshot && prompt) template.push({ label: 'Save as a Skill…', click: () => openSkillCard(snapshot.id) });
  // FL5: work on something overnight in an isolated checkout.
  if (root) template.push({ label: 'Work on This Tonight…', click: () => { nightEditingRoot = root; quickWindow?.webContents.send('threads:open-night', { root, goal: snapshot && prompt ? prompt : '', cap: dailyCapUsd() }); } });
  // FL1 part 2: this folder's outcome and its queue.
  if (root) {
    const outcome = loadOutcomes()[root];
    template.push({ label: outcome ? `Keep ${path.basename(root)} ready · ${queueLine(outcomeQueue(forgetGone(outcome, (file) => existsSync(file))))}…` : `Keep ${path.basename(root)} ready…`, click: () => void openOutcomeEditor(root) });
  }
  // N4: this conversation as Markdown, a PDF, or through the share sheet.
  if (snapshot) template.push({ type: 'separator' }, ...exportMenuItems(() => threadConversation(snapshot.id)));
  Menu.buildFromTemplate(template).popup({ window: quickWindow });
}
/** The app's menu bar (app.menu.ts, fix list item 19). Rebuilt when the ⌘2 shortcut changes, since File names it. */
function installAppMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate({
    appName: app.getName(),
    isMac: process.platform === 'darwin',
    dev: !app.isPackaged,
    send: (command) => {
      if (waitingForAccount) { revealMainWindow(); return; }
      if (!win || win.isDestroyed()) return;
      win.show();
      win.webContents.send('menu:command', command);
    },
    openQuickBar: () => { void showQuickBar(); },
    quickShortcut: shortcutLabel(wantedShortcut),
    ...(app.isPackaged && process.platform === 'darwin' ? { calculatorPreview: { start: () => void calculatorPreview.arm(), stop: () => calculatorPreview.stop() } } : {}),
  })));
}
/** The menu bar's Keyboard shortcut menu (quick.shortcut.ts, backlog N14). A refused choice keeps the shortcut the bar had. */
function chooseShortcut(accelerator: string): void {
  const result = switchShortcut(shortcutRegistry, shortcutAvailable ? wantedShortcut : null, accelerator, () => { void showQuickBar(); });
  if (result.ok) {
    wantedShortcut = accelerator;
    shortcutAvailable = true;
    saveSettings({ quickShortcut: accelerator });
  } else {
    shortcutAvailable = result.active !== null;
    void dialog.showMessageBox({
      type: 'info', message: `${shortcutLabel(accelerator)} is used by another app.`,
      detail: result.active ? `Bimax kept ${shortcutLabel(result.active)}.` : 'Choose another shortcut from Bimax in the menu bar.',
    });
  }
  threadChanged();
  updateTray();
  installAppMenu();
}
let tray: Tray | null = null;
/** The menu bar item: running and waiting tasks at a glance, and a menu of recent ones (thread.tray.ts). */
function updateTray(): void {
  if (process.platform !== 'darwin' || !threads) return;
  if (!tray) tray = new Tray(nativeImage.createEmpty());
  if (waitingForAccount) {
    tray.setTitle('Bimax');
    tray.setToolTip('Sign in to Bimax');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Sign in to Bimax', click: revealMainWindow },
      { label: 'Quit Bimax', role: 'quit' },
    ]));
    return;
  }
  const list = threads.list();
  const talkingInBackground = talkOwner === 'quick' && talk.active && !quickWindow?.isVisible();
  tray.setTitle(pushTalkListening ? '● Listening' : (talkingInBackground ? talkTrayTitle(talk.current) : null) ?? trayTitle(list));
  tray.setToolTip(trayTooltip(list, shortcutLabel(wantedShortcut)));
  const entries = trayEntries(list);
  // FL11: a conversation going on with the ⌘2 bar hidden can be seen and stopped from here.
  const talkControls: Electron.MenuItemConstructorOptions[] = talkOwner === 'quick' && talk.active ? [
    { label: `Talking · ${talkTrayTitle(talk.current)?.replace('🎙 ', '') ?? ''}`, enabled: false },
    ...(['speaking', 'thinking', 'waiting'].includes(talk.current.state) ? [{ label: 'Interrupt and Listen', click: () => talk.interrupt() }] : []),
    { label: 'Show the Conversation', click: () => { if (talk.threadId) showQuickThread(talk.threadId); } },
    { label: 'Stop Talking', click: () => talk.end() },
    { type: 'separator' },
  ] : [];
  const template: Electron.MenuItemConstructorOptions[] = [
    ...talkControls,
    { label: 'Bimax tasks', enabled: false },
    ...(entries.length ? entries.map((entry) => ({ label: entry.label, click: () => openThread(entry.id) })) : [{ label: 'No tasks yet', enabled: false }]),
    { type: 'separator' },
    // FL7: tasks the person bookmarked, to come back to.
    ...(list.some((t) => t.bookmark) ? [{ label: 'Bookmarks', submenu: list.filter((t) => t.bookmark).slice(0, 12).map((t): Electron.MenuItemConstructorOptions => ({
      label: `${t.title.slice(0, 40)} — ${t.bookmark!.note.slice(0, 50)}`, click: () => openThread(t.id),
    })) }, { type: 'separator' as const }] : []),
    ...scheduleMenu(),
    ...outcomeMenu(),
    ...triggerMenu(),
    { label: 'New ⌘2 Task', click: () => { quickThreadId = null; quickDraftGeneration++; if (quickWindow?.isVisible()) sendQuickThread(); else void showQuickBar(); } },
    { label: `Keyboard shortcut: ${shortcutLabel(wantedShortcut)}`, submenu: [
      ...(shortcutAvailable ? [] : [{ label: `${shortcutLabel(wantedShortcut)} is used by another app. Choose another:`, enabled: false }]),
      ...SHORTCUT_CHOICES.map((choice): Electron.MenuItemConstructorOptions => ({
        label: choice.label, type: 'radio', checked: choice.accelerator === wantedShortcut, enabled: choice.accelerator !== pushTalkShortcut?.accelerator, click: () => chooseShortcut(choice.accelerator),
      })),
    ] },
    { label: `Talk anywhere: ${pushTalkShortcut?.label ?? 'Off'}`, submenu: [
      { label: 'Hold the shortcut in any app, speak, let go', enabled: false },
      { label: 'Off', type: 'radio', checked: !pushTalkShortcut, click: () => choosePushTalk(null) },
      ...PUSH_TALK_CHOICES.map((choice): Electron.MenuItemConstructorOptions => ({
        label: choice.label, type: 'radio', checked: choice.accelerator === pushTalkShortcut?.accelerator, enabled: choice.accelerator !== wantedShortcut, click: () => choosePushTalk(choice),
      })),
      { type: 'separator' },
      { label: 'Answer out loud', type: 'radio', checked: pushTalkAnswer(loadSettings().pushTalkAnswer) === 'voice', click: () => { saveSettings({ pushTalkAnswer: 'voice' }); updateTray(); } },
      { label: 'Answer as a notification', type: 'radio', checked: pushTalkAnswer(loadSettings().pushTalkAnswer) === 'notification', click: () => { saveSettings({ pushTalkAnswer: 'notification' }); updateTray(); } },
    ] },
    { label: 'Speak When a Task Finishes', type: 'checkbox', checked: loadSettings().speakUpdates === true, click: (item) => { saveSettings({ speakUpdates: item.checked }); updateTray(); } },
    existsSync(quickActionPath(os.homedir()))
      ? { label: `Remove “${QUICK_ACTION_NAME}” from Finder`, click: () => void removeQuickAction() }
      : { label: `Add “${QUICK_ACTION_NAME}” to Finder…`, click: () => void addQuickAction() },
    { label: 'Open Bimax', click: () => revealMainWindow() },
    { type: 'separator' },
    { label: 'Quit Bimax', role: 'quit' },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}
/** The most a Copy button may put on the clipboard: a whole long reply fits many times over. */
const MAX_COPY_CHARS = 5_000_000;
/** The thread the main window is showing, while the window is on screen: it asks that thread's questions itself. */
function mainWindowThread(): string | null {
  return win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? threads?.activeId ?? null : null;
}
/** The popup's decisions: not those the main window or a visible ⌘2 bar already asks (approval.notification.ts). */
function popupApprovals(): ThreadApproval[] {
  if (!threads) return [];
  const inBar = quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible() ? quickThreadId : null;
  return popupDecisions(threads.approvals(), [mainWindowThread(), inBar]);
}
function showThreadApproval(): void {
  if (waitingForAccount || !popupApprovals().length) return;
  if (!approvalWindow || approvalWindow.isDestroyed()) approvalWindow = auxiliaryWindow('approval');
  approvalWindow.webContents.send('threads:approvals', popupApprovals());
  approvalWindow.showInactive();
}
let projectWatcher: ProjectWatch | null = null;
const capabilityReplay = new CapabilityReplay();
let lastStatus: SupervisorStatus | null = null;
let latestUiSnapshot: unknown = null;
let latestReviewSnapshot: unknown = null;

// Phase 9 S29-F: one automatic decision class. Other runtime/rendering decisions are reported in
// shadow mode; Reduce Motion remains a hard renderer constraint. `off` is the explicit override.
const adaptivePolicy = new AdaptiveRuntimePolicy({
  canaryEnabled: process.env.BIMAX_ADAPTIVE_CONCURRENCY !== 'off',
});
// WP-2 (record 57): the rendering half of the same policy, which until now was hardcoded to shadow
// mode at its only call site — computed every 30 s and thrown away. `off` is the explicit override,
// mirroring BIMAX_ADAPTIVE_CONCURRENCY. Reduce Motion is unaffected either way: renderingPolicy
// treats it as a hard accessibility constraint, not a canary decision.
const adaptiveRenderingEnabled = process.env.BIMAX_ADAPTIVE_RENDERING !== 'off';
let thermalState: ThermalState = 'unknown';
let lastInteractionAt = Number.NEGATIVE_INFINITY;
let reduceMotion = false;
let capabilityCache: {
  project: string;
  at: number;
  environment: EnvironmentCapabilitySnapshot;
  alchemist: AlchemistCapabilitySnapshot;
} | null = null;

async function workspaceCapabilities(): Promise<{
  environment: EnvironmentCapabilitySnapshot;
  alchemist: AlchemistCapabilitySnapshot;
} | null> {
  const project = projectDir();
  if (!project) return null;
  if (capabilityCache && capabilityCache.project === project && Date.now() - capabilityCache.at < 30_000) {
    return capabilityCache;
  }
  const environment = await inspectEnvironmentCapabilities(project);
  const alchemist = await inspectAlchemistCapabilities(environment);
  capabilityCache = { project, at: Date.now(), environment, alchemist };
  return { environment, alchemist };
}

// One packaged Bimax process owns the coding engine. A second launch only brings it forward.
const ownsSingleInstance = app.requestSingleInstanceLock();
if (!ownsSingleInstance) {
  // Quitting silently made a refusal indistinguishable from a broken build: the terminal printed
  // "starting electron app..." and then exited 0, with nothing anywhere saying a second instance
  // had been declined. Name the directory that is contended, because that is the actionable part
  // — the holder is frequently the INSTALLED Bimax rather than another dev run, and before the
  // block at the top of this file the two resolved to the very same userData.
  console.error(`[bimax] another Bimax already owns ${app.getPath('userData')} — bringing that one forward instead of starting a second.`);
  app.quit();
}

function revealMainWindow(): void {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return;
  }
  if (taskLinksReady) createWindow();
}

app.on('second-instance', revealMainWindow);

// ── bimax://task links (backlog N2) ──────────────────────────────────────────────────────────────
// macOS delivers a link that launched Bimax before the app is ready, so links wait until threads exist.
const pendingTaskLinks: string[] = [];
let taskLinksReady = false;
app.on('open-url', (event, url) => {
  event.preventDefault();
  if (taskLinksReady) void openTaskLink(url);
  else pendingTaskLinks.push(url);
});

// ── Files handed to Bimax (backlog N3) ───────────────────────────────────────────────────────────
// Finder's "Ask Bimax" Quick Action runs `open -b ai.bimax.app <files>`; a drop on the Dock icon and Open With arrive
// the same way. macOS sends one event per file, so they are gathered briefly and open ONE ⌘2 bar with all of them.
const openedFiles: string[] = [];
let openedFilesTimer: NodeJS.Timeout | null = null;
app.on('open-file', (event, file) => {
  event.preventDefault();
  openedFiles.push(file);
  if (taskLinksReady) gatherOpenedFiles();
});
function gatherOpenedFiles(): void {
  if (openedFilesTimer) clearTimeout(openedFilesTimer);
  openedFilesTimer = setTimeout(() => { openedFilesTimer = null; void openFilesInBar(openedFiles.splice(0)); }, 250);
}
/** A new ⌘2 task on the files' folder with the files attached; nothing runs until the person sends (finder.action.ts). */
async function openFilesInBar(files: string[]): Promise<void> {
  if (!files.length) return;
  if (waitingForAccount) { revealMainWindow(); return; }
  const context = await openedFilesContext(files, os.homedir());
  if (waitingForAccount) return;
  if (talkOwner === 'quick') talk.end();
  quickThreadId = null; quickDraftGeneration++;
  app.focus({ steal: true });
  await showQuickBar(context);
}
const BIMAX_BUNDLE_ID = 'ai.bimax.app';
/** Finder reads ~/Library/Services when asked; without this a new Quick Action can take minutes to appear. */
function refreshServices(): void {
  execFile('/System/Library/CoreServices/pbs', ['-update'], { timeout: 15_000 }, () => undefined);
}
async function addQuickAction(): Promise<void> {
  try {
    const { added } = await installQuickAction(os.homedir(), BIMAX_BUNDLE_ID);
    refreshServices();
    void dialog.showMessageBox({
      type: 'info',
      message: added ? `“${QUICK_ACTION_NAME}” is in Finder` : `“${QUICK_ACTION_NAME}” was already in Finder`,
      detail: 'Select files or a folder in Finder, then Control-click and choose Quick Actions → Ask Bimax (or Services → Ask Bimax). The ⌘2 bar opens with them attached; nothing runs until you send.',
    });
  } catch (error) {
    void dialog.showMessageBox({ type: 'warning', message: `Bimax could not add “${QUICK_ACTION_NAME}” to Finder`, detail: (error as Error).message });
  }
  updateTray();
}
async function removeQuickAction(): Promise<void> {
  try {
    await macBin.moveToBin(quickActionPath(os.homedir()));
    refreshServices();
  } catch (error) {
    void dialog.showMessageBox({ type: 'warning', message: `Bimax could not remove “${QUICK_ACTION_NAME}”`, detail: (error as Error).message });
  }
  updateTray();
}

// ── Talk anywhere (backlog N8, push.talk.ts) ─────────────────────────────────────────────────────
// Hold the chosen shortcut in any app, speak, let go: a ⌘2 task in Finder's folder, answered out loud or by notification.
const PUSH_TALK_OWNER = -2; // the dictation owner that is the main process itself, not a window
let pushTalkShortcut: PushTalkChoice | null = null;
let pushTalkListening = false;
let pushTalkContext: QuickContext | null = null;
/** ⌘2 tasks started by talking anywhere, and how each one's answer comes back when its turn ends. */
const pushTalkThreads = new Map<string, PushTalkAnswer>();
function tellPushTalk(message: string): void {
  if (Notification.isSupported()) new Notification({ title: 'Bimax', body: message }).show();
}
const pushTalk = new PushToTalk({
  listen: (holdKey) => {
    if (waitingForAccount) pushTalk.onEvent({ event: 'stopped', cancelled: true });
    else voice.start(PUSH_TALK_OWNER, { locales: app.getPreferredSystemLanguages(), context: ['Bimax'], hold: holdKey });
  },
  stop: () => voice.stop(PUSH_TALK_OWNER),
  // Read at the press, while the app the person was in is still in front — the same context ⌘2 reads.
  folder: async () => {
    pushTalkContext = await finderContext();
    const root = pushTalkContext.root;
    return root && root !== '/' && root !== os.homedir() ? root : null;
  },
  submit: (root, words) => {
    if (waitingForAccount) return;
    const answer = pushTalkAnswer(loadSettings().pushTalkAnswer);
    try {
      const id = threads.create(root, '', 'quick', quickModel());
      pushTalkThreads.set(id, answer);
      const request = withContext(words, pushTalkContext?.attachments ?? []);
      threads.submit(id, answer === 'voice' ? `${request}\n\n${TALK_TURN_HINT}` : request, words);
    } catch (error) {
      tellPushTalk((error as Error).message);
    }
  },
  openBar: (words) => { quickThreadId = null; quickDraftGeneration++; void showQuickBar({ root: null, source: 'Choose a folder', error: 'Choose the folder for what you said.', prompt: words }); },
  indicate: (listening) => { pushTalkListening = listening; updateTray(); },
  tell: tellPushTalk,
});
async function pressPushTalk(): Promise<void> {
  if (waitingForAccount) { revealMainWindow(); return; }
  if (!pushTalkShortcut) return;
  if (!pushTalk.listening) {
    if (!voiceSupported(process.platform, os.release(), existsSync(voiceHelper()))) { tellPushTalk('Talking to Bimax needs macOS 26 or later.'); return; }
    const status = systemPreferences.getMediaAccessStatus('microphone');
    const allowed = status === 'granted' || (status === 'not-determined' && await systemPreferences.askForMediaAccess('microphone'));
    if (!allowed) { tellPushTalk('Bimax can’t use the microphone. Turn it on in System Settings → Privacy & Security → Microphone.'); return; }
    if (talk.active) talk.end();
  }
  await pushTalk.press(pushTalkShortcut);
}
/** Change talk anywhere's shortcut (null: off). A shortcut another app holds is refused and the old one kept. */
function choosePushTalk(choice: PushTalkChoice | null): void {
  const previous = pushTalkShortcut;
  if (previous) globalShortcut.unregister(previous.accelerator);
  pushTalkShortcut = null;
  if (choice) {
    if (choice.accelerator !== wantedShortcut && globalShortcut.register(choice.accelerator, () => { void pressPushTalk(); })) pushTalkShortcut = choice;
    else {
      if (previous && globalShortcut.register(previous.accelerator, () => { void pressPushTalk(); })) pushTalkShortcut = previous;
      void dialog.showMessageBox({ type: 'info', message: `${choice.label} is in use`, detail: 'Another app, or the ⌘2 bar, already uses that shortcut. Choose another.' });
    }
  }
  saveSettings({ pushTalkShortcut: pushTalkShortcut?.accelerator });
  updateTray();
}
/** Read a finished spoken request's answer out loud, or show it — once; later turns in the task notify as usual. */
function deliverPushTalkAnswer(id: string, answer: PushTalkAnswer): void {
  if (answer === 'notification') { notifyFinished(id, true); return; }
  const last = [...threads.get(id).state.items].reverse().find((item) => item.kind === 'msg' && item.msg.role === 'assistant');
  speakAloud(last && last.kind === 'msg' ? spokenSummary(last.msg.content) || 'Done.' : 'Done.');
}
/** One spoken line through the voice helper, in the voice and speed chosen in Settings → Voice (N7); a newer one replaces it. */
let speaking: ReturnType<typeof spawn> | null = null;
function speakAloud(text: string, voiceChoice: { talkVoice?: unknown; talkRate?: unknown } = loadSettings()): void {
  if (!existsSync(voiceHelper())) return;
  speaking?.kill();
  const child = spawn(voiceHelper(), ['--say', text.slice(0, 1000), ...localeArguments(app.getPreferredSystemLanguages()), ...speakingArguments(voiceChoice)], { stdio: ['ignore', 'ignore', 'ignore'] });
  speaking = child;
  child.on('error', () => undefined);
  child.on('exit', () => { if (speaking === child) speaking = null; });
}

/** Read a task link, check its folder, and start the task only if the person clicks Start (see bimax.link.ts). */
async function openTaskLink(raw: string): Promise<void> {
  if (waitingForAccount) { revealMainWindow(); return; }
  const refuse = (detail: string) => { void dialog.showMessageBox({ type: 'warning', message: 'Bimax could not open that link', detail }); };
  const link = parseTaskLink(raw, os.homedir());
  if (!link.ok) { refuse(link.error); return; }
  let root: string;
  try {
    root = await fsp.realpath(link.folder);
    if (!(await fsp.stat(root)).isDirectory()) throw new Error('not a folder');
  } catch {
    refuse(`That folder does not exist: ${link.folder}`);
    return;
  }
  if (root === '/' || root === os.homedir()) { refuse('Choose a specific folder rather than your whole home folder.'); return; }
  const { options, startIndex } = linkConfirmation(root, link.prompt);
  app.focus({ steal: true });
  const { response } = await dialog.showMessageBox(options);
  if (response !== startIndex || waitingForAccount) return;
  try {
    const id = threads.create(root, '', 'quick', quickModel());
    if (link.prompt) threads.submit(id, link.prompt);
    else threads.start(id);
    showQuickThread(id);
  } catch (error) {
    refuse((error as Error).message);
  }
}

function currentRuntimeSignals(): RuntimeSignals {
  const totalMb = os.totalmem() / (1024 * 1024);
  const availableMemoryMb = Math.max(0, Math.round(availableMemoryBytes() / (1024 * 1024)));
  const freeRatio = totalMb > 0 ? availableMemoryMb / totalMb : 0;
  return {
    observedAt: Date.now(),
    architecture: process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : 'unknown',
    cpuCount: os.cpus().length,
    availableMemoryMb,
    totalMemoryMb: Math.round(totalMb),
    thermal: thermalState,
    memoryPressure: freeRatio < 0.05 ? 'critical' : freeRatio < 0.12 ? 'warning' : 'normal',
    powerSource: powerMonitor.isOnBatteryPower() ? 'battery' : 'ac',
    // Electron has no stable Low Power Mode query. Unknown is explicit; battery state still feeds
    // the bounded controller and the native layer can add the signal later.
    lowPowerMode: null,
    network: net.isOnline() ? 'unknown' : 'offline',
    activeInteraction: Date.now() - lastInteractionAt < 2_000,
    reduceMotion,
    simulatorReservationMb: 0,
    localModelReservationMb: 0,
  };
}

function adaptiveSnapshot(): { signals: RuntimeSignals; decision: AdaptiveDecision; rendering: ReturnType<typeof renderingPolicy> } {
  const signals = currentRuntimeSignals();
  const decision = adaptivePolicy.decide(signals);
  return { signals, decision, rendering: renderingPolicy(signals, adaptiveRenderingEnabled) };
}

function broadcast(channel: string, ...args: unknown[]): void {
  if (waitingForAccount && channel !== 'window:chrome' && channel !== 'adaptive:changed') return;
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

/**
 * Whether the window currently owns the whole screen.
 *
 * The renderer's translucent surfaces are a *windowed* treatment. Full screen and a zoomed window
 * sit edge-to-edge against nothing, so a blurred panel there samples the app's own opaque body and
 * reads as haze rather than depth — the effect costs a compositor pass and buys nothing. Main owns
 * this fact because only main sees the window's own state events; the renderer cannot observe them.
 */
/**
 * The user's accent colour, as `#rrggbb`.
 *
 * Prompt 2 §14 and §89: accent communicates hierarchy — selected navigation, the active workspace,
 * meaningful state — and it has to be *the user's*, tested across all eight of them, rather than a
 * brand blue that ignores what they chose. Electron reports it as `RRGGBBAA` with no `#`, and the
 * alpha is always FF, so it is trimmed to the form CSS wants.
 *
 * Returns null rather than a fallback when the platform has no such concept: a null lets the CSS
 * keep its own token, whereas a made-up hex would silently become the design.
 */
function accentColour(): string | null {
  try {
    const raw = systemPreferences.getAccentColor?.();
    if (!raw || raw.length < 6) return null;
    return `#${raw.slice(0, 6).toLowerCase()}`;
  } catch {
    // Not every platform has one, and `getAccentColor` throws rather than returning null there.
    return null;
  }
}

function windowChrome(): WindowChromeState {
  if (!win || win.isDestroyed()) {
    return { fullScreen: false, maximized: false, active: true, accent: null };
  }
  return {
    fullScreen: win.isFullScreen(),
    maximized: win.isMaximized(),
    // AppKit's `appearsActive` (Prompt 2 §15). A Mac app that looks identical whether or not it is
    // the key window is the tell that its chrome is drawn rather than native — but the correction
    // is a subtle one, and lives in CSS, because "not focused" must never mean "hard to read".
    active: win.isFocused(),
    accent: accentColour(),
  };
}

// ------------------------------------------------------------------------------------------------
// IPC boundary. Every privileged channel goes through secureHandle/secureOn — there is no
// ipcMain.handle/ipcMain.on below that skips the sender check. Policy itself lives in security.ts
// (Electron-free, unit-tested); this file only binds it to the real event objects.

/** What the main process currently considers its own renderer. Recomputed per message. */
function trustedRenderer(): TrustedRenderer {
  return {
    webContentsId: win && !win.isDestroyed() ? win.webContents.id : null,
    auxiliaryWebContentsIds: [
      ...[quickWindow, approvalWindow].filter(w => w && !w.isDestroyed()).map(w => w!.webContents.id),
      ...[organizeWebContentsId()].filter((id): id is number => id !== null),
    ],
    devServerUrl: process.env.ELECTRON_RENDERER_URL,
    packagedRendererUrls: [pathToFileURL(path.join(__dirname, '../renderer/index.html')).href],
  };
}

function senderIdentity(event: IpcMainEvent | IpcMainInvokeEvent): SenderIdentity {
  const frame = event.senderFrame;
  return {
    senderId: event.sender.id,
    // A frame that has already been destroyed throws on .url; treat that as untrusted.
    frameUrl: (() => { try { return frame?.url; } catch { return undefined; } })(),
    isMainFrame: !!frame && frame === frame.top,
  };
}

/** The main window may use every channel; the prompt bar and approval popup only their own few. */
function auxiliaryChannelAllowed(event: IpcMainEvent | IpcMainInvokeEvent, channel: string): boolean {
  if (event.sender.id === win?.webContents.id) return true;
  const allowed = event.sender.id === quickWindow?.webContents.id
    ? ['threads:context', 'threads:pick-folder', 'threads:quick-submit', 'threads:hide', 'threads:list', 'threads:reply',
      'threads:quick-current', 'threads:quick-reset', 'threads:quick-interrupt', 'threads:quick-resize', 'threads:quick-open',
      'threads:undo-info', 'threads:undo', 'threads:history', 'threads:bookmark-set', 'threads:where', 'threads:undo-change', 'threads:undo-back-to', 'threads:open-path', 'threads:quick-switch', 'threads:model-menu',
      'threads:more-menu', 'threads:rules-get', 'threads:rules-set', 'threads:rules-pick', 'threads:screenshot', 'threads:paste-picture', 'threads:teach', 'threads:outcome-get', 'threads:outcome-set', 'threads:outcome-clear', 'threads:night-start', 'threads:skill-save',
      'voice:available', 'voice:start', 'voice:stop', 'voice:cancel', 'talk:start', 'talk:end', 'talk:interrupt', 'talk:current',
      'clipboard:write-text']
    : event.sender.id === organizeWebContentsId()
      ? ['organize:current', 'organize:move', 'organize:move-group', 'organize:keep', 'organize:include', 'organize:apply', 'organize:cancel']
      : ['threads:approvals', 'threads:reply', 'threads:hide', 'threads:stop'];
  return allowed.includes(channel);
}

function refuse(channel: string, reason: string): void {
  console.error(`[ipc] refused ${channel}: ${reason}`);
}

/** invoke-style channel: untrusted sender or bad payload resolves to `fallback`, never throws out. */
/**
 * The Desktop evidence store (Phase 8, owner section 28).
 *
 * One per app process. Records arrive from the engine over the protocol and from the Mac capability
 * provider; the renderer only ever reads a derived timeline. Bounded and user-deletable, per §2.4.
 */
const evidenceStore = new DesktopEvidenceStore();
let outputsStore: OutputsStore;
let presentationRequestId = 1_500_000_000;
const presentationWaiters = new Map<number,{owner:string;label:string;resolve:(value:any)=>void}>();
async function privateWorkerQuery(owner: string, prefix: string, label: string, request: unknown, timeout = 35_000): Promise<any> {
  const engine = threads.engine(owner) as EngineSupervisor | undefined;
  if (!engine || !['ready','degraded'].includes(engine.status().phase)) throw new Error('The producing engine is stopped. Text and saved outputs remain available.');
  const id=++presentationRequestId;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{presentationWaiters.delete(id);reject(new Error('The request timed out. Refresh before trying again.'));},timeout);
    presentationWaiters.set(id,{owner,label,resolve:value=>{
      clearTimeout(timer);
      presentationWaiters.delete(id);
      if (value?.error) reject(new Error(value.error));
      else resolve(value?.result);
    }});
    engine.sendFromRenderer({t:'query',id,text:prefix+JSON.stringify(request)});
  });
}
function presentationRequest(owner: string, request: unknown): Promise<any> {
  return privateWorkerQuery(owner, '\u0000presentation:', 'presentation', request);
}
const outputPreview = new OutputPreview(event => broadcast('outputs:preview-event', event));
secureHandle('outputs:app-call', null as unknown, (event, name, args) => outputPreview.callApp(event, name, args), event => outputPreview.acceptsAppSender(event));

function secureHandle<T>(
  channel: string,
  fallback: T,
  fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>,
  authorize?: (event: IpcMainInvokeEvent) => boolean,
): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    if (authorize ? !authorize(event) : (!isTrustedSender(senderIdentity(event), trustedRenderer()) || !auxiliaryChannelAllowed(event, channel))) {
      refuse(channel, 'untrusted sender');
      return fallback;
    }
    if (!accountChannelAllowed(!waitingForAccount, channel)) return fallback;
    try {
      return await fn(event, ...args);
    } catch (error) {
      if (error instanceof InvalidPayloadError) {
        refuse(channel, error.message);
        return fallback;
      }
      throw error;
    }
  });
}

/** send-style channel: same gate, no reply. */
function secureOn(channel: string, fn: (event: IpcMainEvent, ...args: unknown[]) => void): void {
  ipcMain.on(channel, (event, ...args: unknown[]) => {
    if (!isTrustedSender(senderIdentity(event), trustedRenderer()) || !auxiliaryChannelAllowed(event, channel)) {
      refuse(channel, 'untrusted sender');
      return;
    }
    if (!accountChannelAllowed(!waitingForAccount, channel)) return;
    try {
      fn(event, ...args);
    } catch (error) {
      if (error instanceof InvalidPayloadError) refuse(channel, error.message);
      else throw error;
    }
  });
}

// The old 3-state wire ('starting'|'ready'|'exited') stays for renderer parts that only need
// coarse liveness; the full lifecycle rides 'supervisor:status'.
function legacyState(s: SupervisorStatus): { state: string; detail: string } | null {
  switch (s.phase) {
    case 'idle': return null;
    case 'ready':
    case 'degraded': return { state: 'ready', detail: s.message };
    case 'exited':
    case 'failed': return { state: 'exited', detail: s.reason };
    default: return { state: 'starting', detail: s.message };
  }
}

const calculatorPreview = new CalculatorPreview({
  enabled: app.isPackaged,
  platform: process.platform,
  helper: path.join(process.resourcesPath, '../Helpers/bimax-mac-cua'),
  stopKey: () => globalShortcut.isRegistered(STOP_CALCULATOR_ACCELERATOR),
  trustedAX: () => systemPreferences.isTrustedAccessibilityClient(false),
  target: () => {
    const thread = threads?.activeId;
    if (!thread || waitingForAccount || !win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return undefined;
    const record = threads.get(thread);
    const summary = record.summary;
    if (summary.origin !== 'project' || summary.nightShift || isolatedProject(summary.root)) return undefined;
    return {
      thread, window: win, inputId: summary.lastInputId,
      ready: summary.status === 'idle' && !record.inputs?.length,
      running: summary.status === 'working',
      restricted: record.state.snapshot?.approvals?.readOnly === true || record.state.snapshot?.approvals?.unattended === true,
    };
  },
  ask: (window, options) => {
    // The user may already be in Calculator; bring the native sheet into view.
    window.focus();
    return dialog.showMessageBox(window, options);
  },
  notice: (owner, line) => threads.addNote(owner, line),
});

const tokenLedgerPath = () => path.join(app.getPath('userData'), 'token-usage.sqlite3');
let tokenUsageLedger: TokenLedger | undefined;
const getTokenUsageLedger = () => tokenUsageLedger ??= new TokenLedger(tokenLedgerPath());

function createSupervisor(threadId?: string): EngineSupervisor {
  const journalPath = path.join(app.getPath('userData'), threadId ? `thread-crash-${threadId}.json` : 'crash-journal.json');
  const journal = new CrashJournal({
    load: () => {
      try { return readFileSync(journalPath, 'utf8'); } catch { return null; }
    },
    save: (text: string) => {
      // Atomic: a crash mid-write must never leave a truncated journal.
      mkdirSync(path.dirname(journalPath), { recursive: true });
      const tmp = `${journalPath}.tmp`;
      writeFileSync(tmp, text);
      renameSync(tmp, journalPath);
    },
  });

  return new EngineSupervisor({
    spawn: (project, extraEnv, callbacks) => {
      const adaptive = adaptiveSnapshot();
      const brokerEnv = threadId ? threadBroker.environment(threadId) : {};
      return spawnEngine(project, {
        ...extraEnv,
        ...adaptivePolicy.engineEnvironment(adaptive.decision),
        // One sub-agent worker budget for the whole machine, not one per Bimax Thread. Without
        // this every engine gets its own per-folder lease ledger, so the per-machine ceiling the
        // policy just computed is multiplied by the number of live Threads (WP-1, record 57).
        ...workerCapacityEnvironment(app.getPath('userData')),
        // The same fix for money (backlog F5): one spend ledger for the Mac, and a per-Thread share
        // so one unattended task cannot spend the whole day before the others start.
        // A night shift's own budget replaces the per-task share (FL5); it also runs unattended.
        ...spendLedgerEnvironment(app.getPath('userData'), threadId, (threadId && nightShiftBudget(threadId)) || loadSettings().perTaskSpendUsd),
        BIMAX_TOKEN_LEDGER_PATH: tokenLedgerPath(),
        ...(threadId && isolatedProject(project) ? { BIMAX_ISOLATED_PROJECT: '1' } : {}),
        ...(threadId && isNightShift(threadId) ? { BIMAX_UNATTENDED: '1' } : {}),
        // Keychain-backed secrets enter only at the child boundary. They never pass through the
        // renderer or the engine protocol and are not written to diagnostics.
        ...providerCredentialEnvironment(),
        // BIMAX_WAKES: this app keeps and delivers the task's wakes (F4), so the engine's WakeTool may promise one.
        ...(threadId ? { ...brokerEnv, BIMAX_THREAD_ROOT: project, WORKSPACE_ROOT: project, BIMAX_WAKES: '1',
          // Which optional subsystems this thread may run, by origin — see threadCapabilityEnvironment.
          // These four used to be pinned off here for every thread, which silenced codebase memory and
          // the drives boot across the whole product once every conversation became a thread.
          ...threadCapabilityEnvironment(threads.get(threadId).summary.origin),
          ...threadIndexEnvironment(threads.get(threadId).summary.origin),
          ...threadStateEnvironment(app.getPath('userData'), project, threads.get(threadId).summary.origin),
          ...(desktopJobs || threads.get(threadId).summary.origin === 'project' ? { BIMAX_DESKTOP_RUN_CHECKPOINT: checkpointPath(threadId) } : {}),
          ...rulesEnvironment(loadSettings().folderRules?.[project]),
          ...outcomeEnvironment(loadOutcomes()[project]),
          ...threadVoiceEnvironment(threads.talkState(threadId).voice),
          ...(threads.talkState(threadId).model ? { BIMAX_THREAD_MODEL: threads.talkState(threadId).model } : {}),
        } : {}),
      }, callbacks, threadId ? combineEmbeddedTools(outputBinding(outputsStore, threadId, () => {
        const items = threads.get(threadId).state.items;
        const user = [...items].reverse().find((item: any) => item.kind === 'msg' && item.msg?.role === 'user') as any;
        return user?.msg?.id || `engine:${threadId}`;
      }, () => broadcast('outputs:changed', null)), threads.get(threadId).summary.origin === 'project'
        ? calculatorPreview.binding(threadId)
        : undefined) : undefined);
    },
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
    random: () => Math.random(),
    memory: () => ({ freeBytes: availableMemoryBytes(), totalBytes: os.totalmem() }),
    env: process.env,
    journal,
    logTail: () => recentEngineLog(),
    onStatus: (status) => {
      if (threadId) {
        if (['stopping', 'restarting', 'failed', 'exited'].includes(status.phase)) calculatorPreview.finish(threadId);
        threads.lifecycle(threadId, status.phase, status.message);
      }
      if (threadId && threads.activeId !== threadId) return;
      lastStatus = status;
      broadcast('supervisor:status', status);
      const legacy = legacyState(status);
      if (legacy) broadcast('engine:state', legacy.state, legacy.detail, threadId);
    },
    onMessage: (msg: any) => {
      if(msg?.t==='queryResult' && presentationWaiters.get(msg.id)?.owner===threadId) {
        const value=msg.items?.find((item:any)=>item.label===presentationWaiters.get(msg.id)?.label)?.value;
        try { presentationWaiters.get(msg.id)?.resolve(JSON.parse(value || '{"error":"Tool UI is unavailable."}')); } catch { presentationWaiters.get(msg.id)?.resolve({error:'Invalid tool UI reply.'}); }
        return;
      }
      if (threadId) {
        if (msg?.t === 'event' && (msg.name === 'mode_change' || msg.name === 'config_changed')) calculatorPreview.finish(threadId);
        threads.receive(threadId, msg);
        return;
      }
      capabilityReplay.accept(msg);
      if (msg?.t === 'event' && msg.name === 'ui_snapshot') latestUiSnapshot = msg;
      if (msg?.t === 'event' && msg.name === 'review_update') latestReviewSnapshot = msg;
      broadcast('engine:msg', msg);
    },
    // Notices reuse the renderer's existing diagnostics pipeline (the 'log' event fold), so they
    // show up in the Health panel without a parallel plumbing path.
    onNotice: (level, text) => {
      if (threadId && threads.activeId !== threadId) return;
      broadcast('engine:msg', {
        t: 'event',
        name: 'log',
        args: [{ id: `sup-${Date.now()}`, level, text: `[supervisor] ${text}`, timestamp: new Date().toISOString() }],
      }, threadId);
    },
  });
}

let selectedProjectFiles: ProjectFiles | null = null;
function selectThread(id: string): void {
  calculatorPreview.select(id);
  outputPreview.stop();
  // Talking in the main window follows the conversation on screen: moving to another one ends it.
  if (talkOwner === 'main' && talk.threadId && talk.threadId !== id) { talkLog('ending: the main window moved to another conversation'); talk.end(); }
  const root = threads.get(id).summary.root;
  if (root !== projectDir()) killAllPtys();
  const files = new ProjectFiles(root);
  const previousFiles = selectedProjectFiles;
  selectedProjectFiles = files;
  void previousFiles?.close();
  capabilityReplay.clear();
  latestUiSnapshot = null;
  latestReviewSnapshot = null;
  capabilityCache = null;
  supervisor = (threads.engine(id) as EngineSupervisor | undefined) ?? null;
  // Every project session gets a monotonically rising generation. It rides on change broadcasts and
  // on git replies so the renderer can drop an answer that describes a project it has already left.
  const generation = ++projectGeneration;
  // `watchProject`'s handle cancels its own debounce timer on close, so the watcher for the project
  // we just left cannot wake the one we just opened.
  projectWatcher?.close();
  projectWatcher = watchProject(root, () => broadcast('files:changed', generation));
  broadcast('app:project', root, generation);
  const left = threads.activeId;
  threads.select(id);
  // The thread left behind may still wait on a question; it is no longer on screen to ask it.
  if (left && left !== id && threads.approvals().some((a) => a.threadId === left)) showThreadApproval();
  lastStatus = supervisor ? supervisor.status() : null;
  broadcast('supervisor:status', lastStatus);
}

/**
 * Opening a repo starts fresh; history resumes only through explicit conversation selection.
 * A credential restart keeps the selected Bimax Thread and its queued messages.
 */
function startEngine(projectDir: string, options: { restart?: boolean } = {}): string {
  const root = realpathSync(projectDir);
  const id = threads.openProject(root, options);
  selectThread(id);
  return id;
}

/**
 * A project the user opened in the main window — the Open Project dialog, a recent project, or a launch
 * from a folder. Only these become Recent Projects. A folder a thread works in (a ⌘2 task, a thread
 * switch, "Open in Bimax", an engine restart) was never chosen as a project, so it stays off the welcome.
 */
function openProject(projectDir: string): string {
  const id = startEngine(projectDir);
  recordProject(realpathSync(projectDir));
  return id;
}

function isolatedProject(root: string) {
  return loadSettings().isolatedProjects?.[root];
}

async function pickProjectFolder(): Promise<WelcomeProject | null> {
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, {
    title: 'Open Project',
    message: 'Choose the folder Bimax will use for this project.',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const id = openProject(result.filePaths[0]);
  return { id, root: threads.get(id).summary.root };
}

// The active project for native git/files/pty reads. Empty string when no project is open (the
// renderer shows the project-first welcome then) — never $HOME, which caused the Git/genome errors.
function projectDir(): string {
  return threads?.activeId ? threads.get(threads.activeId).summary.root : '';
}

/**
 * Monotonic project-session counter. Rises on every `startEngine`, including a restart of the same
 * directory, and is stamped onto replies and change broadcasts so a slow answer about a retired
 * session is identifiable as one instead of being applied to whatever is open now.
 */
let projectGeneration = 0;

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    title: 'Bimax',
    // Fully transparent, and deliberately so: macOS paints the vibrancy material *behind* the web
    // contents, so any opaque window background hides it completely. That is exactly why the
    // sidebar's `backdrop-filter` had nothing to sample but our own `--color-bg` and rendered as a
    // flat grey panel. The renderer keeps `body` transparent and paints every surface that is NOT
    // meant to be glass (see styles.css); this colour is only what shows before the first paint.
    backgroundColor: '#00000000',
    vibrancy: process.platform === 'darwin' ? 'sidebar' : undefined,
    visualEffectState: process.platform === 'darwin' ? 'active' : undefined,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 14 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      ...REQUIRED_WEB_PREFERENCES,
    },
  });

  // Keep the renderer's chrome-dependent styling in step with the real window state. `resize` is
  // deliberately not in this list: zoom and full screen already emit their own events, and a
  // per-frame broadcast during a drag would repaint the sidebar continuously for no new fact.
  const sendChrome = (): void => broadcast('window:chrome', windowChrome());
  win.on('enter-full-screen', sendChrome);
  win.on('leave-full-screen', sendChrome);
  win.on('maximize', sendChrome);
  win.on('unmaximize', sendChrome);
  win.on('restore', sendChrome);
  // Put away with its thread waiting on a question, the question moves to the popup, as it does from the ⌘2 bar; back
  // on screen, the window asks it again and the popup lets it go.
  win.on('minimize', showThreadApproval);
  win.on('hide', showThreadApproval);
  win.on('hide', () => calculatorPreview.stop());
  win.on('minimize', () => calculatorPreview.stop());
  win.webContents.on('render-process-gone', () => calculatorPreview.stop());
  win.webContents.on('did-start-navigation', () => calculatorPreview.stop());
  win.on('restore', threadChanged);
  win.on('show', threadChanged);
  // Key-window state (Prompt 2 §15), and the moment the user is most likely to have just changed
  // their accent colour in System Settings — they left, changed it, and came back.
  win.on('focus', sendChrome);
  win.on('blur', sendChrome);

  // External links open in the system browser, never inside the shell.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  // The window may only ever be on its own renderer document. A markdown link, a redirect, or a
  // file dropped onto the window cannot navigate the shell out of its own origin — an http: target
  // goes to the system browser instead, exactly like window.open above.
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedNavigation(url, trustedRenderer())) event.preventDefault();
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isAllowedNavigation(url, trustedRenderer())) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    else refuse('will-navigate', url);
  });

  // webviewTag is off, so this should be unreachable; denying it anyway keeps the guarantee from
  // depending on one webPreferences key staying false.
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    refuse('will-attach-webview', 'webviews are not part of this product');
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  win.on('closed', () => { calculatorPreview.stop(); if (talkOwner === 'main' && talk.active) { talkLog('ending: the main window closed'); talk.end(); } win = null; });
}

/**
 * Session-level guards, installed before the first window loads. The renderer's index.html also
 * carries a CSP meta tag; this header is the copy the renderer cannot edit, and it is what actually
 * governs the packaged file: document. Permissions are denied wholesale — see security.ts.
 */
function hardenSession(): void {
  const ses = session.defaultSession;

  ses.webRequest.onHeadersReceived((details, callback) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    const csp = devUrl
      ? `default-src 'self' ${devUrl}; script-src 'self' 'unsafe-eval' 'unsafe-inline' ${devUrl}; style-src 'self' 'unsafe-inline' ${devUrl}; img-src ${RENDERER_IMAGE_SOURCES} ${devUrl}; font-src 'self' data: ${devUrl}; connect-src 'self' ${devUrl} ws: http:; object-src 'none'; frame-src 'none'; worker-src 'self' blob:; base-uri 'none'; form-action 'none';`
      : RENDERER_CSP;
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });

  ses.setPermissionRequestHandler((_contents, permission, callback) => {
    if (!isAllowedPermission()) refuse('permission-request', permission);
    callback(isAllowedPermission());
  });
  ses.setPermissionCheckHandler(() => isAllowedPermission());
}

let waitingForAccount = true;

function updateAccountAccess(state: AccountState): void {
  const locked = !state.user;
  if (locked === waitingForAccount) return;
  waitingForAccount = locked;
  if (locked) {
    if (quickWindow && !quickWindow.isDestroyed()) quickWindow.hide();
    if (approvalWindow && !approvalWindow.isDestroyed()) approvalWindow.hide();
    hideOrganizePreview();
    outputPreview.stop();
    talk.end();
    voice.cancel(PUSH_TALK_OWNER);
  }
  updateTray();
}

app.whenReady().then(async () => {
  const profile = app.getPath('userData');
  const account = new DesktopAccount(path.join(profile, 'account-session.v1'), safeStorage,
    url => shell.openExternal(url), state => {
      updateAccountAccess(state);
      win?.webContents.send('account:changed', state);
    });
  const accountUnavailable: AccountResult = { ok: false, error: 'Bimax sign-in is unavailable.' };
  secureHandle<AccountState>('account:state', { user: null }, async () => {
    const state = await account.state();
    updateAccountAccess(state);
    return state;
  });
  secureHandle<Record<AccountProvider, boolean> | null>('account:providers', null, () => account.providers());
  secureHandle<AccountResult>('account:send-code', accountUnavailable, (_event, email) => account.sendCode(email));
  secureHandle<AccountResult>('account:verify-code', accountUnavailable, (_event, email, code) => account.verifyCode(email, code));
  secureHandle<AccountResult>('account:sign-in', accountUnavailable, (_event, provider) => account.signIn(provider));
  secureHandle<void>('account:cancel', undefined, () => account.cancelSignIn());
  secureHandle<AccountResult>('account:sign-out', accountUnavailable, () => account.signOut());
  secureHandle<AccountUsage | null>('account:usage', null, () => account.usage());
  app.once('before-quit', () => account.cancelSignIn());
  configureProjectFileHelper(app.isPackaged
    ? path.join(process.resourcesPath, 'project-files/bimax-project-files')
    : path.join(app.getAppPath(), 'project-files/bimax-project-files'));
  outputsStore = new OutputsStore(path.join(app.getPath('userData'), 'outputs'));
  hardenSession();
  // safeStorage can consult Keychain only after ready. Load before constructing the supervisor so
  // the first engine generation receives the selected provider and its credential.
  loadProviderCredentials();
  // This is an OS-published pressure signal, not a polling guess. It is intentionally kept in
  // main: the renderer may report interaction/accessibility preference but cannot manufacture the
  // thermal state that controls engine concurrency.
  if (process.platform === 'darwin') {
    try { if (app.isPackaged) globalShortcut.register(STOP_CALCULATOR_ACCELERATOR, () => calculatorPreview.stop()); }
    catch { /* The preview will refuse to arm if this shortcut is unavailable. */ }
    powerMonitor.on('suspend', () => calculatorPreview.stop());
    powerMonitor.on('lock-screen', () => calculatorPreview.stop());
    powerMonitor.on('thermal-state-change', ({ state }) => {
      thermalState = state;
      broadcast('adaptive:changed', adaptiveSnapshot());
    });
  }
  let storageNoticeShown = false;
  threadStorage = new ThreadStorage(path.join(app.getPath('userData'), 'threads'), {
    durable: !!desktopJobs,
    // A thread that cannot be saved is said out loud once, not left to be discovered after a restart (backlog F12).
    onFailure: (message) => {
      threadChanged();
      if (message === null) { storageNoticeShown = false; console.info('[threads] saving works again'); return; }
      console.warn(`[threads] could not save thread history: ${message}`);
      if (!storageNoticeShown && Notification.isSupported()) {
        storageNoticeShown = true;
        new Notification({ title: 'Bimax could not save your tasks', body: `${message.slice(0, 140)} It keeps trying.` }).show();
      }
    },
  });
  binRecovery = new ThreadBinRecovery(path.join(app.getPath('userData'), 'threads'), macBin, Date.now, id => threadStorage.noteRecoveryBackup(id));
  if (desktopJobs) desktopJobs.startingBytes = () => threads.memoryBudget().starting * ENGINE_BUDGET_BYTES;
  threads = new ThreadManager({
    scheduled: !!desktopJobs,
    hasJobs: id => desktopJobs?.busy(id) ?? false,
    interruptedEffects: summary => {
      try {
        const checkpoint = matchingCheckpoint(summary);
        return !!checkpoint && checkpoint.status !== 'completed' && hasRecordedRunWork(checkpoint);
      } catch { return true; } // An unreadable journal cannot rule out a write.
    },
    engine: id => createSupervisor(id), changed: threadChanged,
    wakesChanged: () => wakes?.sync(threads.wakeEntries()),
    // F6: what a turn cut off by a crash or quit had already done, from the thread's undo journal, checked on disk.
    madeSince: (summary, since) => changesSince(threadStateRoot(app.getPath('userData'), summary.root, summary.origin), since, summary.id),
    // The live-engine budget reads the same corrected availability the capability ladder does, so
    // the two memory decisions in this app cannot disagree about how much room the machine has.
    memory: () => ({ freeBytes: availableMemoryBytes(), jobGrowth: desktopJobs?.reservedBytes }),
    // The ⌘2 bar's thread is not `activeId`, so the idle reaper has to be told about it.
    onScreen: () => [quickThreadId],
    selected: value => { broadcast('threads:selected', threadHistoryPages.select(value)); },
    message: (id, msg) => {
      if (msg.t === 'event' && msg.name === 'run_checkpoint_changed') idleRunActions.delete(id);
      if (msg.t === 'event' && msg.name === 'clear') threadHistoryPages.retire(id);
      mobileAdapter?.notifyConversationChanged(id);
      if (msg.t === 'event' && msg.name === 'stream_token' && typeof msg.args[0] === 'string')
        mobileAdapter?.handleStreamToken(id, msg.args[0]);
      // A model list this process asked for (the ⌘2 model menu) is answered here, not shown in a window.
      if (msg.t === 'catalogResult' && catalogWaiters.has(msg.id)) {
        const done = catalogWaiters.get(msg.id)!;
        catalogWaiters.delete(msg.id);
        modelCatalog = (msg.models ?? []) as CatalogModel[];
        done(modelCatalog);
        return;
      }
      if (id === talk.threadId) {
        try { talk.onThreadMessage(msg); } catch { /* talk mode must never stop the thread's own delivery */ }
      }
      if (threads.activeId === id) broadcast('engine:msg', msg, id);
      if (id === quickThreadId && quickWindow && !quickWindow.isDestroyed()) quickWindow.webContents.send('threads:quick-msg', msg);
    },
    // The ⌘2 bar answers its own task's questions inline while it is on screen, and the main window those of the
    // thread it shows; everything else gets the popup.
    approval: (value) => {
      mobileAdapter?.handleThreadApproval(value);
      if (waitingForAccount) return;
      if (value.threadId === quickThreadId && quickWindow?.isVisible()) return;
      showThreadApproval();
      // Away from Bimax: say so where the person will see it; the popup is already waiting when they come back.
      if (Notification.isSupported() && !BrowserWindow.getFocusedWindow()) {
        const choices = notificationChoices(value.request);
        const note = new Notification({
          title: `${value.title} needs your decision`, body: value.request.question.slice(0, 160),
          // Allow and Deny on the notification itself (backlog N1). macOS shows them on an alert-style notification, or
          // under Options on a banner; clicking the notification still opens the full card.
          ...(choices ? { actions: [{ type: 'button' as const, text: choices.allow }, { type: 'button' as const, text: choices.deny }], closeButtonText: 'Later' } : {}),
        });
        note.on('click', () => {
          if (value.threadId === threads.activeId && win && !win.isDestroyed()) { revealMainWindow(); return; }
          showThreadApproval(); approvalWindow?.focus();
        });
        if (choices) {
          note.on('action', (_event, index) => {
            if (waitingForAccount) { revealMainWindow(); return; }
            const answer = answerFromNotification(value, index, choices);
            if (!answer) return;
            // Already answered on the card, or the task moved on: show what is waiting now instead.
            try { threads.send(value.threadId, answer); } catch { showThreadApproval(); }
          });
        }
        note.show();
      }
    },
    // A full list archives its least recently used thread instead of refusing a new task (backlog N11).
    archive: (value) => {
      threadStorage.archive(value).then(threadChanged, (error) => console.warn(`[threads] could not archive ${value.summary.id}: ${(error as Error).message}`));
    },
    save: value => threadStorage.save(value),
    // An accepted or dispatched message is written before the manager returns (backlog F1).
    saveNow: value => threadStorage.saveNow(value),
    // A talk change restarted this thread's engine: re-attach the main window when it is the one on screen.
    restarted: (id) => { if (id === threads.activeId) selectThread(id); },
    organizePlan: (id, plan) => { if (!waitingForAccount) receiveOrganizePlan(id, plan); },
    // FL1 part 2: a run's FolderStatusTool report becomes its folder's queue.
    folderStatus: (id, items) => {
      const root = threads.get(id).summary.root;
      const all = loadOutcomes();
      if (!all[root]) return;
      all[root] = applyReport(all[root], items as Array<{ path?: unknown; state?: unknown; reason?: unknown }>, id, Date.now());
      saveOutcomes(all);
    },
    finished: (id, tookMs) => {
      calculatorPreview.finish(id);
      const outcome = threads.summary(id).outcome;
      mobileAdapter?.handleTurnFinished(id, outcome === 'completed' ? undefined : `Thread ${outcome ?? 'ended'}`);
      recordModelTime(id, tookMs);
      const spoken = pushTalkThreads.get(id);
      // A night shift (FL5) is continued or briefed, not announced after every milestone.
      if (isNightShift(id)) void afterNightTurn(id).catch(error => console.warn('[night shift] Could not settle shift:', error));
      else if (spoken) { pushTalkThreads.delete(id); deliverPushTalkAnswer(id, spoken); } else { notifyFinished(id); speakFinished(id); }
      // FL6: a ⌘2 task whose check passed can become a skill; said once per task.
      const done = threads.get(id).summary;
      if (done.origin !== 'project' && done.check === 'passed' && !isNightShift(id) && !skillHinted.has(id)) {
        skillHinted.add(id);
        threads.addNote(id, 'Its check passed. To have Bimax do this kind of job the same way again, ⋯ → Save as a Skill.');
      }
      // Its folder's rules changed mid-turn: restart on them now that the turn is over (unless a message is queued).
      if (rulesStale.delete(id) && !threads.restartIfIdle(id)) rulesStale.add(id);
      // A folder trigger's run may be over, or a trigger may have been waiting for this folder.
      folderTriggers?.finished(id);
    },
  });
  let historyReady: Promise<void> | undefined;
  const loadHistory = (): Promise<void> => {
    if (quitCleanupDone) return Promise.resolve();
    return historyReady ??= threadStorage.loadInWorker(path.join(__dirname, 'thread.storage.worker.js'), item => {
      if (quitCleanupDone) return;
      threads.loadSaved(item);
      threadChanged();
    }).catch((error: unknown) => {
      if (quitCleanupDone) return;
      console.warn('[threads] history scan failed; retrying locally:', error);
      for (const item of threadStorage.load()) threads.loadSaved(item);
    }).finally(() => {
      if (quitCleanupDone) return;
      wakes?.sync(threads.wakeEntries());
      threads.resumeWaiting();
      threadChanged();
    });
  };
  // Hand back the memory of engines nobody is using. An engine costs 227 MB whether it is mid-turn
  // or finished, and before this nothing reclaimed one until a NEW task hit the live-engine limit.
  threads.startIdleReaper();
  // Wakes (F4): armed from what the threads saved, so a wake set before Bimax quit still happens.
  wakes = new Wakes({
    now: () => Date.now(),
    // setTimeout overflows past 24.8 days; the engine refuses a wake more than 7 days ahead, so the cap never shortens one.
    timer: (fn, ms) => { const handle = setTimeout(fn, Math.min(ms, 2 ** 31 - 1)); return () => clearTimeout(handle); },
    watch: (root, changed) => {
      try {
        const watcher = watchFolder(root, { persistent: false, recursive: true }, (_event, file) => changed(String(file ?? '')));
        watcher.on('error', () => { /* the folder went away; the wake waits until it is cancelled */ });
        return () => watcher.close();
      } catch {
        return () => {};
      }
    },
    ci: ciRunsFor,
    fire: (threadId, wake, text) => {
      try { threads.wakeUp(threadId, wake.id, text, text); }
      catch (error) {
        console.warn(`[wakes] could not wake ${threadId}: ${(error as Error).message}`);
        return 'retry';
      }
    },
  });
  wakes.sync(threads.wakeEntries());
  // Repeating ⌘2 tasks (schedule.runner.ts): checked every minute, shortly after launch, and when the Mac wakes.
  setScheduleRunnerHost({ threads: () => threads, quickModel: () => quickModel(), openThread: (id) => openThread(id), updateTray: () => updateTray() });
  const { MobileConnection, registerMobileConnection } = await import('./responder/mobile.connection');
  const phoneConnection = new MobileConnection({threads,knownWorkspaceRoots:recentProjects,onAdapter:adapter=>{mobileAdapter=adapter;}});
  registerMobileConnection(secureHandle,phoneConnection);
  stopMobileResponder=()=>phoneConnection.close();
  await phoneConnection.restore();
  setInterval(() => void runSchedules(), 60_000);
  setTimeout(() => void runSchedules(), 15_000);
  powerMonitor.on('resume', () => { setTimeout(() => void runSchedules(), 5_000); });
  // Folder triggers (folder.triggers.ts, backlog FL1): watched while Bimax is open; each run is a new ⌘2 task.
  folderTriggers = new FolderTriggers({
    list: async (root) => {
      const names = await fsp.readdir(root, { withFileTypes: true });
      const entries = await Promise.all(names.filter((entry) => entry.isFile()).map(async (entry) => {
        const stat = await fsp.lstat(path.join(root, entry.name)).catch(() => null);
        return stat?.isFile() ? { name: entry.name, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs } : null;
      }));
      return entries.filter((entry): entry is FolderEntry => !!entry);
    },
    watch: (root, changed) => {
      try {
        const watcher = watchFolder(root, { persistent: false }, () => changed());
        watcher.on('error', () => { /* the listing every minute still notices arrivals */ });
        return () => watcher.close();
      } catch {
        return () => {};
      }
    },
    timer: (fn, ms) => { const handle = setTimeout(fn, ms); return () => clearTimeout(handle); },
    now: () => Date.now(),
    start: startTriggered,
    active: (id) => {
      try {
        const thread = threads.get(id);
        return !!thread.inputs?.length || ['starting', 'working', 'needs-you'].includes(thread.summary.status);
      } catch {
        return false;
      }
    },
    changes: (trigger, from, to) => {
      let journal = '';
      try { journal = readFileSync(journalFile(threadStateRoot(app.getPath('userData'), trigger.root, 'quick')), 'utf8'); } catch { /* nothing recorded yet */ }
      return changesDuring(journal, from, to);
    },
    report: (id, titles) => { try { threads.addNote(id, changeListNote(titles)); } catch { /* the task is gone */ } },
    paused: (trigger, reason, files) => {
      saveTriggers(loadTriggers().map((t) => (t.id === trigger.id ? { ...t, enabled: false, pausedReason: reason } : t)));
      if (!Notification.isSupported()) return;
      const names = files.map((file) => path.basename(file));
      const left = names.length ? ` Not handled: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.` : '';
      new Notification({ title: `Paused: ${trigger.title}`, subtitle: describeTrigger(trigger), body: `${reason}${left} Resume it from Bimax in the menu bar.` }).show();
    },
  });
  void folderTriggers.sync(loadTriggers());
  threadBroker = await createThreadBroker(threads, async (from, to) => {
    const a = threads.get(from).summary, b = threads.get(to).summary;
    const result = await dialog.showMessageBox({ type: 'question', title: 'Link Bimax threads?',
      message: `Allow “${a.title}” and “${b.title}” to communicate?`,
      detail: `${a.root}\n${b.root}\n\nThey can exchange task messages. Their folders and action permissions stay separate.`,
      buttons: ['Cancel', 'Link threads'], defaultId: 0, cancelId: 0 });
    return result.response === 1;
  }, {
    checkPage: serveCheckPage,
    // A thread's `rm` and DeleteTool end up here: only items inside that thread's own folder, only ones that exist,
    // each through Finder so the thread's undo knows its place in the Bin (main/bin.ts).
    moveToBin: async (paths, root) => {
      const realRoot = await fsp.realpath(root);
      const moved: Array<{ path: string; trashPath: string | null }> = [];
      for (const requested of paths) {
        try {
          const target = path.join(await fsp.realpath(path.dirname(path.resolve(requested))), path.basename(requested));
          const rel = path.relative(realRoot, target);
          if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${requested} is outside this thread’s folder`);
          await fsp.lstat(target);
          moved.push({ path: target, trashPath: await macBin.moveToBin(target) });
        } catch (error) {
          return { moved, error: (error as Error).message };
        }
      }
      return { moved, error: null };
    },
  });
  createWindow();
  // Present the main window before a launch link can try to reveal sign-in.
  taskLinksReady = true;
  for (const url of pendingTaskLinks.splice(0)) void openTaskLink(url);
  if (openedFiles.length) gatherOpenedFiles();
  // Let the first screen mount before scanning history. A broken or closed renderer must
  // still leave the tray, saved wake-ups and other entry points able to recover.
  let registeredTaskLinks = false;
  const finishWindowStartup = (): void => {
    if (quitCleanupDone) return;
    void loadHistory();
    if (!registeredTaskLinks && app.isPackaged) {
      registeredTaskLinks = true;
      if (!app.isDefaultProtocolClient('bimax')) app.setAsDefaultProtocolClient('bimax');
    }
  };
  const historyFallback = setTimeout(finishWindowStartup, 1500);
  updateTray();
  wantedShortcut = chosenShortcut(loadSettings().quickShortcut);
  shortcutAvailable = switchShortcut(shortcutRegistry, null, wantedShortcut, () => { void showQuickBar(); }).ok;
  installAppMenu();
  // Talk anywhere (N8), when the person turned it on; a shortcut another app now holds leaves it off, with the menu saying so.
  const savedPushTalk = pushTalkChoice(loadSettings().pushTalkShortcut);
  if (savedPushTalk && savedPushTalk.accelerator !== wantedShortcut && globalShortcut.register(savedPushTalk.accelerator, () => { void pressPushTalk(); })) pushTalkShortcut = savedPushTalk;
  updateTray();
  if (!shortcutAvailable) console.warn(`[threads] ${wantedShortcut} is already registered by another application.`);
  // Launch project: an env override or the last valid saved project — NEVER $HOME. When null, the
  // renderer shows the project-first welcome and we don't boot an engine in the wrong place (P0.1).
  const initialDir = pickInitialProject(loadSettings().lastProject);

  // Protocol messages from the renderer flow through the supervisor: delivered when the engine is
  // interactive, queued when safe to replay, rejected with a visible notice otherwise. The frame
  // shape is checked here so malformed junk never reaches the engine's parser.
  // ---- Embedded research browser -------------------------------------------------------------
  // Every channel goes through secureHandle/secureOn, so an untrusted frame gets the fallback
  // rather than a live browser. Payloads are validated here because the manager trusts its caller.
  secureHandle('threads:list', { activeId: null, threads: [], shortcutAvailable: false } as any, () => threadList());
  secureHandle('threads:context', { root: null, source: 'Choose a folder' } as QuickContext, () => quickContext);
  // Copy buttons: a code block, a whole reply, a diagnostics report. `navigator.clipboard` needs a permission this app
  // refuses to every page (security.ts isAllowedPermission), so every Copy button failed without a word; the main
  // process writes the text instead. Text only, and bounded.
  secureHandle('clipboard:write-text', false, (_e, text: unknown) => {
    if (typeof text !== 'string' || !text || text.length > MAX_COPY_CHARS) return false;
    clipboard.writeText(text);
    return true;
  });
  // The popup lists what is not asked on screen elsewhere; the main window checks a refused reply against all of them.
  secureHandle('threads:approvals', [] as any[], (event) => (event.sender.id === approvalWindow?.webContents.id ? popupApprovals() : threads.approvals()));
  secureHandle('threads:pick-folder', null as string | null, async () => {
    quickPicking = true;
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: 'Choose this thread’s workspace' })
      .finally(() => { quickPicking = false; if (quickWindow?.isVisible()) quickWindow.focus(); });
    if (result.canceled || !result.filePaths[0]) return null;
    const root = await fsp.realpath(result.filePaths[0]);
    quickContext = { root, source: 'Selected folder' }; return root;
  });
  // The welcome screen's "Start a task in a folder" (backlog N14): choose a folder, and the ⌘2 bar opens on it.
  secureHandle('threads:start-in-folder', false, async (event) => {
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'], title: 'Choose a folder for the task', buttonLabel: 'Start here' };
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return false;
    const root = await fsp.realpath(result.filePaths[0]);
    if (talkOwner === 'quick') talk.end();
    quickThreadId = null; quickDraftGeneration++;
    await showQuickBar({ root, source: 'Selected folder' });
    return true;
  });
  const conversationOwner = (event: IpcMainInvokeEvent, expected: unknown): string => {
    const id = event.sender.id === win?.webContents.id ? threads.activeId : quickThreadId;
    if ((expected ?? null) !== (id ?? null)) throw new InvalidPayloadError('This conversation changed. Select it again.');
    return `${event.sender.id}:${id || `draft:${quickDraftGeneration}:${quickContext.root || ''}`}`;
  };
  const outputOwner = (event: IpcMainInvokeEvent, expected: unknown): string => {
    conversationOwner(event, expected);
    if (typeof expected !== 'string' || !threads.get(expected)) throw new InvalidPayloadError('Select a conversation before saving an output.');
    return expected;
  };
  secureHandle('outputs:list', [], () => outputsStore.list());
  secureHandle('outputs:read', null as any, (_event, id, version) => outputsStore.read(String(id), typeof version === 'string' ? version : undefined));
  secureHandle('outputs:save', null as any, async (event, expected, input) => {
    const owner = outputOwner(event, expected);
    const document = await outputsStore.publish(owner, `manual:${owner}`, input);
    broadcast('outputs:changed', null); return document;
  });
  secureHandle('outputs:export', false, async (event, id, version) => {
    const document = await outputsStore.read(String(id), String(version));
    if (document.state !== 'available') throw new Error('Saved output bytes are missing or changed.');
    const host = BrowserWindow.fromWebContents(event.sender);
    if (!host) return false;
    const extensions: Record<string,string> = { markdown:'md', document:'html', html:'html', react:'tsx', code:document.record.language || 'txt', 'vega-lite':'json', table:'json', form:'json', mermaid:'mmd' };
    const result = await dialog.showSaveDialog(host, { title: 'Export saved output', defaultPath: `${document.record.title.replace(/[/\\:]/g, '-')}.${extensions[document.record.format] || 'txt'}` });
    if (result.canceled || !result.filePath) return false;
    await fsp.writeFile(result.filePath, document.content, { mode: 0o600 }); return true;
  });
  secureHandle('outputs:app-start', null as string|null, async(event, expected, grant, bounds) => {
    const owner=outputOwner(event,expected), host=BrowserWindow.fromWebContents(event.sender);
    if(!host || host!==win || typeof grant!=='string' || grant.length>200) throw new InvalidPayloadError('Invalid tool UI.');
    const ticket=outputPreview.reserve();
    const data=await presentationRequest(owner,{grant,operation:'read'});
    if(ticket!==outputPreview.revision())throw new Error('Tool UI was closed.');
    outputOwner(event,expected);
    return outputPreview.startApp(host,owner,data,bounds,(name,args)=>presentationRequest(owner,{grant,operation:'call',name,args}),()=>{void presentationRequest(owner,{grant,operation:'cancel'}).catch(()=>{});});
  });
  secureHandle('outputs:preview-start', null as string | null, async (event, expected, id, version, bounds) => {
    const owner = outputOwner(event, expected), ticket=outputPreview.reserve(), document = await outputsStore.read(String(id), String(version));
    if(ticket!==outputPreview.revision())throw new Error('Preview was closed.');
    const host = BrowserWindow.fromWebContents(event.sender);
    if (!host || host !== win) throw new InvalidPayloadError('Open this output in the main window.');
    outputOwner(event, expected);
    return outputPreview.start(host, owner, document, bounds);
  });
  secureHandle('outputs:preview-resize', false, (event, expected, token, bounds) => outputPreview.resize(String(token), outputOwner(event, expected), bounds));
  secureHandle('outputs:preview-cancel', false, (event, expected) => {outputOwner(event,expected);return outputPreview.stop();});
  secureHandle('outputs:preview-stop', false, (event, expected, token) => outputPreview.stop(String(token), outputOwner(event, expected)));
  secureHandle<{ ok: boolean; error?: string }>('engine:submit', { ok: false }, (event, expected, inputId, display, engineText, rawRoute) => {
    if (event.sender.id !== win?.webContents.id || typeof expected !== 'string' || expected !== threads.activeId) {
      return { ok: false, error: 'The conversation changed before Bimax accepted your message.' };
    }
    if (!isMessageInputId(inputId) || typeof display !== 'string' || !display.trim() || display.length > 200_000
      || typeof engineText !== 'string' || !engineText.trim() || engineText.length > 200_000) {
      return { ok: false, error: 'A message must contain between 1 and 200,000 characters.' };
    }
    if (engineText.trimStart().startsWith('/')) return { ok: false, error: 'Send slash commands without attachments.' };
    try {
      if (rawRoute !== undefined) return { ok: false, error: 'Computer Use has been removed from Bimax.' };
      if (threads.acknowledgeComposerRetry(expected, inputId, display)) return { ok: true };
      const calculatorPrompt = engineText.length <= 199_600 ? calculatorPreview.attachInput(expected, inputId, engineText) : engineText;
      try {
        if (calculatorPrompt !== engineText) threads.submitCalculatorTurn(expected, inputId, display, calculatorPrompt);
        else {
          calculatorPreview.finish(expected);
          threads.steer(expected, engineText, display, true, inputId, true);
        }
      } catch (error) {
        if (calculatorPrompt !== engineText) calculatorPreview.finish(expected);
        throw error;
      }
      if (calculatorPrompt !== engineText && threads.get(expected).summary.lastInputId !== inputId) calculatorPreview.finish(expected);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    } finally {
      supervisor = (threads.engine(expected) as EngineSupervisor | undefined) ?? null;
    }
  });
  secureHandle('threads:quick-submit', { ok: false } as any, async (_e, prompt: unknown, options: unknown) => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 200000) return { ok: false, error: 'Enter a prompt.' };
    const opts = (options && typeof options === 'object' ? options : {}) as { attachments?: unknown; root?: unknown; route?: unknown; threadId?: unknown };
    try {
      // Attachments provide engine context (quick.context.ts); the host echoes the person's words when
      // the queued turn starts, so the floating bar and saved conversation share one visible message.
      const owner = conversationOwner(_e, opts.threadId);
      if (opts.route !== undefined || isRetiredComputerRequest(prompt)) throw new Error('Computer Use has been removed from Bimax.');
      const attachments = await validAttachments(opts.attachments);
      if (conversationOwner(_e, opts.threadId) !== owner) throw new Error('Conversation changed before sending.');
      if (quickThreadId && quickThreadSnapshot()) {
        const { root } = threads.get(quickThreadId).summary;
        const outside = attachments.find((item) => item.path && needsFolder(item) && !insideFolder(root, item.path));
        if (outside) return { ok: false, error: `“${outside.label}” is outside this task’s folder. Start a New task to use it.` };
        // While the task works, the words reach the running turn at its next step (F7); otherwise they are a new turn.
        // FL3: "Actually, by project" after a plan was applied here: tell the task to revise from the current state.
        const applied = isRevision(prompt) ? loadOrganizeHistory()[root] : undefined;
        const revision = applied && Date.now() - applied.at < 24 * 60 * 60 * 1000 ? `\n\n${revisionHint(applied)}` : '';
        threads.steer(quickThreadId, `${withContext(prompt, attachments)}${revision}`, prompt, true);
        offerRule(root, prompt);
        return { ok: true, id: quickThreadId };
      }
      const chosen = typeof opts.root === 'string' && opts.root ? opts.root : quickContext.root;
      if (!chosen) return { ok: false, error: 'Choose a folder for this task.' };
      const root = await fsp.realpath(chosen);
      if (!(await fsp.stat(root)).isDirectory()) throw new Error('Workspace folder is unavailable');
      if (root === '/' || root === os.homedir()) return { ok: false, error: 'Choose a specific folder rather than your whole home folder.' };
      const outside = attachments.find((item) => item.path && needsFolder(item) && !insideFolder(root, item.path));
      if (outside) return { ok: false, error: `“${outside.label}” is outside ${path.basename(root)}. Choose its folder instead.` };
      if (conversationOwner(_e, opts.threadId) !== owner) throw new Error('Conversation changed before sending.');
      const id = threads.create(root, '', 'quick', quickModel());
      quickThreadId = id;
      threads.submit(id, withContext(prompt, attachments), prompt, true);
      sendQuickThread();
      offerRule(root, prompt);
      return { ok: true, id };
    } catch (error) { return { ok: false, error: (error as Error).message }; }
  });
  // N5: a picture for the task to look at — a screenshot the person drags out, or an image they paste. It is kept in
  // Bimax's temporary folder, never the task's, and the engine sends it to the model as an image.
  secureHandle('threads:screenshot', null as QuickAttachment | null, async () => {
    const file = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'bimax-picture-')), screenshotName(new Date()));
    quickPicking = true;
    quickWindow?.hide();
    try {
      // -i: the person drags across what to show (Space picks a window, Esc cancels); -x: no camera sound.
      await new Promise<void>((resolve) => { execFile('/usr/sbin/screencapture', ['-i', '-x', file], { timeout: 180_000 }, () => resolve()); });
    } finally {
      quickPicking = false;
      if (quickWindow && !quickWindow.isDestroyed()) { quickWindow.show(); quickWindow.focus(); }
    }
    if (!existsSync(file)) return null; // cancelled
    return { kind: 'picture' as const, label: path.basename(file), path: await fsp.realpath(file) };
  });
  secureHandle('threads:paste-picture', null as QuickAttachment | null, async (_e, name: unknown, bytes: unknown) => {
    const safeName = asPastedFileName(name);
    if (!PICTURE_EXTENSIONS.includes(path.extname(safeName).toLowerCase())) throw new InvalidPayloadError('a pasted picture must be an image');
    const file = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'bimax-picture-')), safeName);
    await fsp.writeFile(file, asPastedBytes(bytes), { flag: 'wx' });
    return { kind: 'picture' as const, label: safeName, path: await fsp.realpath(file) };
  });
  // N10: a correction offers to become a folder rule (sent after the words, so it follows them in the bar).
  const offerRule = (root: string, prompt: string): void => {
    teachOffer = null;
    if (!quickThreadId) return;
    const rule = correctionRule(prompt);
    if (!rule || !quickWindow || quickWindow.isDestroyed()) return;
    if (alreadyARule(loadSettings().folderRules?.[root]?.text ?? '', rule)) return;
    const earlier: string[] = [];
    for (const thread of threads.list()) {
      if (thread.root !== root) continue;
      for (const item of [...threads.get(thread.id).state.items].reverse()) {
        if (item.kind === 'msg' && item.msg.role === 'user' && item.msg.content.trim() !== prompt.trim()) earlier.push(item.msg.content);
      }
    }
    teachOffer = { id:randomUUID(), threadId:quickThreadId, root };
    quickWindow.webContents.send('threads:teach-offer', { id:teachOffer.id, root, rule, samples: sampleApplications(rule, earlier) });
  };
  // A path in an answer: Quick Look, or ⌘-click to show it in Finder. Relative paths resolve in the task's folder.
  secureHandle('threads:open-path', { ok: false } as { ok: boolean; error?: string }, async (_e, raw: unknown, mode: unknown) => {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 1000) return { ok: false, error: 'No path was given.' };
    const base = quickThreadSnapshot()?.root ?? quickContext.root ?? os.homedir();
    const text = raw.trim();
    const target = text === '~' || text.startsWith('~/') ? path.join(os.homedir(), text.slice(1)) : path.resolve(base, text);
    try {
      const [root, resolved] = await Promise.all([fsp.realpath(base), fsp.realpath(target)]);
      const relative = path.relative(root, resolved);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        const decision = await dialog.showMessageBox({
          type: 'question', message: 'Show an item outside this project?', detail: resolved,
          buttons: ['Cancel', 'Show in Finder'], defaultId: 0, cancelId: 0,
        });
        if (decision.response !== 1) return { ok: false, error: 'Cancelled' };
        shell.showItemInFolder(resolved);
      } else {
        const stat = await fsp.stat(resolved);
        // Finder reveals bundles without launching an application.
        if (mode === 'reveal' || stat.isDirectory()) shell.showItemInFolder(resolved);
        else if (stat.isFile()) quickWindow?.previewFile(resolved);
        else return { ok: false, error: 'This item cannot be previewed.' };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: `Could not find “${text}” in ${path.basename(base)}.` };
    }
  });
  secureOn('threads:model-menu', (_e, mode: unknown) => { void showModelMenu(mode === 'retry' ? 'retry' : 'switch'); });
  secureOn('threads:more-menu', () => showMoreMenu());
  // Settings → Voice (backlog N7): the installed voices, the saved choice, and a spoken preview.
  secureHandle('voice:voices', null as unknown, async () => {
    const stdout = await new Promise<string>((resolve) => {
      execFile(voiceHelper(), ['--voices', ...localeArguments(app.getPreferredSystemLanguages())], { timeout: 10_000, maxBuffer: 1024 * 1024 }, (_error, out) => resolve(String(out ?? '')));
    });
    const { voices, automatic } = parseVoiceList(stdout);
    const settings = loadSettings();
    const chosen = validVoice(settings.talkVoice);
    return { voices: pickerVoices(voices, chosen), automatic, chosen: chosen ?? '', rate: validRate(settings.talkRate), rates: SPEECH_RATES, onlyBasic: onlyBasicVoices(voices), speakUpdates: settings.speakUpdates === true, bargeIn: settings.talkBargeIn === true };
  });
  secureHandle('voice:barge-in', false, (_e, on: unknown) => { saveSettings({ talkBargeIn: on === true }); return on === true; });
  secureHandle('voice:speak-updates', false, (_e, on: unknown) => {
    saveSettings({ speakUpdates: on === true });
    updateTray();
    return on === true;
  });
  secureHandle('voice:choose', false, (_e, voiceId: unknown, rate: unknown) => {
    saveSettings({ talkVoice: validVoice(voiceId), talkRate: validRate(rate) });
    return true;
  });
  secureHandle('voice:preview', false, (_e, voiceId: unknown, rate: unknown) => {
    speakAloud('Hello. This is how Bimax sounds when it talks with you.', { talkVoice: voiceId, talkRate: rate });
    return true;
  });
  // Dictation (voice.ts, native/voice): the on-device helper runs only between voice:start and voice:stop / voice:cancel.
  const voiceAvailable = (): boolean => voiceSupported(process.platform, os.release(), existsSync(voiceHelper()));
  // The microphone, for dictation and talk mode. macOS asks once; its prompt takes focus, and an empty ⌘2 bar would
  // otherwise hide itself underneath it.
  const MICROPHONE_OFF = 'Bimax can’t use the microphone. Turn it on in System Settings → Privacy & Security → Microphone.';
  const microphoneAllowed = async (sender: Electron.WebContents): Promise<boolean> => {
    const status = systemPreferences.getMediaAccessStatus('microphone');
    if (status === 'granted') return true;
    let granted = false;
    if (status === 'not-determined') {
      quickPicking = true;
      try { granted = await systemPreferences.askForMediaAccess('microphone'); }
      finally {
        quickPicking = false;
        if (sender.id === quickWindow?.webContents.id && quickWindow.isVisible()) quickWindow.focus();
      }
    }
    if (!granted && (status === 'denied' || status === 'restricted')) void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
    return granted;
  };
  secureHandle('voice:available', { available: false }, () => ({ available: voiceAvailable() }));
  secureHandle('voice:start', { ok: false } as { ok: boolean; error?: string; code?: string }, async (event, raw: unknown) => {
    if (!voiceAvailable()) return { ok: false, code: 'unsupported', error: 'Dictation needs macOS 26 or later.' };
    if (!(await microphoneAllowed(event.sender))) return { ok: false, code: 'microphone-denied', error: MICROPHONE_OFF };
    const options = (raw && typeof raw === 'object' ? raw : {}) as { context?: unknown };
    const context = Array.isArray(options.context)
      ? options.context.filter((w): w is string => typeof w === 'string' && w.length > 0 && w.length <= 60).slice(0, 40)
      : [];
    talk.end();
    voice.start(event.sender.id, { locales: app.getPreferredSystemLanguages(), context: ['Bimax', ...context] });
    return { ok: true };
  });
  secureOn('voice:stop', (event) => voice.stop(event.sender.id));
  secureOn('voice:cancel', (event) => voice.cancel(event.sender.id));
  // Talk mode (talk.session.ts), from the ⌘2 bar or the main window's composer. One microphone at a time: starting it
  // ends any dictation, and talking in one window ends talking in the other.
  const talkSurface = (sender: Electron.WebContents): 'quick' | 'main' | null =>
    sender.id === quickWindow?.webContents.id ? 'quick' : sender.id === win?.webContents.id ? 'main' : null;
  // A start still waiting (on the microphone prompt) can be called off by End before any helper runs.
  let talkStarting: 'quick' | 'main' | null = null;
  let talkStartCancelled = false;
  secureHandle('talk:start', { ok: false } as { ok: boolean; error?: string; code?: string }, async (event) => {
    const surface = talkSurface(event.sender);
    if (!surface) return { ok: false, error: 'Talk mode runs in the ⌘2 bar or the main window.' };
    talkLog(`start requested in the ${surface === 'main' ? 'main window' : '⌘2 bar'}`);
    if (!voiceAvailable()) return { ok: false, code: 'unsupported', error: 'Talk mode needs macOS 26 or later.' };
    if (talk.active && talkOwner === surface) return { ok: true };
    let root: string | null;
    if (surface === 'main') {
      root = threads.activeId ? threads.get(threads.activeId).summary.root : null;
      if (!root) return { ok: false, error: 'Open a project to talk about it.' };
    } else {
      root = quickThreadSnapshot()?.root ?? null;
      if (!root) {
        if (!quickContext.root) return { ok: false, error: 'Choose a folder for this task first.' };
        try {
          root = await fsp.realpath(quickContext.root);
          if (!(await fsp.stat(root)).isDirectory()) throw new Error('not a folder');
        } catch { return { ok: false, error: 'That folder is no longer available. Choose another.' }; }
        if (root === '/' || root === os.homedir()) return { ok: false, error: 'Choose a specific folder rather than your whole home folder.' };
      }
    }
    talkStarting = surface;
    talkStartCancelled = false;
    try {
      if (!(await microphoneAllowed(event.sender))) { talkLog('refused: microphone access is off'); return { ok: false, code: 'microphone-denied', error: MICROPHONE_OFF }; }
      if (talkStartCancelled) { talkLog('start called off before the helper ran'); return { ok: false }; }
      const visible = surface === 'main' ? win?.isVisible() : quickWindow?.isVisible();
      if (!visible) return { ok: false, error: surface === 'main' ? 'The Bimax window was closed.' : 'The ⌘2 bar was closed.' };
      if (talk.active) {
        if (talkOwner === surface) return { ok: true };
        talkLog('ending: talking moved to the other window');
        talk.end();
      }
      voice.cancel(event.sender.id);
      talkOwner = surface;
      talkRoot = root;
      // Talking starts at once, so the model list is never waited for: the list already known decides (none known yet
      // means the talk model), and a fresh one is fetched for next time. Waiting on a booting engine took up to 8s.
      talkModelChoice = talkModel(modelCatalog, loadSettings().quickModel, loadModelTimes());
      void refreshModelCatalog();
      talk.start();
      return { ok: true };
    } finally {
      talkStarting = null;
    }
  });
  secureOn('talk:end', (event) => {
    const surface = talkSurface(event.sender);
    if (surface && talkStarting === surface) talkStartCancelled = true;
    if (!surface || surface !== talkOwner || !talk.active) return;
    talkLog(`ending: End pressed in the ${surface === 'main' ? 'main window' : '⌘2 bar'}`);
    talk.end();
  });
  secureOn('talk:interrupt', (event) => { if (talkSurface(event.sender) === talkOwner) talk.interrupt(); });
  // Only the window that is talking sees the conversation's state; the other one's Talk button stays ready.
  secureHandle('talk:current', null as TalkView | null, (event) => (talkSurface(event.sender) === talkOwner ? talk.current : null));
  // The bar's folder rules editor (folder.rules.ts). Saved in Bimax's settings; engines pick them up when they start.
  secureHandle('threads:rules-get', null as { root: string; text: string; protect: string[] } | null, () => {
    const root = quickThreadSnapshot()?.root ?? quickContext.root ?? null;
    rulesEditingRoot = root;
    if (!root) return null;
    const saved = loadSettings().folderRules?.[root];
    return { root, text: saved?.text ?? '', protect: saved?.protect ?? [] };
  });
  secureHandle('threads:rules-set', { ok: false } as { ok: boolean; error?: string }, (_e, raw: unknown) => {
    const root = rulesEditingRoot;
    if (!root) return { ok: false, error: 'Choose a folder first.' };
    const rules = cleanRules(root, raw);
    saveFolderRules(root, rules, rules.text || rules.protect.length ? `Rules for ${path.basename(root)} saved.` : `Rules for ${path.basename(root)} cleared.`);
    return { ok: true };
  });
  // FL7: a bookmark the person leaves on a task, and what happened since when they come back.
  secureHandle('threads:bookmark-set', false, (_e, id: unknown, note: unknown) => {
    if (typeof id !== 'string') return false;
    try { threads.setBookmark(id, note === null ? null : cleanBookmark(note, Date.now())); updateTray(); return true; } catch { return false; }
  });
  secureHandle('threads:where', null as unknown, async (_e, id: unknown) => {
    if (typeof id !== 'string') return null;
    try {
      const { summary, state } = threads.get(id);
      if (!summary.bookmark) return null;
      const entries = await fsp.readdir(summary.root, { withFileTypes: true }).catch(() => []);
      const born = await Promise.all(entries.slice(0, 2000).map(async (entry) => ({
        name: entry.name, isFile: entry.isFile(), born: await fsp.stat(path.join(summary.root, entry.name)).then((st) => st.birthtimeMs, () => 0),
      })));
      const changes = changesSince(threadStateRoot(app.getPath('userData'), summary.root, summary.origin), summary.bookmark.at, summary.id);
      return whereWasI({ bookmark: summary.bookmark, items: state.items, changes, arrivals: arrivalsSince(born, summary.bookmark.at) });
    } catch { return null; }
  });
  // FL6: save the skill the card was opened for, with the name and description as edited.
  secureHandle('threads:skill-save', { ok: false } as { ok: boolean; error?: string }, async (_e, rawName: unknown, rawDescription: unknown) => {
    const editing = skillEditing;
    if (!editing) return { ok: false, error: 'There is no skill to save.' };
    const name = skillName(typeof rawName === 'string' ? rawName : editing.draft.name);
    const description = typeof rawDescription === 'string' && rawDescription.trim() ? rawDescription.replace(/\s+/g, ' ').trim().slice(0, 200) : editing.draft.description;
    try {
      const { file, version } = await saveSkill(path.join(os.homedir(), '.bimax', 'skills'), { ...editing.draft, name, description }, new Date());
      skillEditing = null;
      threads.addNote(editing.threadId, `Saved the skill “${name}”${version > 1 ? ` (version ${version}; the earlier one is kept beside it)` : ''} in ${path.dirname(file)}. Every new Bimax task sees it; ask for the same kind of job and it follows these steps — or works it out afresh when the input does not fit.`);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });
  // FL5: start a night shift on the folder the card was opened for.
  secureHandle('threads:night-start', { ok: false } as { ok: boolean; error?: string; note?: string }, async (_e, goal: unknown, budget: unknown, until: unknown) => {
    const root = nightEditingRoot;
    if (!root) return { ok: false, error: 'Choose a folder first.' };
    const result = await startNightShift(root, typeof goal === 'string' ? goal.trim().slice(0, 4000) : '', budget, until);
    if (result.ok) nightEditingRoot = null;
    return result;
  });
  // FL2: the Organize preview's channels (organize.window.ts).
  registerOrganizeIpc({ handle: secureHandle, on: secureOn });
  // FL1 part 2: the bar's outcome editor. Only the folder the editor was opened for can be changed.
  secureHandle('threads:outcome-get', null as unknown, () => {
    const root = outcomeEditingRoot ?? quickThreadSnapshot()?.root ?? quickContext.root ?? null;
    outcomeEditingRoot = root;
    if (!root) return null;
    const outcome = loadOutcomes()[root];
    return { root, goal: outcome?.goal ?? '', queue: outcome ? outcomeQueue(forgetGone(outcome, (file) => existsSync(file))) : null };
  });
  secureHandle('threads:outcome-set', { ok: false } as { ok: boolean; error?: string }, async (_e, raw: unknown, checkNow: unknown) => {
    const root = outcomeEditingRoot;
    const goal = cleanGoal(raw);
    if (!root) return { ok: false, error: 'Choose a folder first.' };
    if (!goal) return { ok: false, error: 'Say what this folder should be ready for.' };
    const problem = setOutcome(root, goal);
    if (problem) return { ok: false, error: problem };
    const later = checkNow === true ? await checkOutcomeNow(root) : null;
    return later ? { ok: true, error: later } : { ok: true };
  });
  secureHandle('threads:outcome-clear', false, () => {
    if (!outcomeEditingRoot) return false;
    clearOutcome(outcomeEditingRoot);
    return true;
  });
  // N10: keep the rule a correction offered (teach.ts). Only the folder of the offer on screen, with the text as edited.
  secureHandle('threads:teach', { ok: false } as { ok: boolean; error?: string }, (_e, raw: unknown) => {
    const offer = teachOffer;
    const rule = confirmedRule(offer, quickThreadId, quickThreadSnapshot()?.root, raw);
    if (!offer || !rule) return { ok:false, error:'The rule preview changed. Nothing was saved.' };
    teachOffer = null;
    const saved = loadSettings().folderRules?.[offer.root] ?? { text: '', protect: [] };
    const text = withRule(saved.text, rule);
    const next = cleanRules(offer.root, { ...saved, text });
    if (next.text !== text) return {ok:false,error:'The full rule does not fit. Edit the folder rules to make space.'};
    saveFolderRules(offer.root, next, 'Folder rule saved. You can edit it under Rules for this folder.');
    return { ok: true };
  });
  secureHandle('threads:rules-pick', [] as string[], async () => {
    const root = rulesEditingRoot;
    if (!root) return [];
    quickPicking = true;
    const result = await dialog.showOpenDialog({ defaultPath: root, title: `Protect items in ${path.basename(root)}`, buttonLabel: 'Protect',
      properties: ['openFile', 'openDirectory', 'multiSelections'] })
      .finally(() => { quickPicking = false; if (quickWindow?.isVisible()) quickWindow.focus(); });
    if (result.canceled) return [];
    const picked = await Promise.all(result.filePaths.map((p) => fsp.realpath(p).catch(() => null)));
    return picked.filter((p): p is string => !!p && p !== root && insideFolder(root, p));
  });
  // ⌘[ / ⌘] in the bar: the previous or next of its recent tasks (thread.tray.ts nextQuickThread).
  secureHandle('threads:quick-switch', null as string | null, (_e, direction: unknown) => {
    if (direction !== 'older' && direction !== 'newer') return null;
    const next = nextQuickThread(threads.list(), quickThreadId, direction);
    if (!next) return null;
    if (talkOwner === 'quick') talk.end();
    quickThreadId = next;
    sendQuickThread();
    return next;
  });
  secureHandle('threads:quick-current', null as QuickThread | null, () => quickThreadSnapshot());
  // "↶ Undo" in the ⌘2 bar: the newest change a thread made that can still be reversed, and reversing it.
  const threadUndoPaths = (id: string): { state: string; root: string } => {
    const { summary } = threads.get(id);
    return { state: threadStateRoot(app.getPath('userData'), summary.root, summary.origin), root: summary.root };
  };
  secureHandle('threads:undo-info', null as { id: string; title: string; at: number } | null, (_e, id: unknown) => {
    if (typeof id !== 'string') return null;
    try { return lastUndoable(threadUndoPaths(id).state, id); } catch { return null; }
  });
  secureHandle('threads:undo', { ok: false } as { ok: boolean; title?: string; error?: string }, async (_e, id: unknown, expected: unknown) => {
    if (typeof id !== 'string' || typeof expected !== 'string' || !expected) return { ok: false, error: 'No thread was given.' };
    try {
      const { status } = threads.get(id).summary;
      if (status === 'working' || status === 'needs-you' || status === 'starting') {
        return { ok: false, error: 'Wait for this thread to finish before undoing a change.' };
      }
      const { state, root } = threadUndoPaths(id);
      const { title } = await undoLast(state, root, macBin, id, expected);
      threads.noteUndo(id, title);
      return { ok: true, title };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });
  // FL4: the change history — every change that can be undone, and the commands Bimax cannot undo — and selective undo.
  const commandLine = (input: unknown): string => {
    let text = String(input ?? '');
    try { const args = JSON.parse(text); if (typeof args?.command === 'string') text = args.command; } catch { /* shown as it is */ }
    text = text.replace(/\s+/g, ' ').trim();
    return text.length > 100 ? `${text.slice(0, 99)}…` : text;
  };
  secureHandle('threads:history', null as unknown, (_e, id: unknown) => {
    if (typeof id !== 'string') return null;
    try {
      const { state } = threadUndoPaths(id);
      const commands = threads.get(id).state.items
        .filter((item) => item.kind === 'tool' && item.call.toolName === 'BashTool' && item.call.status === 'success')
        .slice(-30)
        .map((item) => (item.kind === 'tool' ? { title: commandLine(item.call.input), at: Date.parse(String(item.call.startTime)) || 0 } : null))
        .filter((c): c is { title: string; at: number } => !!c && !!c.title);
      return { entries: changeHistory(state, id), commands };
    } catch { return null; }
  });
  const guardedUndo = async (id: unknown, run: (state: string, root: string) => Promise<string>): Promise<{ ok: boolean; message?: string; error?: string }> => {
    if (typeof id !== 'string') return { ok: false, error: 'No thread was given.' };
    try {
      const { status } = threads.get(id).summary;
      if (status === 'working' || status === 'needs-you' || status === 'starting') return { ok: false, error: 'Wait for this thread to finish before undoing a change.' };
      const { state, root } = threadUndoPaths(id);
      return { ok: true, message: await run(state, root) };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  };
  secureHandle('threads:undo-change', { ok: false } as { ok: boolean; message?: string; error?: string }, (_e, id: unknown, changeId: unknown) =>
    guardedUndo(id, async (state, root) => {
      if (typeof changeId !== 'string') throw new Error('No change was given.');
      const { title } = await undoChange(state, root, macBin, changeId, id as string);
      threads.noteUndo(id as string, title);
      return `Undid “${title}”.`;
    }));
  secureHandle('threads:undo-back-to', { ok: false } as { ok: boolean; message?: string; error?: string }, (_e, id: unknown, changeId: unknown) =>
    guardedUndo(id, async (state, root) => {
      if (typeof changeId !== 'string') throw new Error('No change was given.');
      const result = await undoBackTo(state, root, macBin, changeId, id as string);
      for (const title of result.undone) threads.noteUndo(id as string, title);
      if (result.stoppedAt) throw new Error(`Undid ${result.undone.length} change${result.undone.length === 1 ? '' : 's'}, then stopped: ${result.stoppedAt}`);
      return `Undid ${result.undone.length} change${result.undone.length === 1 ? '' : 's'}.`;
    }));
  secureOn('threads:quick-resize', (_e, height: unknown) => { if (typeof height === 'number') applyQuickBounds(height); });
  secureOn('threads:quick-reset', () => { if (talkOwner === 'quick') talk.end(); quickThreadId = null; quickDraftGeneration++; sendQuickThread(); });
  secureOn('threads:quick-interrupt', () => { if (quickThreadId) threads.send(quickThreadId, { t: 'interrupt' }); });
  secureOn('threads:quick-open', () => {
    if (!quickThreadId) return;
    selectThread(quickThreadId);
    revealMainWindow();
    quickWindow?.hide();
  });
  secureHandle('threads:new', null as string | null, (_event, raw: unknown) => {
    const root = projectDir(); if (!root) return null;
    const origin = threads.activeId ? threads.get(threads.activeId).summary.origin : undefined;
    const reserved = Array.isArray(raw) ? new Set(raw.filter((id): id is string => typeof id === 'string')) : new Set<string>();
    const reused = origin === 'project' ? threads.blankProjectChat(root, reserved) : undefined;
    if (reused === threads.activeId) return reused;
    const id = reused ?? threads.create(root, '', origin === 'project' ? 'project' : 'quick');
    threads.start(id, { warm: true });
    selectThread(id);
    return id;
  });
  secureHandle('threads:select', false, (_e, id: unknown) => { if (typeof id !== 'string') return false; selectThread(id); return true; });
  secureHandle('review:workspace-revision', null as string | null, async (_event, id) => {
    if (typeof id !== 'string' || id !== threads.activeId) return null;
    const generation = projectGeneration;
    const revision = await currentWorkspaceRevision(threads.get(id).summary.root);
    return threads.activeId === id && generation === projectGeneration ? revision : null;
  });
  let handoff: { id: string; threadId: string; generation: number; target: HandoffTarget; revision: string } | undefined;
  let handoffBusy = false;
  const handoffTarget = (threadId: unknown): HandoffTarget | undefined => {
    if (typeof threadId !== 'string' || threadId !== threads.activeId) return undefined;
    const summary = threads.get(threadId).summary;
    const copy = summary.origin === 'project' ? isolatedProject(summary.root) : undefined;
    return copy ? { root: summary.root, source: copy.source, base: copy.base } : undefined;
  };
  const handoffIsIdle = ({ root, source }: HandoffTarget) => !threads.list().some(chat =>
    ['starting', 'working', 'needs-you'].includes(chat.status) && [root, source].some(folder =>
      insideFolder(folder, chat.root) || insideFolder(chat.root, folder)));
  const unavailableHandoff = { ok: false as const, error: 'Open Git in the isolated chat to hand off its changes.' };
  const busyHandoff = { ok: false as const, error: 'Finish or stop the active work in both checkouts before handing off changes.' };
  const staleHandoff = { ok: false as const, error: 'This preview is out of date. Review a fresh diff before applying.' };
  secureHandle<HandoffResult<HandoffPreview>>('review:handoff-preview', unavailableHandoff, async (_event, threadId) => {
    const target = handoffTarget(threadId);
    if (!target || typeof threadId !== 'string') return unavailableHandoff;
    if (handoffBusy || !handoffIsIdle(target)) return busyHandoff;
    const generation = projectGeneration;
    const id = randomUUID();
    handoff = undefined;
    handoffBusy = true;
    try {
      const draft = await prepareHandoff(target);
      const files = previewHandoff(draft);
      if (generation !== projectGeneration || threadId !== threads.activeId) return staleHandoff;
      handoff = { id, threadId, generation, target, revision: draft.revision };
      return { ok: true, value: { id, source: target.source, branch: draft.branch, files } };
    } catch (error) { return { ok: false, error: handoffError(error) }; }
    finally { handoffBusy = false; }
  });
  secureHandle('review:handoff-discard', false, (_event, id) => {
    if (!handoff || handoff.id !== id) return false;
    handoff = undefined;
    return true;
  });
  secureHandle<HandoffResult<number>>('review:handoff-apply', unavailableHandoff, async (_event, id) => {
    if (handoffBusy) return busyHandoff;
    const approval = handoff;
    if (!approval || approval.id !== id || approval.generation !== projectGeneration) return staleHandoff;
    handoff = undefined;
    const target = handoffTarget(approval.threadId);
    if (!target || target.source !== approval.target.source || target.root !== approval.target.root || target.base !== approval.target.base) return staleHandoff;
    if (!handoffIsIdle(target)) return busyHandoff;
    handoffBusy = true;
    try {
      const draft = await prepareHandoff(target);
      if (approval.generation !== projectGeneration || quitCleanupDone || draft.revision !== approval.revision) return staleHandoff;
      if (!handoffIsIdle(target)) return busyHandoff;
      const applied = publishHandoff(draft);
      threads.addNote(approval.threadId, `Applied the approved diff to ${path.basename(target.source)} (${draft.branch}). ${applied} ${applied === 1 ? 'file' : 'files'} changed in the source working tree.`, 'isolated-handoff');
      return { ok: true, value: applied };
    } catch (error) { return { ok: false, error: handoffError(error) }; }
    finally { handoffBusy = false; }
  });
  secureHandle('runs:state', null as RunTimeline | null, async (_event, id) => {
    if (typeof id !== 'string' || id !== threads.activeId) return null;
    const { summary } = threads.get(id);
    const checkpoint = matchingCheckpoint(summary);
    if (!checkpoint) return null;
    const recovering = recoveringRuns.get(id);
    const availability = runAvailability(checkpoint, summary, recovering?.runId === checkpoint.id,
      threads.continuationWaiting(id, checkpoint.id));
    const receipt = checkpoint.verification;
    const receiptState = receipt && await checkpointReceiptState(checkpoint, currentWorkspaceRevision);
    const verificationStale = !!receipt && receiptState !== 'current';
    const legacyApproval = checkpoint.planApproval === 'approved' && !checkpoint.planRevision && availability.canResume;
    if (threads.activeId !== id || threads.get(id).summary.lastInputId !== checkpoint.id) return null;
    const status = legacyApproval || verificationStale && availability.status === 'completed' ? 'needs-review' : availability.status;
    const recovery = verificationStale && status === 'needs-review'
      ? receiptState === 'changed' ? 'The saved check is out of date for this workspace.'
        : 'Bimax could not confirm the saved check against the current workspace.'
      : legacyApproval ? 'Review a fresh plan to bind approval to the current workspace.'
      : checkpoint.recovery ?? (status === 'needs-review' && checkpoint.planApproval === 'pending'
      ? 'Submit the repair again to review a fresh plan.' : undefined);
    let usage: RunTimeline['usage'];
    try { usage = getTokenUsageLedger().runPhases(id, checkpoint.id); } catch { /* Usage lookup must stay independent of recovery. */ }
    return { id: checkpoint.id, title: checkpoint.title, status, recovery, verification: verificationStale ? undefined : receipt,
      verificationStale, verificationUnknown: receiptState === 'unknown',
      usage,
      approvedStages: checkpoint.planApproval === 'approved' ? checkpoint.stages : undefined,
      pendingCheck: status === 'completed' ? undefined : status === 'needs-review' || status === 'interrupted'
        ? pendingRunCheck(checkpoint) : checkpoint.pendingCheck,
      steps: checkpoint.steps.map(({ id, label, kind, state, exitCode, passedTests, checkConfirmed, retryOf, job }) => ({
        id, label, kind, state, exitCode, passedTests, checkConfirmed, retryOf, verifying: job?.phase === 'launching',
      })),
      canResume: availability.canResume && !legacyApproval,
      canStop: status === 'recovering' ? Boolean(recovering?.job) : availability.canStop };
  });
  secureHandle('runs:action', { ok: false } as { ok: boolean; error?: string }, async (_event, id, runId, action) => {
    if (typeof id !== 'string' || id !== threads.activeId || typeof runId !== 'string') return { ok: false };
    try {
      const { summary } = threads.get(id);
      const file = checkpointPath(id);
      const checkpoint = readRunCheckpoint(file, summary.root);
      if (!checkpoint || checkpoint.id !== runId || checkpoint.id !== summary.lastInputId) throw new Error('The selected run changed. Choose it again.');
      if (action === 'stop') {
        const waiting = recoveringRuns.get(id);
        if (waiting?.runId === runId && waiting.job) {
          cancelVerification(file, waiting.job);
          return { ok: true };
        }
        if (checkpoint.status !== 'running' || (summary.status !== 'working' && summary.status !== 'needs-you'))
          throw new Error('This run is no longer active.');
        threads.send(id, { t: 'interrupt' });
        return { ok: true };
      }
      if (action !== 'resume') return { ok: false };
      if (checkpoint.status === 'completed' || checkpoint.status === 'needs-review') return { ok: true };
      if (summary.status !== 'stopped' && summary.status !== 'idle')
        throw new Error('Wait for the current engine to stop before resuming.');
      if (recoveringRuns.has(id)) throw new Error('This run is already resuming.');
      if (!runAvailability(checkpoint, summary, false, threads.continuationWaiting(id, runId)).canResume)
        throw new Error('No saved work is available to resume for this message.');
      const step = checkpoint.steps.findLast(step => step.kind !== 'read');
      const job = step?.state === 'started' ? step.job : undefined;
      const beforeRecovery = JSON.stringify(checkpoint);
      recoveringRuns.set(id, { runId, job });
      broadcast('engine:msg', { t: 'event', name: 'run_checkpoint_changed', args: [runId] }, id);
      threadChanged();
      try {
        const receipt = job && await recoverVerification(file, checkpoint, await verificationBootId());
        const adopted = receipt === 'finished';
        const result = await reconcileRun(checkpoint);
        const current = readRunCheckpoint(file, summary.root);
        if (threads.activeId !== id || JSON.stringify(current) !== beforeRecovery
          || threads.get(id).summary.lastInputId !== runId) throw new Error('The run changed while its files were being checked. Try again.');
        if (result.resumable) {
          if (receipt === 'interrupted' || adopted) writeRunCheckpoint(file, checkpoint);
          if (!threads.continueRecordedRun(id, runId)) throw new Error('The original conversation is not ready to continue. Try again shortly.');
          return { ok: true };
        }
        const note = receipt === 'unconfirmed-after-restart'
          ? 'The Mac restarted before Bimax could confirm the verification result. Open Tool calls to inspect the saved work.'
          : adopted ? result.note.replace('The saved check', 'The interrupted verification finished. The saved check') : result.note;
        if (!threads.settleRecoveredRun(id, runId, result.complete, note, adopted ? recoveredReview(id, checkpoint, threads.get(id).state.review) : undefined))
          throw new Error('Bimax could not save the recovery result yet. Try again shortly.');
        writeRunCheckpoint(file, { ...checkpoint, status: result.complete ? 'completed' : 'needs-review', recovery: note });
        retireVerification(file, checkpoint);
        return { ok: true };
      } finally {
        recoveringRuns.delete(id);
        idleRunActions.delete(id);
        if (threads.activeId === id) broadcast('engine:msg', { t: 'event', name: 'run_checkpoint_changed', args: [runId] }, id);
        threadChanged();
      }
    } catch (error) { return { ok: false, error: (error as Error).message }; }
  });
  secureHandle('threads:reasoning', null as string | null, (event, id, messageId) => {
    if (event.sender.id !== win?.webContents.id || typeof id !== 'string' || id !== threads.activeId
      || typeof messageId !== 'string' || messageId.length > 256) return null;
    const item = threads.get(id).state.items.find(item => item.kind === 'msg' && item.msg.id === messageId);
    return item?.kind === 'msg' && item.msg.role === 'assistant' ? item.thought ?? null : null;
  });
  secureHandle('threads:older-messages', null as ThreadHistoryPage | null, (_event, id, revision, before) =>
    id === threads.activeId ? threadHistoryPages.older(id, revision, before) : null);
  secureHandle('threads:start', false, (_e, id: unknown) => { if (typeof id !== 'string') return false; threads.start(id); selectThread(id); return true; });
  secureHandle('threads:stop', false, (_e, id: unknown) => { if (typeof id !== 'string') return false; threads.stop(id); if (id === threads.activeId) selectThread(id); return true; });
  // A task's priority (F7) and its wakes (F4), from the sidebar.
  secureHandle('threads:priority', false, (_e, id: unknown, priority: unknown) => {
    if (typeof id !== 'string' || (priority !== 'high' && priority !== 'normal' && priority !== 'low')) return false;
    try { threads.setPriority(id, priority); return true; } catch { return false; }
  });
  // N4: export or share a conversation from the sidebar (the ⌘2 bar has it in its More menu).
  secureOn('threads:export-menu', (_e, id: unknown) => {
    if (typeof id !== 'string') return;
    try { threads.get(id); } catch { return; }
    Menu.buildFromTemplate(exportMenuItems(() => threadConversation(id))).popup(win ? { window: win } : {});
  });
  // …and a saved session from the Sessions gallery (right-click a card).
  secureOn('sessions:export-menu', (_e, id: unknown) => {
    if (typeof id !== 'string' || !sessionFile(projectDir(), id)) return;
    Menu.buildFromTemplate(exportMenuItems(() => sessionConversation(id))).popup(win ? { window: win } : {});
  });
  secureHandle('threads:cancel-wakes', 0, (_e, id: unknown) => {
    if (typeof id !== 'string') return 0;
    try { return threads.cancelWakes(id); } catch { return 0; }
  });
  // Drop a task's queued messages; the turn being worked on carries on (backlog N12).
  secureHandle('threads:cancel-queued', 0, (_e, id: unknown) => {
    if (typeof id !== 'string') return 0;
    try { return threads.cancelQueued(id); } catch { return 0; }
  });
  secureHandle('threads:link', false, (_e, a: unknown, b: unknown, enabled: unknown) => {
    if (typeof a !== 'string' || typeof b !== 'string' || typeof enabled !== 'boolean') return false;
    threads.link(a, b, enabled); return true;
  });
  secureHandle('threads:reply', false, (_e, id: unknown, requestId: unknown, value: unknown, token: unknown) => {
    if (typeof id !== 'string' || typeof requestId !== 'number' || typeof value !== 'string') return false;
    try { threads.send(id, { t: 'reply', id: requestId, value, approvalToken: token }); return true; } catch { return false; }
  });
  secureOn('threads:hide', event => BrowserWindow.fromWebContents(event.sender)?.hide());
  // Rename, search, archive, restore and move threads to the Bin (backlog N11). Nothing is deleted outright: an archived
  // thread stays in thread storage's archive folder, and a binned one can be put back from the Bin.
  type ThreadAction = { ok: boolean; error?: string; cancelled?: boolean };
  const refused = (error: unknown): ThreadAction => ({ ok: false, error: (error as Error).message });
  const onScreen = 'This thread is open in the main window. Open another thread first.';
  /** The ⌘2 bar was showing a thread that just left the list: it moves on to a new task. */
  const leftBar = (id: string): void => { if (id === quickThreadId) { quickThreadId = null; quickDraftGeneration++; sendQuickThread(); } };
  secureHandle('threads:rename', { ok: false } as ThreadAction, (_e, id: unknown, title: unknown) => {
    if (typeof id !== 'string' || typeof title !== 'string') return { ok: false, error: 'No thread was given.' };
    try {
      threads.rename(id, title);
      if (id === quickThreadId) sendQuickThread();
      return { ok: true };
    } catch (error) {
      return refused(error);
    }
  });
  const historyWorker = path.join(__dirname, 'thread.storage.worker.js');
  secureHandle('threads:search', [] as string[], (_e, query: unknown) =>
    typeof query === 'string' && query.length <= 200 ? threads.search(query, { quick: true }) : []);
  secureHandle('threads:archived', [] as ThreadSummary[], async (_e, query = '') => {
    if (typeof query !== 'string' || query.length > 200) return [];
    const result = await threadStorage.searchInWorker(historyWorker, query, { quick: true });
    if (result) threadChanged();
    return result?.archived ?? [];
  });
  secureHandle('threads:project-history', null as import('../shared/threads').ProjectHistory | null, async (event, root, query) => {
    if (event.sender.id !== win?.webContents.id || typeof root !== 'string' || !root || root !== projectDir()
      || typeof query !== 'string' || query.length > 200) return null;
    const scope = { project: root };
    const history = await threadStorage.searchInWorker(historyWorker, query, scope);
    if (!history || root !== projectDir()) return null;
    if (history.skipped) threadChanged();
    const current = query.trim() ? threads.search(query, scope) : [];
    return { ...history, current };
  });
  const exportRecovery = recoveryExportAction(threadStorage, async (id, changes) => {
    if (!win) return null;
    const result = await dialog.showSaveDialog(win, {
      title: 'Export conversation recovery copy', defaultPath: `Bimax recovery ${id}${changes ? '.delta' : ''}.json`,
      filters: [{ name: 'Saved conversation', extensions: ['json'] }],
    });
    return result.canceled ? null : result.filePath ?? null;
  });
  secureHandle('threads:export-recovery', { ok: false }, (_e, id, archived, backup, changes) => exportRecovery(id, archived, backup, changes));
  secureHandle('threads:archive', { ok: false } as ThreadAction, async (_e, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'No thread was given.' };
    if (id === threads.activeId) return { ok: false, error: onScreen };
    if (binRecovery.isBusy(id)) return { ok: false, error: 'This conversation is still being moved.' };
    let saved: ReturnType<ThreadManager['release']>;
    try { saved = threads.release(id); } catch (error) { return refused(error); }
    leftBar(id);
    try {
      await threadStorage.archive(saved);
      threadChanged();
      return { ok: true };
    } catch (error) {
      try { threads.restore(saved); } catch { /* still on disk: it is back when Bimax opens */ }
      return { ok: false, error: `Could not archive it: ${(error as Error).message}` };
    }
  });
  secureHandle('threads:unarchive', { ok: false } as ThreadAction, async (event, id: unknown, root: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'No thread was given.' };
    try {
      if (binRecovery.isBusy(id)) throw new Error('This conversation is still being moved.');
      const scope = typeof root === 'string' ? { project: root } : { quick: true as const };
      const saved = await threadStorage.unarchive(id, scope, () => {
        if ('project' in scope && (!root || event.sender.id !== win?.webContents.id || projectDir() !== root))
          throw new Error('Select the project again before restoring the chat.');
        threads.ensureRoom();
      });
      threads.restore(saved);
      threadChanged();
      return { ok: true };
    } catch (error) {
      return refused(error);
    }
  });
  const binActions = threadBinActions({ threads, storage: threadStorage, recovery: binRecovery, changed: threadChanged, leftBar });
  secureHandle('threads:bin', { ok: false } as ThreadAction, async (_event, id: unknown, archived: unknown) => {
    const result = await binActions.move(id, archived);
    // Expire the private recovery and the visible affordance even while the app stays open.
    if (binRecovery.latest()) setTimeout(() => { binRecovery.prune(); threadChanged(); }, BIN_UNDO_MS + 1).unref();
    return result;
  });
  secureHandle('threads:bin-project-chat', { ok: false } as ThreadAction, async (event, root: unknown, id: unknown, legacy: unknown, archived: unknown = false) => {
    if (event.sender.id !== win?.webContents.id || typeof root !== 'string' || !root || root !== projectDir()
      || typeof id !== 'string' || typeof legacy !== 'boolean') return { ok: false, error: 'Select the project again before deleting the chat.' };

    const hide = (sessionId: string, hidden: boolean): boolean => {
      const sessions = loadSettings().hiddenProjectSessions ?? {};
      const names = new Set(sessions[root] ?? []);
      if (hidden === names.has(sessionId)) return false;
      if (hidden) names.add(sessionId); else names.delete(sessionId);
      if (!saveSettings({ hiddenProjectSessions: { ...sessions, [root]: [...names] } })) throw new Error('Could not update Browse chats.');
      return true;
    };

    try {
      if (archived === true && !legacy) {
        const summary = await threadStorage.archivedSummary(id);
        if (summary.origin !== 'project' || summary.root !== root || root !== projectDir())
          throw new Error('Select the project again before deleting the chat.');
        const hidden = summary.sessionId ? hide(summary.sessionId, true) : false;
        const result = await binActions.move(id, true);
        if (!result.ok && hidden && summary.sessionId) hide(summary.sessionId, false);
        if (result.ok) setTimeout(() => { binRecovery.prune(); threadChanged(); }, BIN_UNDO_MS + 1).unref();
        return result;
      }
      if (legacy) {
        const file = sessionFile(root, id);
        if (!file || (await fsp.realpath(file)) !== file || !(await fsp.lstat(file)).isFile()) throw new Error('The saved session could not be found.');
        const archived = await threadStorage.archived(Infinity);
        if (root !== projectDir() || [...threads.list(), ...archived].some(chat => chat.root === root && chat.sessionId === id)) {
          throw new Error('This session belongs to a saved chat. Delete it from the chat list.');
        }
        const hidden = hide(id, true);
        try { await shell.trashItem(file); } catch (error) { if (hidden) hide(id, false); throw error; }
        return { ok: true };
      }

      await threads.prepareProjectChatRemoval(id, root);
      if (root !== projectDir()) throw new Error('Select the project again before deleting the chat.');
      const { summary } = threads.get(id);
      if (threads.activeId === id) {
        const replacement = threads.blankProjectChat(root, new Set([id])) ?? threads.create(root, '', 'project');
        selectThread(replacement);
      }
      const hidden = summary.sessionId ? hide(summary.sessionId, true) : false;
      const result = await binActions.move(id, false);
      if (!result.ok && hidden && summary.sessionId) hide(summary.sessionId, false);
      if (result.ok) setTimeout(() => { binRecovery.prune(); threadChanged(); }, BIN_UNDO_MS + 1).unref();
      return result;
    } catch (error) { return refused(error); }
  });
  secureHandle('threads:undo-bin', { ok: false } as ThreadAction, (_event, id: unknown) => binActions.undo(id));

  secureOn('engine:send', (_e, msg: unknown, threadId: unknown) => {
    if (!isProtocolFrame(msg)) throw new InvalidPayloadError('not a protocol frame');
    const frame = msg as { t?: unknown; text?: unknown };
    if (frame.t === 'query' && typeof frame.text === 'string' && frame.text.startsWith(MCP_SETTINGS_QUERY)) {
      throw new InvalidPayloadError('Use the MCP Servers settings channel');
    }
    if (frame.t === 'input' && typeof frame.text === 'string' && frame.text.trimStart().startsWith('/bimax-resume-run'))
      throw new InvalidPayloadError('Use Resume on the saved run');
    // Frames are addressed to a thread. One from a renderer still showing a thread it has left is dropped
    // rather than delivered to whichever engine happens to be selected now.
    if (typeof threadId !== 'string' || threadId !== threads.activeId) return;
    if (['interrupt', 'resume', 'input', 'steer', 'controls'].includes(String(frame.t))) calculatorPreview.finish(threadId);
    threads.send(threadId, msg);
    supervisor = (threads.engine(threadId) as EngineSupervisor | undefined) ?? null;
  });

  secureHandle<string | null>('app:pick-folder', null, async () => (await pickProjectFolder())?.root ?? null);
  const desktopSkills = new DesktopSkills();
  const extensionMarket = new ExtensionMarket(path.join(profile, 'extensions', 'market-cache'));
  const cachedUpdates = new Map<string, { at: number; updates: ExtensionUpdate[]; incomplete: boolean }>();
  const refreshUpdates = async (root: string) => {
    const updates: ExtensionUpdate[] = [];
    const installed = [
      ...(root ? loadMcpServers(root).filter(item => item.registry).slice(0, 24).map(async item => {
        const entry = await extensionMarket.latestServer(item.registry!.name);
        if (entry?.available && entry.version !== item.registry!.version) updates.push({ entry, installedVersion: item.registry!.version, name: item.name });
      }) : []),
      ...desktopSkills.list(root).skills.filter(skill => skill.provenance && !skill.shared && skill.scope !== 'builtin').slice(0, 12).map(async skill => {
        const origin = skill.provenance!;
        const entries = await extensionMarket.githubSkills(origin.repository);
        const entry = entries.find(item => extensionMarket.skill(item.id).file === origin.file);
        if (entry && extensionMarket.skill(entry.id).revision !== origin.revision) {
          updates.push({ entry, installedVersion: origin.revision.slice(0, 8), name: skill.folder, scope: skill.scope === 'project' ? 'project' : 'home' });
        }
      }),
    ];
    const checked = await Promise.allSettled(installed);
    updates.sort((a, b) => a.entry.name.localeCompare(b.entry.name));
    const result = { updates, incomplete: checked.some(item => item.status === 'rejected'), at: Date.now() };
    if (cachedUpdates.size >= 12) cachedUpdates.delete(cachedUpdates.keys().next().value!);
    cachedUpdates.set(root, result);
    return result;
  };
  extensionMarket.start(() => { if (!waitingForAccount) void refreshUpdates(projectDir()).catch(() => {}); });
  function extensionResult<T>(action: () => T): ExtensionResult<T> {
    try { return { ok: true, value: action() }; }
    catch (error) {
      return { ok: false, error: error instanceof Error && !(error instanceof SyntaxError) && !('code' in error)
        ? error.message : 'Could not access the skill files.' };
    }
  }
  secureHandle('skills:list', unavailableExtensions as ExtensionResult<ReturnType<DesktopSkills['list']>>,
    () => extensionResult(() => desktopSkills.list(projectDir())));
  secureHandle('skills:details', unavailableExtensions as ExtensionResult<ReturnType<DesktopSkills['details']>>,
    (_event, project, scope, folder) => extensionResult(() => {
      if (project !== projectDir() || (scope !== 'project' && scope !== 'home' && scope !== 'builtin') || typeof folder !== 'string') {
        throw new Error('Open the current project and try again.');
      }
      return desktopSkills.details(project, scope, folder);
    }));
  secureHandle('skills:pick', unavailableExtensions as ExtensionResult<ReturnType<DesktopSkills['preview']>>, async () => {
    const project = projectDir();
    if (!win) return unavailableExtensions;
    const choice = await dialog.showOpenDialog(win, { title: 'Preview SKILL.md', properties: ['openFile'], filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (choice.canceled) return { ok: false, error: '', cancelled: true };
    if (project !== projectDir()) return { ok: false, error: 'The project changed. Choose the skill again.' };
    return extensionResult(() => desktopSkills.preview(project, choice.filePaths[0]));
  });
  secureHandle('skills:import', unavailableExtensions as ExtensionResult<ReturnType<DesktopSkills['list']>>,
    (_event, project, scope, token) => extensionResult(() => {
      if (project !== projectDir() || (scope !== 'project' && scope !== 'home')) throw new Error('Choose a skill scope in the current project.');
      return desktopSkills.import(project, scope, token);
    }));
  secureHandle('skills:enable', unavailableExtensions as ExtensionResult<ReturnType<DesktopSkills['list']>>,
    (_event, project, scope, folder, enabled) => extensionResult(() => {
      if (project !== projectDir() || (scope !== 'project' && scope !== 'home') || typeof folder !== 'string' || typeof enabled !== 'boolean') {
        throw new Error('Open the current project and try again.');
      }
      return desktopSkills.setEnabled(project, scope, folder, enabled);
    }));

  const sendExtensionMcp = (id: string, message: McpSettingsRequest): Promise<McpSettingsResponse> =>
    privateWorkerQuery(id, MCP_SETTINGS_QUERY, 'mcp-settings', message, message.action === 'login' ? 360_000 : 65_000);

  async function retireExtensionSiblings(owner: string, project: string, name: string): Promise<void> {
    const siblings = threads.list().filter(chat => chat.id !== owner && chat.root === project
      && ['ready', 'degraded'].includes((threads.engine(chat.id) as EngineSupervisor | undefined)?.status().phase ?? ''));
    const disconnected = await Promise.allSettled(siblings.map(chat => sendExtensionMcp(chat.id, { action: 'revoke', name })));
    if (disconnected.some(result => result.status === 'rejected' || !result.value.ok)) {
      throw new Error('The setting was saved. Restart the other open chats to release the server there.');
    }
  }

  secureHandle<ExtensionResult<unknown>>('extensions:market', unavailableExtensions, async (event, root, raw) => {
    if (!win || event.sender.id !== win.webContents.id || root !== projectDir() || typeof root !== 'string' || !raw || typeof raw !== 'object') {
      return unavailableExtensions;
    }
    const owner = threads.activeId;
    const action = raw as MarketAction;
    const requireCurrent = () => {
      if (root !== projectDir() || owner !== threads.activeId) throw new Error('The current project changed. Try again.');
    };
    const scope = (value: unknown) => {
      if (value !== 'home' && (value !== 'project' || !root)) throw new Error('Choose an available skill destination.');
      return value;
    };
    const request = async (message: McpSettingsRequest) => {
      requireCurrent();
      if (!owner || !root || threads.get(owner).summary.status === 'working') throw new Error('Open an idle project to change its servers.');
      const response = await sendExtensionMcp(owner, message);
      if (!response.ok) throw new Error(response.error);
      return response.value;
    };
    try {
      let value: unknown;
      if (action.action === 'list') {
        const page = await extensionMarket.page(action.query);
        const servers = action.query.kind === 'mcp' && root ? loadMcpServers(root) : [];
        const skills = action.query.kind === 'skill' ? desktopSkills.list(root).skills : [];
        value = { ...page, entries: page.entries.map(entry => {
          const installedVersion = entry.kind === 'mcp' ? servers.find(server => server.registry?.id === entry.id)?.registry?.version
            : skills.find(skill => skill.provenance?.repository === entry.source
              && skill.provenance?.file === extensionMarket.skill(entry.id).file)?.provenance?.revision.slice(0, 8);
          return { ...entry, installedVersion };
        }) };
      }
      else if (action.action === 'repository' && typeof action.url === 'string' && action.url.length < 240) value = await extensionMarket.githubSkills(action.url);
      else if (action.action === 'icon' && typeof action.id === 'string' && /^[a-f0-9]{24}$/.test(action.id)) {
        value = await extensionMarket.icon(action.id);
        requireCurrent();
      }
      else if (action.action === 'previewSkill' && typeof action.id === 'string') {
        const source = extensionMarket.skill(action.id);
        const files = await extensionMarket.download(source);
        requireCurrent();
        value = desktopSkills.previewPack(root, files, source);
      } else if (action.action === 'localSkill' || action.action === 'importMcp') {
        const skill = action.action === 'localSkill';
        const choice = await dialog.showOpenDialog(win, { title: skill ? 'Choose a skill folder' : 'Import MCP JSON',
          properties: skill ? ['openDirectory'] : ['openFile'], filters: skill ? undefined : [{ name: 'JSON', extensions: ['json'] }] });
        if (choice.canceled) return { ok: false, cancelled: true, error: '' };
        requireCurrent();
        const file = choice.filePaths[0];
        if (skill) value = desktopSkills.previewPack(root, readLocalSkillPack(file));
        else {
          const stat = statSync(file);
          if (!stat.isFile() || stat.size > 512 * 1024) throw new Error('Choose a JSON file up to 512 KB.');
          value = await request({ action: 'import', specs: importedMcpSpecs(JSON.parse(await fsp.readFile(file, 'utf8'))) });
        }
      } else if (action.action === 'installSkill') {
        value = desktopSkills.installPack(root, scope(action.scope), action.token, action.replace === true);
        cachedUpdates.delete(root);
      } else if (action.action === 'removeSkill' && typeof action.name === 'string') {
        value = desktopSkills.remove(root, scope(action.scope), action.name);
        cachedUpdates.delete(root);
      } else if (action.action === 'rollbackSkill' && typeof action.name === 'string') {
        value = desktopSkills.rollback(root, scope(action.scope), action.name);
        cachedUpdates.delete(root);
      } else if (action.action === 'createSkill') {
        value = desktopSkills.create(root, scope(action.scope), action);
      } else if (action.action === 'installMcp' && typeof action.id === 'string') {
        const selected = await extensionMarket.server(action.id);
        if (selected.revision !== action.version) throw new Error('The registry version changed. Refresh before installing.');
        const name = 'registry-' + action.id;
        if (action.replace && action.replace !== name) throw new Error('Choose the installed server again.');
        const spec = draftMcpSpec({ name, transport: selected.endpoint ? 'http' : 'stdio',
          target: selected.endpoint ?? 'npx', args: selected.npm ? ['--yes', '--ignore-scripts', selected.npm] : [] });
        const definition = { ...spec,
          type: selected.sse ? 'sse' : spec.type, registry: { id: action.id, name: selected.name, publisher: selected.publisher,
            version: selected.revision, description: selected.description } } as const;
        value = await request({ action: 'import', replace: action.replace, specs: [definition] });
        cachedUpdates.delete(root);
        if (action.replace && owner) await retireExtensionSiblings(owner, root, name);
        if (selected.endpoint && !action.replace && owner && threads.activeId === owner && projectDir() === root) {
          const preview = await sendExtensionMcp(owner, { action: 'probe', name, revision: mcpSettingsRevision(definition) });
          if (preview.ok) value = preview.value;
        }
      } else if (action.action === 'credential' && validMcpName(action.name) && typeof action.key === 'string'
        && /^[a-z][a-z0-9_-]{0,79}$/i.test(action.key) && !/^(BIMAX_|NODE_|DYLD_|LD_|npm_config_)/i.test(action.key)
        && typeof action.value === 'string' && action.value.length <= 4096 && !/[\r\n\0]/.test(action.value)) {
        const spec = loadMcpServers(root).find(item => item.name === action.name);
        if (!root || !owner || !spec) throw new Error('Choose a project server.');
        const vault = desktopExtensionVault();
        await request({ action: 'disable', name: action.name });
        await retireExtensionSiblings(owner, root, action.name);
        requireCurrent();
        const file = vaultFile(vault, 'credentials', extensionIdentity(root, spec.name, spec.url ?? spec.command ?? ''));
        const previous = readExtensionSecret<McpSecrets>(vault, file) ?? {};
        const field = spec.url ? 'headers' : 'env';
        const values = { ...previous[field] };
        if (action.value) values[action.key] = action.value;
        else delete values[action.key];
        writeExtensionSecret(vault, file, { ...previous, [field]: values });
        value = true;
      } else if (action.action === 'updates') {
        const cached = cachedUpdates.get(root);
        value = !action.refresh && cached && Date.now() - cached.at < 60 * 60_000 ? cached : await refreshUpdates(root);
      } else throw new Error('Choose a valid extension action.');
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: error instanceof Error && !(error instanceof SyntaxError) && !('code' in error)
        ? error.message : 'Could not complete the extension action.' };
    }
  });

  secureHandle('mcp:settings', unavailableExtensions as McpSettingsResponse, async (_event, project, raw) => {
    const owner = threads.activeId;
    if (!owner || !project || project !== projectDir() || !raw || typeof raw !== 'object') {
      return { ok: false, error: 'Open the project whose MCP servers you want to manage.' };
    }
    const input = raw as McpSettingsRequest;
    try {
      let request: McpSettingsRequest;
      if (input.action === 'list') request = { action: 'list' };
      else {
        if (threads.get(owner).summary.status === 'working') throw new Error('Wait until the current reply finishes to change MCP servers.');
        if (input.action === 'add') {
          const spec = draftMcpSpec(input.draft);
          request = { action: 'add', draft: { name: spec.name, transport: spec.url ? 'http' : 'stdio',
            target: spec.url || spec.command!, args: spec.args ?? [], networkAccess: spec.networkAccess } };
        } else {
          if (!validMcpName('name' in input ? input.name : undefined)) throw new Error('Choose a valid server.');
          if (input.action === 'probe') {
            const spec = loadMcpServers(project as string).find(server => server.name === input.name);
            if (!spec || !win) throw new Error('This project server is unavailable.');
            const revision = mcpSettingsRevision(spec);
            const detail = spec.url
              ? 'Bimax will briefly contact the endpoint saved in this project to discover available tools.'
              : spec.registry ? 'Bimax will run a pinned npm package in a sandbox with network access.'
                : spec.networkAccess ? 'Bimax will run the local command in a sandbox with read access to this project and network access.'
                  : 'Bimax will briefly run the local command in a sandbox with network access disabled.';
            const result = await dialog.showMessageBox(win, { type: 'question', message: `Test ${spec.name}?`,
              detail: detail + '\n\nReview the project’s MCP configuration if you did not set up this server.', buttons: ['Cancel', 'Test server'], cancelId: 0, defaultId: 0 });
            if (result.response !== 1) return { ok: false, error: '' };
            if (threads.activeId !== owner || project !== projectDir() || threads.get(owner).summary.status === 'working') {
              throw new Error('The current chat changed or started working. Try again when it is idle.');
            }
            request = { action: 'probe', name: input.name, revision };
          } else if (input.action === 'connect' || input.action === 'disable' || input.action === 'disconnect'
            || input.action === 'login' || input.action === 'remove' || input.action === 'rollback') {
            request = { action: input.action, name: input.name };
          } else throw new Error('Unknown server action.');
        }
      }
      const answer = await sendExtensionMcp(owner, request);
      if (answer.ok && (request.action === 'disable' || request.action === 'disconnect' || request.action === 'remove' || request.action === 'rollback')) {
        cachedUpdates.delete(project as string);
        await retireExtensionSiblings(owner, project as string, request.name);
      }
      return answer;
    } catch (error) { return { ok: false, error: error instanceof Error && !('code' in error) ? error.message : 'Could not update MCP servers.' }; }
  });
  secureHandle<WelcomeProject | null>('welcome:pick-project', null, event =>
    event.sender.id === win?.webContents.id ? pickProjectFolder() : null);
  secureHandle<WelcomeEvidence | null>('welcome:evidence', null, async event => {
    if (event.sender.id !== win?.webContents.id) return null;
    await loadHistory();
    return welcomeEvidence();
  });
  secureHandle<WelcomeSample | null>('welcome:sample', null, event => {
    if (event.sender.id !== win?.webContents.id) return null;
    const saved = loadSettings().welcomeSample;
    if (saved) return saved;
    return welcomeSampleWork ??= verifyWelcomeSample(app.getPath('userData')).then(result => {
      if (!saveSettings({ welcomeSample: result })) throw new Error('The check passed but Bimax could not save its receipt.');
      return result;
    }).finally(() => { welcomeSampleWork = undefined; });
  });
  secureHandle<boolean>('welcome:finish-alert', false, (event, id: unknown) => {
    if (event.sender.id !== win?.webContents.id || typeof id !== 'string' || !Notification.isSupported()) return false;
    const thread = threads.list().find(candidate => candidate.id === id);
    if (thread?.origin !== 'project' || thread.status !== 'working' || !thread.lastInputId) return false;
    projectFinishAlerts.set(id, thread.lastInputId);
    return true;
  });

  secureHandle<string>('engine:restart', '', () => {
    // Restart the current project, or re-resolve one if none is open. No valid project → stay on
    // the welcome (never boot $HOME).
    if (threads.activeId) {
      const id = threads.activeId;
      threads.stop(id, { keepInputs: true }); threads.start(id); selectThread(id);
      return projectDir();
    }
    const dir = pickInitialProject(loadSettings().lastProject);
    if (dir) openProject(dir);
    else broadcast('app:project', '');
    return projectDir();
  });

  secureHandle<unknown[]>('providers:credential-status', [], () => providerCredentialStatuses());
  secureHandle<TokenUsageView | null>('token-usage:get', null, () => {
    try {
      const dashboard = getTokenUsageLedger().dashboard(threads.activeId ?? '');
      const scopes = new Set(dashboard.chats.map(chat => chat.key));
      const chatNames = Object.fromEntries(threads.list().filter(thread => scopes.has(thread.id)).map(thread => [thread.id, thread.title]));
      return { dashboard, chatNames };
    } catch { return null; }
  });
  secureHandle('token-usage:set-limits', false, (_event, limits: unknown) => {
    if (!validTokenLimits(limits)) return false;
    try { getTokenUsageLedger().setLimits(limits); return true; }
    catch { return false; }
  });
  secureHandle('models:media-get', {}, () => loadSettings().mediaModels ?? {});
  secureHandle('models:media-set', false, (_event, raw: unknown) => {
    const { kind, model } = (raw ?? {}) as { kind?: string; model?: import('../shared/media.models').MediaModel | null };
    if (kind !== 'image' && kind !== 'video') return false;
    if (model !== null && (!model || typeof model.id !== 'string' || !model.id.trim() || model.id.length > 240
      || typeof model.provider !== 'string' || !/^[\w-]{1,60}$/.test(model.provider))) return false;
    const mediaModels = { ...loadSettings().mediaModels };
    if (model) mediaModels[kind] = { id: model.id, provider: model.provider };
    else delete mediaModels[kind];
    return saveSettings({ mediaModels });
  });
  secureHandle<{ ok: boolean; error?: string }>('providers:configure', { ok: false }, (_e, raw: unknown) => {
    const request = raw as { name?: unknown; apiKey?: unknown; baseURL?: unknown; rpm?: unknown } | null;
    if (!request || typeof request.name !== 'string') throw new InvalidPayloadError('provider name is required');
    if (request.apiKey !== undefined && typeof request.apiKey !== 'string') throw new InvalidPayloadError('provider key must be text');
    if (request.baseURL !== undefined && typeof request.baseURL !== 'string') throw new InvalidPayloadError('provider endpoint must be text');
    if (request.rpm !== undefined && (typeof request.rpm !== 'number' || !Number.isInteger(request.rpm))) throw new InvalidPayloadError('requests per minute must be a whole number');
    try {
      configureProviderCredential({
        name: request.name,
        ...(request.apiKey ? { apiKey: request.apiKey } : {}),
        ...(typeof request.baseURL === 'string' ? { baseURL: request.baseURL } : {}),
        ...(typeof request.rpm === 'number' ? { rpm: request.rpm } : {}),
      });
      // A child cannot have its environment mutated in place. Start a new generation with the
      // Keychain-backed key and provider route; the provider pane waits for ready before refresh.
      const dir = projectDir();
      if (dir) startEngine(dir, { restart: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String((error as Error)?.message || error) };
    }
  });

  secureHandle<{ ok: boolean; error?: string }>('providers:remove-key', { ok: false }, (_e, raw: unknown) => {
    const request = raw as { name?: unknown; index?: unknown } | null;
    if (!request || typeof request.name !== 'string') throw new InvalidPayloadError('provider name is required');
    if (typeof request.index !== 'number' || !Number.isInteger(request.index)) throw new InvalidPayloadError('key position must be a whole number');
    try {
      removeProviderKey({ name: request.name, index: request.index });
      threads.revokeProviderCredentials();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String((error as Error)?.message || error) };
    }
  });

  // The supervisor surface, the diagnostics export and the evidence timeline: diagnostics.ipc.ts.
  registerDiagnosticsIpc({ handle: secureHandle, on: secureOn }, {
    supervisor: () => supervisor,
    lastStatus: () => lastStatus,
    mainWindow: () => win,
    evidence: evidenceStore,
  });

  // Phase 9 runtime intelligence is read-only across the renderer boundary. Process provenance is
  // limited to children Bimax launched itself; no system-wide inspection or Endpoint Security
  // entitlement is implied. Interaction can only make policy more conservative.
  secureHandle<unknown>('phase9:adaptive-state', null, () => adaptiveSnapshot());
  secureHandle<unknown[]>('phase9:process-provenance', [], () => engineProcessProvenance());
  secureHandle<EnvironmentCapabilitySnapshot | null>('phase9:environment', null, async () =>
    (await workspaceCapabilities())?.environment ?? null);
  secureHandle<AlchemistCapabilitySnapshot | null>('phase9:alchemist-status', null, async () =>
    (await workspaceCapabilities())?.alchemist ?? null);
  secureOn('phase9:interaction', (_e, raw: unknown) => {
    const payload = raw as { active?: unknown; reduceMotion?: unknown } | null;
    if (!payload || typeof payload.active !== 'boolean' || typeof payload.reduceMotion !== 'boolean') {
      throw new InvalidPayloadError('not a runtime interaction signal');
    }
    if (payload.active) lastInteractionAt = Date.now();
    reduceMotion = payload.reduceMotion;
  });

  secureHandle<string>('app:get-project', '', () => projectDir());

  // Recent projects for the welcome screen (validated, most-recent first).
  secureHandle<string[]>('app:recent-projects', [], () => recentProjects());
  secureHandle<{ source: string } | null>('app:isolated-project', null, (_event, root) => {
    const copy = typeof root === 'string' && root === projectDir() ? isolatedProject(root) : undefined;
    return copy ? { source: copy.source } : null;
  });
  secureHandle<{ ok: boolean; error?: string }>('app:open-isolated-project', { ok: false }, async (event, source) => {
    if (event.sender.id !== win?.webContents.id || typeof source !== 'string' || !isRealProject(source)) return { ok: false };
    const selected = threads.activeId;
    if (source !== projectDir() && (!recentProjects().includes(source) || !!selected)) return { ok: false };
    if (isolatedProject(source)) return { ok: false, error: 'Open the source project to start another isolated chat.' };
    try {
      const copy = await createIsolatedProject(source, app.getPath('userData'));
      const saved = { ...loadSettings().isolatedProjects, [copy.root]: { source: copy.source, base: copy.base } };
      if (!saveSettings({ isolatedProjects: saved })) throw new Error('The copy was created but Bimax could not save its settings.');
      if (threads.activeId !== selected) return { ok: false, error: 'Your selection changed. Bimax kept the isolated copy without opening it.' };
      const id = startEngine(copy.root);
      threads.addNote(id, `Isolated checkout of ${path.basename(copy.source)} at ${copy.base.slice(0, 10)}. File edits use this checkout, and shell commands run offline.`);
      if (copy.dependencyNote) threads.addNote(id, copy.dependencyNote);
      return { ok: true };
    } catch (error) { return { ok: false, error: (error as Error).message }; }
  });

  // Open a specific recent project by path (from the welcome list). isRealProject is the gate: an
  // arbitrary renderer-supplied path is not a project just because it is a directory.
  secureHandle<string | null>('app:open-project', null, async (_e, dir: unknown, continuation: unknown) => {
    if (typeof dir !== 'string' || !isRealProject(dir)) return null;
    if (continuation === true) {
      const selected = threads.activeId;
      await loadHistory();
      if (threads.activeId !== selected || !isRealProject(dir)) return null;
      const root = realpathSync(dir);
      const latest = threads.list().find(chat => chat.origin === 'project' && chat.root === root && !chat.empty);
      if (latest) {
        selectThread(latest.id);
        recordProject(root);
        return dir;
      }
    }
    openProject(dir);
    return dir;
  });

  // Composer attach: pick files, return paths relative to the project so they insert as @refs.
  secureHandle<string[]>('app:pick-files', [], async () => {
    if (!win) return [];
    const res = await dialog.showOpenDialog(win, {
      title: 'Attach files',
      defaultPath: projectDir() || undefined,
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled) return [];
    const root = projectDir().replace(/\/+$/, '');
    return res.filePaths.map((p) => (p.startsWith(root + '/') ? p.slice(root.length + 1) : p));
  });

  /**
   * Give pasted clipboard content a path, so it can travel the same route as a dropped file.
   *
   * A screenshot on the clipboard is a `File` with no backing path — `webUtils.getPathForFile`
   * returns '' for it — and a pasted log is not a file at all. Both were therefore unattachable:
   * the composer's only sources of context were the picker and drag-and-drop, which is why a
   * screenshot pasted into the prompt did nothing at all.
   *
   * The bytes land in a fresh `mkdtemp` directory, never in the project. Writing into the project
   * would dirty the user's working tree on a keystroke; a temp directory is also why the filename
   * validator can be strict without having to reason about an existing file being overwritten.
   */
  secureHandle<string>('app:stash-paste', '', async (_e, name: unknown, bytes: unknown) => {
    const safeName = asPastedFileName(name);
    const content = asPastedBytes(bytes);
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bimax-paste-'));
    const target = path.join(dir, safeName);
    await fsp.writeFile(target, content, { flag: 'wx' });
    return target;
  });

  /**
   * The real macOS icon for a file, as a data URL.
   *
   * `app.getFileIcon` asks Launch Services for the SAME icon Finder draws — a red Acrobat sheet for
   * a PDF, the green grid for a spreadsheet. That is the point: an attachment should look like the
   * document the user recognises, not like a filename in a monospace font. Generic per-extension
   * glyphs would be a different, worse thing that only resembles this.
   *
   * Resolved per file and cached by the renderer. A failure returns '' rather than throwing, so one
   * unreadable file cannot take down the whole attachment tray.
   */
  // NOTE: there is deliberately NO `app:file-icon` handler here.
  //
  // Attachment tiles used to show the real Finder icon via `app.getFileIcon`. That API is backed by
  // NSWorkspace, and AppKit is main-thread-only on macOS. Called immediately after the native Open
  // panel dismisses, it crashed the WHOLE APP — EXC_BREAKPOINT/SIGTRAP with faultingThread 4, i.e. a
  // spawned thread, no stderr and no JS stack. An uncaught fault in main takes the window with it.
  //
  // A cosmetic icon is not worth a crash on the primary attach flow, so tiles are drawn in the
  // renderer from the file extension instead. If real Finder icons are wanted later, they must be
  // fetched off the modal-dismiss path and proven not to fault before shipping.

  // Review (git), Files, editor save, Sessions and the Terminal: workspace.ipc.ts.
  registerWorkspaceIpc({ handle: secureHandle, on: secureOn }, {
    projectDir: () => projectDir(),
    projectFiles: () => { if (!selectedProjectFiles) throw new InvalidPayloadError('No project is open.'); return selectedProjectFiles; },
    projectGeneration: () => projectGeneration,
    hiddenProjectSessions: root => loadSettings().hiddenProjectSessions?.[root] ?? [],
    broadcast,
    window: () => (win && !win.isDestroyed() ? win : null),
  });

  // Renderer signals it has mounted its listeners; only then spawn (so no early events are lost).
  // With a valid saved/override project we boot it; otherwise we broadcast an empty project so the
  // renderer shows the project-first welcome instead of an engine running in $HOME (P0.1).
  secureHandle('window:chrome', { fullScreen: false, maximized: false, active: true, accent: null }, () => windowChrome());

  // The vibrancy material follows `nativeTheme`, not our CSS. Without this, choosing Moonlight on a
  // Mac set to Light gives a dark panel over a light frosted material — the one surface in the app
  // that ignores the user's appearance choice. 'system' is the correct value for "Match system".
  secureOn('app:appearance', (_e, appearance: unknown) => {
    nativeTheme.themeSource = appearance === 'moonlight' ? 'dark'
      : appearance === 'starlight' ? 'light'
      : 'system';
  });

  // "Sound when a task finishes" (Settings). The renderer decides when — a turn ended while the
  // window was not focused — and main plays the system alert sound; the renderer cannot.
  secureOn('app:beep', () => { shell.beep(); });

  secureOn('app:renderer-ready', async () => {
    clearTimeout(historyFallback);
    void prewarmEnginePath();
    const savedHistory = loadHistory();
    setImmediate(finishWindowStartup);
    // A renderer that reloads while zoomed or in full screen would otherwise start out translucent
    // and only correct itself at the next window event, which may never come.
    broadcast('window:chrome', windowChrome());
    const dir = projectDir();
    if (threads.activeId) { selectThread(threads.activeId); return; }
    if (dir) {
      broadcast('app:project', dir);
      if (lastStatus) {
        broadcast('supervisor:status', lastStatus);
        const legacy = legacyState(lastStatus);
        if (legacy) broadcast('engine:state', legacy.state, legacy.detail);
      }
      // Renderer reload/reconnect: replay the latest full snapshots so missing intermediate events
      // cannot leave repository or task-review state stale.
      if (latestUiSnapshot) broadcast('engine:msg', latestUiSnapshot);
      if (latestReviewSnapshot) broadcast('engine:msg', latestReviewSnapshot);
      for (const notice of capabilityReplay.snapshot()) broadcast('engine:msg', notice);
      return;
    }
    if (!initialDir || waitingForAccount) { broadcast('app:project', ''); return; }
    await savedHistory;
    if (!waitingForAccount && !threads.activeId && !quitCleanupDone) openProject(initialDir);
  });

  app.on('activate', () => {
    revealMainWindow();
  });
}).catch((error: unknown) => {
  // A throw anywhere in start-up used to be silent: the app sat in the menu bar with no window and no reason
  // (flaw list E40). Say what failed, and keep it where it can be read later; engines already running stay up.
  const detail = error instanceof Error ? `${error.message}\n\n${error.stack ?? ''}` : String(error);
  console.error('[startup] failed:', detail);
  try { appendFileSync(path.join(app.getPath('userData'), 'startup-error.log'), `${new Date().toISOString()} ${detail}\n`); } catch { /* the dialog still says it */ }
  dialog.showErrorBox('Bimax could not finish starting', `${error instanceof Error ? error.message : String(error)}\n\nDetails are in ${path.join(app.getPath('userData'), 'startup-error.log')}.`);
});

// dispose() supersedes the child and cancels every timer — the supervisor can never relaunch the
// engine while the app is quitting.
app.on('window-all-closed', () => {
  // Threads keep working with the window closed; engines stop only when the app quits.
  killAllPtys();
  projectWatcher?.close();
  projectWatcher = null;
  if (process.platform !== 'darwin') app.quit();
});

let quitCleanupDone = false;
app.on('before-quit', (event) => {
  void selectedProjectFiles?.close();
  if (quitCleanupDone) return;
  quitCleanupDone = true;
  calculatorPreview.stop();
  talk.end();
  voice.dispose();
  globalShortcut.unregisterAll();
  quickWindow?.destroy(); approvalWindow?.destroy();
  threads?.dispose(); threadBroker?.close();
  if (threadStorage) {
    // Wait for the last thread writes (backlog F12), but never hold quitting for more than three seconds.
    event.preventDefault();
    const storage = threadStorage;
    const remoteStopped = stopMobileResponder?.().catch(() => {}) ?? Promise.resolve();
    mobileAdapter = null;
    void Promise.race([Promise.all([storage.flush(), remoteStopped]), new Promise((resolve) => setTimeout(resolve, 3000))]).finally(() => app.quit());
  }
  supervisor?.dispose();
  supervisor = null;
  killAllPtys();
  projectWatcher?.close();
  projectWatcher = null;
});
