import { constants, realpathSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';

const readRestriction = /\b(?:avoid|never|do not|don['’]t)\s+(?:read|open|inspect|access|look at)\b/i;
const nodeCheck = /\b(?:run|rerun|execute)\s+(?:exactly\s+)?`?node\s+(?:(--test)\s+)?((?:\.\/)?[\w.-]+(?:\/[\w.-]+)*\.[cm]?js)(?=$|[\s`,;]|\.(?:\s|$))/i;
const testFile = /(?:^|[./-])(?:tests?|spec|check)(?=[./-])/i;
const maxPreloadBytes = 12 * 1024;

export function allowsRepairPreloads(prompt: string): boolean {
  return !readRestriction.test(prompt);
}

const sourceExtension = /\.(?:[cm]?[jt]sx?|py|go|rs|swift|java|kt|rb|php|cpp|c|h|cs|css|html|vue|svelte)\b/i;
const fileScope = /\b(?:edit|change|modify|update|touch) (?:only (?:that|this|the) file|(?:that|this|the) file only)\b/i;
const fileTools = /\b(?:with|using|use) (?:only )?(?:the )?file tools\b/i;
const skipShell = /\b(?:no|without|do not use|don't use) (?:the )?shell\b/i;
const skipTests = /\b(?:no tests|skip (?:the )?tests|without running tests|(?:do not|don't|never) (?:use (?:the )?shell(?: commands)? (?:or|and) )?run (?:any )?tests)\b/i;

/** Restrict the available tools only for explicit file-only modifications.
 * This never preloads a file or grants permission to edit one. */
export function requestsFileEditsOnly(prompt: string): boolean {
  if (prompt.length > 4000 || /(?:\x60{3}|^\s*>)/m.test(prompt)) return false;
  const text = prompt.replace(/’/g, "'").replace(/\s+/g, ' ');
  return fileTools.test(text) && /\b(?:edit|change|modify|update|touch) only\b|\bonly (?:edit|change|modify|update|touch)\b/i.test(text)
    && /\b(?:no commands|do not run commands|don't run commands)\b/i.test(text)
    && !/\b(?:except|plan first|before editing|instead|then run|for now|first step)\b/i.test(text);
}

// An explanation can mention an already-scheduled callback or an existing
// test while claiming an edit. Only a statement about the requested change
// being unnecessary should suppress a missing-edit correction.
export function declinesFileEdit(reply: string): boolean {
  const text = reply.replace(/[\x60*_]/g, '').replace(/’/g, "'").replace(/\s+/g, ' ');
  return /\b(?:cannot|can't|unable|could not|won't|blocked|denied|permission|clarify)\b/i.test(text)
    || /\b(?:no (?:further )?(?:edits?|changes?|modifications?) (?:(?:are|is|were|was) )?(?:needed|required|necessary)|no need to (?:edit|change|modify))\b/i.test(text)
    || /\balready (?:fixed|resolved|implemented|up to date|in place|correct|exists?|works?|satisfies|meets|matches|handles|does (?:this|that))\b/i.test(text);
}

// A path mention is not a scope. Require an explicit one-file change and
// file-only execution. Ambiguous requests keep normal discovery and checks.
export function singleFileEdit(prompt: string, cwd: string): string | undefined {
  if (prompt.length > 2400 || !allowsRepairPreloads(prompt) ||
      /\b(?:plan first|before editing|read.only|without (?:editing|reading)|(?:never|do not|don['’]t) (?:edit|change|modify)|review only|other files|previous|saved notes|project memory)\b/i.test(prompt))
    return undefined;
  const text = prompt.trim().replace(/’/g, "'").replace(/\s+/g, ' ');
  if (!skipTests.test(text) || !(fileTools.test(text) || skipShell.test(text))) return undefined;
  const start = /^(?:please )?(in|edit|change|update|modify|fix) (only )?[`'"]?((?:[\w-]+\/)*[\w-][\w.-]*\.[a-z0-9]+)[`'"]?(?=[,.: ]|$)/i.exec(text);
  if (!start) return undefined;
  const [, verb, only, file] = start;
  if (!only && !fileScope.test(text)) return undefined;
  if (verb.toLowerCase() === 'in' && !/\b(?:fix|edit|add|change|modify|update|implement|remove|replace|refactor)\b/i.test(text)) return undefined;
  // Limit preloads to one small source file within this checkout.
  const rest = text.slice(start[0].length);
  if (!sourceExtension.test(file.slice(file.lastIndexOf('.'))) || /[/\\]/.test(rest) || sourceExtension.test(rest)) return undefined;
  const target = projectFile(cwd, file);
  if (!target) return undefined;
  try {
    const stat = statSync(target);
    if (stat.nlink === 1 && stat.size > 0 && stat.size <= maxPreloadBytes) return file;
  } catch { /* Changed during selection. */ }
  return undefined;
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
      if (!stat.isFile() || stat.size > maxPreloadBytes) return [];
      const bytes = Buffer.alloc(maxPreloadBytes + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead > maxPreloadBytes) return [];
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
