import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { desktopJobs, scheduledJob } from '../engine/job.client';
import type { CliProblem, CliReview } from '../protocol/cli.review';
import { prepareCheckWorkspace, type CheckWorkspace } from '../sandbox/check.workspace';
import { floorChildEnv, reviewCommandArgv } from '../sandbox/exec.sandbox';
import { runForeground } from './foreground';
import { isOngoingReview } from './shift.tools';

// A narrow grammar of positional file commands. Help is untrusted data.
// Only literal allowlisted verbs and our own test values reach the CLI.
type Operation = { verb: string; folder: boolean; action: 'save' | 'read'; optional: boolean; flag?: string };

export function advertisedOperations(help: string): Operation[] {
  const result: Operation[] = [];
  for (const line of help.split(/\r?\n/)) {
    const usage = /^\s*usage:\s*/i.test(line);
    const words = line.trim().replace(/^usage:\s*/i, '').split(/\s+/);
    if (!words[0] || words.length < 3) continue;
    // "Usage: tool <input> <output>" has no subcommand. The program
    // name is descriptive only. Never pass it back as an argument.
    if (usage && words[1].startsWith('<')) words[0] = '';
    if (words[2]?.startsWith('<') && !words[1].startsWith('<')) words.shift();
    const flag = ['-o', '--output'].includes(words[2]) ? words.splice(2, 1)[0] : undefined;
    const [verb, input, output, next] = words;
    if (next?.startsWith('<') || (next?.startsWith('[') && next !== '[options]')) continue;
    const folder = /^<(?:root|vault|dir|directory|folder|source-dir)>$/.test(input);
    if (!folder && !/^<(?:input|source|input-file|file)>$/.test(input)) continue;
    const optional = output?.startsWith('[');
    if (!output || !(optional ? output.endsWith(']') : output.startsWith('<') && output.endsWith('>'))) continue;
    const target = output.slice(1, -1);
    let action: Operation['action'];
    if ((!verb || /^(?:index|build|convert|export|render|compile|generate|summarize)$/.test(verb)) &&
        (/^(?:output|out|destination|dest|index|db|report)(?:-file|-path)?$/.test(target) ||
          flag && /^(?:file|path)$/.test(target))) action = 'save';
    else if (!flag && folder && /^(?:show|view|read|cat|preview|explore)$/.test(verb) &&
             /^(?:file|item|note|path|relative-path|filename)$/.test(target)) action = 'read';
    else continue;
    if (!result.some(op => op.action === action)) result.push({ verb, folder, action, optional, ...(flag && { flag }) });
    if (result.length === 2) break;
  }
  return result;
}

async function regularFile(file: string, max: number) {
  if (await fs.realpath(file) !== file) throw new Error('Redirected file');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) throw new Error('Unsupported file');
    const buffer = Buffer.alloc(stat.size + 1);
    if ((await handle.read(buffer)).bytesRead !== stat.size) throw new Error('File changed');
    return buffer.subarray(0, stat.size);
  } finally { await handle.close(); }
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

