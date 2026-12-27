import { writeRevision, approvalCurrent, publishApproved, readWriteTarget } from '../exact.patch';
import { focusedPreview } from '../read.preview';
import * as fs from 'fs/promises';
import * as path from 'path';
import { evidenceLimits } from '../../context/evidence.limits';
import { createReadStream } from 'node:fs';
import { resolvePath, workspaceWriteBlock } from '../path.util';
import { DEFAULT_IGNORE_DIRS } from '../../utils/fsWalk';
import * as crypto from 'crypto';
import { IGovernor } from '../../core/interfaces';
import { buildTool } from '../tool.factory';
import { backupFile, unifiedDiff, compactDiff, capDiff } from '../../engine/fileEditor';
import { checkEditSyntax, shieldEdit } from '../syntax.check';
import { compareModuleExports, withExportSummary } from '../../review/module.exports';
import { requestDiffApproval } from '../../engine/diffApproval';
import { checkBlastRadius } from '../../engine/blastGate';
import { sliceLineRange } from '../file-range';
import { detectCorruptWrite } from '../write-guard';
import { fileStateCache, statStamp, hashFileBytes, hashFileText } from '../../memory/file-state-cache';
import { noteShiftWrite } from '../shift.files';
import { globalTransactionManager } from '../../core/transaction.manager';
import { outcomeOk, outcomeError, outcomeRejected, type TypedOutcome } from '../outcome';
import { type batchSlots, runWithConcurrencyLimit } from '../../core/tool.schedule';
import { moveToBin, movedToBinText } from '../thread.bin';
import { pathIsAbsent } from '../../outcome/completion.check';
import { recordTrash } from '../thread.journal';
import { reportEditExcerpt, type EditEvidenceSink } from '../edit.evidence';

const MAX_FILE_BYTES = 100 * 1024;
const PREVIEW_LINES = 100;
const PREVIEW_CHARS = 16_000;

// Bound the working set even for single-line bundles. Keep hashing the original bytes
// when an exact excerpt needs edit evidence, without retaining the rest or copying it to disk.
async function readLargeExcerpt(file: string, start: number, end: number, numbered: boolean,
  context?: EditEvidenceSink & { signal?: AbortSignal; previewTerms?: () => ReadonlySet<string>; groupLimit?: number }) {
  // The stream already visits every byte to hash the file. A grouped preview
  // may select exact later lines, but only from a bounded, complete snapshot.
  let snapshot: Buffer[] | undefined = context?.groupLimit && context.previewTerms && !numbered ? [] : undefined;
  let bytes = 0;
  const hash = context?.reportEditEvidence ? crypto.createHash('sha256') : undefined;
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let line = 1;
  let text = '';
  let clipped = false;
  let done = false;
  let atLineStart = true;
  for await (const chunk of createReadStream(file, { signal: context?.signal })) {
    hash?.update(chunk);
    if (snapshot) {
      bytes += chunk.length;
      if (bytes > MAX_FILE_BYTES) snapshot = undefined;
      else snapshot.push(chunk);
    }
    if (done) continue;
    const part = decoder.decode(chunk, { stream: true });
    let cursor = 0;
    while (cursor < part.length) {
      const newline = part.indexOf('\n', cursor);
      const stop = newline === -1 ? part.length : newline;
      if (line >= start) {
        const prefix = numbered && atLineStart ? `${line}: ` : '';
        const row = prefix + part.slice(cursor, stop);
        if (text.length + row.length > PREVIEW_CHARS) {
          text += row.slice(0, PREVIEW_CHARS - text.length);
          clipped = true;
          break;
        }
        text += row;
      }
      atLineStart = newline !== -1;
      if (!atLineStart) break;
      if (line === end) { done = true; break; }
      if (line >= start) text += '\n';
      line++;
      cursor = newline + 1;
    }
    if (clipped || (done && !hash)) break;
  }
  if (start <= end && start > line) return emptyRange(start, line);
  if (start > Math.min(end, line)) return outcomeError('invalid_args', `Error: startLine (${start}) cannot be greater than endLine (${Math.min(end, line)}).`);
  if (clipped) return text + '\n[Preview clipped. Use a narrower line range or GrepTool to locate specific text.]';
  if (!done) text += decoder.decode();
  if (numbered && !done && atLineStart) text += `${line}: `;
  const fileHash = hash?.digest('hex');
  if (snapshot && fileHash && context?.groupLimit && context.previewTerms) {
    const limit = Math.min(text.length, context.groupLimit - 64);
    const focus = focusedPreview(Buffer.concat(snapshot).toString('utf8'), limit, context.previewTerms());
    if (focus) {
      await reportEditExcerpt(context, file, fileHash, focus.head, 1);
      for (const part of focus.excerpts) await reportEditExcerpt(context, file, fileHash, part.text, part.firstLine);
      return renderPreview(focus);
    }
  }
  await reportEditExcerpt(context, file, fileHash, numbered ? text.replace(/^\d+: /gm, '') : text, start);
  return numbered ? text : `[Large file: showing lines 1–${line}. Use startLine/endLine to read more.]\n\n${text}`;
}

