import { lstat } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Never let a local reply introduce provider-facing text or a new tool.
const LOOKUPS = new Set(['ReadFileTool', 'GlobTool', 'GrepTool', 'CodeSearchTool', 'RelatedTestsTool',
  'ReadDocumentTool', 'WebSearchTool', 'WebFetchTool']);
const ROLES = new Set(['AXButton', 'AXCheckBox', 'AXRadioButton', 'AXMenuItem', 'AXTab', 'AXLink', 'AXSwitch', 'AXPopUpButton', 'AXMenuButton']);
const DEADLINE_MS = 180;
const MAX_AGE_MS = 2000;
const NOTE = 'Reflex-AX suggestion only. Verify against the request and current evidence. No action taken or permission granted.';
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function fresh(stamp: number) {
  const age = Date.now() - stamp;
  return Number.isSafeInteger(stamp) && age >= 0 && age <= MAX_AGE_MS;
}

// Copy only the fields consumed by the local model. No pixels, other AX properties or tool arguments.
function observation(raw: unknown) {
  if (!record(raw)) return undefined;
  const { revision, capturedAt, controls, scope } = raw;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
      typeof capturedAt !== 'number' || !fresh(capturedAt) || (scope !== 'window' && scope !== 'dialog') ||
      !Array.isArray(controls) || controls.length < 2 || controls.length > 128) return undefined;
  const items = [];
  for (const item of controls) {
    if (!record(item)) return undefined;
    const { box, label, role, layer, visible, enabled } = item;
    if (typeof label !== 'string' || !label.trim() || label.length > 96 ||
        typeof role !== 'string' || !ROLES.has(role) || (layer !== 'window' && layer !== 'dialog') ||
        typeof visible !== 'boolean' || typeof enabled !== 'boolean' ||
        (scope === 'window' && visible && layer === 'dialog') ||
        !Array.isArray(box) || box.length !== 4 ||
        ![...box].every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
        box[0] >= box[2] || box[1] >= box[3]) return undefined;
    // Compact evidence belongs only to the scoped local observation.
    const { section, iconLogits, origin, glyph } = item;
    if (section !== undefined && (typeof section !== 'string' || !section.trim() || section.length > 60)) return undefined;
    if (iconLogits !== undefined && (role !== 'AXButton' || typeof iconLogits !== 'string' ||
        iconLogits.length !== 120 || !/^[A-Za-z0-9+/]{118}==$/.test(iconLogits))) return undefined;
    if (origin !== undefined && (typeof origin !== 'string' ||
        !['ax', 'ocr', 'symbol', 'icon', 'caption', 'unclassified', 'descendant'].includes(origin))) return undefined;
    if (glyph !== undefined && typeof glyph !== 'boolean') return undefined;
    items.push({ label, role, layer, visible, enabled, box: [...box] as number[], section, iconLogits, origin, glyph });
  }
  return { revision, capturedAt, scope, controls: items };
}

// One deadline covers filesystem checks, connection and inference. No launch, retry or network fallback.
function local(payload: string, signal?: AbortSignal): Promise<unknown> {
  return new Promise(resolve => {
    let socket: Socket | undefined;
    let done = false;
    function finish(result?: unknown) {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', cancel);
      socket?.destroy();
      resolve(result);
    }
    const cancel = () => finish();
    const deadline = setTimeout(cancel, DEADLINE_MS);
    signal?.addEventListener('abort', cancel, { once: true });
    async function send() {
      const uid = process.getuid?.();
      if (uid === undefined || signal?.aborted || Buffer.byteLength(payload) > 65536) { cancel(); return; }
      const dir = join(homedir(), '.bimax-reflex');
      const path = join(dir, 'ax.sock');
      const parent = await lstat(dir);
      if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o077)) { cancel(); return; }
      const file = await lstat(path);
      if (done || !file.isSocket() || file.uid !== uid || (file.mode & 0o077)) { cancel(); return; }
      const client = socket = createConnection({ path });
      client.on('error', cancel).on('close', cancel).once('connect', () => {
        if (!done) client.write(payload);
      });
      let reply = '';
      client.on('data', (chunk: Buffer) => {
        if (reply.length + chunk.length > 512) { cancel(); return; }
        reply += chunk.toString('latin1');
        if (!reply.includes('\n')) return;
        try { finish(JSON.parse(reply)); } catch { cancel(); }
      });
    }
    void send().catch(cancel);
  });
}

