import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { SHADOW_NAV, SHADOW_PAGES, type FeedbackRequest, type ShadowReply } from '../shared/reflex.shadow';
import { reflexObservationBinding, OBSERVE_WINDOW, type ReflexFrame } from './reflex.observation';

type Target = number | 'none' | 'ambiguous';
type Vote = { source: 'bimax-settings-v1'; consent: true; query: string; labels: string[]; target: Target;
  outcome: ShadowReply['outcome'] };
const validQuery = (s: unknown): s is string => typeof s === 'string' && s.trim().length >= 4 && s.length <= 140 &&
  /^[a-z ,?'’!-]+$/i.test(s) && !/\b(password|secret|email|credential|token|login|pay|delete|send|purchase|erase|sudo|keychain)\b/i.test(s);
const targetOK = (t: Target, n: number) => t === 'none' || t === 'ambiguous' || (Number.isSafeInteger(t) && t >= 0 && t < n);
function check(p: string, dir = false) {
  const s = lstatSync(p, { throwIfNoEntry: false });
  if (!s) return false;
  if ((dir ? !s.isDirectory() : !s.isFile() || s.nlink !== 1 || s.size > 4000000) || s.uid !== process.getuid?.() || s.mode & 0o077)
    throw Error('private storage required');
  return true;
}
function labelsOf(frame?: ReflexFrame) {
  if (!frame || frame.scope !== 'dialog' || !Number.isSafeInteger(frame.revision) ||
      !Number.isSafeInteger(frame.capturedAt) || frame.capturedAt > Date.now() || Date.now() - frame.capturedAt > 2000 ||
      !Array.isArray(frame.controls) || frame.controls.length < 2 || frame.controls.length > 12) return;
  const labels: string[] = [];
  for (const c of frame.controls) {
    const choices = c.section === 'Page' ? SHADOW_PAGES : c.section === 'Section' ? SHADOW_NAV : [];
    if (!choices.includes(c.label) || c.role !== 'AXButton' || c.layer !== 'dialog' || c.visible !== true || c.enabled !== true ||
        !Array.isArray(c.box) || c.box.length !== 4 || !c.box.every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
        c.box[0] >= c.box[2] || c.box[1] >= c.box[3]) return;
    labels.push(c.section + ' · ' + c.label);
  }
  return new Set(labels).size === labels.length ? labels : undefined;
}

// The private socket accepts exactly one observation. Its reply has no execution path.
async function predict(dir: string, query: string, frame: ReflexFrame, signal: AbortSignal): Promise<number | null> {
  const path = join(dir, 'ax.sock');
  if (!check(dir, true)) throw Error();
  const socket = lstatSync(path);
  if (!socket.isSocket() || socket.uid !== process.getuid?.() || socket.mode & 0o077 || signal.aborted) throw Error();
  const { scope, revision, capturedAt } = frame;
  const controls = frame.controls.map(({ label, role, layer, visible, enabled, section, box }) =>
    ({ label, role, layer, visible, enabled, section, box, origin: 'ax' }));
  return new Promise((resolve, reject) => {
    const client = createConnection(path);
    const fail = () => { client.destroy(); reject(Error('unavailable')); };
    const timer = setTimeout(fail, 180);
    signal.addEventListener('abort', fail, { once: true });
    let raw = '';
    client.on('error', fail).once('close', () => {
      clearTimeout(timer); signal.removeEventListener('abort', fail); reject(Error('closed'));
    }).once('connect', () => {
      client.write(JSON.stringify({ version: 1, intent: query, frame: { scope, revision, capturedAt, controls } }) + '\n');
    }).on('data', (chunk: Buffer) => {
      raw += chunk.toString('latin1');
      if (raw.length > 512) return fail();
      if (!raw.includes('\n')) return;
      try {
        const r = JSON.parse(raw);
        if (!r || Array.isArray(r) || typeof r !== 'object' || signal.aborted || !labelsOf(frame)) return fail();
        if (!Object.keys(r).length) resolve(null);
        else if (Object.keys(r).length === 2 && r.revision === revision && Number.isSafeInteger(r.index) && controls[r.index]) resolve(r.index);
        else return fail();
        client.destroy();
      } catch { fail(); }
    });
  });
}

export function settingsShadow(home: string) {
  const dir = join(home, '.bimax-reflex');
  const file = join(dir, 'settings-v1.json');
  let pending: { id: string; query: string; labels: string[]; prediction: number | null; expires: number } | undefined;
  let active: AbortController | undefined;
  function discard() { active?.abort(); active = undefined; pending = undefined; }
  function votes(): Vote[] {
    if (!check(dir, true) || !check(file)) return [];
    const rows = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(rows) || rows.length > 3000 || rows.some((v: Vote) => v?.source !== 'bimax-settings-v1' ||
        v.consent !== true || !validQuery(v.query) || !Array.isArray(v.labels) || !targetOK(v.target, v.labels.length) ||
        v.labels.length < 2 || v.labels.length > 12 || v.labels.some(l => ![...SHADOW_NAV.map(n=>'Section · '+n),
          ...SHADOW_PAGES.map(n=>'Page · '+n)].includes(l)))) throw Error();
    return rows;
  }
  async function handle(input: FeedbackRequest, frame: ReflexFrame | undefined, focused: () => boolean): Promise<ShadowReply> {
    const off = { enabled: false };
    if (process.env.BIMAX_REFLEX_AX !== 'shadow' || !input) { discard(); return off; }
    const unavailable = { enabled: true, message: 'Local observer unavailable. No choice saved.' };
    try {
      if (input.action === 'discard') { discard(); return { enabled: true }; }
      if (input.action === 'status') return { enabled: true, count: votes().length };
      if (!focused()) return unavailable;
      if (input.action === 'clear' && input.confirmed === true) {
        discard();
        if (check(dir, true) && check(file)) unlinkSync(file);
        return { enabled: true, count: 0 };
      }
      if (input.action === 'observe') {
        discard();
        if (!validQuery(input.query)) return { enabled: true, message: 'Use a short, general request without personal details, digits or links.' };
        const query = input.query.trim().replace(/ +/g,' ');
        const abort = active = new AbortController();
        const start = performance.now();
        const binding = reflexObservationBinding(async () => focused() ? frame : undefined);
        try {
          const observed = await binding.execute(OBSERVE_WINDOW, {}, abort.signal) as {reflexAX?: ReflexFrame};
          const snapshot = observed.reflexAX;
          const labels = labelsOf(snapshot);
          if (!labels || !snapshot || abort.signal.aborted || !focused()) return unavailable;
          const prediction = await predict(dir, query, snapshot, abort.signal);
          if (!focused() || abort.signal.aborted || active !== abort) return unavailable;
          pending = { id: randomUUID(), query, labels, prediction, expires: Date.now() + 120000 };
          return { enabled: true, labels, id: pending.id, elapsed: Math.round(performance.now() - start) };
        } finally { binding.close(); }
      }
      const p = pending;
      if (input.action !== 'save' || input.consent !== true || !p || input.id !== p.id ||
          Date.now() >= p.expires || !targetOK(input.target, p.labels.length)) return unavailable;
      discard();
      const rows = votes();
      const target = input.target;
      const want = typeof target === 'number' ? target : null;
      const outcome = p.prediction === want ? want === null ? 'withheld' : 'agreed' : p.prediction === null ? 'missed' : 'corrected';
      const index = rows.findIndex(v => v.query.toLowerCase() === p.query.toLowerCase() && JSON.stringify(v.labels) === JSON.stringify(p.labels));
      if (index < 0 && rows.length >= 3000) return unavailable;
      rows[index < 0 ? rows.length : index] = { source: 'bimax-settings-v1', consent: true, query: p.query, labels: p.labels, target, outcome };
      if (!check(dir, true)) mkdirSync(dir, { mode: 0o700 });
      const tmp = join(dir, randomUUID()+'.tmp');
      try {
        writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, file);
      } finally { try { unlinkSync(tmp); } catch { /* already renamed */ } }
      return { enabled: true, outcome, count: rows.length };
    } catch { return unavailable; }
  }
  return { handle, discard };
}
