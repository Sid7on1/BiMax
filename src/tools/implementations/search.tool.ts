import * as fs from 'fs/promises';
import * as path from 'path';
import { resolvePath } from '../path.util';
import { Minimatch } from 'minimatch';
import { IGovernor } from '../../core/interfaces';
import { buildTool } from '../tool.factory';
import { walkFiles } from '../../utils/fsWalk';
import { outcomeError } from '../outcome';
import { WorkflowEvidence } from '../../core/workflow.evidence';
import { hashFileText } from '../../memory/file-state-cache';
import { reportEditExcerpt } from '../edit.evidence';

/**
 * Human-readable label for where a search actually ran, relative to cwd. Surfacing this in the
 * result is the defense against a model that DROPPED a user-specified `path` arg: instead of
 * silently scanning the whole cwd and then (sometimes) claiming "the path doesn't exist", the
 * output now states the directory it searched, so the discrepancy is visible to model and user.
 */
function describeRoot(root: string, cwd: string): string {
  const rel = path.relative(cwd, root);
  if (rel === '') return 'the current directory';
  if (rel.startsWith('..')) return root; // outside cwd → show absolute
  return rel;
}

/** Cheap binary sniff: a NUL byte in the first chunk means "don't grep this". */
function looksBinary(sample: string): boolean {
  return sample.includes('\u0000');
}

const MAX_FILE_BYTES = 5 * 1024 * 1024; // skip files larger than 5MB
const MAX_MATCH_LINE_CHARS = 480;
const MAX_CONTENT_CHARS = 16_000;

// Avoid searching the agent's previous answers and backup copies as if they were live source.
// A direct path to a history folder or a glob naming it is still available for inspection.
const HISTORY_DIRS = new Set(['episodes', 'traces', 'undo', 'worktrees']);

// Keep incomplete scans visible even outside a formal verification workflow.
function searchCoverage(evidence?: WorkflowEvidence) {
  const reasons = new Set<string>();
  return {
    incomplete(reason: string) {
      reasons.add(reason);
      evidence?.incomplete(reason);
    },
    get partial() { return reasons.size > 0; },
    get note() { return reasons.size ? '\n[Partial search. ' + [...reasons].join('. ') + '.]' : ''; },
  };
}

async function* searchFiles(root: string, coverage: ReturnType<typeof searchCoverage>, pattern?: string, signal?: AbortSignal, evidence?: WorkflowEvidence) {
  const matcher = pattern === undefined ? undefined : new Minimatch(pattern, { dot: true });
  for await (const file of walkFiles(root, {
    signal,
    onDirectory: evidence && ((dir, entries) => evidence.directory(dir, entries)),
    onIncomplete: reason => coverage.incomplete(reason),
    shouldDescend: dir => {
      if (HISTORY_DIRS.has(path.basename(dir)) && path.basename(path.dirname(dir)) === '.bimax'
        && !pattern?.includes('.bimax/') && path.basename(root) !== '.bimax') return false;
      // A negated pattern that excludes a directory can still include its children.
      return !matcher || matcher.negate || matcher.match(path.relative(root, dir), true);
    },
  })) {
    if (!matcher || matcher.match(path.relative(root, file))) yield file;
  }
}

