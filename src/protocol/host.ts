import { capabilitySnapshot, capabilityMessage } from '../core/capability.status';
import { EventEmitter } from 'events';
import { randomUUID } from 'node:crypto';
import { redactLedgerText } from '../core/execution.ledger';
import {
  Outbound, Inbound, RequestMsg, ReplyMsg, MenuSelectMsg, CompletionItem, CatalogResultMsg, HostCapability, JsonValue, TurnToolScope, ControlsMsg,
  FORWARDED_EVENTS, PROMPT_EVENT, DIFF_PROMPT_EVENT, INPUT_PROMPT_EVENT, HOST_CALL_EVENT,
  PROTOCOL_FEATURES, PROTOCOL_MAX_COMPATIBLE_MAJOR, PROTOCOL_MIN_COMPATIBLE_MAJOR,
  PROTOCOL_SEMVER, PROTOCOL_VERSION, sanitizeArgs,
} from './protocol';
import { markReady, loadPersistedTimelines } from '../telemetry/perf';

export interface HostHandlers {
  /** A submitted prompt line (user turn or slash command) arrived from the front-end. */
  onInput?: (text: string, toolScope?: TurnToolScope, displayText?: string, inputId?: string) => void;
  /** The front-end asked to cancel the in-flight turn. */
  onInterrupt?: () => void;
  /** Words for the running turn, taken at its next step (F7). */
  onSteer?: (text: string, displayText?: string, inputId?: string) => void;
  /** The front-end asked for autocomplete candidates for the current input. */
  onQuery?: (text: string) => CompletionItem[] | Promise<CompletionItem[]>;
  /** The front-end picked an option in a menu the engine emitted — run that menu's onSelect. */
  onMenuSelect?: (id: string, value: string) => void;
  /** Settings page read — return the allowlisted config subset (v3). */
  onConfigGet?: () => Record<string, any>;
  /** Settings page write — merge the allowlisted patch, return the post-write subset (v3). */
  onConfigSet?: (patch: Record<string, any>) => Record<string, any> | Promise<Record<string, any>>;
  /** Provider + model catalogue read (v3 additive) — answered with a `catalogResult`. */
  onCatalogGet?: (refresh: boolean) => Promise<Omit<CatalogResultMsg, 't' | 'id'>>;
  /**
   * Switch the active provider, optionally saving a key for it first (v3 additive). The key is
   * write-only: it is handed straight to the engine's secrets path and is never echoed back.
   */
  onProviderSet?: (input: { name: string; baseURL?: string; apiKey?: string }) => Promise<Omit<CatalogResultMsg, 't' | 'id'>>;
  /** Typed session resume (recovery flows) — restore the saved thread with this id. */
  onResume?: (id: string) => void;
  /** Atomically apply mode, tier and autonomy controls before a subsequent input. */
  onControls?: (controls: Omit<ControlsMsg, 't'>) => void | Promise<void>;
}

/**
 * Engine-side endpoint of the UI protocol. It bridges the in-process `engineEvents` emitter +
 * GlobalPrompter approval round-trip to an out-of-process front-end, transport-agnostically:
 * you give it a `write` sink (stdout, a socket, a test buffer) and feed it inbound lines.
 *
 *   • Forwarded events  → serialized as `event` messages.
 *   • `veto_prompt`      → translated to a `request`; its in-process resolve callback is held in
 *                          a pending map and fired when the matching `reply` returns.
 *   • inbound `input`    → routed to handlers.onInput (the engine's existing dispatch).
 *
 * Nothing here touches Ink: attaching the host adds listeners; the in-process appStore bridge in
 * events.ts keeps working untouched, so the two front-ends are interchangeable, not exclusive.
 */
/** What a host call resolves with: the app's value, or why it did not (or could not) answer. */
export interface HostCallResult { ok: boolean; value?: JsonValue; error?: string }

export class ProtocolHost {
  private emitter: EventEmitter | null = null;
  private listeners: Array<{ event: string; fn: (...a: any[]) => void }> = [];
  private pending = new Map<number, (answer: string) => void>();
  private automatic = new Map<number, () => boolean>();
  // Request kind per pending id — resolution announcements skip kind 'input' (may carry secrets).
  private pendingKind = new Map<number, string>();
  private approvalActivity = new Map<number, { id: string; question: string; timestamp: Date }>();
  private nextRequestId = 1;
  // The desktop has one approval card per thread. Give only the visible
  // request a wire ID so a stale reply cannot answer a queued request.
  private waiting: Array<{ show: () => void; cancel: () => void }> = [];

  private nextPrompt(): void {
    if (!this.pending.size) this.waiting.shift()?.show();
  }

