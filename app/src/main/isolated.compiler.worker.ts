// The compiler is bundled with Bimax. Never run the checkout's compiler,
// package scripts, plugins or hooks when opening an Isolated copy.
import { parentPort, workerData } from 'node:worker_threads';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const { root, packages } = workerData as { root: string; packages: string[] };
const git = (args: string[], input?: string): string => execFileSync('git',
  ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8', input, timeout: 4000, maxBuffer: 2_000_000 });
const tracked = new Set(git(['ls-files', '-z']).split('\0').filter(Boolean));
const local = (file: string): boolean => path.resolve(file).startsWith(root + path.sep);
function config(file: string) {
  if (!tracked.has(path.relative(root, file)) || !local(file) || realpathSync(file) !== file || lstatSync(file).size > 128_000)
    throw new Error('Unsupported workspace config');
  return JSON.parse(readFileSync(file, 'utf8'));
}

// Support simple TS libraries with a local base config. All source roots and
// outputs are enumerated from tracked files, never from arbitrary config globs.
function compile(dir: string): boolean {
  const base = path.join(root, dir);
  const manifest = config(path.join(base, 'package.json'));
  if (!['index.js', 'dist/index.js'].includes(manifest.main?.replace(/^\.\//, ''))) return false;
  const project = config(path.join(base, 'tsconfig.json'));
  if (project.files || project.references || !['src', 'src/**/*'].includes(project.include?.join(','))) return false;
  const parent = project.extends ? config(path.resolve(base, project.extends)) : {};
  const options = { ...parent.compilerOptions, ...project.compilerOptions };
  if (parent.extends || options.rootDir !== 'src' || !['.', 'dist'].includes(options.outDir)
    || options.module?.toLowerCase() !== 'commonjs' || options.noEmit || options.plugins || options.emitDeclarationOnly) return false;
  const src = path.join(base, 'src');
  const out = path.join(base, options.outDir);
  const files = [...tracked].filter(f => f.startsWith(dir + '/src/') && /^[\w./-]+\.ts$/.test(f) && !f.endsWith('.d.ts'));
  if (!files.length || files.length > 256) return false;
  const expected = new Set<string>();
  let bytes = 0;
  for (const name of files) {
    const file = path.join(root, name);
    if (realpathSync(file) !== file || (bytes += lstatSync(file).size) > 4_000_000) return false;
    const dest = path.join(out, path.relative(src, file).slice(0, -3));
    expected.add(dest + '.js');
    if (options.declaration) expected.add(dest + '.d.ts');
  }
  if (!expected.has(path.resolve(base, manifest.main))) return false;
  const paths = [...expected].map(f => path.relative(root, f));
  const ignored = new Set(git(['check-ignore', '-z', '--stdin'], paths.join('\0') + '\0').split('\0'));
  if (!paths.every(p => ignored.has(p) && !tracked.has(p))) return false;
  for (const file of expected) {
    if (!local(file) || existsSync(file)) return false;
    for (let dir = path.dirname(file); dir !== root; dir = path.dirname(dir)) {
      if (existsSync(dir) && (realpathSync(dir) !== dir || !lstatSync(dir).isDirectory())) return false;
    }
  }
  const settings = ts.convertCompilerOptionsFromJson({
    target: options.target ?? 'es5', module: 'CommonJS', moduleResolution: 'node',
    declaration: !!options.declaration, esModuleInterop: !!options.esModuleInterop,
    strict: !!options.strict, skipLibCheck: true, rootDir: src, outDir: out,
    types: [], typeRoots: [path.join(root, 'node_modules/@types')],
  }, base);
  if (settings.errors.length) return false;
  const host = ts.createCompilerHost(settings.options);
  const allowed = (name: string) => {
    try { return local(name) && local(realpathSync(name)); } catch { return false; }
  };
  host.getCurrentDirectory = () => root;
  host.getDefaultLibFileName = opts => path.join(root, 'node_modules/typescript/lib', ts.getDefaultLibFileName(opts));
  host.fileExists = name => allowed(name) && ts.sys.fileExists(name);
  host.directoryExists = name => allowed(name) && ts.sys.directoryExists(name);
  host.readFile = name => allowed(name) ? ts.sys.readFile(name) : undefined;
  const program = ts.createProgram(files.map(f => path.join(root, f)), settings.options, host);
  const outputs = new Map<string, string>();
  if (program.getSyntacticDiagnostics().length) return false;
  const result = program.emit(undefined, (file, text) => {
    if (!expected.has(file) || (bytes += text.length) > 12_000_000) throw new Error('Unexpected emit');
    outputs.set(file, text);
  });
  if (result.emitSkipped || outputs.size !== expected.size) return false;
  const created: string[] = [];
  try {
    for (const [file, text] of outputs) {
      mkdirSync(path.dirname(file), { recursive: true });
      if (realpathSync(path.dirname(file)) !== path.dirname(file)) throw new Error('Redirected output');
      writeFileSync(file, text, { flag: 'wx' });
      created.push(file);
    }
    return true;
  } catch {
    for (const file of created) unlinkSync(file);
    return false;
  }
}

let built = 0;
for (const dir of packages) {
  try { if (compile(dir)) built++; } catch { /* An unsupported library stays unbuilt. */ }
}
parentPort?.postMessage(built);
