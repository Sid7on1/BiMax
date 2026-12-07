import { constants, realpathSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { repositoryTaskIntent } from '../protocol/turn.evidence';

const sourcePath = /(?:^|[\s`"'(])((?:\.\/)?[\w.-]+(?:\/[\w.-]+)*\.(?:[cm]?[jt]sx?|py|go|rs|java|swift))(?=$|[\s`"'),:;]|\.(?:\s|$))/gi;
const readRestriction = /\b(?:avoid|never|do not|don['’]t)\s+(?:read|open|inspect|access|look at)\b/i;
const nodeCheck = /\b(?:run|rerun|execute)\s+(?:exactly\s+)?`?node\s+(?:(--test)\s+)?((?:\.\/)?[\w.-]+(?:\/[\w.-]+)*\.[cm]?js)(?=$|[\s`,;]|\.(?:\s|$))/i;
const testFile = /(?:^|[./-])(?:tests?|spec|check)(?=[./-])/i;
const maxWrapperBytes = 12 * 1024;

export function allowsRepairPreloads(prompt: string): boolean {
  return !readRestriction.test(prompt);
}

function projectFile(root: string, file: string): string | undefined {
  if (file.split('/').includes('..')) return undefined;
  try {
    const full = path.resolve(root, file);
    const target = realpathSync(full);
    if (target === full && target.startsWith(root + path.sep) && statSync(target).isFile()) return target;
  } catch { /* Only present regular files count as repair evidence. */ }
  return undefined;
}

/** Explicit repair with an existing in-project source path and a named verification step. */
export function focusedRepairFiles(prompt: string, cwd: string): string[] {
  const { repair, verify } = repositoryTaskIntent(prompt);
  if (!repair || !verify || !allowsRepairPreloads(prompt)) return [];
  const [request] = prompt.split(/[.!?]\s+|\n|\b(?:preserve|except|without|leave|avoid|never|do not|don['’]t)\b/i, 1);
  let root: string;
  try { root = realpathSync(cwd); } catch { return []; }
  const files = new Set<string>();
  for (const [, match] of request.matchAll(sourcePath)) {
    const file = match.replace(/^\.\//, '');
    if (!/^(?:verify|test|check)\.[cm]?js$/.test(file) && projectFile(root, file)) files.add(file);
  }
  return [...files];
}

/** Read the named check and its literal Node test inputs without executing the wrapper. */
export async function focusedRepairChecks(prompt: string, cwd: string): Promise<string[]> {
  const check = nodeCheck.exec(prompt);
  if (!check || !allowsRepairPreloads(prompt)) return [];
  const [, directTest, entry] = check;
  const file = entry.replace(/^\.\//, '');
  let root: string;
  try { root = realpathSync(cwd); } catch { return []; }
  const target = projectFile(root, file);
  if (!target) return [];
  if (directTest) return [file];
  try {
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let source: string;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > maxWrapperBytes) return [];
      const bytes = Buffer.alloc(maxWrapperBytes + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead > maxWrapperBytes) return [];
      source = bytes.toString('utf8', 0, bytesRead);
    } finally { await handle.close(); }

    // Accept literal argument arrays passed straight to the Node process. Dynamic paths and
    // unfamiliar runners remain ordinary model-directed reads.
    const files = new Set([file]);
    for (const [, name, body] of source.matchAll(/\bconst\s+(\w+)\s*=\s*\[([^\]]{1,2048})\]/g)) {
      if (!new RegExp(`\\bspawn(?:Sync)?\\(\\s*process\\.execPath\\s*,\\s*${name}\\s*[,)]`).test(source)) continue;
      const args = body.trim().replace(/,$/, '').split(',').map(arg => /^(['"])([\w./=-]+)\1$/.exec(arg.trim())?.[2]);
      if (args[0] !== '--test' || args.some(arg => arg === undefined)) continue;
      for (const arg of args) {
        if (!arg || arg.startsWith('-') || !testFile.test(arg) || !/\.[cm]?js$/.test(arg)) continue;
        const relative = arg.replace(/^\.\//, '');
        if (projectFile(root, relative)) files.add(relative);
        if (files.size === 3) return [...files];
      }
    }
    return [...files];
  } catch { return []; }
}
