import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, type BigIntStats } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { cancelJournalEntry } from './thread.journal';
import { randomUUID } from 'node:crypto';
import { EXACT_PROJECT_EDIT, PATCH_PREVIEW, type IGovernor } from '../core/interfaces';
import { globalTransactionManager } from '../core/transaction.manager';
import { backupFile, capDiff, compactHunks, unifiedDiff } from '../engine/fileEditor';
import { requestDiffApproval } from '../engine/diffApproval';
import { checkBlastRadius } from '../engine/blastGate';
import { compareModuleExports, withExportSummary } from '../review/module.exports';
import { fileStateCache, hashFileBytes } from '../memory/file-state-cache';
import { resolvePath, workspaceWriteBlock } from './path.util';
import { enforceThreadScope } from './thread.scope';
import { createdInShift, noteShiftWrite } from './shift.files';
import { detectCorruptWrite } from './write-guard';
import { checkEditSyntax, shieldEdit } from './syntax.check';
import { outcomeError, outcomeOk, outcomeRejected, type ErrorClass } from './outcome';
import type { EditEvidence, EditEvidenceSink } from './edit.evidence';
import { normalizePatchArguments, type EditHunk } from './edit.arguments';
import { currentRun, RunReplayRefusal } from '../core/run.checkpoint';

type PatchTool = 'EditFileTool' | 'MultiEditTool';
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_BATCH_BYTES = 32 * 1024 * 1024;
const MAX_HUNKS = 100;

// Consecutive range reads can show a full function even if no single
// excerpt contains it. Join only exact, visible ranges at their original
// line offsets. The reader omits the final line break of a numbered range.
function sawAnchor(evidence: readonly EditEvidence[], file: string, hash: string, source: string, anchor: string) {
  const current = evidence.filter(item => item.file === file && item.hash === hash);
  if (current.some(item => item.text.includes(anchor))) return true;
  const ranges = current.filter(item => item.firstLine && item.text).sort((a, b) => a.firstLine! - b.firstLine!);
  if (ranges.length < 2 || !anchor.includes('\n')) return false;
  const start = source.indexOf(anchor);
  if (start < 0 || source.indexOf(anchor, start + 1) >= 0) return false;
  let line = 1, offset = 0, through = start;
  for (const item of ranges) {
    while (line < item.firstLine!) {
      const end = source.indexOf('\n', offset);
      if (end < 0) return false;
      offset = end + 1;
      line++;
    }
    if (offset > through && !(through > start && offset === through + 1 && source[through] === '\n')) return false;
    if (!source.startsWith(item.text, offset)) continue;
    through = Math.max(through, offset + item.text.length);
    if (through >= start + anchor.length) return true;
  }
  return false;
}

