import type * as ts from 'typescript';
import { loadCompiler } from '../utils/compiler';
import { exampleContrasts } from './check.examples';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { hashFileBytes } from '../memory/file-state-cache';

// Coverage is optional diagnostic data from an untrusted subprocess. Never
// follow paths from a report, or use it to turn a failure into a pass.
async function boundedRead(file: string, budget: number) {
  if (await fs.realpath(file) !== file) throw new Error('Redirected file');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > budget || stat.nlink !== 1) throw new Error('Unsupported file');
    const bytes = Buffer.alloc(stat.size + 1);
    if ((await handle.read(bytes)).bytesRead !== stat.size) throw new Error('File changed');
    return bytes.subarray(0, stat.size);
  } finally { await handle.close(); }
}

interface Range { startOffset: number; endOffset: number; count: number }

// V8 omits a branch range when it ran as often as its parent. A missing
// range in another worker therefore cannot be merged by exact offsets alone.
// Sum execution deltas within each function, so loading a module never
// counts as executing its nested functions.
type Functions = Map<string, Map<number, number>>;
function addExecution(functions: Functions, ranges: Range[]) {
  if (!ranges.length) return false;
  const key = ranges[0].startOffset + ':' + ranges[0].endOffset;
  const deltas = functions.get(key) ?? new Map<number, number>();
  functions.set(key, deltas);
  const parents: Range[] = [];
  for (const range of ranges) {
    const { startOffset, endOffset, count } = range;
    if (![startOffset, endOffset, count].every(Number.isSafeInteger) || startOffset < 0 || endOffset <= startOffset || count < 0) return false;
    while (parents.length && parents.at(-1)!.endOffset <= startOffset) parents.pop();
    const parent = parents.at(-1);
    if (parent ? startOffset < parent.startOffset || endOffset > parent.endOffset : range !== ranges[0]) return false;
    const delta = Number(count > 0) - Number(!!parent?.count);
    deltas.set(startOffset, (deltas.get(startOffset) ?? 0) + delta);
    deltas.set(endOffset, (deltas.get(endOffset) ?? 0) - delta);
    parents.push(range);
  }
  return true;
}

interface ExecutionGap {
  file: string;
  notObserved?: boolean;
  missedRangeStartLines?: number[];
  missedAssertionLines?: number[];
  excerpts?: { line: number; source: string }[];
}

async function measure(dir: string, root: string, edits: ReadonlyMap<string, string>, tests: ReadonlyMap<string, string>, executionRoot: string) {
  const ts = loadCompiler();
  const sources = new Map([...tests, ...edits]);
  const url = (file: string) => pathToFileURL(path.join(executionRoot, path.relative(root, file))).href;
  const ranges = new Map<string, Functions>();
  for (const file of sources.keys()) {
    if (file.startsWith(root + path.sep)) ranges.set(url(file), new Map());
  }
  let budget = 16 * 1024 * 1024;
  let reports = 0;
  const entries = await fs.opendir(dir);
  for await (const entry of entries) {
    if (!/^coverage-\d+-\d+-\d+\.json$/.test(entry.name)) continue;
    if (++reports > 64) return undefined;
    const bytes = await boundedRead(path.join(dir, entry.name), budget);
    budget -= bytes.length;
    for (const script of JSON.parse(bytes.toString('utf8')).result) {
      const seen = ranges.get(script.url);
      if (!seen) continue;
      for (const fn of script.functions) if (!addExecution(seen, fn.ranges)) return undefined;
    }
  }
  if (!reports) return undefined;
  const files: string[] = [];
  const gaps: ExecutionGap[] = [];
  let excerptBudget = 1536;
  for (const [source, hash] of sources) {
    const seen = ranges.get(url(source));
    if (!seen) continue;
    const file = path.relative(root, source);
    const bytes = await boundedRead(source, Math.min(budget, 1024 * 1024));
    budget -= bytes.length;
    if (hashFileBytes(bytes) !== hash) return undefined;
    // An entirely skipped entry produces no ranges, even for assertions.
    // Report absence from this capture only, after validating the revision.
    if (!seen.size) {
      gaps.push({ file, notObserved: true });
      continue;
    }
    const text = bytes.toString('utf8');
    const missed = new Set<number>();
    const intervals: [number, number][] = [];
    for (const deltas of seen.values()) {
      const points = [...deltas.keys()].sort((a, b) => a - b);
      if (points.at(-1)! > text.length) return undefined;
      let running = 0;
      for (let i = 0; i + 1 < points.length; i++) {
        const offset = points[i];
        running += deltas.get(offset)!;
        if (!running) {
          missed.add(offset);
          if (tests.has(source)) intervals.push([offset, points[i + 1]]);
        }
      }
    }
    // A successful wrapper can skip an entire assertion block. Only
    // report zero-count ranges from the exact, already visible test entry.
    // Test execution cannot grant coverage for a production file.
    if (tests.has(source) && intervals.length) {
      const ast = ts.createSourceFile(source, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      intervals.sort(([a], [b]) => a - b);
      let index = 0, until = 0;
      // Call expressions are visited in source order.
      const lines = exampleContrasts().inspect(ast, pos => {
        while (index < intervals.length && intervals[index][0] <= pos) until = Math.max(until, intervals[index++][1]);
        return pos < until;
      });
      if (lines.length) {
        gaps.push({ file, missedAssertionLines: lines });
        continue;
      }
    }
    if (!edits.has(source)) continue;
    if (!missed.size) files.push(file);
    else {
      // V8 offsets are UTF-16 code units. Only expose short snippets from
      // the hash-matched edit, never source or paths supplied by a reporter.
      const lines = new Set<number>();
      const excerpts: ExecutionGap['excerpts'] = [];
      let line = 1, start = 0;
      for (const offset of [...missed].sort((a, b) => a - b)) {
        while (start < offset) if (text[start++] === '\n') line++;
        if (lines.has(line)) continue;
        lines.add(line);
        if (excerptBudget > 0) {
          const from = Math.max(text.lastIndexOf('\n', offset - 1) + 1, offset - 96);
          const source = text.slice(from, from + Math.min(excerptBudget, 180)).split(/\r?\n/, 1)[0].trim();
          if (source) {
            excerpts.push({ line, source });
            excerptBudget -= source.length;
          }
        }
        if (lines.size >= 12) break;
      }
      gaps.push({ file, missedRangeStartLines: [...lines], ...(excerpts.length && { excerpts }) });
    }
  }
  return { files, gaps };
}

// Reuse Isolated's private writable scratch space. No sandbox exceptions,
// injected scripts, changes to the approved command or additional executions.
export async function startCheckCoverage(root: string, edits: ReadonlyMap<string, string>,
  tests: ReadonlyMap<string, string> = new Map(), executionRoot = root) {
  if (!edits.size || edits.size > 96 || process.env.BIMAX_ISOLATED_PROJECT !== '1' || root !== process.env.BIMAX_THREAD_ROOT) return undefined;
  const scratch = path.join(path.dirname(root), 'scratch');
  try {
    if (await fs.realpath(scratch) !== scratch) return undefined;
    const dir = await fs.mkdtemp(path.join(scratch, 'coverage-'));
    return {
      dir,
      read: () => measure(dir, root, edits, tests, executionRoot).catch(() => undefined),
      dispose: async () => {
        try {
          if (await fs.realpath(dir) === dir) await fs.rm(dir, { recursive: true, force: true });
        } catch { /* Scratch cleanup never changes the check result. */ }
      },
    };
  } catch { return undefined; }
}
