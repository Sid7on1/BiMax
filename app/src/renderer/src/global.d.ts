import type { Inbound, Outbound } from './protocol';
// Type-only import (erased at build time): the supervisor's wire shapes come straight from the
// main process source, so renderer and main can never drift.
import type { SupervisorStatus, CrashRecord } from '../../main/supervisor/types';
import type { TakeoverState } from '../../main/takeover';
import type { AdaptiveDecision, RenderingDecision, RuntimeSignals } from '../../phase9/adaptive.policy';
import type { ProcessProvenanceRecord } from '../../phase9/process.provenance';
import type { TokenUsageView } from '../../shared/token.usage';
import type { TokenLimits } from '../../../../src/engine/api';
import type {
  AlchemistCapabilitySnapshot, EnvironmentCapabilitySnapshot,
} from '../../phase9/workspace.capabilities';

export type { SupervisorStatus, CrashRecord, TakeoverState };

export interface AdaptiveRuntimeSnapshot {
  signals: RuntimeSignals;
  decision: AdaptiveDecision;
  rendering: RenderingDecision;
}

export type RecoveryActionName = 'retry' | 'restartSafe' | 'resume' | 'startMinimal' | 'stop';

export interface GitFile {
  path: string;
  status: string;
  staged: boolean;
  insertions: number;
  deletions: number;
}

export interface GitStatusResult {
  branch: string;
  ahead: number;
  behind: number;
  files: GitFile[];
}

/**
 * A git status reply, stamped by main with the project it was actually computed against and the
 * generation of that project session — both captured before the read began. The renderer drops a
 * reply whose stamp names a project it has left, so a slow read cannot describe the wrong repo.
 */
export type StampedGitStatus = GitStatusResult & { project: string; generation: number };

export interface GitCommitEntry { hash: string; subject: string; when: string }

export interface FileEntry { name: string; dir: boolean }

export interface FilePreview { content: string; truncated: boolean; size: number; binary: boolean }

export interface SessionMetaRecord {
  id: string;
  title: string;
  cwd: string;
  startedAt: string;
  endedAt?: string;
  messageCount: number;
  tokenEstimate: number;
}

/** Whether the window owns the whole screen — see `windowChrome()` in `main/index.ts`. */
export type { WindowChromeState } from '../../shared/window.chrome';

export type PermissionDisposition = 'granted' | 'denied' | 'not-determined' | 'unavailable';

export interface CodeSignatureReport {
  kind: 'developer-id' | 'apple-development' | 'local-development' | 'ad-hoc' | 'unsigned' | 'unknown';
  identifier?: string;
  teamIdentifier?: string;
  authority?: string;
  hardenedRuntime: boolean | null;
  gatekeeper: 'accepted' | 'rejected' | 'unknown';
  notarization: 'accepted' | 'rejected' | 'unknown';
}

export interface TrustReport {
  generatedAt: string;
  build: {
    packaged: boolean;
    appVersion: string;
    electron: string;
    chrome: string;
    node: string;
    platform: string;
    osRelease: string;
    minimumMacOS: string;
  };
  permissions: { accessibility: PermissionDisposition; screenRecording: PermissionDisposition };
  components: Array<{
    name: 'engine' | 'macCapability' | 'cuService' | 'cuBridge' | 'desktopHelper';
    label: string;
    present: boolean;
    path?: string;
    source: string;
    computerUseOnly: boolean;
    refusedOverride?: { variable: string; value: string };
    sha256?: string;
    signature?: CodeSignatureReport;
  }>;
  appIntegrity: { executableSha256?: string; signature: CodeSignatureReport };
  release: {
    qualification: 'development' | 'manual-alpha' | 'stable';
    warning: string | null;
    updatePermissionWarning: string;
  };
  coding: { available: boolean; requiresPermissions: string[] };
  computerUse: { available: boolean; blockers: string[] };
  unknowns: string[];
}

export interface ManualAlphaServiceStatus {
  state: 'developer-id' | 'approved-ad-hoc' | 'approval-required' | 'invalid' | 'unavailable';
  ready: boolean;
  canApprove: boolean;
  serviceVersion?: string;
  binary?: string;
  codeDirectoryHash?: string;
  approvedHash?: string;
  approvedAt?: string;
  permissions?: { accessibility: string; screenRecording: string };
  detail: string;
}

import type { EvidenceTimeline, RetentionControl } from '../../shared/evidence.timeline';

