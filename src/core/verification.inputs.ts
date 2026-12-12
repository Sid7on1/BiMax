import { constants, type BigIntStats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isBuiltin } from 'node:module';
import * as ts from 'typescript';
import { hashFileBytes } from '../memory/file-state-cache';
import { javascriptRepairCheck, normalizeVerificationCommand } from './run.verification';
import { captureWorkspaceRevisions } from '../review/workspace.revision';

const MAX_INPUTS = 96;
const MAX_INPUT_BYTES = 1024 * 1024;
const SOURCE_FILE = /^(?:\.\/)?(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[cm]?js$/;
const LOCAL_INPUT = /\.(?:[cm]?js|json)$/;
const SCOPED_BUILTINS = new Set(['assert', 'assert/strict', 'test', 'test/reporters', 'path', 'path/posix', 'path/win32', 'url', 'util']);
const DYNAMIC_INPUTS = new Set(['eval', 'Function', 'global', 'globalThis', 'fetch', 'WebSocket', 'Deno', 'Bun', '__non_webpack_require__']);

export function verificationInputTarget(command: string) {
  const normalized = normalizeVerificationCommand(command);
  const staged = javascriptRepairCheck(normalized);
  if (staged?.runner === 'node') {
    return { key: JSON.stringify(['node', staged.packageDir ?? '.', '--test --test-reporter=tap', staged.file]), entry: staged.file };
  }
  const match = /^node (?:(--test(?: --test-reporter=tap)?) )?(\S+)$/.exec(normalized);
  if (!match || !SOURCE_FILE.test(match[2])) return { key: normalized };
  const entry = match[2].replace(/^\.\//, '');
  return { key: JSON.stringify(['node', '.', match[1] ?? '', entry]), entry };
}

interface ImportEdge {
  file: string;
  // Only static, named ESM edges can prove a re-export is unused.
  imports?: string[];
  forwards?: string[];
}

function localImports(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const imports: ImportEdge[] = [];
  let opaqueBuiltin = false;
  const declarationsOnly = file.endsWith('.mjs') && source.statements.every(statement =>
    ts.isFunctionDeclaration(statement) || ts.isImportDeclaration(statement));
  function unknown(): never { throw new Error('Check has unresolved inputs'); }
  const add = (spec: ts.Node | undefined, edge: Omit<ImportEdge, 'file'> = {}) => {
    if (!spec || !ts.isStringLiteral(spec)) unknown();
    const value = spec.text;
    if (SCOPED_BUILTINS.has(value.replace(/^node:/, ''))) return;
    if (declarationsOnly && value.startsWith('node:') && isBuiltin(value) && spec.parent && ts.isImportDeclaration(spec.parent)) {
      opaqueBuiltin = true;
      return;
    }
    if (!/^\.{1,2}\//.test(value) || !LOCAL_INPUT.test(value) || /[?#%\\]/.test(value)) unknown();
    imports.push({ file: path.resolve(path.dirname(file), value), ...edge });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const names = clause?.namedBindings;
      const imported = names && ts.isNamedImports(names) ? names.elements.map(e => (e.propertyName ?? e.name).text) : undefined;
      if (clause?.name) imported?.push('default');
      add(node.moduleSpecifier, { imports: imported });
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const names = node.exportClause;
      add(node.moduleSpecifier, { forwards: names && ts.isNamedExports(names) ? names.elements.map(e => e.name.text) : undefined });
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      if (node.arguments.length !== 1) unknown();
      add(node.arguments[0]);
      return;
    }
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (DYNAMIC_INPUTS.has(node.text) || node.text === 'require' ||
        (node.text === 'process' && !(ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'pid')) ||
        (node.text === 'module' && !(ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'exports'))) {
        unknown();
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { imports, opaqueBuiltin };
}

// ESM loads even unused named re-exports. Keep their full dependency hashes.
// A module made solely of imports and function declarations cannot invoke its
// functions during initialization. Only exempt it if every incoming edge is
// a named re-export and every consumer of that barrel excludes those names.
function unusedReExport(file: string, entry: string, parents: Map<string, Array<ImportEdge & { from: string }>>): boolean {
  if (file === entry) return false;
  const links = parents.get(file);
  return !!links?.length && links.every(link => {
    const names = link.forwards;
    if (!names || link.from === entry || !link.from.endsWith('.mjs')) return false;
    const consumers = parents.get(link.from);
    return !!consumers?.length && consumers.every(edge =>
      edge.imports && edge.imports.every(name => !names.includes(name)));
  });
}

interface Input {
  hash: string;
  mode: number;
}
export type VerificationInputs = ReadonlyMap<string, Input>;

// Only recognize a plain project eslint invocation. Opaque scripts, lifecycle
// hooks and dynamic shell wrappers still require a fresh user request.
export async function lintInputs(cwd: string, signal?: AbortSignal): Promise<VerificationInputs | undefined> {
  try {
    const inputs = new Map<string, Input>();
    if (!await captureWorkspaceRevisions(cwd, signal, [], inputs)) return undefined;
    const manifest = path.join(await fs.realpath(cwd), 'package.json');
    const observed = inputs.get(manifest);
    if (!observed || (await fs.lstat(manifest)).size > MAX_INPUT_BYTES || await fs.realpath(manifest) !== manifest) return undefined;
    const bytes = await fs.readFile(manifest);
    if (hashFileBytes(bytes) !== observed.hash) return undefined;
    const { scripts } = JSON.parse(bytes.toString('utf8'));
    if (scripts?.lint === 'eslint .' && !scripts.prelint && !scripts.postlint) return inputs;
  } catch { /* Unknown inputs remain ineligible. */ }
  return undefined;
}

function stamp(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mode}:${stat.ctimeNs}:${stat.mtimeNs}`;
}

export async function verificationInputs(cwd: string, entry: string | undefined, signal?: AbortSignal): Promise<VerificationInputs | undefined> {
  try {
    const root = await fs.realpath(cwd);
    const inputs = new Map<string, Input>();
    const stamps = new Map<string, string | undefined>();
    const fileStamp = async (file: string) => {
      const value = await fs.lstat(file, { bigint: true }).catch(error => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (!value) return undefined;
      if (!value.isFile() || await fs.realpath(file) !== file) throw new Error('Unsafe check input');
      return stamp(value);
    };
    const observe = async (file: string, optional = false) => {
      signal?.throwIfAborted();
      if (stamps.has(file)) return undefined;
      if (stamps.size >= MAX_INPUTS || !file.startsWith(root + path.sep)) throw new Error('Check input scope exceeded');
      const before = await fileStamp(file);
      stamps.set(file, before);
      if (before === undefined && optional) return undefined;
      if (before === undefined) throw new Error('Check input is missing');
      const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat({ bigint: true });
        if (before !== stamp(stat) || stat.size > MAX_INPUT_BYTES) throw new Error('Check input size or identity changed');
        // Read at most the budget even if the file grows while it is open.
        const size = Number(stat.size);
        const bytes = Buffer.alloc(size + 1);
        const { bytesRead } = await handle.read(bytes);
        if (bytesRead !== size || before !== stamp(await handle.stat({ bigint: true })) || before !== await fileStamp(file)) {
          throw new Error('Check input changed');
        }
        const content = bytes.subarray(0, bytesRead);
        inputs.set(file, { hash: hashFileBytes(content), mode: Number(stat.mode) });
        return new TextDecoder('utf-8', { fatal: true }).decode(content);
      } finally { await handle.close(); }
    };

    // npm's lifecycle hooks and shell wrappers can change the input set. Follow
    // only a single Node entry, binding the manifest and local npm config too.
    if (entry === undefined) {
      const manifest = await observe(path.join(root, 'package.json'));
      const scripts = JSON.parse(manifest ?? '{}').scripts;
      if (!scripts || 'pretest' in scripts || 'posttest' in scripts || typeof scripts.test !== 'string') return undefined;
      const match = /^node (?:--test )?([^\s]+)$/.exec(scripts.test);
      if (!match || match[1].startsWith("-") || !SOURCE_FILE.test(match[1])) return undefined;
      if (await observe(path.join(root, '.npmrc'), true) !== undefined) return undefined;
      if (await observe(path.join(root, 'node_modules/.bin/node'), true) !== undefined) return undefined;
      entry = match[1];
    }
    const main = path.resolve(root, entry);
    const pending = [main];
    const parents = new Map<string, Array<ImportEdge & { from: string }>>();
    const opaque = new Set<string>();
    while (pending.length) {
      const file = pending.pop()!;
      const text = await observe(file);
      if (text === undefined) continue;
      for (let directory = path.dirname(file); directory.startsWith(root + path.sep) || directory === root; directory = path.dirname(directory)) {
        await observe(path.join(directory, 'package.json'), true);
        if (directory === root) break;
      }
      if (file.endsWith('.json')) continue;
      const { imports, opaqueBuiltin } = localImports(file, text);
      if (opaqueBuiltin) opaque.add(file);
      for (const edge of imports) {
        const links = parents.get(edge.file) ?? [];
        links.push({ ...edge, from: file });
        parents.set(edge.file, links);
        pending.push(edge.file);
      }
    }
    for (const file of opaque) if (!unusedReExport(file, main, parents)) return undefined;
    for (const [file, previous] of stamps) {
      signal?.throwIfAborted();
      if (previous !== await fileStamp(file)) return undefined;
    }
    return inputs;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}