  /** Announce a request's resolution to in-process observers (ReviewManager). Never for inputs. */
  private announceResolved(id: number, value: string, interrupted?: boolean): void {
    const kind = this.pendingKind.get(id);
    this.pendingKind.delete(id);
    this.automatic.delete(id);
    if (!kind || kind === 'input' || !this.emitter) return;
    const activity = this.approvalActivity.get(id);
    this.approvalActivity.delete(id);
    if (activity) this.publishApproval(activity, interrupted ? 'interrupted'
      : /^(allow|approve|yes)(\b|$)/i.test(value) ? 'approved'
        : /^(deny|reject|no|cancel|skip)(\b|$)/i.test(value) ? 'declined' : 'answered');
    try {
      this.emitter.emit('request_resolved', { id, value, ...(interrupted ? { interrupted: true } : {}) });
    } catch { /* observers must never break the wire */ }
  }

  private publishApproval(activity: { id: string; question: string; timestamp: Date },
    state: 'waiting' | 'approved' | 'declined' | 'answered' | 'interrupted'): void {
    try {
      this.emitter?.emit('message', {
        id: activity.id, role: 'system', uiComponent: 'approval-activity', content: activity.question,
        timestamp: activity.timestamp, payload: { state },
      });
    } catch { /* Activity display cannot interfere with an approval. */ }
  }

  constructor(
    private write: (line: Outbound) => void,
    private handlers: HostHandlers = {},
  ) {}

  /** Subscribe to the engine's event seam and emit the handshake. */
  attach(emitter: EventEmitter): void {
    if (this.emitter) throw new Error('[ProtocolHost] already attached');
    this.emitter = emitter;

    for (const name of FORWARDED_EVENTS) {
      const fn = (...args: any[]) => this.write({ t: 'event', name, args: sanitizeArgs(args) });
      emitter.on(name, fn);
      this.listeners.push({ event: name, fn });
    }

    // Review-domain meta-events: the host is the one choke point every approval round-trip passes
    // through (veto, diff, ask, input — with the wire-visible ids and duplicate-reply dropping),
    // so it announces request lifecycle on the engine emitter for in-process observers
    // (ReviewManager). These are internal — deliberately NOT in FORWARDED_EVENTS.
    const announcePending = (id: number, kind: string, question: string, isAsk?: boolean) => {
      this.pendingKind.set(id, kind);
      if (kind !== 'input' && !isAsk) {
        const activity = { id: `approval-${randomUUID()}`, question: redactLedgerText(question).slice(0, 300), timestamp: new Date() };
        this.approvalActivity.set(id, activity);
        this.publishApproval(activity, 'waiting');
      }
      try { emitter.emit('request_pending', { id, kind, question, isAsk: !!isAsk }); } catch { /* observers must never break the wire */ }
    };

    const enqueue = (request: Omit<RequestMsg, 't' | 'id'>,
      resolve: (value: string) => void, automatic?: () => boolean, lifetime?: AbortSignal) => {
      let id: number | undefined;
      const finish = (value: string) => {
        lifetime?.removeEventListener('abort', withdraw);
        resolve(value);
      };
      const item = {
        cancel: () => finish(''),
        show: () => {
          id = this.nextRequestId++;
          this.pending.set(id, finish);
          if (automatic && !request.isAsk && !request.isMulti) this.automatic.set(id, automatic);
          announcePending(id, request.kind, request.question, request.isAsk);
          this.write({ t: 'request', id, ...request });
        },
      };
      const withdraw = () => {
        if (id === undefined) {
          this.waiting = this.waiting.filter(other => other !== item);
        } else if (this.pending.delete(id)) {
          this.announceResolved(id, '', true);
          this.write({ t: 'event', name: 'request_closed', args: [{ id }] });
        } else return;
        item.cancel();
        this.nextPrompt();
      };
      if (lifetime?.aborted) { item.cancel(); return; }
      lifetime?.addEventListener('abort', withdraw, { once: true });
      this.waiting.push(item);
      this.nextPrompt();
    };
    const promptFn = (question: string, options: string[], resolve: (a: string) => void, isAsk?: boolean, isMultiSelect?: boolean, body?: string, canResumeAutomatically?: () => boolean) =>
      enqueue({ kind: 'prompt', question, options: options || [], isAsk: !!isAsk, isMulti: !!isMultiSelect, ...(body ? { body } : {}) }, resolve, canResumeAutomatically);
    const workerFn = (question: string, body: string, resolve: (a: string) => void, lifetime: AbortSignal) =>
      enqueue({ kind: 'prompt', question, body, options: ['Allow', 'Deny'], isAsk: false, isMulti: false }, resolve, undefined, lifetime);
    const diffFn = (summary: string, diff: string, resolve: (a: string) => void) =>
      enqueue({ kind: 'diff', question: summary, options: ['Approve', 'Reject'], body: diff }, resolve);
    const inputFn = (title: string, resolve: (a: string) => void, opts?: { masked?: boolean }) =>
      enqueue({ kind: 'input', question: title, options: [], masked: !!opts?.masked }, resolve);
    for (const [event, fn] of [[PROMPT_EVENT, promptFn], ['worker_approval', workerFn],
      [DIFF_PROMPT_EVENT, diffFn], [INPUT_PROMPT_EVENT, inputFn]] as const) {
      emitter.on(event, fn);
      this.listeners.push({ event, fn });
    }

    // Compatibility tombstone: retired calls fail immediately and never reach the app.
    const hostCallFn = (capability: HostCapability, op: string, args: JsonValue, resolve: (r: HostCallResult) => void) => {
      resolve({ ok: false, error: 'Computer Use has been removed from Bimax.' });
    };
    emitter.on(HOST_CALL_EVENT, hostCallFn);
    this.listeners.push({ event: HOST_CALL_EVENT, fn: hostCallFn });

    markReady(); // engine wired + handshake sent — the cold-start clock stops here (/perf)
    loadPersistedTimelines(); // seed /perf so it can explain prior turns after a restart/crash
    this.write({
      t: 'hello',
      engine: {
        version: process.env.BIMAX_ENGINE_VERSION?.trim() || 'dev',
        buildCommit: process.env.BIMAX_ENGINE_COMMIT?.trim() || 'unknown',
      },
      protocolVersion: PROTOCOL_SEMVER,
      protocolMajor: PROTOCOL_VERSION,
      minCompatibleMajor: PROTOCOL_MIN_COMPATIBLE_MAJOR,
      maxCompatibleMajor: PROTOCOL_MAX_COMPATIBLE_MAJOR,
      features: [...PROTOCOL_FEATURES],
    });
    this.write({ t: 'ready', protocol: PROTOCOL_VERSION });
    for (const status of capabilitySnapshot().filter(s => s.state !== 'ready')) {
      this.write({ t: 'event', name: 'message', args: sanitizeArgs([capabilityMessage(status)]) });
    }
  }

