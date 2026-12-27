import { constants, type BigIntStats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isBuiltin } from 'node:module';
import type * as ts from 'typescript';
import { loadCompiler } from '../utils/compiler';
import { observeShape } from './check.invariants';
import { hashFileBytes } from '../memory/file-state-cache';
import { javascriptRepairCheck, normalizeVerificationCommand } from './run.verification';
import { captureWorkspaceRevisions } from '../review/workspace.revision';

const MAX_INPUTS = 96;
const MAX_INPUT_BYTES = 1024 * 1024;
const SOURCE_FILE = /^(?:\.\/)?(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[cm]?js$/;
const LOCAL_INPUT = /\.(?:[cm]?js|json)$/;
const SCOPED_BUILTINS = new Set(['assert', 'assert/strict', 'crypto', 'test', 'test/reporters',
  'path', 'path/posix', 'path/win32', 'url', 'util', 'stream', 'string_decoder', 'events']);
const DYNAMIC_INPUTS = new Set(['eval', 'Function', 'global', 'globalThis', 'fetch', 'WebSocket', 'Deno', 'Bun', '__non_webpack_require__']);

// Direct, npm and child-process checks share the same static argument parser.
// No shell expansion, discovery globs, loader hooks or implicit test discovery.
function nodeEntries(argv: string[]) {
  const test = argv[0] === '--test';
  const start = test ? (['--test-reporter=tap', '--test-reporter=spec'].includes(argv[1]) ? 2 : 1) : 0;
  const files = argv.slice(start);
  if (!files.length || files.length > MAX_INPUTS || (!test && files.length !== 1)
    || files.some(file => !SOURCE_FILE.test(file))) return undefined;
  return files.map(file => file.replace(/^\.\//, ''));
}

export function verificationInputTarget(command: string) {
  const normalized = normalizeVerificationCommand(command);
  const staged = javascriptRepairCheck(normalized);
  if (staged?.runner === 'node') {
    return { key: JSON.stringify(['node', staged.packageDir ?? '.', '--test --test-reporter=tap', staged.file]), entries: [staged.file], packageDir: staged.packageDir };
  }
  const [bin, ...argv] = normalized.split(' ');
  const entries = bin === 'node' && nodeEntries(argv);
  if (!entries) return { key: normalized };
  const flags = argv.slice(0, argv.length - entries.length).join(' ');
  return { key: JSON.stringify(['node', '.', flags, ...entries]), entries };
}

// A forwarding module may run Node itself. Resolve only literal arguments
// using the inherited working directory. Unrecognized code falls back to
// normal dependency analysis, which rejects opaque child processes.
function forwardedEntries(source: ts.SourceFile, root: string): ImportEdge[] | undefined {
  const ts = loadCompiler();
  const [decl, ...rest] = source.statements;
  const childProcess = (expr: ts.Expression) => ts.isCallExpression(expr) &&
    ts.isIdentifier(expr.expression) && expr.expression.text === 'require' && expr.arguments.length === 1 &&
    ts.isStringLiteral(expr.arguments[0]) && expr.arguments[0].text === 'node:child_process';
  let local: string | undefined;
  if (decl && ts.isImportDeclaration(decl)) {
    if (!ts.isStringLiteral(decl.moduleSpecifier) || decl.moduleSpecifier.text !== 'node:child_process' || decl.importClause?.name) return undefined;
    const named = decl.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named) || named.elements.length !== 1) return undefined;
    const binding = named.elements[0];
    if ((binding.propertyName ?? binding.name).text !== 'spawnSync') return undefined;
    local = binding.name.text;
  } else if (decl && ts.isVariableStatement(decl)) {
    const list = decl.declarationList;
    if (!(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1) return undefined;
    const { name, initializer } = list.declarations[0];
    if (!initializer || !childProcess(initializer) || !ts.isObjectBindingPattern(name) || name.elements.length !== 1) return undefined;
    const binding = name.elements[0];
    if (binding.initializer || binding.dotDotDotToken || !ts.isIdentifier(binding.name) ||
        (binding.propertyName ?? binding.name).getText(source) !== 'spawnSync') return undefined;
    local = binding.name.text;
  }
  const body = local ? rest : source.statements;
  if (!body.length || local === 'process') return undefined;
  const imports: ImportEdge[] = [];
  for (const statement of body) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) return undefined;
    const call = statement.expression;
    const callee = call.expression;
    const matches = local ? ts.isIdentifier(callee) && callee.text === local
      : ts.isPropertyAccessExpression(callee) && callee.name.text === 'spawnSync' && childProcess(callee.expression);
    if (!matches || call.arguments.length > 3) return undefined;
    const [exe, args, options] = call.arguments;
    if (!exe || !ts.isPropertyAccessExpression(exe) || !ts.isIdentifier(exe.expression)
      || exe.expression.text !== 'process' || exe.name.text !== 'execPath' || !args || !ts.isArrayLiteralExpression(args)) return undefined;
    if (options) {
      if (!ts.isObjectLiteralExpression(options)) return undefined;
      for (const prop of options.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || prop.name.text !== 'stdio'
          || !ts.isStringLiteral(prop.initializer) || prop.initializer.text !== 'inherit') return undefined;
      }
    }
    const argv = args.elements.map(arg => ts.isStringLiteral(arg) ? arg.text : '');
    const files = nodeEntries(argv);
    if (!files || imports.length + files.length > MAX_INPUTS) return undefined;
    for (const file of files) imports.push({ file: path.resolve(root, file) });
  }
  return imports;
}