function matchPreview(line: string, offset = 0): string {
  if (line.length <= MAX_MATCH_LINE_CHARS) return line;
  const start = Math.min(line.length - MAX_MATCH_LINE_CHARS, Math.max(0, offset - 120));
  const end = start + MAX_MATCH_LINE_CHARS;
  return `${start ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

interface GrepArgs {
  pattern: string;
  path?: string;
  glob?: string;
  caseInsensitive?: boolean;
  outputMode?: 'content' | 'files' | 'count';
  contextLines?: number;
  maxResults?: number;
}

export const createGrepTool = (governor: IGovernor) => buildTool({
  name: 'GrepTool',
  description: `Searches file contents across the workspace using a regular expression. This is the right tool for "where is X used / defined / referenced" questions — far faster and more token-efficient than reading files one by one or piping to \`grep\` via BashTool.

# Instructions
- **pattern** is a JavaScript regular expression (e.g. \`function\\s+\\w+\`, \`TODO|FIXME\`). Escape special characters you mean literally.
- Use **glob** to restrict the file set (e.g. \`**/*.ts\`, \`src/**/*.tsx\`).
- **outputMode**: \`content\` returns matching lines with line numbers (default), \`files\` returns just the file paths that contain a match, \`count\` returns the number of matches per file.
- High-traffic directories (node_modules, .git, dist, build, coverage) are skipped automatically. Long lines and large result sets are shown as previews.`,
  isDestructive: false,
  workflowReadOnly: true,
  isConcurrencySafe: true,
  schema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'The regular expression to search for.' },
      path: { type: 'string', description: 'File or directory to search (default: current working directory).' },
      glob: { type: 'string', description: 'Optional glob to filter files, e.g. "**/*.ts".' },
      caseInsensitive: { type: 'boolean', description: 'Case-insensitive matching (default false).' },
      outputMode: { type: 'string', enum: ['content', 'files', 'count'], description: 'content | files | count. Default content.' },
      contextLines: { type: 'number', description: 'Lines of context to show before/after each match (content mode only).' },
      maxResults: { type: 'number', description: 'Maximum matching lines or files to return (default 200).' },
    },
    required: ['pattern'],
  },
  execute: async (args: GrepArgs, context?: any) => {
    const evidence: WorkflowEvidence | undefined = context?.workflowEvidence;
    const signal: AbortSignal | undefined = context?.signal;
    const coverage = searchCoverage(evidence);
    signal?.throwIfAborted();
    const cwd = context?.cwd || process.cwd();
    const root = resolvePath(args.path || '.', cwd);
    const outputMode = args.outputMode || 'content';
    const maxResults = args.maxResults ?? 200;
    const ctx = Math.max(0, args.contextLines ?? 0);

    let regex: RegExp;
    try {
      regex = new RegExp(args.pattern, args.caseInsensitive ? 'i' : undefined);
    } catch (e: any) {
      return outcomeError('invalid_args', `Error: invalid regular expression: ${e.message}`);
    }

    // Read as we walk so a limited search can stop without listing the rest of the project.
    const rootStat = await fs.stat(root).catch(() => null);
    if (!rootStat) return outcomeError('not_found', `Error: path not found: ${args.path || '.'}`);

    const files = rootStat.isFile() ? [root] : searchFiles(root, coverage, args.glob || undefined, signal, evidence);

    const contentLines: string[] = [];
    const matchedFiles: string[] = [];
    const counts: { file: string; n: number }[] = [];
    let total = 0;
    let contentChars = 0;
    let clipped = false;
    function addExcerpt(rel: string, lines: string[], match: number, offset: number, from: number, to: number): boolean {
      // Reserve space for the matching line even when a wide context window was requested.
      const matched = `${rel}:${match + 1}:${matchPreview(lines[match], offset)}`;
      if (contentChars + matched.length + 1 > MAX_CONTENT_CHARS) { clipped = true; return false; }
      const rows = [matched];
      let chars = matched.length + 1;
      let before = match - 1;
      let after = match + 1;
      let exact = lines[match].length <= MAX_MATCH_LINE_CHARS;
      while (before >= from || after <= to) {
        const isBefore = before >= from && (after > to || match - before <= after - match);
        const index = isBefore ? before-- : after++;
        const row = `${rel}-${index + 1}-${matchPreview(lines[index])}`;
        if (contentChars + chars + row.length + 1 > MAX_CONTENT_CHARS) { exact = false; break; }
        if (isBefore) rows.unshift(row);
        else rows.push(row);
        chars += row.length + 1;
        exact &&= lines[index].length <= MAX_MATCH_LINE_CHARS;
      }
      contentLines.push(...rows);
      contentChars += chars;
      clipped ||= !exact;
      return exact;
    }

    // Grep→Read fusion: when ≤5 matches found in content mode with no explicit contextLines,
    // we auto-expand each to ±20 lines so the model sees real context without a separate ReadFile call.
    // Collect raw match records during the walk; decide rendering at the end once total is known.
    const windows: { rel: string; file: string; hash?: string; lines: string[]; from: number; to: number; hits: Map<number, number> }[] = [];
    const excerpts: Array<{ file: string; hash: string; text: string }> = [];
    const collectFusion = outputMode === 'content' && args.contextLines === undefined;
    // A quoted package-root query excludes subpath imports and re-exports.
    // Keep counterexamples from the same scan separate from exact hits,
    // workflow evidence, counts and edit-authorizing excerpts.
    const related = new Map<string,string>();
    const inspectImports = collectFusion && !evidence && /\b(?:from|import|require)\b/.test(args.pattern);

    outer: for await (const file of files) {
      signal?.throwIfAborted();
      const stat = await fs.stat(file).catch(() => null);
      if (!stat || stat.size > MAX_FILE_BYTES) { coverage.incomplete('Unreadable or oversized file skipped'); continue; }
      let text: string;
      try {
        text = evidence ? await evidence.readFile(file) : await fs.readFile(file, { encoding: 'utf8', signal });
      } catch {
        signal?.throwIfAborted();
        coverage.incomplete('File could not be read');
        continue;
      }
      if (looksBinary(text.slice(0, 1024))) { coverage.incomplete('Binary file skipped'); continue; }

      const lines = text.split('\n');
      let fileMatches = 0;
      let hash: string | undefined;
      for (let i = 0; i < lines.length; i++) {
        // Reset lastIndex defensively in case a global flag is ever added.
        regex.lastIndex = 0;
        const match = regex.exec(lines[i]);
        if (!match) {
          if (inspectImports && !total && related.size < Math.min(maxResults, 4) &&
              lines[i].length <= MAX_MATCH_LINE_CHARS && lines[i].includes('/')) {
            const spec = /\b(?:from\s+|(?:import|require)\s*\(?\s*)["']((?:@[\w.-]+\/)?[\w-][\w.-]*)\/[\w./-]+["']/.exec(lines[i]);
            if (spec && !related.has(spec[0])) {
              const rootImport = spec[0].slice(0, spec[0].search(/["']/) + 1 + spec[1].length) + spec[0].slice(-1);
              if (regex.test(lines[i].replace(spec[0], rootImport)))
                related.set(spec[0], path.relative(cwd, file) + ':' + (i + 1) + ':' + spec[0]);
            }
          }
          continue;
        }
        fileMatches++;
        total++;

        if (outputMode === 'content') {
          const rel = path.relative(cwd, file) || path.basename(file);
          if (context?.reportEditEvidence && excerpts.length < 64) hash ??= hashFileText(text);
          if (collectFusion && total <= 5) {
            const from = Math.max(0, i - 20);
            const to = Math.min(lines.length - 1, i + 20);
            const last = windows.at(-1);
            if (last?.file === file && from <= last.to + 1) {
              last.to = to;
              last.hits.set(i, match.index);
            } else {
              windows.push({ rel, file, hash, lines, from, to, hits: new Map([[i, match.index]]) });
            }
          } else if (total === 6) {
            windows.length = 0;
          }
          const from = Math.max(0, i - ctx);
          const to = Math.min(lines.length - 1, i + ctx);
          const previousChars = contentChars;
          if (addExcerpt(rel, lines, i, match.index, from, to) && hash && excerpts.length < 64) {
            excerpts.push({ file, hash, text: lines.slice(from, to + 1).join('\n') });
          }
          if (contentChars === previousChars) { coverage.incomplete('Content size limit reached'); break outer; }
          if (contentLines.length >= maxResults) { coverage.incomplete('Result limit reached'); break outer; }
        } else if (outputMode === 'files') {
          break; // one match is enough to include the file
        }
      }

      if (fileMatches > 0) {
        if (outputMode === 'files') {
          matchedFiles.push(path.relative(cwd, file) || file);
          if (matchedFiles.length >= maxResults) { coverage.incomplete('Result limit reached'); break; }
        } else if (outputMode === 'count') {
          counts.push({ file: path.relative(cwd, file) || file, n: fileMatches });
        }
      }
    }

    const where = rootStat.isFile() ? (path.relative(cwd, root) || path.basename(root)) : describeRoot(root, cwd);
    if (outputMode === 'files') {
      if (matchedFiles.length === 0) return `No files matched /${args.pattern}/ in ${where}.` + coverage.note;
      return `${coverage.partial ? 'At least ' : ''}${matchedFiles.length} file(s) matched in ${where}:\n${matchedFiles.sort().join('\n')}` + coverage.note;
    }
    if (outputMode === 'count') {
      if (counts.length === 0) return `No matches for /${args.pattern}/ in ${where}.` + coverage.note;
      counts.sort((a, b) => b.n - a.n);
      return counts.map(c => `${c.n}\t${c.file}`).join('\n') + coverage.note;
    }
    if (contentLines.length === 0) return `No matches for /${args.pattern}/ in ${where}.` + coverage.note +
      (related.size ? '\nRelated subpath references outside this pattern (not exact matches):\n' + [...related.values()].join('\n') : '');

    // Grep→Read fusion: ≤5 matches and user didn't specify contextLines → auto-expand to ±20
    const suffix = () => clipped ? '\n[Search output clipped. Narrow the search or read specific source lines for exact text.]' : '';
    // Artifact lookups often match just a few import lines in different modules.
    // Keep each hit and its exact evidence, without pulling unrelated code from all
    // those modules. A mixed search or an explicit context window works as usual.
    const artifactOnly = windows.length > 0 && windows.every(({ lines, hits }) =>
      [...hits.keys()].every(i => {
        if (lines[i].length > MAX_MATCH_LINE_CHARS) return false;
        const file = /["']\.{1,2}\/(?:[\w.-]+\/)*(?:generated|dist|build)\/([\w./-]+\.(?:json|m?js|css|html))["']/.exec(lines[i])?.[1];
        return file && (args.pattern === path.basename(file) || args.pattern === path.parse(file).name);
      }));
    if (windows.length && !artifactOnly && !coverage.partial) {
      const rows: string[] = [];
      const expanded: typeof excerpts = [];
      for (const { rel, file, hash, lines, from, to, hits } of windows) {
        rows.push(`--- ${rel}:${from + 1}-${to + 1} ---`);
        let exact = true;
        for (let i = from; i <= to; i++) {
          const offset = hits.get(i);
          rows.push(offset === undefined ? `${i + 1}: ${matchPreview(lines[i])}` : `${rel}:${i + 1}:${matchPreview(lines[i], offset)}`);
          exact &&= lines[i].length <= MAX_MATCH_LINE_CHARS;
        }
        if (exact && hash) expanded.push({ file, hash, text: lines.slice(from, to + 1).join('\n') });
        clipped ||= !exact;
      }
      // Never sacrifice a later match for earlier context or authorize edits to unseen lines.
      const body = rows.join('\n');
      if (body.length <= MAX_CONTENT_CHARS) {
        await Promise.all(expanded.map(e => reportEditExcerpt(context, e.file, e.hash, e.text)));
        return `Found ${total} match(es) in ${where} [auto-expanded ±20 lines]:\n${body}${suffix()}`;
      }
      clipped = true;
    }

    const header = `Found ${coverage.partial ? 'at least ' : ''}${total} match(es) in ${where}${total > maxResults ? ` (showing first ${maxResults})` : ''}:`;
    await Promise.all(excerpts.map(excerpt => reportEditExcerpt(context, excerpt.file, excerpt.hash, excerpt.text)));
    return `${header}\n${contentLines.join('\n')}${suffix()}${coverage.note}`;
  },
}, governor);

interface GlobArgs {
  pattern: string;
  path?: string;
  maxResults?: number;
}

export const createGlobTool = (governor: IGovernor) => buildTool({
  name: 'GlobTool',
  description: `Finds files by glob pattern, returned newest-first (by modification time). Use this to locate files by name or extension when you don't know their exact path — e.g. "all test files", "every tsx component".

# Instructions
- **pattern** is a glob such as \`**/*.ts\`, \`src/**/*.tsx\`, or \`**/index.*\`.
- Results are relative to the search directory and exclude node_modules/.git/dist by default.`,
  isDestructive: false,
  workflowReadOnly: true,
  isConcurrencySafe: true,
  schema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Glob pattern, e.g. "**/*.ts".' },
      path: { type: 'string', description: 'Directory to search from (default: current working directory).' },
      maxResults: { type: 'number', description: 'Maximum file paths to return (default 500).' },
    },
    required: ['pattern'],
  },
  execute: async (args: GlobArgs, context?: any) => {
    const evidence: WorkflowEvidence | undefined = context?.workflowEvidence;
    const signal: AbortSignal | undefined = context?.signal;
    const coverage = searchCoverage(evidence);
    signal?.throwIfAborted();
    const cwd = context?.cwd || process.cwd();
    const root = resolvePath(args.path || '.', cwd);
    const maxResults = args.maxResults ?? 500;

    const matches: { file: string; mtime: number }[] = [];
    for await (const f of searchFiles(root, coverage, args.pattern, signal, evidence)) {
      const stat = await fs.stat(f).catch(() => null);
      if (stat) evidence?.stat(f, stat);
      else coverage.incomplete('File metadata unavailable');
      matches.push({ file: path.relative(cwd, f) || f, mtime: stat ? stat.mtimeMs : 0 });
    }

    const where = describeRoot(root, cwd);
    if (matches.length === 0) return `No files matched ${args.pattern} under ${where}.` + coverage.note;
    matches.sort((a, b) => b.mtime - a.mtime);
    const shown = matches.slice(0, maxResults);
    if (shown.length < matches.length) coverage.incomplete('Result limit reached');
    const suffix = matches.length > maxResults ? `\n...and ${matches.length - maxResults} more` : '';
    return `${matches.length} file(s) matched ${args.pattern} under ${where}:\n${shown.map(m => m.file).join('\n')}${suffix}${coverage.note}`;
  },
}, governor);