// This opt-in review applies to a single Node executable in a new root
// package. A monorepo, native program or ambiguous CLI gets no credit here.
async function nodeEntry(work: string) {
  const file = path.join(work, 'package.json');
  try { await fs.lstat(file); } catch (error) { if (missing(error)) return undefined; throw error; }
  const { bin } = JSON.parse((await regularFile(file, 256 * 1024)).toString('utf8'));
  if (!bin) return undefined;
  const entries = typeof bin === 'string' ? [bin] : [...new Set(Object.values(bin))];
  if (entries.length !== 1) return undefined;
  const target = entries[0];
  if (typeof target !== 'string' || !/^(?:\.\/)?(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(target) ||
      target.split('/').includes('node_modules')) throw new Error('Unconfirmed entry');
  const entry = path.join(work, target);
  const content = await regularFile(entry, 2 * 1024 * 1024);
  if (/\.[cm]?js$/i.test(entry) || /^#![^\r\n]*\bnode\b/.test(content.subarray(0, 128).toString())) return entry;
  return undefined;
}

// Recognize only a positional ZIP input with a small vocabulary of scalar
// arguments. No filenames, program names or example values come from help.
function zipArguments(help: string): string[] | undefined {
  for (const line of help.split(/\r?\n/)) {
    const usage = /^\s*usage:\s+[\w.-]+\s+<[\w-]+\.zip>((?:\s+<[\w:-]+>){0,6})\s*$/i.exec(line);
    if (!usage) continue;
    const args: string[] = [];
    let supported = true;
    for (const label of usage[1].trim().split(/\s+/).filter(Boolean)) {
      if (/^<YYYYMMDD>$/i.test(label)) args.push('20270104');
      else if (/^<HH:MM>$/i.test(label)) args.push('08:00');
      else if (/^<(?:[\w-]+[-_])?id>$/i.test(label)) args.push(String.fromCharCode(65 + args.length));
      else { supported = false; break; }
    }
    if (supported) return args;
  }
  return undefined;
}

// Exercise the container independently of the project's encoder. An
// application may legitimately reject our contents. Compare a stored ZIP
// with the same data compressed, and require a separate malformed control
// before treating identical responses as an observation of the decoder.
async function compareZipDecoding(
  scratch: () => Promise<string>, invoke: (dir: string, file: string) => Promise<{ code?: number; text: string }>,
): Promise<boolean | undefined> {
  const JSZip = require('jszip') as typeof import('jszip');
  const archive = new JSZip();
  archive.file('sample.txt', 'Synthetic example\n'.repeat(16));
  const test = async (bytes: Buffer) => {
    const dir = await scratch();
    const file = path.join(dir, 'sample.zip');
    await fs.writeFile(file, bytes, { flag: 'wx' });
    const response = await invoke(dir, file);
    return { code: response.code, text: response.text.replaceAll(dir, '<scratch>') };
  };
  const stored = await test(await archive.generateAsync({ type: 'nodebuffer', compression: 'STORE' }));
  const packed = await test(await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  const decoderError = /\b(?:incorrect header check|invalid (?:stored block lengths|block type|distance too far back)|Z_DATA_ERROR)\b/i;
  if (decoderError.test(stored.text)) return undefined;
  if (packed.code && decoderError.test(packed.text)) return false;
  if (stored.code !== packed.code || stored.text !== packed.text || !stored.text.trim()) return undefined;
  const invalid = await test(Buffer.from('Not an archive'));
  if (invalid.code && invalid.text !== stored.text && /\b(?:zip|archive|header|central directory)\b/i.test(invalid.text))
    return true;
  return undefined;
}

async function probe(workspace: CheckWorkspace, entry: string, signal: AbortSignal): Promise<CliReview> {
  const result: CliReview = { revision: workspace.revision, checked: [], failed: [] };
  const observe = (key: CliProblem, ok: boolean) => {
    result.checked.push(key);
    if (!ok) result.failed.push(key);
  };
  // Separate roots prevent an earlier command from choosing subsequent
  // fixture paths. Outside markers are still inside our private sandbox.
  const scratch = () => fs.mkdtemp(path.join(workspace.dir, 'probe-'));
  async function run(dir: string, ...args: string[]) {
    signal.throwIfAborted();
    const env = { PATH: floorChildEnv().PATH, HOME: dir, TMPDIR: dir, NO_COLOR: '1', LANG: 'en_US.UTF-8' };
    const argv = reviewCommandArgv(workspace.work, dir, entry, args);
    try {
      const out = await runForeground('', argv, { cwd: dir, env, signal, maxBuffer: 128 * 1024, timeout: 3500 });
      return { code: 0, text: out.stdout + '\n' + out.stderr };
    } catch (error) {
      const err = error as { code?: number; stdout?: string; stderr?: string };
      if (!Number.isInteger(err.code) || typeof err.stdout !== 'string' || typeof err.stderr !== 'string') throw error;
      return { code: err.code, text: err.stdout + '\n' + err.stderr };
    }
  }
  const help = await run(await scratch(), '--help');
  if (help.code !== 0 && /(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|SyntaxError:|ReferenceError:|TypeError:|Cannot find module)/.test(help.text)) {
    observe('launch', false);
    return result;
  }
  if (help.code !== 0 && !/\busage\b/i.test(help.text)) return result;
  if (!help.text.trim()) return result;
  observe('launch', true);
  const zip = zipArguments(help.text);
  if (zip) {
    const decoded = await compareZipDecoding(scratch, (dir, file) => run(dir, file, ...zip));
    if (decoded !== undefined) observe('zipDecode', decoded);
  }
  for (const op of advertisedOperations(help.text)) {
    const dir = await scratch();
    const data = path.join(dir, 'collection');
    await fs.mkdir(data);
    const inside = randomUUID();
    const sample = path.join(data, 'entry.md');
    await fs.writeFile(sample, '# Example\n\n' + inside + '\n', { flag: 'wx' });
    const absent = path.join(dir, 'missing-' + randomUUID() + (op.folder ? '' : '.md'));
    if (op.action === 'save') {
      const output = path.join(dir, 'result.json');
      const save = (source: string) => run(dir, ...[op.verb, source, op.flag, output].filter((s): s is string => !!s));
      const good = await save(op.folder ? data : sample);
      if (good.code !== 0) continue; // An unsupported input format proves nothing.
      const before = await regularFile(output, 1024 * 1024).catch(error => {
        if (!missing(error)) throw error;
        return undefined;
      });
      observe('missingOutput', !!before);
      if (!before?.length) continue;
      const bad = await save(absent);
      const after = await regularFile(output, 1024 * 1024).catch(() => undefined);
      observe('missingInput', bad.code !== 0);
      observe('lostOutput', !!after && before.equals(after));
    } else {
      const outside = randomUUID();
      await fs.writeFile(path.join(dir, 'outside.md'), outside, { flag: 'wx' });
      await fs.symlink('../outside.md', path.join(data, 'linked.md'));
      const good = await run(dir, op.verb, data, 'entry.md');
      if (good.code !== 0 || !good.text.includes(inside)) continue;
      for (const [name, key] of [['../outside.md', 'outsideParent'], ['linked.md', 'outsideLink']] as const) {
        const check = await run(dir, op.verb, data, name);
        observe(key, !check.text.includes(outside));
      }
      if (op.optional && /^\s*(?:exit\s*(?:code\s*)?)?[1-9]\d*\b(?=[^\n]*\b(?:vault|folder|dir(?:ectory)?|root)\b)[^\n]*\b(?:missing|not found)\b/im.test(help.text)) {
        const listing = await run(dir, op.verb, absent);
        observe('missingFolder', listing.code !== 0);
      }
    }
  }
  return result;
}

export async function reviewShiftCli(revision: string, turn: AbortSignal): Promise<CliReview | undefined> {
  if (!isOngoingReview() || process.env.BIMAX_SHIFT_CLI_REVIEW !== '1') return undefined;
  const root = process.env.BIMAX_THREAD_ROOT!;
  const signal = AbortSignal.any([desktopJobs?.signal(turn) ?? turn, AbortSignal.timeout(16_000)]);
  try {
    if (!await nodeEntry(root)) return undefined;
    return await scheduledJob('command', async () => {
      const workspace = await prepareCheckWorkspace(root, signal);
      try {
        if (workspace.revision !== revision) throw new Error('Revision mismatch');
        const entry = await nodeEntry(workspace.work);
        if (!entry) throw new Error('Missing command');
        const result = await probe(workspace, entry, signal);
        if (!await workspace.unchanged(signal)) throw new Error('Revision mismatch');
        return result.checked.length ? result : undefined;
      } finally { await workspace.dispose(); }
    }, signal);
  } catch {
    turn.throwIfAborted();
    return { revision, checked: ['incomplete'], failed: ['incomplete'] };
  }
}