interface ImportEdge {
  file: string;
  commonJS?: boolean;
  directoryOnly?: boolean;
  // Only static, named ESM edges can prove a re-export is unused.
  imports?: string[];
  forwards?: string[];
}

function localImports(file: string, text: string, root: string, entry: boolean) {
  const ts = loadCompiler();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const environment = new Set<string>();
  const forwarded = entry && forwardedEntries(source, root);
  if (forwarded) return { imports: forwarded, opaqueBuiltin: false, forwarded: true, environment };
  const imports: ImportEdge[] = [];
  let opaqueBuiltin = false;
  const declarationsOnly = file.endsWith('.mjs') && source.statements.every(statement =>
    ts.isFunctionDeclaration(statement) || ts.isImportDeclaration(statement));
  function unknown(): never { throw new Error('Check has unresolved inputs'); }
  const add = (spec: ts.Node | undefined, edge: Omit<ImportEdge, 'file'> = {}) => {
    // A constant suffix on the check's working directory is independent of
    // the importing file. Resolve it without evaluating any project code.
    // Other references (including rebinding process or chdir) still fail closed.
    if (edge.commonJS && spec && ts.isBinaryExpression(spec) &&
        spec.operatorToken.kind === ts.SyntaxKind.PlusToken && ts.isCallExpression(spec.left) &&
        !spec.left.arguments.length && ts.isStringLiteral(spec.right)) {
      const callee = spec.left.expression;
      const suffix = spec.right.text;
      if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) ||
          callee.expression.text !== 'process' || callee.name.text !== 'cwd' ||
          !/^\/(?:[\w.-]+\/)*[\w.-]+\/?$/.test(suffix) ||
          suffix.split('/').some(part => part === '.' || part === '..')) unknown();
      imports.push({ ...edge, file: path.resolve(root, '.' + suffix), directoryOnly: suffix.endsWith('/') });
      return;
    }
    if (!spec || !ts.isStringLiteral(spec)) unknown();
    const value = spec.text;
    if (SCOPED_BUILTINS.has(value.replace(/^node:/, ''))) return;
    if (declarationsOnly && value.startsWith('node:') && isBuiltin(value) && spec.parent && ts.isImportDeclaration(spec.parent)) {
      opaqueBuiltin = true;
      return;
    }
    if (!/^\.{1,2}\//.test(value) || (!edge.commonJS && !LOCAL_INPUT.test(value)) || /[?#%\\\0]/.test(value)) unknown();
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
      add(node.arguments[0], { commonJS: ts.isIdentifier(node.expression),
        directoryOnly: ts.isStringLiteral(node.arguments[0]) && /\/(?:\.{1,2})?$/.test(node.arguments[0].text) });
      return;
    }
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (node.text === 'process') {
        if (ts.isTypeOfExpression(parent)) return;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'env') {
          const access = parent.parent;
          // A truthiness guard cannot select a file. Never allow enumeration,
          // computed lookups, aliasing the environment, or mutation.
          let guard: ts.Node = parent;
          while (ts.isBinaryExpression(guard.parent) &&
                 guard.parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            if (guard.parent.left === guard) return;
            guard = guard.parent;
          }
          if (ts.isPropertyAccessExpression(access) && access.expression === parent) {
            const use = access.parent;
            if (ts.isDeleteExpression(use) || ts.isPostfixUnaryExpression(use) ||
                ts.isPrefixUnaryExpression(use) && use.operator !== ts.SyntaxKind.ExclamationToken ||
                ts.isBinaryExpression(use) && use.left === access && use.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && use.operatorToken.kind <= ts.SyntaxKind.LastAssignment) unknown();
            environment.add(access.name.text);
            return;
          }
        }
      }
      if (DYNAMIC_INPUTS.has(node.text) || node.text === 'require' ||
        (node.text === 'process' && !(ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'pid')) ||
        (node.text === 'module' && !(ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'exports'))) {
        unknown();
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { imports, opaqueBuiltin, source, environment };
}

