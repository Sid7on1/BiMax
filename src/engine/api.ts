/**
 * The engine's public API: everything the Bimax app may take from the engine's source (record 64, M5).
 *
 * The app and the engine are one monolith with a boundary inside it. The app starts the engine from its built bundle
 * (never by importing it) and talks to it through protocol messages. Shared APIs available to the window are this file
 * and `src/protocol/protocol.ts`. The Desktop main process also uses `desktop.state.api.ts` for run state
 * and `desktop.extensions.api.ts` for MCP and Skills operations.
 * `app/src/__tests__/module.boundaries.test.ts` enforces those entry points.
 *
 * This file is bundled into the app's main process and its window by Rollup, which cannot bundle the engine
 * (`bimax-rollup-cannot-bundle-engine`). So it re-exports only modules that import nothing themselves, and it declares
 * the worker contract here rather than pulling it from the modules that implement it. The same test checks that.
 */

// ─── the worker contract (the monolith's channel, M1 + M3) ─────────────────────────────────────────────────────────

export type JobKind = 'command' | 'index' | 'search';

/**
 * What the app hands an engine worker thread as `workerData`. The port's type is structural on purpose: this file is
 * also compiled for the window, which has no Node types.
 */
export interface EngineWorkerData {
  bimaxJobOwner?: { thread: string; directory: string; checkpoint?: string };
  bimaxJobsPort?: { postMessage(value: unknown): void };
  /** Desktop-only connection for an optional read-only search comparison. */
  bimaxProjectControl?: { postMessage(value: unknown): void };
  /** The engine's working folder; a worker cannot chdir (src/engine/worker.folder.ts). */
  bimaxEngineRoot: string;
  /** Private app-owned capabilities, transferred at worker creation; never sourced from MCP/project config. */
  bimaxEmbeddedTools?: EmbeddedToolSpec[];
  bimaxEmbeddedToolsPort?: { postMessage(value: unknown): void };
  /** The app's end of the protocol channel is kept by the app; this is the engine's end. */
  bimaxEnginePort: { postMessage(value: unknown): void };
}

/** The acknowledgement the app posts for engine output it has handled. Not a protocol message: the engine consumes it. */
export const PORT_ACK = '__ack';
export interface PortAck { t: typeof PORT_ACK; bytes: number; sequence?: number }

/** Unacknowledged engine output allowed in flight, in bytes (legacy workers count UTF-16 units). */
export const DEFAULT_PORT_WINDOW_BYTES = 1024 * 1024;

// ─── shared definitions the app also needs ─────────────────────────────────────────────────────────────────────────

/** The evidence record format the engine writes and the app's evidence store reads. */
export * from '../evidence/schema';

/** Secret detection (rules ported from gitleaks): the engine scrubs what it saves, the app what it shows and exports. */
export { RULES, entropy, findSecrets, looksLikeSecret, redactSecrets } from '../security/secret.scan';
export type { SecretRule, Found } from '../security/secret.scan';

/** Types crossing the Desktop IPC bridge. Their persistence code stays in the main process. */
export type { RunTimeline } from '../core/run.checkpoint';
export type { TokenDashboard, TokenLimits, TokenRow, TokenTotal } from '../governor/token.ledger';
export type { McpDraft, McpSettingsEntry, McpSettingsRequest, McpSettingsResponse, McpSettingsView } from '../mcp/settings.contract';

/** Generic host seam: no native implementation or permission ownership enters the coding engine. */
export interface EmbeddedToolSpec {
  name: string;
  description: string;
  schema: unknown;
  outputSource?: 'screen';
  /** This host tool is available only in an explicitly scoped user turn. */
  scopeOnly?: boolean;
}

/** Same cross-day spend arithmetic for the shift runner and provider admission. */
export { shiftSpend } from '../governor/shift.spend';
export { NODE_SHIFT_CHECK } from '../core/shift.project';