export function closestRegion(content: string, oldString: string): string | null {
  // A missing read receipt can still have an exact, unique destination.
  // Anchor the diagnostic there before scoring individual lines shared by
  // other blocks. This never supplies evidence or selects a replacement.
  const offset = oldString ? content.indexOf(oldString) : -1;
  if (offset >= 0 && content.indexOf(oldString, offset + 1) < 0) {
    const line = content.slice(0, offset).split('\n').length;
    const start = offset ? content.lastIndexOf('\n', offset - 1) + 1 : 0;
    const excerpt = content.slice(start, start + 2000).split('\n', 5);
    return excerpt.slice(0, oldString.split('\n', 5).length)
      .map((row, i) => `${String(line + i).padStart(5)}  ${row.slice(0, 220)}`).join('\n');
  }
  const oldLines = oldString.slice(0, 2000).split('\n').map(l => l.trim()).filter(l => l.length > 3);
  if (oldLines.length === 0) return null;

  const cLines = content.split('\n');
  let bestIdx = -1;
  let bestScore = 0;
  // Score every oldString line against every file line by word overlap and keep the single best
  // pairing — robust to indentation, punctuation, and the surrounding lines being slightly off.
  for (const ol of oldLines) {
    const olTokens = new Set(ol.split(/\s+/).filter(Boolean));
    if (olTokens.size === 0) continue;
    for (let i = 0; i < cLines.length; i++) {
      const toks = cLines[i].trim().split(/\s+/).filter(Boolean);
      if (toks.length === 0) continue;
      let shared = 0;
      for (const tok of toks) if (olTokens.has(tok)) shared++;
      const symmetricScore = shared / Math.max(olTokens.size, toks.length);
      // Models sometimes flatten a multiline oldString into one long line. In that case the
      // symmetric score is tiny even when a short file line is fully contained in the request.
      // This asymmetric diagnostic score only improves the hint; it never authorizes an edit.
      const containmentScore = shared >= 2
        ? shared / Math.min(olTokens.size, toks.length)
        : 0;
      const score = Math.max(symmetricScore, containmentScore * 0.8);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
  }
  if (bestIdx < 0 || bestScore < 0.34) return null; // nothing resembles it — a hint would mislead

  const start = Math.max(0, bestIdx - 2);
  const end = Math.min(cLines.length, bestIdx + 3);
  return cLines
    .slice(start, end)
    .map((l, k) => `${String(start + k + 1).padStart(5)}  ${l.slice(0, 220)}`)
    .join('\n');
}


class PatchRefusal extends Error {
  constructor(readonly errorClass: ErrorClass, message: string) { super(message); }
}

function stamp(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function readTarget(absolute: string) {
  const handle = await fs.open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size > MAX_FILE_BYTES)
      throw new PatchRefusal('io', 'Patch requires a regular, singly linked file no larger than 8 MiB.');
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new PatchRefusal('io', 'File changed while being read.');
      offset += bytesRead;
    }
    const text = bytes.toString('utf8');
    if (text.includes('\0') || !Buffer.from(text, 'utf8').equals(bytes))
      throw new PatchRefusal('invalid_args', 'Patch requires a UTF-8 text file.');
    if (stamp(before) !== stamp(await handle.stat({ bigint: true })) || stamp(before) !== stamp(await fs.lstat(absolute, { bigint: true })))
      throw new PatchRefusal('io', 'File changed while being read.');
    return { text, stamp: stamp(before), mode: Number(before.mode) & 0o777, hash: hashFileBytes(bytes) };
  } finally { await handle.close(); }
}

interface PreparedFile {
  absolute: string;
  paths: Set<string>;
  display: string;
  base: Awaited<ReturnType<typeof readTarget>>;
  updated: string;
  replacements: number;
  anchor: string;
  anchorOffset?: number;
  staged?: string;
  rollback?: string;
  writtenStamp?: string;
}

interface PatchContext extends EditEvidenceSink {
  cwd?: string;
  signal?: AbortSignal;
  editEvidence?: readonly EditEvidence[];
  reportToolNotRun?(): void;
}

function lineExcerpt(text: string, offset: number): string {
  const before = offset > 0 ? text.lastIndexOf('\n', offset - 1) : -1;
  const after = text.indexOf('\n', offset);
  const start = Math.max(before + 1, offset - 60);
  const end = Math.min(after === -1 ? text.length : after, offset + 160);
  const line = text.slice(0, before + 1).split('\n').length;
  return line + ': ' + (start > before + 1 ? '…' : '') + text.slice(start, end);
}

function freshExcerpt(text: string, anchor: string, offset?: number): string {
  const hint = closestRegion(text, anchor) ?? (offset !== undefined && text.length
    ? lineExcerpt(text, Math.min(offset, text.length - 1)) : null);
  return hint ? '\n\nClosest region (current file):\n' + hint + '\nCopy oldString VERBATIM from the current file.' :
    ' Read the relevant lines again and copy oldString VERBATIM.';
}

function refreshHint(text: string, anchor: string): string {
  const start = text.indexOf(anchor);
  if (start < 0 || text.indexOf(anchor, start + 1) !== -1) return '';
  let first = 1, last = 1;
  for (let i = 0; i < start + anchor.length; i++) {
    if (text[i] === '\n') {
      if (i < start) first++;
      last++;
    }
  }
  return ` The text matches the file. Read it with ReadFileTool using startLine=${first} and endLine=${last} before editing. Shell output cannot confirm an edit.`;
}