export interface GitRemoteInfo {
  isRepo: boolean;
  branch: string;
  remoteUrl: string;
  remoteName: string;
  slug: string;
  hasUpstream: boolean;
  upstream: string;
  ahead: number;
  behind: number;
  dirty: number;
  lastFetch: string;
}

export interface GitOpResult { ok: boolean; output: string }

export interface LocalModelEntry {
  id: string;
  label: string;
  runtime: 'ollama' | 'lmstudio' | 'huggingface' | 'llamacpp';
  servable: boolean;
  sizeBytes?: number;
  detail: string;
}
export interface LocalRuntimeEntry {
  id: 'ollama' | 'lmstudio' | 'huggingface' | 'llamacpp';
  label: string;
  installed: boolean;
  running: boolean;
  baseURL?: string;
  models: LocalModelEntry[];
  hint: string;
}
export interface LocalModelReport {
  runtimes: LocalRuntimeEntry[];
  servable: LocalModelEntry[];
  scannedAt: string;
}

declare global {
  interface Window {
    bimax: {
      mobile?: import("../../shared/mobile").MobileApi;
      outputs?: import("../../preload/index").BimaxApi["outputs"];
      computer?: import("../../preload/index").BimaxApi["computer"];
      threads: import("../../preload/index").BimaxApi["threads"];
      voice: import("../../preload/index").BimaxApi["voice"];
      talk: import("../../preload/index").BimaxApi["talk"];
      organize: import("../../preload/index").BimaxApi["organize"];
      send: (msg: Inbound) => void;
      submit: import('../../preload/index').BimaxApi['submit'];
      onMessage: (cb: (msg: Outbound, threadId?: string) => void) => () => void;
      onEngineState: (cb: (state: string, detail: string, threadId?: string) => void) => () => void;
      onProject: (cb: (dir: string, generation: number) => void) => () => void;
      supervisor: {
        onStatus: (cb: (status: SupervisorStatus) => void) => () => void;
        getStatus: () => Promise<SupervisorStatus | null>;
        action: (action: { action: RecoveryActionName; sessionId?: string }) => Promise<boolean>;
        crashHistory: () => Promise<CrashRecord[]>;
        diagnostics: () => Promise<string>;
        /** The engine's recent stderr, redacted and bounded. Live — does not require a crash. */
        engineLog: () => Promise<string>;
      };
      /** Copy buttons write through the app; see copy.text.ts. */
      clipboard: { writeText: (text: string) => Promise<boolean> };
      /** Menu-bar commands (main/app.menu.ts). Optional: an older preload lacks it. */
      onMenuCommand?: (cb: (command: string) => void) => () => void;
      /** A system sound (quick settings → Sound when a task finishes). Optional: an older preload lacks it. */
      beep?: () => void;
      setAppearance: (appearance: 'auto' | 'moonlight' | 'starlight') => void;
      windowChrome: {
        get: () => Promise<WindowChromeState>;
        onState: (cb: (state: WindowChromeState) => void) => () => void;
      };
      pickFolder: () => Promise<string | null>;
      pickFiles: () => Promise<string[]>;
      /** Absolute path of a dropped File (Electron 32+ removed File.path). */
      pathForFile: (file: File) => string;
      /**
       * Persist pasted clipboard bytes and return the file's path, or '' if it was refused.
       *
       * Optional on purpose: a renderer bundle can run against an older packaged main process, and
       * a composer that assumed this existed would throw on paste instead of falling back. Every
       * caller must feature-detect and say plainly what it could not do.
       */
      stashPaste?: (name: string, bytes: Uint8Array) => Promise<string>;
      restartEngine: () => Promise<string>;
      tokenUsage: { get: () => Promise<TokenUsageView | null>; setLimits: (limits: TokenLimits) => Promise<boolean> };
      providers: {
        mediaModels: () => Promise<import('../../shared/media.models').MediaModels>;
        setMediaModel: (kind: import('../../shared/media.models').MediaKind, model: import('../../shared/media.models').MediaModel | null) => Promise<boolean>;
        localModels: () => Promise<LocalModelReport>;
        credentialStatus: () => Promise<Array<{
          name: string;
          hasKey: boolean;
          keyCount: number;
          keyHints: string[];
          keyHint?: string;
          rpm?: number;
          storage: 'keychain' | 'none';
          active: boolean;
        }>>;
        configure: (input: { name: string; apiKey?: string; baseURL?: string; rpm?: number }) => Promise<{
          ok: boolean;
          error?: string;
        }>;
        removeKey: (input: { name: string; index: number }) => Promise<{
          ok: boolean;
          error?: string;
        }>;
      };
      getProject: () => Promise<string>;
      recentProjects: () => Promise<string[]>;
      openProject: (dir: string) => Promise<string | null>;
      rendererReady: () => void;
      phase9: {
        adaptiveState: () => Promise<AdaptiveRuntimeSnapshot | null>;
        processProvenance: () => Promise<ProcessProvenanceRecord[]>;
        environment: () => Promise<EnvironmentCapabilitySnapshot | null>;
        alchemistStatus: () => Promise<AlchemistCapabilitySnapshot | null>;
        reportInteraction: (active: boolean, reduceMotion: boolean) => void;
        onAdaptiveChanged: (cb: (snapshot: AdaptiveRuntimeSnapshot) => void) => () => void;
      };
      git: {
        status: () => Promise<StampedGitStatus | null>;
        diff: (file: string, untracked: boolean) => Promise<string>;
        branches: () => Promise<{ current: string; all: string[] }>;
        log: (n: number) => Promise<GitCommitEntry[]>;
        remote: () => Promise<GitRemoteInfo | null>;
        fetch: () => Promise<GitOpResult>;
        pull: () => Promise<GitOpResult>;
        push: (setUpstream: boolean) => Promise<GitOpResult>;
      };
      files: {
        list: (rel: string) => Promise<FileEntry[]>;
        read: (rel: string) => Promise<FilePreview>;
        reveal: (rel: string) => Promise<void>;
        search: (query: string) => Promise<{ hits: { rel: string; name: string; dir: boolean }[]; truncated: boolean }>;
        write: (rel: string, content: string) => Promise<void>;
        /** Optional: an older preload lacks it, and the page then closes without asking. */
        confirmClose?: (rel: string) => Promise<'save' | 'discard' | 'cancel'>;
        tabMenu?: (hasOthers: boolean, hasRight: boolean) => Promise<'close' | 'others' | 'right' | 'all' | 'mention' | 'reveal' | null>;
        onChanged: (cb: (generation: number) => void) => () => void;
      };
      sessionsMeta: () => Promise<SessionMetaRecord[]>;
      sessionExportMenu: (id: string) => void;
      trustReport: () => Promise<TrustReport | null>;
      manualAlpha: {
        status: () => Promise<ManualAlphaServiceStatus | null>;
        approve: (codeDirectoryHash: string) => Promise<ManualAlphaServiceStatus | null>;
        revoke: () => Promise<ManualAlphaServiceStatus | null>;
      };
      /** Contextual evidence — a derived timeline and the retention controls (Phase 8, section 28). */
      evidence: {
        timeline: (taskIntentId?: string) => Promise<EvidenceTimeline | null>;
        retentionControls: (taskIntentId?: string) => Promise<RetentionControl[]>;
        remove: (scope: 'task' | 'observations' | 'all', taskIntentId?: string) => Promise<number>;
      };
      exportDiagnostics: () => Promise<'saved' | 'cancelled' | 'failed'>;
      openPermissionSettings: (which: 'accessibility' | 'screenRecording') => Promise<boolean>;
      /**
       * The drag coach. Add-by-drag panes receive a compact native drag tile; `setInteractive` is
       * retained only for compatibility with older main-process bundles.
       */
      permissionCoach: {
        start: (which: 'accessibility' | 'screenRecording' | 'fullDisk' | 'microphone') => Promise<boolean>;
        startService: (which: 'accessibility' | 'screenRecording') => Promise<boolean>;
        stop: () => Promise<boolean>;
        setInteractive: (interactive: boolean) => void;
        dragBundle: () => void;
        bundlePath: () => Promise<string>;
        probe: () => Promise<{
          readings: Record<string, 'granted' | 'denied' | 'not-determined' | 'unavailable'>;
          readingSource: 'helper' | 'in-process';
          responsibleBundle: string;
          responsibleName: string;
          isDevHost: boolean;
        } | null>;
        relaunch: () => Promise<boolean>;
        requestMicrophone: () => Promise<boolean>;
      };
      takeover: {
        get: () => Promise<TakeoverState>;
        set: (request: { paused: boolean; reason?: string }) => Promise<TakeoverState>;
        onState: (cb: (state: TakeoverState) => void) => () => void;
      };
      pty: {
        create: (cols: number, rows: number) => Promise<number>;
        input: (id: number, data: string) => void;
        resize: (id: number, cols: number, rows: number) => void;
        kill: (id: number) => void;
        onData: (cb: (id: number, data: string) => void) => () => void;
        onExit: (cb: (id: number, code: number) => void) => () => void;
      };
    };
  }
}

export {};