function renderPreview(focus: NonNullable<ReturnType<typeof focusedPreview>>): string {
  const next = focus.head.split('\n').length;
  return focus.head + '[Preview only. Continue at line ' + next + '.]' + focus.excerpts.map(e => e.display).join('');
}

/** Whitespace-delimited count, matching the familiar `wc -w` behavior. */
export function countWords(content: string, excludeTitle = false): number {
  let counted = content;
  if (excludeTitle) {
    const lines = content.split(/\r?\n/);
    const titleLine = lines.findIndex(line => line.trim().length > 0);
    // A one-line story is not a title. Never erase the entire draft from the count.
    if (titleLine >= 0 && lines.slice(titleLine + 1).some(line => line.trim())) {
      counted = lines.slice(titleLine + 1).join('\n');
    }
  }
  const trimmed = counted.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

// Keep this inside ReadFileTool's scope and approval checks. Generated data
// is untrusted, never executed, cached as source or usable as an edit receipt.
// Recognize a direct string child of a host element in a JSX runtime call.
// No inference from the prop name alone, a custom component, a transform
// (e.g. markdown(value)) or a renderer that passes dangerouslySetInnerHTML.
function textChild(fragment: string, prop: string): string | undefined {
  const decoded = fragment.replace(/\\"/g, '"');
  const call = /\bjsxs?\)?\(\s*["']([a-z][a-z0-9]*)["']\s*,\s*\{\s*(?:className\s*:\s*["'][\w -]+["']\s*,\s*)?children\s*:\s*[\w$]+\.([\w$]+)\s*(?:(?:\|\||\?\?)\s*("[^"\\\r\n]*"|'[^'\\\r\n]*')\s*)?\}\s*\)/.exec(decoded);
  if (!call || call[2] !== prop) return undefined;
  return prop + ' → <' + call[1] + '> text child' + (call[3] ? ', fallback ' + call[3] : '') +
    '. Strings render as literal text here, including any HTML tags or Markdown markers.';
}

async function generatedReferences(file: string, size: number, route: { hint: string; props: string[] }, signal?: AbortSignal) {
  const limit = 2 * 1024 * 1024;
  if (!size) return route.hint;
  const parts: string[] = [];
  for await (const chunk of createReadStream(file, { encoding: 'utf8', start: 0, end: limit - 1, signal })) parts.push(chunk);
  const content = parts.join('');
  const matches: string[] = [];
  const rendering = new Set<string>();
  for (const prop of route.props) {
    if (!/^[a-zA-Z_]\w{0,63}$/.test(prop)) continue;
    const access = new RegExp('[\\w$)\\]]\\.' + prop + '(?![\\w$])', 'g');
    for (const match of content.matchAll(access)) {
      const i = match.index!;
      const snippet = content.slice(Math.max(0, i - 74), i + prop.length + 90).trim();
      const detail = textChild(snippet, prop);
      if (detail) rendering.add(detail);
      if (!matches.includes(snippet)) matches.push(snippet);
      if (matches.length === 3) break;
    }
    if (matches.length === 3) break;
  }
  return matches.length ? [route.hint, ...rendering, 'Generated property references (excerpts):', matches.join('\n…\n')].join('\n') : route.hint;
}

// Share only the bytes of an in-flight, same-revision read. Every caller
// independently passes the guards, chooses its range and reports evidence.
async function readSnapshot(file: string, stamp: string, signal?: AbortSignal, pending?: Map<string, Promise<Buffer>>) {
  if (!pending) return fs.readFile(file, { signal });
  const key = file + '\0' + stamp;
  const current = pending.get(key);
  if (current) return current;
  const read = fs.readFile(file, { signal });
  pending.set(key, read);
  try { return await read; }
  finally { pending.delete(key); }
}

// A valid range can be empty, including in just one member of a group.
// Return its actual bound and no excerpt. Never substitute another range.
function emptyRange(start: number, lines: number): string {
  return '[No lines from ' + start + '. File ends at line ' + lines + '.]';
}

// Recover from a guessed path using only names already visible to this turn.
// A hint never reads another file, produces edit evidence or counts as success.
export function missingReadHint(file: string, previous: Iterable<string>): string {
  const target = path.parse(file);
  const candidates = new Set<string>();
  for (const seen of previous) {
    if (seen === file || !/^[\w@./+-]{1,180}$/.test(seen)) continue;
    const name = path.parse(seen);
    if (name.base === target.base || (name.dir === target.dir && name.name === target.name))
      candidates.add(seen);
    if (candidates.size === 3) break;
  }
  return candidates.size ? ' Previously listed paths: ' + [...candidates].join(', ') + '.'
    : ' List the parent directory or search by filename before retrying.';
}

// A folder selected while exploring needs only immediate names. Bound
// enumeration as well as output, even for huge or mostly ignored folders.
// Never follow child links, cache this as source or issue edit evidence.
async function directoryPreview(folder: string, cwd: string, signal?: AbortSignal) {
  const root = path.relative(cwd, folder) || '.';
  const names: string[] = [];
  let scanned = 0, remaining = 1600, partial = false;
  signal?.throwIfAborted();
  for await (const entry of await fs.opendir(folder)) {
    signal?.throwIfAborted();
    if (++scanned > 192 || names.length >= 64) { partial = true; break; }
    if ((!entry.isFile() && !entry.isDirectory()) ||
        (entry.isDirectory() && DEFAULT_IGNORE_DIRS.has(entry.name)) || entry.name === '.DS_Store') continue;
    const name = path.join(root, entry.name) + (entry.isDirectory() ? '/' : '');
    const line = /[\r\n]/.test(name) ? JSON.stringify(name) : name;
    remaining -= line.length + 1;
    if (remaining < 0) { partial = true; break; }
    names.push(line);
  }
  const header = '[Directory ' + JSON.stringify(root) + '. Immediate names only. No file contents read.]';
  names.sort();
  if (partial) names.push('[Partial listing. Use GlobTool to narrow the search.]');
  else if (!names.length) names.push(scanned ? '[No visible files or folders.]' : '[Empty directory.]');
  return [header, ...names].join('\n');
}

const singleFileReader = (governor: IGovernor) => buildTool({
  name: 'ReadFileTool',
  description: 'Read up to four small files together. A range applies to each. Omit bounds for the start or end, subject to preview limits. Prefer original source to generated output. Use GlobTool to explore folders.',
  isDestructive: false, // Read-only
  workflowReadOnly: true,
  isConcurrencySafe: true,
  schema: {
    type: 'object',
    properties: {
      path: {
        type: 'string', minLength: 1,
        description: 'Absolute path or relative to the working directory.'
      },
      relatedPaths: {
        type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 11,
        description: 'Additional files to read with the same optional bounded range.'
      },
      startLine: {
        type: 'number',
        description: 'First line (1-based).'
      },
      endLine: {
        type: 'number',
        description: 'Last line (1-based).'
      }
    },
    required: ['path']
  },
  execute: async (args: any, context?: any) => {
    try {
      const currentCwd = context?.cwd || process.cwd();
      if (typeof args?.path !== 'string' || !args.path.trim()) return outcomeError('invalid_args', 'A file path is required.');
      const fullPath = resolvePath(args.path, currentCwd);

      // Only the engine's repository review supplies this reader. Each file
      // still goes through the ordinary thread scope, governor and hooks.
      if (context?.reviewSnapshot) return outcomeOk(await context.reviewSnapshot(fullPath));

      if (context?.workflowEvidence) {
        // Evidence must describe the returned bytes, not an mtime-cache entry from an older read.
        const rawContent = await context.workflowEvidence.readFile(fullPath);
        if (args.startLine === undefined && args.endLine === undefined) return rawContent;
        const { text, error } = sliceLineRange(rawContent, args.startLine, args.endLine);
        if (error && args.startLine && (args.endLine === undefined || args.startLine <= args.endLine))
          return emptyRange(args.startLine, rawContent.split('\n').length);
        if (error) return outcomeError('invalid_args', `Error: ${error}`);
        return text ?? rawContent;
      }

      // Stat once for the cache lookup and stale detection. The stamp adds size and ctime to mtime, so
      // a rewrite that put the old mtime back is not served from the cache (record 47, A01).
      const fileStat = await fileStateCache.getStat(fullPath);
      if (fileStat === null) return outcomeError('not_found', `Error: File not found at ${args.path}.${missingReadHint(args.path, context?.listedPaths?.() ?? [])}`);
      if (fileStat.isDirectory()) {
        if (args.startLine !== undefined || args.endLine !== undefined || context?.generatedRead || context?.workflowReuse)
          return outcomeError('invalid_args', 'A file is required for this read. Use GlobTool to list the directory.');
        const text = await directoryPreview(fullPath, currentCwd, context?.signal);
        return outcomeOk(text, { listedDirectories: [args.path] });
      }
      if (context?.generatedRead) {
        const route = context.generatedRead;
        const stamp = statStamp(fileStat);
        const cached = route.references.get(fullPath);
        if (cached?.stamp === stamp) return cached.text;
        if (!route.props.length) return route.hint;
        const text = await generatedReferences(fullPath, fileStat.size, route, context.signal);
        if (route.references.size < 4) route.references.set(fullPath, { stamp, text });
        return text;
      }
      const mtime = fileStat.mtimeMs;
      const stamp = statStamp(fileStat);

      const ranged = args.startLine !== undefined || args.endLine !== undefined;
      // Cache keys reserve offset 0 for an unnumbered full read.
      const startLine = ranged ? Math.max(1, Math.floor(args.startLine || 1)) : undefined;
      const endLine = args.endLine ? Math.floor(args.endLine) : undefined;
      const preview = evidenceLimits.preview;
      if (fileStat.size > MAX_FILE_BYTES || (context?.compactReads && !ranged && fileStat.size > preview)) {
        return await readLargeExcerpt(fullPath, startLine ?? 1, ranged ? endLine ?? Infinity : PREVIEW_LINES, ranged, context);
      }

      // Derive new ranges from the same stamped snapshot. Never slice a preview or
      // treat the number of cache hits as proof that an earlier read is still in context.
      if (ranged) {
        const cached = fileStateCache.snapshot(fullPath, mtime, stamp, startLine, endLine);
        if (cached) {
          await reportEditExcerpt(context, fullPath, cached.fileHash, cached.content.replace(/^\d+: /gm, ''), startLine);
          return cached.content;
        }
      }
      // Staggered ranges in one read-only batch can reuse the same decode
      // after the in-flight read settles. Authorize and stat each call first.
      const snapshots: Map<string, { content: string; fileHash: string }> | undefined = context?.batchSnapshots;
      const key = fullPath + '\0' + stamp;
      let snapshot = fileStateCache.snapshot(fullPath, mtime, stamp) ?? snapshots?.get(key);
      if (!snapshot) {
        const bytes = await readSnapshot(fullPath, stamp, context?.signal, context?.pendingReads);
        snapshot = { content: bytes.toString('utf8'), fileHash: hashFileBytes(bytes) };
        if (ranged && snapshots && snapshots.size < 8 && bytes.length <= 256 * 1024) snapshots.set(key, snapshot);
        if (!ranged) fileStateCache.set(fullPath, mtime, snapshot.content, undefined, undefined, { stamp, fileHash: snapshot.fileHash });
      }
      const { content, fileHash } = snapshot;
      if (!ranged) {
        await reportEditExcerpt(context, fullPath, fileHash, content);
        return content;
      }
      const { text, error } = sliceLineRange(content, startLine, endLine);
      if (error && startLine && (endLine === undefined || startLine <= endLine)) return emptyRange(startLine, content.split('\n').length);
      if (error) return outcomeError('invalid_args', `Error: ${error}`);
      const sliced = text ?? '';
      fileStateCache.set(fullPath, mtime, sliced, startLine, endLine, { stamp, fileHash });
      await reportEditExcerpt(context, fullPath, fileHash, sliced.replace(/^\d+: /gm, ''), startLine);
      return sliced;
    } catch (e: any) {
      if (e.code === 'EISDIR') {
        return outcomeError('invalid_args', 'This path is a directory. List its contents to choose a file.');
      }
      if (e.code === 'ENOENT') {
        return outcomeError('not_found', `Error: File not found at ${args.path}.${missingReadHint(args.path, context?.listedPaths?.() ?? [])}`);
      }
      throw e;
    }
  }
}, governor);

// A provider may emit only one call per round. Run each member through the
// regular tool (including scope, governor, and hooks) under the batch budget.
export function createReadFileTool(governor: IGovernor) {
  const single = singleFileReader(governor);
  return {
    ...single,
    async execute(args: any, context?: any) {
      if (args?.relatedPaths === undefined) return single.execute(args, context);
      const reject = (message: string) => {
        const outcome = outcomeError('invalid_args', message);
        context?.reportOutcome?.(outcome);
        return outcome.text;
      };
      if (!Array.isArray(args.relatedPaths) || args.relatedPaths.length > 11 ||
          context?.workflowEvidence || context?.workflowReuse)
        return reject('Read up to four small files together. Use individual calls for workflow reads.');
      const { startLine = args.endLine === undefined ? undefined : 1, endLine } = args;
      const ranged = startLine !== undefined;
      if (ranged && (!Number.isSafeInteger(startLine) || startLine < 1 ||
          (endLine !== undefined && (!Number.isSafeInteger(endLine) || endLine < startLine))))
        return reject('Use positive line numbers in ascending order for grouped excerpts.');
      const files = [args.path, ...args.relatedPaths];
      if (files.some(f => typeof f !== 'string' || !f.trim() || f.length > 1024 || /[\r\n\0]/.test(f)) ||
          new Set(files.map(f => resolvePath(f, context?.cwd || process.cwd()))).size !== files.length)
        return reject('Supply distinct file paths.');
      // Share the selected preview ceiling across all files, including line numbers.
      const groupBudget = (ranged ? 24_000 : Math.min(4, files.length) * 6_000);
      const limit = Math.floor(groupBudget / files.length);
      let blocked = false;
      const stopped = () => blocked || context?.signal?.aborted || context?.stopReads?.();
      const read = async (file: string) => {
        context?.signal?.throwIfAborted();
        const guide = await context?.inspectRelatedRead?.(file);
        const excerpts: import('../edit.evidence').EditEvidence[] = [];
        let outcome: TypedOutcome | undefined;
        const value = guide ?? await single.execute({ path: file, ...(ranged && { startLine, endLine }) }, {
          ...context,
          groupLimit: context?.compactReads && !ranged ? limit : undefined,
          reportOutcome: (result: TypedOutcome) => {
            outcome = result;
            if (result.status === 'blocked' || result.status === 'rejected') blocked = true;
          },
          reportEditEvidence: (excerpt: import('../edit.evidence').EditEvidence) => excerpts.push(excerpt),
        });
        const content = String(value);
        return { outcome, excerpts, content };
      };
      // Recover oversized provider batches without expanding concurrency or preview limits.
      const chunk = (paths: string[]) => runWithConcurrencyLimit(paths, context?.readConcurrency ?? 1, file => {
        if (!context?.runInSlot) return read(file);
        const run: ReturnType<typeof batchSlots> = context.runInSlot;
        return run(async () => {
          try { return await read(file); }
          catch (error) { blocked = true; throw error; }
        }, stopped);
      }, stopped);
      const results = await chunk(files.slice(0, 4));
      for (let i = 4; i < files.length; i += 4) {
        results.push(...await chunk(files.slice(i, i + 4)));
      }
      context?.signal?.throwIfAborted();
      // Preserve model order even when the last file finished first. A later
      // missing file must never hide an earlier denial or authorize an edit.
      const failures = results.flatMap(r => r?.outcome && r.outcome.status !== 'ok' ? [r.outcome] : []);
      const failure = failures.find(o => o.status === 'blocked' || o.status === 'rejected') ??
        (results.includes(undefined) ? outcomeError('interrupted', 'Related read interrupted.') : undefined) ??
        failures.find(o => o.errorClass !== 'not_found') ?? failures[0];
      if (failure) context?.reportOutcome?.(failure);
      // If the whole group fits in one smart preview, a fixed per-file
      // slice only forces another lookup. Keep the explicit range limits.
      const fits = context?.compactReads && !ranged && !failure && results.reduce(
        (size, result, i) => size + files[i].length + 12 + (result?.content.length ?? 0), 0) <= PREVIEW_CHARS;
      // An explicit group may include a short companion and a longer
      // excerpt. Redistribute unused slots within the selected group budget so
      // a short file need not force another round for an already-read tail.
      const limits = files.map(() => limit);
      if (!fits && !failure && context?.compactReads) {
        let remaining = groupBudget;
        const sizes = results.map((r, i) => ({ i, size: r!.content.length })).sort((a, b) => a.size - b.size);
        for (const [rank, { i, size }] of sizes.entries()) {
          // Only spend spare space when it completes the requested view.
          if (size <= Math.floor(remaining / (sizes.length - rank))) limits[i] = size;
          remaining -= Math.min(size, limits[i]);
        }
      }
      const sections = results.map((result, index) => {
        const header = '--- ' + files[index] + ' ---\n';
        if (!result) return header + '[Read skipped]';
        const { content, excerpts } = result;
        const limited = !fits && content.length > limits[index];
        if (limited && !failure && !ranged && context?.compactReads && context.previewTerms &&
            excerpts.length === 1 && excerpts[0].text === content) {
          const focus = focusedPreview(content, limits[index], context.previewTerms(), true);
          if (focus) {
            context.reportEditEvidence?.({ ...excerpts[0], text: focus.head, firstLine: 1 });
            for (const { text, firstLine } of focus.excerpts)
              context.reportEditEvidence?.({ ...excerpts[0], text, firstLine });
            return header + renderPreview(focus);
          }
        }
        const shown = limited ? content.slice(0, limits[index]) : content;
        if (!failure || failure.errorClass === 'not_found') for (const excerpt of excerpts) {
          const visible = ranged ? shown.replace(/^\d+: /gm, '') : shown;
          if (visible.includes(excerpt.text)) context?.reportEditEvidence?.(excerpt);
          else if (limited && visible && excerpt.text.startsWith(visible)) context?.reportEditEvidence?.({ ...excerpt, text: visible });
        }
        if (!limited) return header + shown;
        if (result.outcome?.listedDirectories) return header + shown + '\n[Partial directory listing.]';
        const preview = !ranged && shown.startsWith('[Large file:') ? shown.slice(shown.indexOf('\n\n') + 2) : shown;
        const next = (startLine ?? 1) + preview.split('\n').length - 1;
        return header + shown + '\n[Preview only. Last line may be partial. Continue at line ' + next + '.]';
      }).join('\n\n');
      if (failure?.errorClass === 'not_found' && failures.length < files.length) {
        const missing = results.flatMap((r, i) => r?.outcome?.errorClass === 'not_found' ? [files[i]] : []);
        return '[Partial read. Missing: ' + missing.join(', ') + '. Other results follow.]\n' + sections;
      }
      const listedDirectories = results.flatMap(r => r?.outcome?.listedDirectories ?? []);
      if (!failure && listedDirectories.length) context?.reportOutcome?.(outcomeOk(sections, { listedDirectories }));
      return sections;
    },
  };
}

export const createWriteFileTool = (governor: IGovernor) => buildTool({
  name: 'WriteFileTool',
  writeRevision,
  description: `Creates a new file, or fully replaces an existing one. To CHANGE part of an existing file, use EditFileTool instead — this tool always writes the complete content.

Use this tool to write new code, config files, or artifacts. It is significantly faster, safer, and more reliable than attempting to use \`echo\` or \`cat <<EOF\` via the BashTool.

# Instructions
- **Supports \`~/Desktop/...\` paths** — home directory is automatically resolved.
- **Directory Creation:** If the parent directories do not exist, the tool will automatically create them for you.
- **Do NOT create empty directories:** Do NOT use this tool if you only want to create a new folder/directory. This tool creates FILES. If you need to create an empty directory, use \`BashTool\` with \`mkdir\`.
- **Overwriting:** Writing to an existing file replaces it (a backup is kept for \`/undo\`). You do NOT need to pass anything special to overwrite.
- **Do NOT silently clobber:** When the user asks you to CREATE or ADD a *new* document (a story, note, draft, script, etc.) and a file already exists at the path you'd choose, pick a non-colliding name instead (e.g. \`story.txt\` → \`story-2.txt\`) rather than overwriting — an overwrite destroys their existing file. Overwrite an existing file only when the user clearly means to update/replace *that specific* file (e.g. "fix the bug in X", "rewrite X"). When unsure whether a destination exists, list the directory first.
- **Modifying existing code:** Do NOT rewrite a whole file to change part of it. Use \`EditFileTool\` for a surgical oldString→newString replacement — it is safer and avoids accidentally dropping newlines. A full-file overwrite that collapses a multi-line file to one line will be REFUSED.
- **Multi-line content:** Always emit real newline characters between lines. Never flatten code onto a single line.
- **Exact word counts:** When the user requests an exact length for prose, ALWAYS pass \`expectedWords\`. If the document starts with a title that should not count toward the requested story/article length, also pass \`excludeTitleFromWordCount: true\`. The tool validates the draft before touching disk, so revise a rejected draft instead of creating and then overwriting an approximate one.
- **Validation:** After writing a complex script or TypeScript file, immediately use the \`BashTool\` to run a syntax check (e.g., \`npx tsc --noEmit\`) to verify your write didn't introduce syntax errors.`,
  isDestructive: true,
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path to the file (supports ~/ for home dir)' },
      content: { type: 'string', description: 'Content to write' },
      overwrite: { type: 'boolean', description: 'Deprecated/ignored — Write always creates or overwrites.' },
      expectedWords: {
        type: 'integer',
        minimum: 0,
        description: 'Exact required word count for prose. Set whenever the user requests a specific number of words.'
      },
      excludeTitleFromWordCount: {
        type: 'boolean',
        description: 'When true, excludes the first non-empty line (the title) from expectedWords validation.'
      }
    },
    required: ['path', 'content']
  },
  execute: async (args: {
    path: string,
    content: string,
    overwrite?: boolean,
    expectedWords?: number,
    excludeTitleFromWordCount?: boolean,
  }, context?: any) => {
    const currentCwd = context?.cwd || process.cwd();
    const fullPath = resolvePath(args.path, currentCwd);
    if (/\.(docx|xlsx|pptx|pdf)$/i.test(fullPath)) {
      return outcomeError('invalid_args', 'WriteFileTool writes text, not office documents. Use DocumentTool to create a valid document; no file was written.');
    }
    const wsBlock = workspaceWriteBlock(fullPath);
    if (wsBlock) return outcomeError('permission', `Error: ${wsBlock}`);

    // Exact-length prose is easy for a model to estimate but hard for it to count reliably. Reject
    // an approximate draft before approvals, backups, or disk mutation so the correction is a
    // retry—not a visible create-then-overwrite sequence that still may miss the requested count.
    let validatedWordCount: number | undefined;
    if (args.expectedWords !== undefined) {
      if (!Number.isInteger(args.expectedWords) || args.expectedWords < 0) {
        return outcomeError('invalid_args', 'Error: expectedWords must be a non-negative integer. Nothing was written.');
      }
      validatedWordCount = countWords(args.content, args.excludeTitleFromWordCount === true);
      if (validatedWordCount !== args.expectedWords) {
        const delta = args.expectedWords - validatedWordCount;
        const adjustment = delta > 0 ? `add ${delta}` : `remove ${Math.abs(delta)}`;
        const scope = args.excludeTitleFromWordCount ? 'body' : 'document';
        return outcomeError(
          'invalid_args',
          `Word-count validation failed: expected exactly ${args.expectedWords} ${scope} words, ` +
          `but received ${validatedWordCount}; ${adjustment} word${Math.abs(delta) === 1 ? '' : 's'} and retry. Nothing was written.`
        );
      }
    }
    const target = await readWriteTarget(fullPath);
    if (context?.writeRevision !== (target?.base.stamp ?? null))
      return outcomeError('io', 'File changed during approval. Read the current file before retrying.');
    const exists = target !== null;
    // Write creates OR overwrites (standard agent behavior — models emit Write expecting it to
    // replace an existing file, and erroring "file already exists" just wedged them into a retry
    // loop). Accidental clobbering is already guarded against by the corrupt-write check (refuses a
    // flattened/newline-stripped overwrite), the blast-radius gate, the inline diff approval, and the
    // pre-write backup below — so the old hard `overwrite: true` requirement was redundant friction.
    // Blast-radius gate — only meaningful when overwriting an existing, indexed file.
    if (exists && !(await checkBlastRadius(fullPath))) {
      return outcomeRejected(`Write to ${args.path} cancelled — declined at the blast-radius gate. No changes were made.`);
    }
    // Inline diff approval (no-op unless enabled and an interactive approver is registered).
    const prior = target?.base.text ?? '';
    const exportsChanged = compareModuleExports(fullPath, prior, args.content);
    const moduleExports = exportsChanged ? [exportsChanged] : [];
    const approved = await requestDiffApproval(
      withExportSummary(exists ? `Overwrite ${args.path}` : `Create ${args.path}`, moduleExports),
      unifiedDiff(prior, args.content, args.path)
    );
    if (!approved) return outcomeRejected(`Write to ${args.path} rejected by user. No changes were made.`);
    // Guard against the "flattened file" corruption (model strips newlines on a full-file
    // overwrite). Refuse before touching disk and steer the model to a surgical edit.
    if (exists) {
      const flat = detectCorruptWrite(prior, args.content, fullPath);
      if (flat) {
        return outcomeError('syntax', `Write to ${args.path} refused: ${flat}. No changes were made. ` +
          `To modify an existing file use EditFileTool (surgical oldString→newString) and keep real newline characters in multi-line content.`);
      }
    }
    // Edit Shield: a write that would introduce NEW syntax errors (vs. what's on disk; a new file
    // must simply parse) never reaches disk — the error names the lines so the retry can fix it.
    const shield = shieldEdit(fullPath, prior, args.content);
    if (shield) {
      return outcomeError('syntax', `Write to ${args.path} refused by Edit Shield: ${shield}`);
    }
    // Track the pre-write state for atomic rollback when a /tx transaction is open, and declare the
    // content about to land so rollback can tell this write apart from a later external change.
    // Must run before the write so the snapshot is the pre-write state.
    if (workspaceWriteBlock(fullPath) || !approvalCurrent(fullPath, target)) return outcomeError('io', 'File changed since the preview. Read the current file before retrying.');
    await globalTransactionManager.trackEdit(fullPath, args.content);
    // Snapshot overwrites so /undo and /diff-file can restore the prior version.
    if (exists) await backupFile(fullPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    try {
      if (workspaceWriteBlock(fullPath) || !await publishApproved(fullPath, target, args.content, context?.recordUndo)) return outcomeError('io', 'File changed since the preview. Read the current file before retrying.');
    } catch (e: any) {
      if (globalTransactionManager.isOpen()) {
        const rb = await globalTransactionManager.autoRollback(args.path, `write failed: ${e.message}`);
        return outcomeError('io', `Write to ${args.path} failed: ${e.message}.${rb ? `\n\n${rb}` : ''}`);
      }
      throw e;
    }
    // Invalidate read cache so post-compact restoration doesn't re-inject stale pre-write content.
    fileStateCache.invalidate(fullPath);
    const diff = capDiff(compactDiff(prior, args.content, args.path));
    const syntaxWarn = checkEditSyntax(fullPath, args.content) || '';
    const wordCountNote = validatedWordCount === undefined
      ? ''
      : `\nWord count verified: ${validatedWordCount}${args.excludeTitleFromWordCount ? ' (title excluded)' : ''}.`;
    const hash = hashFileText(args.content);
    if (!exists && !target) noteShiftWrite(fullPath, hash, null);
    const file = await fs.realpath(fullPath).catch(() => fullPath);
    context?.reportEditEvidence?.({ file, hash, text: args.content, writtenPath: args.path });
    return outcomeOk(`${exists ? 'Updated' : 'Created'} ${args.path}${diff ? `:\n${diff}` : ''}${wordCountNote}${syntaxWarn}`, { moduleExports, editedFiles: [{ path: file, hash }] });
  }
}, governor);

export const createDeleteTool = (governor: IGovernor) => buildTool({
  name: 'DeleteTool',
  description: `Deletes files or directories from the local file system.

Use this tool whenever the user explicitly asks you to delete, remove, or trash a file or folder. Do NOT use the BashTool for this.
Bimax checks the path after a standalone deletion. Only request a separate check if the task also needs other verification.

# Instructions
- **Supports \`~/\` paths** — home directory is automatically resolved.
- **Directories:** It will recursively delete the directory and all of its contents.`,
  isDestructive: true,
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute or relative path to the file or directory to delete' }
    },
    required: ['path']
  },
  execute: async (args: { path: string }, context?: any) => {
    const currentCwd = context?.cwd || process.cwd();
    const fullPath = resolvePath(args.path, currentCwd);
    const wsBlock = workspaceWriteBlock(fullPath);
    if (wsBlock) return outcomeError('permission', `Error: ${wsBlock}`);
    // Verify the target actually exists BEFORE deleting. fs.rm with `force: true`
    // silently treats a missing path as success, which would let us report
    // "Successfully deleted" for a path that never existed (e.g. a bare name
    // resolved against the wrong cwd). Fail loudly instead so the caller can retry.
    const exists = await fs.access(fullPath).then(() => true).catch(() => false);
    if (!exists) {
      return outcomeError('not_found', `Error: Nothing to delete — no file or directory found at ${fullPath} (resolved from "${args.path}" relative to ${currentCwd}). Nothing was changed. If the target lives elsewhere, pass its absolute path.`);
    }
    // In a desktop thread the item goes to the Bin through the Bimax app, and the thread can undo it.
    if (process.env.BIMAX_THREAD_ROOT) {
      const kind = (await fs.stat(fullPath)).isDirectory() ? 'folder' : 'file';
      try {
        const { moved, error } = await moveToBin([fullPath], context?.signal);
        await recordTrash(`Move ${kind} “${path.basename(fullPath)}” to the Bin`, 'DeleteTool', moved);
        if (error || !moved.length) return outcomeError('io', `Could not confirm the move of ${args.path} to the Bin: ${error || 'nothing was moved'}.`);
        if (!pathIsAbsent(fullPath)) return outcomeError('io', `Moved the item to the Bin, but could not confirm that ${args.path} is absent.`);
        return outcomeOk(movedToBinText(moved.map((m) => m.path)), { removedPath: fullPath });
      } catch (e: any) {
        return outcomeError('io', `Could not move ${args.path} to the Bin: ${e.message}. Nothing was deleted.`);
      }
    }
    // Back up a file before deleting so /undo and /rewind can bring it back (parity with edit/write,
    // which always back up first). Best-effort: a directory can't be content-backed-up, and a failed
    // backup shouldn't block an explicitly-approved delete.
    try {
      const st = await fs.stat(fullPath);
      // `null` declares the intent: after this tool runs the path is gone, so an open /tx can
      // re-create it on rollback and still detect a file somebody else put back in the meantime.
      if (st.isFile()) { await globalTransactionManager.trackEdit(fullPath, null); await backupFile(fullPath); }
    } catch { /* best-effort */ }
    try {
      await fs.rm(fullPath, { recursive: true, force: true });
      if (!pathIsAbsent(fullPath)) return outcomeError('io', `Could not confirm that ${args.path} is absent after deletion.`);
      return outcomeOk(`Successfully deleted ${fullPath}`, { removedPath: fullPath });
    } catch (e: any) {
      return outcomeError('io', `Failed to delete ${args.path}: ${e.message}`);
    }
  }
}, governor);

