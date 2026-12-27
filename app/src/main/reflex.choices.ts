import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { REFLEX_TOOLS, REFLEX_OPTIONS, type ChoiceResult } from '../shared/reflex.choices';

const options = REFLEX_TOOLS.map(([id]) => id);
const invalid = 'Use a short example without names, addresses, private paths, credentials or links.';
const blocked = /[\/\\@<>\u0000-\u001f\u007f]|\d{7,}|[a-z0-9_-]{32,}|\b(?:password|secret|token|login|log in|send|erase|pay|purchase|checkout|credit card|order now|delete|remove|submit|buy|publish|transfer|credentials|sign in|authorization|terminal|sudo|ssh|malware|exploit|unlock|disable security|private key)\b/i;
type Vote = { query: string; choice: string; source: 'bimax-explicit-v1'; consent: true; options: string[] };
function valid(query: unknown, choice: unknown): query is string {
  return typeof query === 'string' && query.trim().length >= 4 && query.length <= 180 &&
    !blocked.test(query) && REFLEX_OPTIONS.some(([id]) => id === choice);
}
function checkPath(path: string, dir: boolean): boolean {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (!s) return false;
  if ((dir ? !s.isDirectory() : !s.isFile() || s.size > 4_000_000) ||
      s.uid !== process.getuid?.() || (s.mode & 0o077)) throw new Error('Unexpected local storage');
  return true;
}

/** Only explicit submissions from Settings. No session, file, tool arguments or screenshot collection. */
export function reflexChoices(home: string, input: unknown): ChoiceResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { count: 0, error: invalid };
  const r = input as Record<string, unknown>;
  const dir = join(home, '.bimax-reflex');
  const file = join(dir, 'choices-v1.json');
  const failed = { count: 0, error: 'Local choices unavailable. Check the file permissions.' };
  try {
    const exists = checkPath(dir, true) && checkPath(file, false);
    if (r.action === 'clear' && r.confirmed === true) {
      if (exists) unlinkSync(file);
      return { count: 0 };
    }
    const data = exists ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1, votes: [] };
    if (data?.version !== 1 || !Array.isArray(data.votes) || data.votes.length > 5000 ||
        data.votes.some((v: Vote) => v?.source !== 'bimax-explicit-v1' || v.consent !== true ||
          !valid(v.query, v.choice) || JSON.stringify(v.options) !== JSON.stringify(options))) return failed;
    const votes: Vote[] = data.votes;
    const count = votes.length;
    if (r.action === 'count') return { count };
    if (r.action !== 'save' || r.consent !== true || !valid(r.query, r.choice)) return { count, error: invalid };
    const query = r.query.trim().replace(/\s+/g, ' ');
    const i = votes.findIndex(v => v.query.toLowerCase() === query.toLowerCase());
    if (i === -1 && count >= 5000) return { count, error: 'The local list is full.' };
    votes[i < 0 ? count : i] = { query, choice: String(r.choice), source: 'bimax-explicit-v1', consent: true, options };
    if (!exists) mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!checkPath(dir, true)) return failed;
    const tmp = join(dir, randomUUID() + '.tmp');
    try {
      writeFileSync(tmp, JSON.stringify({ version: 1, votes }), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file);
    } finally {
      try { unlinkSync(tmp); } catch { /* already renamed */ }
    }
    return { count: votes.length };
  } catch { return failed; }
}