  /** Route one decoded inbound message. Unknown / stale messages are ignored, never thrown. */
  ingest(msg: Inbound): void {
    switch (msg.t) {
      case 'reply': {
        const { id, value } = msg as ReplyMsg;
        const resolve = this.pending.get(id);
        if (resolve) { this.pending.delete(id); this.announceResolved(id, value); resolve(value); this.nextPrompt(); }
        return; // a reply with no pending id is a late/duplicate answer — drop it
      }
      case 'host_result': {
        return; // Compatibility tombstone: no active capability or pending calls remain.
      }
      case 'input':
        // A forced clear ends the task that is running, like Stop, before the clear itself is dispatched.
        if (/^\/clear\s+force(?:\s|$)/i.test(String(msg.text ?? '').trim())) {
          this.handlers.onInterrupt?.();
          this.cancelPending();
        }
        this.handlers.onInput?.(msg.text, msg.toolScope, msg.displayText, msg.inputId);
        return;
      case 'menuSelect': {
        const { id, value } = msg as MenuSelectMsg;
        this.handlers.onMenuSelect?.(id, value);
        return;
      }
      case 'interrupt':
        this.handlers.onInterrupt?.();
        this.cancelPending();
        return;
      case 'steer':
        this.handlers.onSteer?.(String(msg.text ?? ''), msg.displayText, msg.inputId);
        return;
      case 'ping':
        // Answered synchronously from the ingest path — no engine work is awaited, so a pong only
        // fails to return when the process/event loop is genuinely wedged (which is the signal).
        this.write({ t: 'pong', id: msg.id });
        return;
      case 'query': {
        const { id, text } = msg;
        Promise.resolve(this.handlers.onQuery?.(text) ?? [])
          .then(items => this.write({ t: 'queryResult', id, items }))
          .catch(() => this.write({ t: 'queryResult', id, items: [] }));
        return;
      }
      case 'configGet': {
        let config: Record<string, any> = {};
        try { config = this.handlers.onConfigGet?.() ?? {}; } catch { /* answer empty, never hang */ }
        this.write({ t: 'configResult', id: msg.id, config });
        return;
      }
      case 'resume': {
        // Ids come from ui_snapshot session lists, but validate anyway: a session id is a short
        // slug, never something with newlines/quotes that could smell like command injection.
        const id = String(msg.id ?? '').trim();
        if (id && /^[\w.:-]{1,128}$/.test(id)) this.handlers.onResume?.(id);
        return;
      }
      case 'controls': {
        const mode = ['general', 'explore', 'sketch', 'code', 'beast'].includes(String(msg.mode)) ? msg.mode : undefined;
        const tier = ['auto', 'lite', 'heavy'].includes(String(msg.tier)) ? msg.tier : undefined;
        const autonomy = ['ask', 'auto', 'turbo', 'plan', 'full'].includes(String(msg.autonomy)) ? msg.autonomy : undefined;
        if (!mode && !tier && !autonomy) return;
        const applied = this.handlers.onControls?.({ mode, tier, autonomy });
        const id = msg.reconsiderId;
        if ((autonomy === 'auto' || autonomy === 'turbo') && typeof id === 'number' && this.automatic.has(id)) {
          void Promise.resolve(applied).then(() => {
            const resolve = this.pending.get(id);
            if (!resolve || !this.automatic.get(id)?.()) return;
            this.pending.delete(id);
            this.announceResolved(id, 'Allow automatically');
            this.write({ t: 'event', name: 'request_closed', args: [{ id }] });
            resolve('Recheck');
            this.nextPrompt();
          }, () => { /* If the mode change failed, keep the original card. */ });
        }
        return;
      }
      case 'configSet': {
        const { id, patch } = msg;
        Promise.resolve().then(() => this.handlers.onConfigSet?.(patch ?? {}) ?? {})
          .then(config => this.write({ t: 'configResult', id, config }))
          .catch(() => {
            let config = {};
            try { config = this.handlers.onConfigGet?.() ?? {}; } catch { /* The write error still needs a reply. */ }
            this.write({ t: 'configResult', id, config, error: 'Could not save the setting.' });
          });
        return;
      }
      case 'catalogGet': {
        const { id } = msg;
        this.answerCatalog(id, this.handlers.onCatalogGet?.(msg.refresh === true));
        return;
      }
      case 'providerSet': {
        const { id } = msg;
        // Validate before the key ever reaches a handler: a provider name is a short slug, and a
        // base URL must be an http(s) origin. An unvalidated baseURL is a credential-exfiltration
        // primitive — it is where the API key gets sent on the very next request.
        const name = String(msg.name ?? '').trim();
        if (!/^[\w.-]{1,64}$/.test(name)) {
          this.answerCatalog(id, Promise.reject(new Error('Invalid provider name.')));
          return;
        }
        const baseURL = String(msg.baseURL ?? '').trim();
        if (baseURL && !/^https?:\/\/[^\s]+$/i.test(baseURL)) {
          this.answerCatalog(id, Promise.reject(new Error('A provider endpoint must be an http(s) URL.')));
          return;
        }
        this.answerCatalog(id, this.handlers.onProviderSet?.({
          name,
          ...(baseURL ? { baseURL } : {}),
          ...(typeof msg.apiKey === 'string' && msg.apiKey ? { apiKey: msg.apiKey } : {}),
        }));
        return;
      }
    }
  }