export const createMakeDirTool = (governor: IGovernor) => buildTool({
  name: 'CreateDirectoryTool',
  description: `Creates a new, empty directory (folder) on the local file system.

Use this tool whenever the user asks you to create, make, or add a new *folder* or *directory*. Do NOT use WriteFileTool for this — that tool writes FILES, not folders.

# Instructions
- **Supports \`~/\` and \`~/Desktop/...\` paths** — the home directory is resolved automatically.
- **Recursive:** Parent directories are created automatically if they are missing (like \`mkdir -p\`).
- **Idempotent:** If the directory already exists, this succeeds without error.`,
  isDestructive: true,
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path of the directory to create (supports ~/ for home dir)' }
    },
    required: ['path']
  },
  execute: async (args: { path: string }, context?: any) => {
    const currentCwd = context?.cwd || process.cwd();
    const fullPath = resolvePath(args.path, currentCwd);
    const stat = await fs.stat(fullPath).catch(() => null);
    if (stat && stat.isFile()) {
      return outcomeError('invalid_args', `Error: A file already exists at ${fullPath}, so a directory with that name cannot be created. Delete the file first if you meant to replace it with a folder.`);
    }
    const block = workspaceWriteBlock(fullPath);
    if (block) return outcomeError('permission', block);
    await fs.mkdir(fullPath, { recursive: true });
    if (!(await fs.stat(fullPath)).isDirectory()) return outcomeError('io', 'Directory creation could not be verified.');
    return outcomeOk(`Successfully created directory ${fullPath}`);
  }
}, governor);
