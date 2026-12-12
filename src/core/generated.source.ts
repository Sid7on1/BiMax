import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { canonicalTarget } from '../tools/thread.scope';
import { isApprovalReadOnlyShellCommand } from '../tools/shell.readonly';
import type { Message } from './llm.provider';
import type { EditEvidence } from '../tools/edit.evidence';

const git = promisify(execFile);
const GENERATED_FILE = /(?:^|\/)(?:generated|dist|build)\/.+\.(?:json|m?js|css|html)$|\.min\.(?:js|css)$/i;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/i;
const PROJECT_PATH = /^[\w@.()[\]/-]+$/;
const IMPORT = /(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\(\s*)["'](\.{1,2}\/[^"']+)["']/g;

function targetOf(tool: string, args: Record<string, unknown>): string | undefined {
  if (tool === 'ReadFileTool' || tool === 'GrepTool') return typeof args.path === 'string' ? args.path : undefined;
  if (tool === 'GlobTool' && typeof args.pattern === 'string' && typeof args.path !== 'string') {
    return args.pattern;
  }
  // Recognize an inspection of a literal artifact before executing its pipeline. Commands
  // outside this small set still use normal shell execution and approval.
  if (tool !== 'BashTool' || args.background || typeof args.command !== 'string') return undefined;
  if (/[;&<>`$\r\n]/.test(args.command) || !isApprovalReadOnlyShellCommand(args.command)) return undefined;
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
  private readonly observations = new Map<string, { id: string; stamp: string; text: string }>();

  // A caller edit invalidates claims about the caller, not the separate bytes
  // already observed in the output. Keep only that bounded, untrusted excerpt.
  remember(file: string, id: string, hint: string, result: string, stamp?: string) {
    if (!stamp || !result.startsWith(hint + '\n') || result.length > 4096) return;
    this.observations.set(file, { id, stamp, text: result.slice(hint.length + 1) });
    while (this.observations.size > 4) this.observations.delete(this.observations.keys().next().value!);
  }

  // ReadFileTool still checks scope, permission and the current file stamp.
  // Without a live component route it may only reuse what is still visible.
  previousRead(file: string, messages: Message[], navigation: string) {
    const prior = this.observations.get(file);
    if (!prior || !messages.some(m => m.role === 'tool' && m.tool_call_id === prior.id &&
      typeof m.content === 'string' && m.content.includes(prior.text))) return undefined;
    return { hint: navigation, props: [], references: new Map([[file, prior]]) };
  }

  async invalidate(files: string[], root: string) {
    const changed = files.map(file => path.relative(root, file));
    for (const [artifact, pending] of this.guidance) {
      const guide = await pending;
      if (!guide || changed.some(file => artifact === file || guide.includes(file))) this.guidance.delete(artifact);
    }
  }

  // Many models start with a wildcard search for an imported artifact, never a literal
  // read. Attach the verified importer chain to the first source excerpt that exposes it.
  // This is navigation metadata only. It neither replaces the read nor grants edit evidence.
  async fromExcerpts(excerpts: EditEvidence[], root: string, request: string, signal?: AbortSignal): Promise<string | undefined> {
    for (const { file, text } of excerpts) {
      if (signal?.aborted || this.guidance.size >= 4) break;
      if (!SOURCE_FILE.test(file) || GENERATED_FILE.test(file)) continue;
      for (const [, specifier] of text.matchAll(IMPORT)) {
        if (!GENERATED_FILE.test(specifier)) continue;
        const artifact = path.relative(root, path.resolve(path.dirname(file), specifier));
        if (this.guidance.has(artifact)) continue;
        const guide = await this.inspect('ReadFileTool', { path: artifact }, root, root, request, signal);
        if (guide) return guide;
      }
    }
    return undefined;
  }

  // Preserve real search matches. If a wildcard led back to a known output,
  // link it to the same source evidence without another repository scan.
  async traceInResult(result: string): Promise<string | undefined> {
    for (const [file, guide] of this.guidance) {
      if (result.includes(file)) {
        const trace = await guide;
        if (trace) return trace;
      }
    }
    return undefined;
  }

  inspect(tool: string, args: Record<string, unknown>, cwd: string, root: string, request: string,
    signal?: AbortSignal): Promise<string | undefined> | undefined {
    const target = targetOf(tool, args);
    if (!target || !PROJECT_PATH.test(target) || !GENERATED_FILE.test(target) || signal?.aborted) return undefined;
    const absolute = path.resolve(cwd, target);
    const relative = path.relative(root, absolute);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !GENERATED_FILE.test(relative)) return undefined;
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
    let missing = false;
    try {
      // Reject symlinked ancestors, including for an artifact that has not been built yet.
      if (await canonicalTarget(absolute) !== path.join(await realpath(root), artifact)) return undefined;
      const stat = await lstat(absolute);
      if (!stat.isFile() || stat.size < 64 * 1024) return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
      missing = true;
    }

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
    const state = missing ? 'This generated file is absent from the checkout.' : 'This is a large generated artifact.';
    return `Source navigation for ${artifact}: ${state} Follow these tracked importers `
      + `back to the authored code: ${chains.join(' → ')}. `
      + `This artifact was not read or changed.`;
  }
}