  /**
   * Answer a catalogue request, correlated by `id`.
   *
   * A front-end blocks its picker on this reply, so every path must produce exactly one message:
   * an unhandled message kind or a rejected fetch answers with an empty catalogue carrying the
   * reason, never with silence.
   */
  private answerCatalog(id: number, work?: Promise<Omit<CatalogResultMsg, 't' | 'id'>>): void {
    Promise.resolve(work ?? { providers: [], models: [], error: 'This engine does not provide a catalogue.' })
      .then(result => this.write({ t: 'catalogResult', id, ...result }))
      .catch((e: any) => this.write({
        t: 'catalogResult', id, providers: [], models: [],
        error: String(e?.message || e || 'The catalogue could not be read.'),
      }));
  }

  /**
   * Resolve every unanswered prompt as interrupted. Stop and a forced clear end the task that asked, so a late
   * "Approve" must not reach it (record 49); a reply that arrives afterwards finds nothing pending and is ignored.
   */
  private cancelPending(): void {
    for (const item of this.waiting.splice(0)) {
      try { item.cancel(); } catch { /* continue cancelling */ }
    }
    const pending = [...this.pending.entries()];
    this.pending.clear();
    for (const [id, resolve] of pending) {
      this.announceResolved(id, '', true);
      try { resolve(''); } catch { /* ignore */ }
    }
  }

  /** Number of approval requests still awaiting an answer (for diagnostics / tests). */
  pendingCount(): number { return this.pending.size + this.waiting.length; }

  /** Remove all listeners. Any unanswered prompts are resolved empty so the engine doesn't hang. */
  detach(): void {
    if (this.emitter) {
      for (const { event, fn } of this.listeners) this.emitter.off(event, fn);
    }
    // Announce interruption BEFORE dropping the emitter so review observers record that these
    // approvals were never answered (front-end gone / shutdown) — not silently approved or denied.
    this.cancelPending();
    this.listeners = [];
    this.emitter = null;
    this.pendingKind.clear();
    this.approvalActivity.clear();
  }
}
