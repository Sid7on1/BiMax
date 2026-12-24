import type { EmbeddedToolsBinding } from './embedded.tools';

export type MacCuaAction = 'press';
export type MacCuaRequest = { op: 'observe' } | { op: 'press'; snapshot: string; ref: string };
export interface MacCuaConfirmation { app: string; operation: MacCuaAction; ref: string; label: string }
export interface MacCuaOptions {
  /** Must be selected by the person, never obtained from a model argument. */
  bundle: string;
  /** Desktop authority for THIS live grant; never rely on its cached result. */
  allowed(): boolean;
  request(input: MacCuaRequest, signal: AbortSignal): Promise<unknown>;
  confirm(action: MacCuaConfirmation, signal: AbortSignal): Promise<boolean>;
  /** Revoke only the current user grant; a later native menu grant may reuse the worker. */
  endGrant?(): void;
  close(): void;
}
type NodeView = { ref: string; role: string; label: string; actions: MacCuaAction[] };
type Snapshot = { snapshot: string; nodes: NodeView[]; truncated?: true };
const NAME = 'MacComputerTool';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF = /^n[0-9]{1,4}$/;
// Control, format and line-separator characters can make approval text misleading.
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const record = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o);
const exact = (o: Record<string, unknown>, keys: string[]) =>
  Object.keys(o).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(o, k));
const deny = (code: string) => ({ ok: false as const, code });
// Never forward native error messages, window titles, document body, or arbitrary response fields to the model.
const nativeCodes = new Set(['permission_required','focus_changed','stale_snapshot','invalid_target','unsupported',
  'outcome_unknown','unavailable','invalid_request']);
function nativeError(raw: unknown) {
  return record(raw) && raw.ok === false && typeof raw.code === 'string' && nativeCodes.has(raw.code)
    ? deny(raw.code) : deny('native_error');
}

/** Construct a fresh binding per worker generation, never from workspace configuration.
 * One action in flight, one unconsumed native observation; no retry or persisted session state.
 * Both the host and native helper check scope. The native check immediately before AX action
 * is essential: a person can change focus or change Calculator's state while the approval is open.
 */
export function createMacCuaBinding(opts: MacCuaOptions): EmbeddedToolsBinding {
  const bundle = opts.bundle;
  if (bundle !== 'com.apple.calculator') throw new Error('Unsupported Mac app.');
  let previous: Snapshot | undefined, inflight: AbortController | undefined, closed = false;
  function granted(): boolean {
    try { return !closed && opts.allowed() === true; } catch { return false; }
  }
  function endGrant(): void {
    previous = undefined;
    if (opts.endGrant) { try { opts.endGrant(); return; } catch { /* revoke the binding if its authority failed */ } }
    if (!closed) { closed = true; inflight?.abort(); opts.close(); }
  }
  function uncertain() { endGrant(); return deny('outcome_unknown'); }
  function readSnapshot(raw: unknown): Snapshot | undefined {
    if (!record(raw) || (raw.truncated !== undefined && typeof raw.truncated !== 'boolean') || raw.ok !== true || raw.app !== bundle || typeof raw.snapshot !== 'string' || !UUID.test(raw.snapshot)
      || !Array.isArray(raw.nodes) || raw.nodes.length > 64) return undefined;
    const nodes: NodeView[] = [], refs = new Set<string>();
    for (const n of raw.nodes) {
      if (!record(n) || typeof n.ref !== 'string' || !REF.test(n.ref) || refs.has(n.ref)
        || typeof n.role !== 'string' || !/^AX[A-Za-z]{1,32}$/.test(n.role) || typeof n.label !== 'string'
        || n.label.length > 128 || UNSAFE_TEXT.test(n.label) || !Array.isArray(n.actions) || n.actions.length > 1) return undefined;
      // Don't turn a native implementation bug into a new scriptable app/role.
      const actions: MacCuaAction[] = [];
      for (const a of n.actions) {
        if (a === 'press' && n.role === 'AXButton') actions.push('press');
        else return undefined;
      }
      refs.add(n.ref); nodes.push({ ref:n.ref, role:n.role, label:n.label, actions:raw.truncated === true ? [] : actions });
    }
    return { snapshot:raw.snapshot, nodes, ...(raw.truncated === true && {truncated:true as const}) };
  }
  return {
    tools:[{ name:NAME, scopeOnly:true, outputSource:'screen',
      description:'Press individual buttons in Calculator. Observe accessible controls first. Use the exact snapshot and ref returned. Each change asks the person. Observe again to verify; never automatically retry uncertain input.',
      schema:{ type:'object', additionalProperties:false, required:['action'], properties:{
        action:{type:'string', enum:['observe','press']},
        snapshot:{type:'string', description:'Required for changes; returned by observe.'},
        ref:{type:'string', description:'Required for changes; shown on that snapshot.'},
      } },
    }],
    async execute(name, input, caller) {
      if (!granted()) { previous = undefined; return deny('not_authorized'); }
      if (caller.aborted) return deny('cancelled');
      if (name !== NAME || !record(input)) return deny('invalid_request');
      if (inflight) return deny('busy');
      const ctl = new AbortController(), signal = ctl.signal;
      const abort = () => ctl.abort();
      inflight = ctl;
      caller.addEventListener('abort',abort,{once:true});
      let sent = false;
      try {
        if (input.action === 'observe') {
          if (!exact(input,['action'])) return deny('invalid_request');
          previous = undefined;
          const raw = await opts.request({ op:'observe' }, signal);
          if (signal.aborted || !granted()) return deny('not_authorized');
          if (!record(raw) || raw.ok !== true) return nativeError(raw);
          const view = readSnapshot(raw);
          if (!view) return deny('invalid_observation');
          previous = view;
          return { ok:true, app:bundle, ...view };
        }
        const op = input.action;
        if (op !== 'press') return deny('invalid_request');
        if (!exact(input,['action','snapshot','ref'])
          || typeof input.snapshot !== 'string' || typeof input.ref !== 'string' || !REF.test(input.ref)) return deny('invalid_request');
        const snapshot = input.snapshot, ref = input.ref;
        if (!previous || previous.snapshot !== snapshot) return deny('stale_snapshot');
        const target = previous.nodes.find(n => n.ref === ref);
        if (!target || !target.actions.includes(op)) return deny('invalid_target');
        const action: MacCuaRequest = {op,snapshot,ref};
        // Consume before opening a modal. No double-click, queued retry, or approval for a later observation.
        previous = undefined;
        const yes = await opts.confirm({ app:bundle, operation:op, ref, label:target.label },signal);
        if (signal.aborted || !granted()) return deny('not_authorized');
        if (yes !== true) { endGrant(); return deny('declined'); }
        sent = true;
        const raw = await opts.request(action,signal);
        // Interruption after dispatch can hide an already-applied action. Never promise "not applied" or replay.
        if (signal.aborted || !granted()) return uncertain();
        if (!record(raw) || raw.ok !== true) {
          const failure = nativeError(raw);
          return failure.code === 'outcome_unknown' || failure.code === 'native_error' ? uncertain() : failure;
        }
        return raw.performed === true ? {ok:true,performed:true} : uncertain();
      } catch {
        return sent ? uncertain() : deny(signal.aborted ? 'cancelled' : 'unavailable');
      } finally {
        caller.removeEventListener('abort',abort);
        inflight = undefined;
      }
    },
    close() {
      if (closed) return;
      closed = true; previous = undefined; inflight?.abort();
      opts.close();
    },
  };
}