/** Scan overlapping starts too. A replaceAll request with overlapping matches has no exact interpretation. */
function locate(text: string, hunk: EditHunk, label: string) {
  const first = text.indexOf(hunk.oldString);
  if (first === -1) throw new PatchRefusal('not_found', label + ': oldString not found.' + freshExcerpt(text, hunk.oldString));
  let count = 1;
  let previous = first;
  let next = text.indexOf(hunk.oldString, previous + 1);
  while (next >= 0) {
    if (!hunk.replaceAll || next < previous + hunk.oldString.length) {
      const contexts = [...new Set([lineExcerpt(text, previous), lineExcerpt(text, next)])];
      throw new PatchRefusal('ambiguous_match', label + ': ambiguous oldString (multiple or overlapping exact matches). Add unique surrounding text.\n' + contexts.join('\n'));
    }
    count++;
    previous = next;
    next = text.indexOf(hunk.oldString, next + 1);
  }
  return { first, count };
}

function isHunk(raw: unknown): raw is EditHunk {
  if (!raw || typeof raw !== 'object') return false;
  const value = raw as Partial<EditHunk>;
  return typeof value.path === 'string' && !!value.path.trim() && typeof value.oldString === 'string'
    && !!value.oldString && typeof value.newString === 'string' && value.oldString !== value.newString
    && (value.replaceAll === undefined || typeof value.replaceAll === 'boolean');
}

async function stageFile(target: string, content: string, mode: number): Promise<string> {
  const temporary = path.join(path.dirname(target), '.' + randomUUID() + '.bimax-patch');
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(content, 'utf8');
    await handle.chmod(mode);
    await handle.sync();
    return temporary;
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  } finally { await handle.close(); }
}

// Same-size writes can share a filesystem timestamp. Compare the actual
// approved bytes as well as identity, including before restoring a rollback.
type ApprovedTarget = Pick<PreparedFile, 'absolute' | 'paths' | 'base'>;

export function writeRevision(file: string): string | null {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat ? stamp(stat) : null;
}

export async function readWriteTarget(location: string): Promise<ApprovedTarget | null> {
  try {
    const base = await readTarget(location);
    return { absolute: await fs.realpath(location), paths: new Set([location]), base };
  } catch (error: any) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function approvalCurrent(location: string, target: ApprovedTarget | null): boolean {
  return target ? isCurrent(target) : !lstatSync(location, { throwIfNoEntry: false });
}

export async function publishApproved(location: string, target: ApprovedTarget | null, text: string, record?: (text: string) => Promise<{ id: string } | null>): Promise<boolean> {
  const destination = target?.absolute ?? location;
  const temporary = await stageFile(destination, text, target?.base.mode ?? (0o666 & ~process.umask()));
  let receipt: { id: string } | null | undefined;
  let published = false;
  try {
    if (!approvalCurrent(location, target) || workspaceWriteBlock(location)) return false;
    receipt = await record?.(text);
    if (!approvalCurrent(location, target) || workspaceWriteBlock(location)) return false;
    if (target) {
      renameSync(temporary, destination);
    } else {
      // Atomic no-replace publication even if a different writer wins after checking.
      await fs.link(temporary, destination);
    }
    published = true;
    return true;
  } catch (error: any) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    await fs.unlink(temporary).catch(() => {});
    if (receipt && !published) await cancelJournalEntry(receipt.id);
  }
}

function isCurrent(file: ApprovedTarget, expected = file.base.stamp, text = file.base.text): boolean {
  try {
    if (realpathSync(file.absolute) !== file.absolute ||
        [...file.paths].some(location => realpathSync(location) !== file.absolute)) return false;
    const fd = openSync(file.absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || stamp(stat) !== expected ||
          stat.size !== BigInt(Buffer.byteLength(text)) || stat.size > MAX_FILE_BYTES) return false;
      const bytes = Buffer.alloc(Number(stat.size));
      let offset = 0;
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!n) return false;
        offset += n;
      }
      return bytes.equals(Buffer.from(text)) && stamp(lstatSync(file.absolute, { bigint: true })) === expected;
    } finally { closeSync(fd); }
  } catch { return false; }
}