type Request = { tools: string[] } | { frame: unknown };
type Decision = { hint?: string; tool?: string };
async function decide(intent: string, request: Request, signal?: AbortSignal): Promise<Decision | undefined> {
  if (signal?.aborted || !intent.trim() || intent.length > 400) return undefined;
  const base = { version: 1, intent };
  if ('tools' in request) {
    const tools = request.tools.filter(name => LOOKUPS.has(name));
    if (!tools.length) return undefined;
    const result = await local(JSON.stringify({ ...base, tools }) + '\n', signal);
    if (record(result) && Object.keys(result).length === 1 && typeof result.tool === 'string' && tools.includes(result.tool))
      return { hint: NOTE + ' Possible lookup tool: ' + result.tool + '.', tool: result.tool };
    return record(result) && !Object.keys(result).length ? {} : undefined;
  }
  const frame = observation(request.frame);
  if (!frame) return undefined;
  const result = await local(JSON.stringify({ ...base, frame }) + '\n', signal);
  if (record(result) && !Object.keys(result).length) return {};
  if (!record(result) || Object.keys(result).length !== 2 || result.revision !== frame.revision ||
      typeof result.index !== 'number' || !Number.isSafeInteger(result.index) || !fresh(frame.capturedAt)) return undefined;
  const node = frame.controls[result.index];
  if (!node?.enabled || !node.visible || node.layer !== frame.scope) return undefined;
  return { hint: NOTE + ' Review only. Possible ' + node.role + ' on observation ' + frame.revision +
    ', normalized bounds [left, top, right, bottom] from top left: [' + node.box.map(v => v.toFixed(4)).join(', ') +
    ']. Recheck the current screen before deciding.' };
}


export async function reflexAdvice(intent: string, request: Request, signal?: AbortSignal) {
  if (process.env.BIMAX_REFLEX_AX !== '1') return undefined;
  return (await decide(intent, request, signal))?.hint;
}

// Opt-in shadow mode keeps only process-local counters. No prompts, tool arguments,
// labels, screenshots, or per-turn identifiers are retained in the counters.
const totals = { requests: 0, completed: 0, suggestions: 0, withheld: 0, unavailable: 0,
  agreed: 0, disagreed: 0, noProviderTool: 0, localMs: 0 };
const shadow = new WeakMap<object, Promise<string | undefined>>();
export function reflexShadowStats() { return { ...totals }; }
export function resetShadowRound(run: object) { shadow.delete(run); }
export function shadowAdvice(run: object, intent: string, request: Request, signal?: AbortSignal) {
  if (process.env.BIMAX_REFLEX_AX !== 'shadow' || signal?.aborted) return;
  if ('tools' in request && !request.tools.some(name => LOOKUPS.has(name))) return;
  const start = performance.now();
  totals.requests++;
  const pending = decide(intent, request, signal).catch(() => undefined).then(result => {
    totals.completed++;
    totals.localMs += performance.now() - start;
    if (!result || signal?.aborted) { totals.unavailable++; return undefined; }
    if (result.hint) totals.suggestions++;
    else totals.withheld++;
    return result.tool;
  });
  if ('tools' in request) shadow.set(run, pending);
}
export function finishShadowRound(run: object, firstTool?: string) {
  const pending = shadow.get(run);
  shadow.delete(run);
  // Provider agreement is a diagnostic, never a human training label.
  if (pending) void pending.then(tool => {
    if (!tool) return;
    if (!firstTool) totals.noProviderTool++;
    else if (tool === firstTool) totals.agreed++;
    else totals.disagreed++;
  });
}
