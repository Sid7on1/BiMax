import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const git = promisify(execFile);
const GENERATED_FILE = /(?:^|\/)(?:generated|dist|build)\/.+\.(?:json|m?js|css|html)$|\.min\.(?:js|css)$/i;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/i;
const PROJECT_PATH = /^[\w@.()[\]/-]+$/;
const IMPORT = /(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\(\s*)["'](\.{1,2}\/[^"']+)["']/g;

function targetOf(tool: string, args: Record<string, unknown>): string | undefined {
  if (tool === 'ReadFileTool' || tool === 'GrepTool') return typeof args.path === 'string' ? args.path : undefined;
  // Recognize an inspection of a literal artifact before executing its pipeline. Commands
  // outside this small set still use normal shell execution and approval.
  if (tool !== 'BashTool' || args.background || typeof args.command !== 'string') return undefined;
  const first = args.command.split('|', 1)[0].trim();
  if (!/^(?:cat|head|tail|rg|grep)\s/.test(first)) return undefined;
  for (const match of first.matchAll(/(?:^|\s)(?:'([^']+)'|"([^"]+)"|([^\s]+))/g)) {
    const token = match[1] ?? match[2] ?? match[3];
    if (PROJECT_PATH.test(token) && GENERATED_FILE.test(token)) return token;
  }
  return undefined;
}

function modulePath(file: string): string {
  return file.replace(/(?:\.(?:web|native|ios|android))?\.[cm]?[jt]sx?$/i, '');
}

async function callers(root: string, target: string, signal?: AbortSignal): Promise<string[]> {
  const targetModule = modulePath(target);
  try {
    const { stdout } = await git('git', ['grep', '-n', '-I', '-F', '--no-textconv', '--no-recurse-submodules',
      '-e', path.posix.basename(targetModule), '--', '*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs'],
    { cwd: root, encoding: 'utf8', timeout: 1250, maxBuffer: 192_000, signal });
    const imports = new Set<string>();
    for (const line of stdout.split('\n')) {
      const match = /^([^:]+):\d+:(.*)$/.exec(line);
      if (!match) continue;
      const [, file, text] = match;
      if (!PROJECT_PATH.test(file) || !SOURCE_FILE.test(file) || GENERATED_FILE.test(file) || file === target) continue;
      const directory = path.posix.dirname(file);
      for (const [, specifier] of text.matchAll(IMPORT)) {
        if (modulePath(path.posix.join(directory, specifier)) === targetModule) imports.add(file);
      }
      if (imports.size >= 6) break;
    }
    return [...imports];
  } catch { return []; }
}

export class GeneratedSourceNavigator {
  private readonly guidance = new Map<string, Promise<string | undefined>>();

  inspect(tool: string, args: Record<string, unknown>, cwd: string, root: string, request: string,
    signal?: AbortSignal): Promise<string | undefined> | undefined {
    const target = targetOf(tool, args);
    if (!target || !PROJECT_PATH.test(target) || !GENERATED_FILE.test(target) || signal?.aborted) return undefined;
    const absolute = path.resolve(cwd, target);
    const relative = path.relative(root, absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !GENERATED_FILE.test(relative)) return undefined;
    // An explicitly named artifact remains inspectable. The redirect applies to incidental
    // generated output encountered while working on the project source.
    if (request.includes(path.basename(relative))) return undefined;
    const prior = this.guidance.get(relative);
    if (prior) return prior;
    if (this.guidance.size >= 4) return undefined;
    const result = this.findSource(root, relative, signal);
    this.guidance.set(relative, result);
    return result;
  }

  private async findSource(root: string, artifact: string, signal?: AbortSignal): Promise<string | undefined> {
    const absolute = path.join(root, artifact);
    try {
      const stat = await lstat(absolute);
      if (!stat.isFile() || stat.size < 64 * 1024 || await realpath(absolute) !== absolute) return undefined;
    } catch { return undefined; }

    const seen = new Set([artifact]);
    let frontier = [artifact];
    const chains: string[] = [];
    for (let depth = 0; depth < 3 && frontier.length && !signal?.aborted; depth++) {
      const next: string[] = [];
      const groups = await Promise.all(frontier.map(target => callers(root, target, signal)));
      for (const files of groups) for (const file of files) {
        if (seen.has(file) || next.length >= 4) continue;
        seen.add(file);
        next.push(file);
      }
      if (next.length) chains.push(next.join(', '));
      frontier = next;
    }
    if (signal?.aborted || !chains.length) return undefined;
    return `Source navigation for ${artifact}: this is a large generated artifact. Follow these tracked importers `
      + `back to the authored code: ${chains.join(' → ')}. `
      + `Inspect the outermost caller relevant to the request with ReadFileTool. For a behavior or UI change, `
      + `first check how that caller configures the shared component and which existing props it supplies. `
      + `Propose the smallest source edit there when the existing interface supports it. `
      + `The artifact was not read or changed by this inspection.`;
  }
}