async function stale(file: PreparedFile): Promise<PatchRefusal> {
  const latest = await readTarget(file.absolute).catch(() => undefined);
  return new PatchRefusal('io', 'Edit stopped because ' + file.display + ' changed after it was read or approved.'
    + (latest ? freshExcerpt(latest.text, file.anchor, file.anchorOffset) : ' Reopen the file before retrying.'));
}

export async function applyExactPatch(tool: PatchTool, raw: unknown, governor: IGovernor, context?: PatchContext) {
  const cwd = context?.cwd || process.cwd();
  const files = new Map<string, PreparedFile>();
  const written: PreparedFile[] = [];
  let mayHaveWritten = false;
  let writeTarget: PreparedFile | undefined;
  let rawHunks: unknown[];
  try {
    const args = normalizePatchArguments(tool, raw);
    rawHunks = tool === 'EditFileTool' ? [args] : (args as { edits?: unknown[] } | null)?.edits ?? [];
    if (!Array.isArray(rawHunks) || !rawHunks.length || rawHunks.length > MAX_HUNKS || !rawHunks.every(isHunk))
      return outcomeError('invalid_args', 'Provide up to 100 valid edits with a nonempty path and oldString, and a different newString.');
    let totalBytes = 0;
    let routine = true;
    for (const [index, hunk] of rawHunks.entries()) {
      context?.signal?.throwIfAborted();
      const requested = resolvePath(hunk.path, cwd);
      let absolute: string;
      try { absolute = await fs.realpath(requested); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          throw new PatchRefusal('not_found', 'File not found: ' + hunk.path + '. Use WriteFileTool to create new files.');
        throw error;
      }
      await enforceThreadScope({ path: absolute }, cwd);
      const blocked = workspaceWriteBlock(requested) ?? workspaceWriteBlock(absolute);
      if (blocked) return outcomeError('permission', blocked);
      let file = files.get(absolute);
      if (!file) {
        const base = await readTarget(absolute);
        totalBytes += Buffer.byteLength(base.text);
        if (totalBytes > MAX_BATCH_BYTES) return outcomeError('invalid_args', 'Patch exceeds the 32 MiB batch limit.');
        files.set(absolute, file = { absolute, paths: new Set(), display: hunk.path, base, updated: base.text, replacements: 0, anchor: hunk.oldString });
      }
      file.paths.add(requested);
      const label = (rawHunks.length > 1 ? 'Edit #' + (index + 1) + ' in ' : '') + hunk.path;
      const { first, count } = locate(file.updated, hunk, label);
      if (hunk.replaceAll || !hunk.newString.trim() || hunk.oldString.trim() === file.updated.trim()) routine = false;
      file.anchorOffset ??= first + hunk.oldString.length - hunk.oldString.trimStart().length;
      const evidence = context?.editEvidence;
      if (evidence && !sawAnchor(evidence, absolute, file.base.hash, file.base.text, hunk.oldString)) {
        const earlier = evidence.some(item => item.file === absolute && item.text.includes(hunk.oldString));
        throw new PatchRefusal('not_found', label + (earlier
          ? ': the inspected file revision changed.' : ': oldString needs an exact excerpt from ReadFileTool or a content search.')
          + refreshHint(file.base.text, hunk.oldString)
          + freshExcerpt(file.base.text, hunk.oldString));
      }
      if (file.updated.length + count * (hunk.newString.length - hunk.oldString.length) > MAX_FILE_BYTES)
        return outcomeError('invalid_args', 'Proposed file exceeds the 8 MiB patch limit.');
      if (count === 1) {
        file.updated = file.updated.slice(0, first) + hunk.newString + file.updated.slice(first + hunk.oldString.length);
      } else file.updated = file.updated.replaceAll(hunk.oldString, () => hunk.newString);
      if (Buffer.byteLength(file.updated) > MAX_FILE_BYTES)
        return outcomeError('invalid_args', 'Proposed file exceeds the 8 MiB patch limit.');
      file.replacements += count;
    }
    const targets = [...files.values()];
    const exports = targets.flatMap(file => {
      if (file.base.text === file.updated) throw new PatchRefusal('invalid_args', file.display + ': the combined hunks leave the file unchanged.');
      const syntax = detectCorruptWrite(file.base.text, file.updated, file.absolute) || shieldEdit(file.absolute, file.base.text, file.updated);
      if (syntax) throw new PatchRefusal('syntax', 'Edit to ' + file.display + ' refused by Edit Shield: ' + syntax);
      const change = compareModuleExports(file.absolute, file.base.text, file.updated);
      return change ? [change] : [];
    });
    const ownExports = exports.every(change => createdInShift(change.file, files.get(change.file)!.base.hash));
    for (const file of targets) {
      const single = tool === 'EditFileTool' ? rawHunks[0] as EditHunk : undefined;
      await governor.approveTaskExecution('FILE_WRITE', {
        tool, ...(single ?? {}), targetPath: file.absolute, context, isDestructive: true,
        [EXACT_PROJECT_EDIT]: routine && ownExports,
        [PATCH_PREVIEW]: () => capDiff(compactHunks(file.base.text, file.updated, file.display)
          .map(hunk => hunk.display).join('\n')),
      });
      context?.signal?.throwIfAborted();
      if (!await checkBlastRadius(file.absolute)) return outcomeRejected('Edit cancelled at the blast-radius gate.');
    }

    const summary = tool === 'EditFileTool' ? 'Edit ' + targets[0].display :
      'MultiEdit: ' + rawHunks.length + ' edit(s) across ' + files.size + ' file(s)';
    const previews = targets.map(file => unifiedDiff(file.base.text, file.updated, file.display)).join('\n');
    if (!await requestDiffApproval(withExportSummary(summary, exports), previews))
      return outcomeRejected(summary + ' rejected by user. No changes were made.');
    await currentRun()?.assertPlanRevision(context?.signal);

    for (const file of targets) {
      context?.signal?.throwIfAborted();
      if (!isCurrent(file)) throw await stale(file);
      writeTarget = file;
      await fs.access(file.absolute, constants.W_OK);
      await globalTransactionManager.trackEdit(resolvePath(file.display, cwd), file.updated, file.absolute);
      await backupFile(file.absolute);
      file.staged = await stageFile(file.absolute, file.updated, file.base.mode);
      if (targets.length > 1) file.rollback = await stageFile(file.absolute, file.base.text, file.base.mode);
    }
    // Check the entire batch before publishing any staged file. The per-file
    // check below also covers changes between renames and single-file patches.
    if (targets.length > 1) {
      for (const file of targets) if (!isCurrent(file)) throw await stale(file);
    }
    for (const file of targets) {
      context?.signal?.throwIfAborted();
      if (!isCurrent(file)) throw await stale(file);
      writeTarget = file;
      renameSync(file.staged!, file.absolute);
      mayHaveWritten = true;
      written.push(file);
      file.writtenStamp = stamp(lstatSync(file.absolute, { bigint: true }));
      fileStateCache.invalidate(file.absolute);
    }

    const editedFiles = targets.map(file => ({ path: file.absolute, hash: hashFileBytes(Buffer.from(file.updated)) }));
    editedFiles.forEach((item, i) => noteShiftWrite(item.path, item.hash, targets[i].base.hash));
    const patches = targets.map(file => compactHunks(file.base.text, file.updated, file.display));
    const fullDiff = patches.map((hunks, i) => {
      const label = targets.length > 1 ? '--- ' + targets[i].display + '\n' : '';
      return label + hunks.map(h => h.display).join('\n');
    }).join('\n');
    const diff = capDiff(fullDiff);
    const warnings = targets.map(file => checkEditSyntax(file.absolute, file.updated) || '').join('');
    const first = targets[0];
    const result = tool === 'EditFileTool'
      ? 'Edited ' + first.display + ' (' + first.replacements + ' replacement' + (first.replacements === 1 ? '' : 's') + ')'
      : 'Applied ' + rawHunks.length + ' edit(s) across ' + targets.length + ' file(s)';
    // Hunk headers refer to the context, not the changed lines. Supply
    // post-edit anchors directly from the diff structure, without numbering
    // source text or changing the excerpt used by the next exact edit.
    const anchors: string[] = [];
    if (diff === fullDiff) patches.forEach((hunks, index) => {
      for (const hunk of hunks) {
        let line = hunk.newStart;
        for (const row of hunk.lines) {
          if (row.startsWith('+') && anchors.length < 8)
            anchors.push(targets[index].display + ':' + line);
          if (row.startsWith('+') || row.startsWith(' ')) line++;
        }
      }
    });
    const locations = anchors.length ? '\nChanged lines in the saved version include ' + anchors.join(', ') : '';
    const outcome = outcomeOk(result + ':\n' + diff + warnings + locations, { moduleExports: exports, editedFiles });
    // The shown post-image is as specific as a fresh read at the committed revision.
    // Never join separate hunks, attest removed lines or use truncated output.
    if (context?.reportEditEvidence && diff === fullDiff && diff.length <= 128 * 1024) {
      patches.forEach((hunks, i) => {
        const target = targets[i];
        const prior = context.editEvidence?.find(e => e.lineage?.length && e.file === target.absolute &&
          e.hash === target.base.hash && e.text === target.base.text);
        if (prior && target.updated.length <= 64 * 1024) {
          try {
            context.reportEditEvidence?.({ file: target.absolute, hash: editedFiles[i].hash,
              text: target.updated, visibleDiff: diff, lineage: prior.lineage });
          } catch { /* Evidence is optional. */ }
        }
        for (const { lines } of hunks) {
          const text = lines.filter(line => line.startsWith('+') || line.startsWith(' '))
            .map(line => line.slice(1)).join('\n');
          if (!text || !targets[i].updated.includes(text)) continue;
          const { path: file, hash } = editedFiles[i];
          // An optional evidence sink cannot turn a successful write into a failed transaction.
          try { context.reportEditEvidence?.({ file, hash, text, visibleDiff: diff }); }
          catch { return; }
        }
      });
    }
    return outcome;
  } catch (error) {
    const left: string[] = [];
    let restored = 0;
    for (const file of written.reverse()) {
      try {
        if (!file.rollback || !file.writtenStamp || !isCurrent(file, file.writtenStamp, file.updated)) { left.push(file.display); continue; }
        renameSync(file.rollback, file.absolute);
        fileStateCache.invalidate(file.absolute);
        restored++;
      } catch { left.push(file.display); }
    }
    const refusal = error instanceof PatchRefusal;
    const code = (error as NodeJS.ErrnoException).code;
    const permission = (error as Error).name === 'GovernorVetoError' || (error as { errorClass?: string }).errorClass === 'permission';
    if (error instanceof RunReplayRefusal) return outcomeError('interrupted', error.message);
    // Exact edits request permission inside the tool, after the dispatcher
    // records a start. A veto before the first write is a known non-execution.
    if (permission && !mayHaveWritten) context?.reportToolNotRun?.();
    if (permission || context?.signal?.aborted && !mayHaveWritten) throw error;
    const message = (error as Error).message;
    const rollback = mayHaveWritten && globalTransactionManager.isOpen()
      ? await globalTransactionManager.autoRollback(writeTarget?.display ?? tool, message) : '';
    const text = refusal ? message : 'Edit failed writing ' + (writeTarget?.display ?? 'the patch') + ': ' + message;
    const restoredNote = writeTarget ? ' Rolled back ' + restored + ' of this patch’s writes.' : '';
    const conflicts = left.length ? ' Review these paths before retrying: ' + left.join(', ') + '.' : '';
    const couldRetry = refusal && ['not_found', 'ambiguous_match', 'syntax'].includes(error.errorClass) && !mayHaveWritten && !rollback;
    return outcomeError(refusal ? error.errorClass : code === 'ENOENT' ? 'not_found' : 'io',
      text + restoredNote + conflicts + (rollback ? '\n\n' + rollback : ''),
      couldRetry ? { editValidationRejected: true } : undefined);
  } finally {
    await Promise.all([...files.values()].flatMap(file => [file.staged, file.rollback])
      .filter((file): file is string => !!file).map(file => fs.unlink(file).catch(() => {})));
  }
}
