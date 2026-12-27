import { settingsSnapshot } from './reflex.snapshot';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ThreadHistoryPage, ThreadSelection } from '../shared/threads';
import type { WindowChromeState } from '../shared/window.chrome';
import type { TokenUsageView } from '../shared/token.usage';
import type { McpSettingsRequest, McpSettingsResponse, RunTimeline, TokenLimits } from '../../../src/engine/api';
import type { ExtensionResult, SkillCatalogView, SkillDetails, SkillImportView, SkillScope } from '../shared/extensions';
import type { MarketAction } from '../shared/extension.market';
import type { HandoffPreview, HandoffResult } from '../shared/isolated.handoff';

/**
 * The renderer's only door to the engine. Mirrors the NDJSON protocol 1:1 — `send` takes a
 * protocol Inbound message, `onMessage` yields protocol Outbound messages (src/protocol/protocol.ts
 * in the engine repo; mirrored types live in renderer/src/protocol.ts).
 */
let activeThreadId: string | null = null;
ipcRenderer.on('threads:selected', (_event, value) => { activeThreadId = value.id; });
function subscribe(channel: string, cb: (value: any) => void): () => void {
  const listener = (_event: unknown, value: any) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
/** What Settings → Voice shows: the installed voices worth offering, the saved choice, and the speeds. */
export interface VoiceSettingsView {
  voices: Array<{ id: string; name: string; language: string; quality: 'default' | 'enhanced' | 'premium' }>;
  automatic: string; chosen: string; rate: number; rates: readonly number[]; onlyBasic: boolean;
  /** Say out loud when a task finishes (backlog N9). */
  speakUpdates: boolean;
  /** Talk mode listens while Bimax speaks, to be interrupted by talking (FL10). */
  bargeIn: boolean;
}
/** The Organize preview (main/organize.plan.ts, backlog FL2). */
export interface OrganizeView {
  id: string; title: string; root: string; total: number; byYou: number; conflicts: string[];
  /** A revision's files the person placed by hand since the last plan, kept out unless included (FL3). */
  kept: Array<{ from: string; to: string }>;
  tree: Array<{ folder: string; files: Array<{ name: string; from: string; group: string; byYou: boolean }> }>;
}
const api = {
  reflexShadow: (input: import('../shared/reflex.shadow').FeedbackRequest): Promise<import('../shared/reflex.shadow').ShadowReply> =>
    ipcRenderer.invoke('reflex:shadow', input, input?.action === 'observe' ? settingsSnapshot() : undefined),
  reflexChoices: (input: import('../shared/reflex.choices').ChoiceRequest): Promise<import('../shared/reflex.choices').ChoiceResult> =>
    ipcRenderer.invoke('reflex:choices', input),
  extensionsMarket: {
    request: <T>(project: string, request: MarketAction): Promise<ExtensionResult<T>> => ipcRenderer.invoke('extensions:market', project, request),
  },
  mcpServers: {
    request: (project: string, request: McpSettingsRequest): Promise<McpSettingsResponse> => ipcRenderer.invoke('mcp:settings', project, request),
  },
  skills: {
    list: (): Promise<ExtensionResult<SkillCatalogView>> => ipcRenderer.invoke('skills:list'),
    details: (project: string, scope: SkillScope, folder: string): Promise<ExtensionResult<SkillDetails>> =>
      ipcRenderer.invoke('skills:details', project, scope, folder),
    pick: (): Promise<ExtensionResult<SkillImportView>> => ipcRenderer.invoke('skills:pick'),
    import: (project: string, scope: 'project' | 'home', token: string): Promise<ExtensionResult<SkillCatalogView>> =>
      ipcRenderer.invoke('skills:import', project, scope, token),
    setEnabled: (project: string, scope: 'project' | 'home', folder: string, enabled: boolean): Promise<ExtensionResult<SkillCatalogView>> =>
      ipcRenderer.invoke('skills:enable', project, scope, folder, enabled),
  },
  account: {
    state: () => ipcRenderer.invoke('account:state'),
    onState: (callback: (state: import('../shared/account').AccountState) => void) => subscribe('account:changed', callback),
    providers: () => ipcRenderer.invoke('account:providers'),
    sendCode: (email: string) => ipcRenderer.invoke('account:send-code', email),
    verifyCode: (email: string, code: string) => ipcRenderer.invoke('account:verify-code', email, code),
    signIn: (provider: import('../shared/account').AccountProvider) => ipcRenderer.invoke('account:sign-in', provider),
    cancelSignIn: () => ipcRenderer.invoke('account:cancel'),
    signOut: () => ipcRenderer.invoke('account:sign-out'),
    usage: () => ipcRenderer.invoke('account:usage'),
  } satisfies import('../shared/account').AccountApi,
  mobile: {
    status: () => ipcRenderer.invoke('mobile:status'),
    enable: (address:string) => ipcRenderer.invoke('mobile:enable',address),
    disable: () => ipcRenderer.invoke('mobile:disable'),
    advertisement: () => ipcRenderer.invoke('mobile:advertisement'),
    confirm: (code:string,phoneId:string) => ipcRenderer.invoke('mobile:confirm',code,phoneId),
    revoke: () => ipcRenderer.invoke('mobile:revoke'),
    stop: () => ipcRenderer.invoke('mobile:stop'),
  } satisfies import('../shared/mobile').MobileApi,
  outputs: {
    cancelPreview:(owner:string):Promise<boolean>=>ipcRenderer.invoke('outputs:preview-cancel',owner),
    app: (owner:string,grant:string,bounds:import('../shared/outputs').PreviewBounds):Promise<string|null> => ipcRenderer.invoke('outputs:app-start',owner,grant,bounds),
    list: (): Promise<import('../shared/outputs').OutputRecord[]> => ipcRenderer.invoke('outputs:list'),
    read: (id: string, version?: string): Promise<import('../shared/outputs').OutputDocument | null> => ipcRenderer.invoke('outputs:read', id, version),
    save: (owner: string, input: import('../shared/outputs').OutputInput): Promise<import('../shared/outputs').OutputDocument | null> => ipcRenderer.invoke('outputs:save', owner, input),
    export: (id: string, version: string): Promise<boolean> => ipcRenderer.invoke('outputs:export', id, version),
    onChanged: (cb: () => void) => subscribe('outputs:changed', cb),
    preview: (owner: string, id: string, version: string, bounds: import('../shared/outputs').PreviewBounds): Promise<string | null> => ipcRenderer.invoke('outputs:preview-start', owner, id, version, bounds),
    resize: (owner: string, token: string, bounds: import('../shared/outputs').PreviewBounds): Promise<boolean> => ipcRenderer.invoke('outputs:preview-resize', owner, token, bounds),
    stop: (owner: string, token: string): Promise<boolean> => ipcRenderer.invoke('outputs:preview-stop', owner, token),
    onPreview: (cb: (event: import('../shared/outputs').PreviewEvent) => void) => subscribe('outputs:preview-event', cb),
  },
  // Dictation (main/voice.ts): events arrive only in the window that started it.
  voice: {
    available: () => ipcRenderer.invoke('voice:available'),
    start: (options?: { context?: string[] }) => ipcRenderer.invoke('voice:start', options ?? {}),
    stop: () => ipcRenderer.send('voice:stop'),
    cancel: () => ipcRenderer.send('voice:cancel'),
    onEvent: (cb: (event: any) => void) => subscribe('voice:event', cb),
    // Settings → Voice (main/voice.settings.ts, backlog N7).
    voices: (): Promise<VoiceSettingsView | null> => ipcRenderer.invoke('voice:voices'),
    choose: (voiceId: string, rate: number): Promise<boolean> => ipcRenderer.invoke('voice:choose', voiceId, rate),
    preview: (voiceId: string, rate: number): Promise<boolean> => ipcRenderer.invoke('voice:preview', voiceId, rate),
    speakUpdates: (on: boolean): Promise<boolean> => ipcRenderer.invoke('voice:speak-updates', on),
    bargeIn: (on: boolean): Promise<boolean> => ipcRenderer.invoke('voice:barge-in', on),
  },
  organize: {
    current: (): Promise<OrganizeView | null> => ipcRenderer.invoke('organize:current'),
    onPlan: (cb: (view: OrganizeView | null) => void) => subscribe('organize:plan', cb),
    move: (revision: string, from: string, folder: string): Promise<{ view: OrganizeView; offer: { group: string; count: number; folder: string } | null } | null> => ipcRenderer.invoke('organize:move', revision, from, folder),
    moveGroup: (revision: string, group: string, folder: string): Promise<OrganizeView | null> => ipcRenderer.invoke('organize:move-group', revision, group, folder),
    keep: (revision: string, from: string): Promise<OrganizeView | null> => ipcRenderer.invoke('organize:keep', revision, from),
    include: (revision: string, from: string): Promise<OrganizeView | null> => ipcRenderer.invoke('organize:include', revision, from),
    apply: (revision: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('organize:apply', revision),
    cancel: (revision: string): Promise<boolean> => ipcRenderer.invoke('organize:cancel', revision),
  },
  // Talk mode (main/talk.session.ts): a spoken conversation with the ⌘2 bar's task.
  talk: {
    start: () => ipcRenderer.invoke('talk:start'),
    end: () => ipcRenderer.send('talk:end'),
    interrupt: () => ipcRenderer.send('talk:interrupt'),
    current: () => ipcRenderer.invoke('talk:current'),
    onState: (cb: (view: any) => void) => subscribe('talk:state', cb),
  },
  threads: {
    list: () => ipcRenderer.invoke('threads:list'),
    onList: (cb: (value: any) => void) => subscribe('threads:list', cb),
    runState: (id: string): Promise<RunTimeline | null> => ipcRenderer.invoke('runs:state', id),
    workspaceRevision: (id: string): Promise<string | null> => ipcRenderer.invoke('review:workspace-revision', id),
    runAction: (id: string, runId: string, action: 'resume' | 'stop'): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('runs:action', id, runId, action),
    reasoning: (id: string, messageId: string): Promise<string | null> => ipcRenderer.invoke('threads:reasoning', id, messageId),
    olderMessages: (id: string, revision: number, before: number): Promise<ThreadHistoryPage | null> =>
      ipcRenderer.invoke('threads:older-messages', id, revision, before),
    onSelected: (cb: (value: ThreadSelection) => void) => subscribe('threads:selected', cb),
    create: (reserved?: string[]): Promise<string | null> => ipcRenderer.invoke('threads:new', reserved),
    select: (id: string) => ipcRenderer.invoke('threads:select', id),
    start: (id: string) => ipcRenderer.invoke('threads:start', id),
    stop: (id: string) => ipcRenderer.invoke('threads:stop', id),
    link: (a: string, b: string, enabled: boolean) => ipcRenderer.invoke('threads:link', a, b, enabled),
    context: () => ipcRenderer.invoke('threads:context'),
    onContext: (cb: (value: any) => void) => subscribe('threads:context', cb),
    // N10: a correction offers to become one of the folder's rules; `teach` saves it, as edited.
    onTeachOffer: (cb: (offer: { id: string; root: string; rule: string; samples: string[] }) => void) => subscribe('threads:teach-offer', cb),
    teach: (id: string, rule: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('threads:teach', { id, rule }),
    pickFolder: () => ipcRenderer.invoke('threads:pick-folder'),
    // The welcome screen: choose a folder and open the ⌘2 bar on it (backlog N14).
    startInFolder: () => ipcRenderer.invoke('threads:start-in-folder'),
    quickSubmit: (prompt: string, options?: { attachments?: unknown[]; root?: string; threadId?: string }) => ipcRenderer.invoke('threads:quick-submit', prompt, options),
    hide: () => ipcRenderer.send('threads:hide'),
    approvals: () => ipcRenderer.invoke('threads:approvals'),
    onApprovals: (cb: (value: any) => void) => subscribe('threads:approvals', cb),
    reply: (id: string, requestId: number, value: string, token: string) => ipcRenderer.invoke('threads:reply', id, requestId, value, token),
    // Rename, search, archive, restore and move threads to the Bin (main/thread.manager.ts, backlog N11).
    rename: (id: string, title: string) => ipcRenderer.invoke('threads:rename', id, title),
    search: (query: string) => ipcRenderer.invoke('threads:search', query),
    archived: (query = '') => ipcRenderer.invoke('threads:archived', query),
    projectHistory: (root: string, query: string): Promise<import('../shared/threads').ProjectHistory | null> =>
      ipcRenderer.invoke('threads:project-history', root, query),
    exportRecovery: (id: string, archived: boolean, backup = false, changes = false): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> => ipcRenderer.invoke('threads:export-recovery', id, archived, backup, changes),
    archive: (id: string) => ipcRenderer.invoke('threads:archive', id),
    unarchive: (id: string, root?: string) => ipcRenderer.invoke('threads:unarchive', id, root),
    moveToBin: (id: string, archived: boolean) => ipcRenderer.invoke('threads:bin', id, archived),
    binProjectChat: (root: string, id: string, legacy: boolean, archived = false): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('threads:bin-project-chat', root, id, legacy, archived),
    undoBin: (id: string) => ipcRenderer.invoke('threads:undo-bin', id),
    // The ⌘2 bar: its own thread, its own message stream, and its size.
    quickCurrent: () => ipcRenderer.invoke('threads:quick-current'),
    onQuickThread: (cb: (value: any) => void) => subscribe('threads:quick-thread', cb),
    onQuickMsg: (cb: (value: any) => void) => subscribe('threads:quick-msg', cb),
    quickReset: () => ipcRenderer.send('threads:quick-reset'),
    quickInterrupt: () => ipcRenderer.send('threads:quick-interrupt'),
    quickResize: (height: number) => ipcRenderer.send('threads:quick-resize', height),
    quickOpen: () => ipcRenderer.send('threads:quick-open'),
    // How many messages the bar's task has queued and why it waits, and cancelling them (backlog N12).
    onQuickActivity: (cb: (value: any) => void) => subscribe('threads:quick-activity', cb),
    /** The ⌘2 bar just opened (the welcome screen's lesson listens for it). */
    onQuickShown: (cb: () => void) => subscribe('threads:quick-shown', cb),
    cancelQueued: (id: string) => ipcRenderer.invoke('threads:cancel-queued', id),
    setPriority: (id: string, priority: 'high' | 'normal' | 'low') => ipcRenderer.invoke('threads:priority', id, priority),
    cancelWakes: (id: string) => ipcRenderer.invoke('threads:cancel-wakes', id),
    exportMenu: (id: string) => ipcRenderer.send('threads:export-menu', id),
    // Undo the newest change a thread made to files (main/thread.undo.ts).
    undoInfo: (id: string) => ipcRenderer.invoke('threads:undo-info', id),
    undo: (id: string, expected: string) => ipcRenderer.invoke('threads:undo', id, expected),
    // FL4: the change history, with how each change can be undone, and selective undo.
    // FL7: a bookmark on a task, and "where was I?" when coming back to it.
    bookmark: (id: string, note: string | null): Promise<boolean> => ipcRenderer.invoke('threads:bookmark-set', id, note),
    where: (id: string): Promise<{ note: string; at: number; since: string[]; open: string[] } | null> => ipcRenderer.invoke('threads:where', id),
    history: (id: string): Promise<{ entries: Array<{ id: string; title: string; at: number; reversibility: 'full' | 'partial'; inPlace: boolean | null; dependents: number; editedSince: string[] }>; commands: Array<{ title: string; at: number }> } | null> => ipcRenderer.invoke('threads:history', id),
    undoChange: (id: string, changeId: string): Promise<{ ok: boolean; message?: string; error?: string }> => ipcRenderer.invoke('threads:undo-change', id, changeId),
    undoBackTo: (id: string, changeId: string): Promise<{ ok: boolean; message?: string; error?: string }> => ipcRenderer.invoke('threads:undo-back-to', id, changeId),
    // Files dropped on the bar, paths in answers, and stepping through recent bar tasks.
    pathForFile: (file: File): string => webUtils.getPathForFile(file),
    /** N5: drag out a screenshot, or keep a pasted image, as a picture for the task to look at (null when cancelled). */
    screenshot: () => ipcRenderer.invoke('threads:screenshot'),
    pastePicture: (name: string, bytes: Uint8Array) => ipcRenderer.invoke('threads:paste-picture', name, bytes),
    openPath: (raw: string, mode: 'preview' | 'reveal') => ipcRenderer.invoke('threads:open-path', raw, mode),
    quickSwitch: (direction: 'older' | 'newer') => ipcRenderer.invoke('threads:quick-switch', direction),
    // The task's model: choose it, or answer again with another (main/thread.models.ts).
    modelMenu: (mode: 'switch' | 'retry') => ipcRenderer.send('threads:model-menu', mode),
    // ⋯ in the bar: repeat this task on a schedule, or edit this folder's rules (main/schedules.ts, main/folder.rules.ts).
    moreMenu: () => ipcRenderer.send('threads:more-menu'),
    onOpenRules: (cb: (value: any) => void) => subscribe('threads:open-rules', cb),
    // FL1 part 2: a folder's outcome — what it should be ready for — and its queue.
    onOpenOutcome: (cb: () => void) => subscribe('threads:open-outcome', cb),
    // FL5: a night shift — isolated checkout, budget, morning time.
    onOpenNight: (cb: (value: { root: string; goal: string; cap: number }) => void) => subscribe('threads:open-night', cb),
    // FL6: save a task that worked as a skill.
    onOpenSkill: (cb: (draft: { name: string; description: string; inputs: string[]; steps: string[]; checks: string[]; samples: string[] }) => void) => subscribe('threads:open-skill', cb),
    skillSave: (name: string, description: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('threads:skill-save', name, description),
    nightStart: (goal: string, budget: number, until: string, owner?: string, keepImproving?: boolean): Promise<{ ok: boolean; error?: string; note?: string }> => ipcRenderer.invoke('threads:night-start', goal, budget, until, owner, keepImproving),
    nightResume: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('threads:night-resume', id),
    outcomeGet: (): Promise<{ root: string; goal: string; queue: { ready: string[]; needsYou: Array<{ path: string; reason: string }> } | null } | null> => ipcRenderer.invoke('threads:outcome-get'),
    outcomeSet: (goal: string, checkNow: boolean): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('threads:outcome-set', goal, checkNow),
    outcomeClear: (): Promise<boolean> => ipcRenderer.invoke('threads:outcome-clear'),
    rulesGet: () => ipcRenderer.invoke('threads:rules-get'),
    rulesSet: (rules: { text: string; protect: string[] }) => ipcRenderer.invoke('threads:rules-set', rules),
    rulesPick: () => ipcRenderer.invoke('threads:rules-pick'),
  },
  send: (msg: unknown): void => ipcRenderer.send('engine:send', msg, activeThreadId),
  submit: (threadId: string, inputId: string, display: string, text: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('engine:submit', threadId, inputId, display, text),
  onMessage: (cb: (msg: unknown, threadId?: string) => void): (() => void) => {
    const h = (_e: unknown, msg: unknown, threadId?: string): void => cb(msg, threadId);
    ipcRenderer.on('engine:msg', h);
    return () => ipcRenderer.removeListener('engine:msg', h);
  },
  onEngineState: (cb: (state: string, detail: string, threadId?: string) => void): (() => void) => {
    const h = (_e: unknown, state: string, detail: string, threadId?: string): void => cb(state, detail, threadId);
    ipcRenderer.on('engine:state', h);
    return () => ipcRenderer.removeListener('engine:state', h);
  },
  onProject: (cb: (dir: string, generation: number) => void): (() => void) => {
    const h = (_e: unknown, dir: string, generation: number): void => cb(dir, generation);
    ipcRenderer.on('app:project', h);
    return () => ipcRenderer.removeListener('app:project', h);
  },
  // Engine supervisor: full typed lifecycle status + validated recovery actions. The renderer
  // gets levers (retry/restart-safe/resume/minimal/stop), never raw process execution.
  supervisor: {
    onStatus: (cb: (status: unknown) => void): (() => void) => {
      const h = (_e: unknown, status: unknown): void => cb(status);
      ipcRenderer.on('supervisor:status', h);
      return () => ipcRenderer.removeListener('supervisor:status', h);
    },
    getStatus: (): Promise<unknown> => ipcRenderer.invoke('supervisor:get-status'),
    action: (action: { action: string; sessionId?: string }): Promise<boolean> =>
      ipcRenderer.invoke('supervisor:action', action),
    crashHistory: (): Promise<unknown[]> => ipcRenderer.invoke('supervisor:crash-history'),
    diagnostics: (): Promise<string> => ipcRenderer.invoke('supervisor:diagnostics'),
    engineLog: (): Promise<string> => ipcRenderer.invoke('supervisor:engine-log'),
  },
  /**
   * Copy buttons write through the app (main 'clipboard:write-text'): the page's own clipboard API needs a permission
   * the app refuses to every page. True when the text is on the clipboard.
   */
  clipboard: {
    writeText: (text: string): Promise<boolean> => ipcRenderer.invoke('clipboard:write-text', text),
  },
  /** A menu-bar command for the page (main/app.menu.ts): the same actions the keyboard map runs. */
  onMenuCommand: (cb: (command: string) => void): (() => void) => subscribe('menu:command', cb),
  /** A system sound: "Sound when a task finishes" (Settings), played by main with shell.beep(). */
  beep: (): void => ipcRenderer.send('app:beep'),
  /** Tells main which appearance is showing, so the native vibrancy material matches it. */
  setAppearance: (appearance: 'auto' | 'moonlight' | 'starlight'): void =>
    ipcRenderer.send('app:appearance', appearance),
  // Window chrome (full screen / zoomed). Read-only: the renderer styles itself against the window
  // state, it never drives the window from here.
  windowChrome: {
    get: (): Promise<WindowChromeState> => ipcRenderer.invoke('window:chrome'),
    onState: (cb: (state: WindowChromeState) => void): (() => void) => {
      const h = (_e: unknown, state: WindowChromeState): void => cb(state);
      ipcRenderer.on('window:chrome', h);
      return () => ipcRenderer.removeListener('window:chrome', h);
    },
  },
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('app:pick-folder'),
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke('app:pick-files'),
  /**
   * The absolute path of a dropped File.
   *
   * `File.path` was removed in Electron 32, so a drag-and-drop in the renderer yields a File object
   * with no way back to disk. `webUtils.getPathForFile` is the replacement and it is main-world
   * only, which is why it has to be bridged here rather than called from the composer. Without it a
   * dropped inspection report cannot be located, let alone ingested.
   */
  pathForFile: (file: File): string => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
  /**
   * Write pasted clipboard content to a temporary file and return its path.
   *
   * Pasting is the other half of `pathForFile`: a file copied in Finder arrives with a real path,
   * but a screenshot or a pasted log has none, so without this the composer can only accept
   * context that already exists on disk. Main validates the name and the size; the renderer
   * chooses neither the directory nor the eventual location.
   */
  stashPaste: (name: string, bytes: Uint8Array): Promise<string> =>
    ipcRenderer.invoke('app:stash-paste', name, bytes),
  restartEngine: (): Promise<string> => ipcRenderer.invoke('engine:restart'),
  tokenUsage: {
    get: (): Promise<TokenUsageView | null> => ipcRenderer.invoke('token-usage:get'),
    setLimits: (limits: TokenLimits): Promise<boolean> => ipcRenderer.invoke('token-usage:set-limits', limits),
  },
  providers: {
    mediaModels: (): Promise<import('../shared/media.models').MediaModels> => ipcRenderer.invoke('models:media-get'),
    setMediaModel: (kind: import('../shared/media.models').MediaKind, model: import('../shared/media.models').MediaModel | null): Promise<boolean> =>
      ipcRenderer.invoke('models:media-set', { kind, model }),
    /** What this machine can run locally, and what is merely downloaded. */
    localModels: (): Promise<unknown> => ipcRenderer.invoke('models:local'),
    credentialStatus: (): Promise<unknown[]> => ipcRenderer.invoke('providers:credential-status'),
    /** Select a provider; `apiKey` ADDS one or more keys (newline/comma separated) to its pool. */
    configure: (input: { name: string; apiKey?: string; baseURL?: string; rpm?: number }): Promise<unknown> =>
      ipcRenderer.invoke('providers:configure', input),
    /** Remove one key from a provider's pool, by its position in the status `keyHints`. */
    removeKey: (input: { name: string; index: number }): Promise<unknown> =>
      ipcRenderer.invoke('providers:remove-key', input),
  },
  getProject: (): Promise<string> => ipcRenderer.invoke('app:get-project'),
  recentProjects: (): Promise<string[]> => ipcRenderer.invoke('app:recent-projects'),
  openIsolatedProject: (root: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('app:open-isolated-project', root),
  isolatedProject: (root: string): Promise<{ source: string } | null> => ipcRenderer.invoke('app:isolated-project', root),
  isolatedHandoff: {
    preview: (threadId: string): Promise<HandoffResult<HandoffPreview>> => ipcRenderer.invoke('review:handoff-preview', threadId),
    discard: (id: string): Promise<boolean> => ipcRenderer.invoke('review:handoff-discard', id),
    apply: (id: string): Promise<HandoffResult<number>> => ipcRenderer.invoke('review:handoff-apply', id),
  },
  welcome: {
    pickProject: (): Promise<import('../shared/welcome').WelcomeProject | null> => ipcRenderer.invoke('welcome:pick-project'),
    evidence: (): Promise<import('../shared/welcome').WelcomeEvidence | null> => ipcRenderer.invoke('welcome:evidence'),
    sample: (): Promise<import('../shared/welcome').WelcomeSample | null> => ipcRenderer.invoke('welcome:sample'),
    finishAlert: (id: string): Promise<boolean> => ipcRenderer.invoke('welcome:finish-alert', id),
  },
  openProject: (dir: string, continuation?: boolean): Promise<string | null> => ipcRenderer.invoke('app:open-project', dir, continuation),
  rendererReady: (): void => ipcRenderer.send('app:renderer-ready'),
  // Phase 9 contextual runtime surface. Both reads are bounded snapshots; the single write can
  // only report interaction/accessibility state and therefore only constrain adaptive work.
  phase9: {
    adaptiveState: (): Promise<unknown> => ipcRenderer.invoke('phase9:adaptive-state'),
    processProvenance: (): Promise<unknown[]> => ipcRenderer.invoke('phase9:process-provenance'),
    environment: (): Promise<unknown> => ipcRenderer.invoke('phase9:environment'),
    alchemistStatus: (): Promise<unknown> => ipcRenderer.invoke('phase9:alchemist-status'),
    reportInteraction: (active: boolean, reduceMotion: boolean): void =>
      ipcRenderer.send('phase9:interaction', { active, reduceMotion }),
    onAdaptiveChanged: (cb: (snapshot: unknown) => void): (() => void) => {
      const h = (_e: unknown, snapshot: unknown): void => cb(snapshot);
      ipcRenderer.on('adaptive:changed', h);
      return () => ipcRenderer.removeListener('adaptive:changed', h);
    },
  },

  // Electron-native dock subsystems (P3): git reads, file tree, pty terminal.
  git: {
    browse: (selection: import('../main/git').GitBrowseRequest): Promise<import('../main/git').GitBrowser | null> =>
      ipcRenderer.invoke('git:browse', selection),
    status: (): Promise<unknown> => ipcRenderer.invoke('git:status'),
    diff: (file: string, untracked: boolean): Promise<string> => ipcRenderer.invoke('git:diff', file, untracked),
    branches: (): Promise<unknown> => ipcRenderer.invoke('git:branches'),
    log: (n: number): Promise<unknown> => ipcRenderer.invoke('git:log', n),
    // GitHub lane: remote/branch/ahead-behind, and the three verbs the user drives by clicking.
    remote: (): Promise<unknown> => ipcRenderer.invoke('git:remote'),
    fetch: (): Promise<{ ok: boolean; output: string }> => ipcRenderer.invoke('git:fetch'),
    pull: (): Promise<{ ok: boolean; output: string }> => ipcRenderer.invoke('git:pull'),
    push: (setUpstream: boolean): Promise<{ ok: boolean; output: string }> =>
      ipcRenderer.invoke('git:push', setUpstream),
  },
  files: {
    list: (rel: string): Promise<unknown> => ipcRenderer.invoke('files:list', rel),
    read: (rel: string): Promise<unknown> => ipcRenderer.invoke('files:read', rel),
    reveal: (rel: string): Promise<void> => ipcRenderer.invoke('files:reveal', rel),
    search: (query: string): Promise<{ hits: { rel: string; name: string; dir: boolean }[]; truncated: boolean }> =>
      ipcRenderer.invoke('files:search', query),
    write: (rel: string, content: string, expected: string, project: string): Promise<void> => ipcRenderer.invoke('files:write', rel, content, expected, project),
    /** Closing a tab with unsaved edits: the native Save / Don't Save / Cancel sheet. */
    confirmClose: (rel: string): Promise<'save' | 'discard' | 'cancel'> => ipcRenderer.invoke('files:confirm-close', rel),
    /** A file tab's native right-click menu; resolves with the command chosen, or null. */
    tabMenu: (hasOthers: boolean, hasRight: boolean): Promise<'close' | 'others' | 'right' | 'all' | 'mention' | 'reveal' | null> =>
      ipcRenderer.invoke('files:tab-menu', hasOthers, hasRight),
    onChanged: (cb: (generation: number) => void): (() => void) => {
      const h = (_e: unknown, generation: number): void => cb(generation);
      ipcRenderer.on('files:changed', h);
      return () => ipcRenderer.removeListener('files:changed', h);
    },
  },
  sessionsMeta: (): Promise<unknown> => ipcRenderer.invoke('sessions:meta'),
  /** Export or share a saved session: a native menu at the pointer (main/thread.export.ts, backlog N4). */
  sessionExportMenu: (id: string): void => ipcRenderer.send('sessions:export-menu', id),
  // Contextual evidence (Phase 8, owner section 28). Read-only from the renderer's side: it can ask
  // for a derived timeline and it can ask main to delete records, but it can never inject one.
  evidence: {
    timeline: (taskIntentId?: string): Promise<unknown> =>
      ipcRenderer.invoke('evidence:timeline', taskIntentId ?? null),
    retentionControls: (taskIntentId?: string): Promise<unknown[]> =>
      ipcRenderer.invoke('evidence:retention-controls', taskIntentId ?? null),
    remove: (scope: 'task' | 'observations' | 'all', taskIntentId?: string): Promise<number> =>
      ipcRenderer.invoke('evidence:delete', { scope, taskIntentId }),
  },
  exportDiagnostics: (): Promise<'saved' | 'cancelled' | 'failed'> =>
    ipcRenderer.invoke('trust:export-diagnostics'),
  pty: {
    create: (cols: number, rows: number, project: string): Promise<number> => ipcRenderer.invoke('pty:create', cols, rows, project),
    input: (id: number, data: string): void => ipcRenderer.send('pty:input', id, data),
    resize: (id: number, cols: number, rows: number): void => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: (id: number): void => ipcRenderer.send('pty:kill', id),
    onData: (cb: (id: number, data: string) => void): (() => void) => {
      const h = (_e: unknown, id: number, data: string): void => cb(id, data);
      ipcRenderer.on('pty:data', h);
      return () => ipcRenderer.removeListener('pty:data', h);
    },
    onExit: (cb: (id: number, code: number) => void): (() => void) => {
      const h = (_e: unknown, id: number, code: number): void => cb(id, code);
      ipcRenderer.on('pty:exit', h);
      return () => ipcRenderer.removeListener('pty:exit', h);
    },
  },
};

contextBridge.exposeInMainWorld('bimax', api);

export type BimaxApi = typeof api;