// ESM loads even unused named re-exports. Keep their full dependency hashes.
// A module made solely of imports and function declarations cannot invoke its
// functions during initialization. Only exempt it if every incoming edge is
// a named re-export and every consumer of that barrel excludes those names.
function unusedReExport(file: string, entries: Set<string>, parents: Map<string, Array<ImportEdge & { from: string }>>): boolean {
  if (entries.has(file)) return false;
  const links = parents.get(file);
  return !!links?.length && links.every(link => {
    const names = link.forwards;
    if (!names || entries.has(link.from) || !link.from.endsWith('.mjs')) return false;
    const consumers = parents.get(link.from);
    return !!consumers?.length && consumers.every(edge =>
      edge.imports && edge.imports.every(name => !names.includes(name)));
  });
}

interface Input {
  hash: string;
  mode: number;
  entry?: boolean;
  environment?: string[];
}
export type VerificationInputs = ReadonlyMap<string, Input>;

// Bare node --test discovers its own entries. Bound the walk, reject
// ambiguous paths and check membership again after tracing imports. This
// never supplies command arguments or grants approval to run a test.
export async function discoveredNodeInputs(cwd: string, signal?: AbortSignal): Promise<VerificationInputs | undefined> {
  try {
    const root = await fs.realpath(cwd);
    const discover = async () => {
      const dirs = [''];
      const found: string[] = [];
      let visited = 0;
      while (dirs.length) {
        signal?.throwIfAborted();
        const dir = dirs.pop()!;
        const entries = await fs.opendir(path.join(root, dir));
        for await (const entry of entries) {
          signal?.throwIfAborted();
          if (++visited > 8192) throw new Error('Test discovery limit');
          if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
          const file = path.join(dir, entry.name);
          if (entry.isSymbolicLink()) throw new Error('Unresolved test link');
          if (entry.isDirectory()) { dirs.push(file); continue; }
          if (!/\.[cm]?[jt]s$/.test(entry.name) || (!dir.split(path.sep).includes('test') &&
            !/^(?:test|test-.*|.*[._-]test)\.[cm]?[jt]s$/.test(entry.name))) continue;
          if (!entry.isFile() || !SOURCE_FILE.test(file) || found.length >= MAX_INPUTS)
            throw new Error('Unsupported test input');
          found.push(file);
        }
      }
      return found.sort();
    };
    const entries = await discover();
    if (!entries.length) return undefined;
    const inputs = await verificationInputs(root, entries, signal);
    if (!inputs || JSON.stringify(entries) !== JSON.stringify(await discover())) return undefined;
    return inputs;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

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

export async function verificationInputs(cwd: string, entries: string[] | undefined, signal?: AbortSignal, packageDir?: string): Promise<VerificationInputs | undefined> {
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
    const manifests = new Map<string, string>();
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
        const text = new TextDecoder('utf-8', { fatal: true }).decode(content);
        if (path.basename(file) === 'package.json') manifests.set(file, text);
        return text;
      } finally { await handle.close(); }
    };

    // Resolve local CommonJS imports without loading project code or consulting
    // the host module cache. Recheck misses as well as hits to catch shadowing.
    const probes = new Map<string, string | undefined>();
    const probe = async (file: string) => {
      if (file !== root && !file.startsWith(root + path.sep)) throw new Error('Import escapes project');
      if (probes.has(file)) return probes.get(file);
      if (probes.size >= MAX_INPUTS * 5) throw new Error('Too many module candidates');
      signal?.throwIfAborted();
      const stat = await fs.lstat(file, { bigint: true }).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (stat && ((!stat.isDirectory() && !stat.isFile()) || await fs.realpath(file) !== file))
        throw new Error('Unsafe module candidate');
      const kind = stat?.isDirectory() ? 'directory' : stat ? 'file' : undefined;
      probes.set(file, kind);
      return kind;
    };
    const asFile = async (base: string) => {
      for (const file of [base, base + '.js', base + '.json', base + '.node']) {
        if (await probe(file) !== 'file') continue;
        if (!LOCAL_INPUT.test(file)) throw new Error('Opaque CommonJS input');
        return file;
      }
      return undefined;
    };
    const asIndex = async (base: string) => {
      for (const suffix of ['index.js', 'index.json']) {
        const file = path.join(base, suffix);
        if (await probe(file) === 'file') return file;
      }
      throw new Error('Unresolved directory import');
    };
    const resolveRequire = async (edge: ImportEdge) => {
      const base = edge.file;
      if (!edge.directoryOnly && base !== root) {
        const file = await asFile(base);
        if (file) return file;
      }
      if (await probe(base) !== 'directory') throw new Error('Unresolved local module');
      const manifest = path.join(base, 'package.json');
      await observe(manifest, true);
      const main = JSON.parse(manifests.get(manifest) ?? '{}').main;
      if (!main) return asIndex(base);
      if (typeof main !== 'string' || path.isAbsolute(main) || main.includes('\\')) throw new Error('Invalid package main');
      const target = path.resolve(base, main);
      if (target === base) throw new Error('Ambiguous package main');
      return await asFile(target) ?? asIndex(target);
    };

    // npm's lifecycle hooks and shell wrappers can change the input set. Follow
    // only explicit Node entries, binding the manifest and local npm config too.
    if (entries === undefined) {
      const manifest = await observe(path.join(root, 'package.json'));
      const scripts = JSON.parse(manifest ?? '{}').scripts;
      if (!scripts || 'pretest' in scripts || 'posttest' in scripts || typeof scripts.test !== 'string') return undefined;
      const [bin, ...argv] = scripts.test.split(' ');
      if (bin !== 'node' || !(entries = nodeEntries(argv))) return undefined;
      if (await observe(path.join(root, '.npmrc'), true) !== undefined) return undefined;
      if (await observe(path.join(root, 'node_modules/.bin/node'), true) !== undefined) return undefined;
    }
    const main = new Set(entries.map(entry => path.resolve(root, entry)));
    const observedEntries = new Set(main);
    const pending = [...main];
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
      const { imports, opaqueBuiltin, forwarded, source, environment } = localImports(file, text, path.resolve(root, packageDir ?? '.'), main.has(file));
      if (environment.size) inputs.get(file)!.environment = [...environment].sort();
      if (source && !file.endsWith('.mjs')) {
        try { observeShape(inputs.get(file)!, source); } catch { /* Optional observations never grant verification. */ }
      }
      if (forwarded) for (const edge of imports) observedEntries.add(edge.file);
      if (opaqueBuiltin) opaque.add(file);
      for (const edge of imports) {
        if (edge.commonJS) edge.file = await resolveRequire(edge);
        const links = parents.get(edge.file) ?? [];
        links.push({ ...edge, from: file });
        parents.set(edge.file, links);
        pending.push(edge.file);
      }
    }
    for (const file of observedEntries) inputs.get(file)!.entry = true;
    for (const file of opaque) if (!unusedReExport(file, main, parents)) return undefined;
    const candidates = [...probes];
    probes.clear();
    for (const [file, kind] of candidates) if (await probe(file) !== kind) return undefined;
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
