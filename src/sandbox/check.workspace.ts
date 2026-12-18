import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { preparePrivateLoopback } from './test.loopback';
import { captureWorkspaceRevisions, hashWorkspaceInput } from '../review/workspace.revision';

const clone = promisify(execFile);

// Copy disjoint package trees concurrently. Preserve symlinks (including
// relative workspace links), never hard-link dependencies back to the project.
async function cloneDependencies(source: string, dest: string, signal?: AbortSignal) {
  const names = await fs.readdir(source);
  if (names.length < 32) {
    await clone('/bin/cp', ['-cRP', source, dest], { signal, timeout: 60_000 });
    return;
  }
  await fs.mkdir(dest);
  const workers = Math.min(4, os.availableParallelism());
  const batch = Math.min(48, Math.ceil(names.length / workers));
  let next = 0;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const copy = async () => {
      while (next < names.length) {
        controller.signal.throwIfAborted();
        const paths = names.slice(next, next + batch).map(name => path.join(source, name));
        next += batch;
        await clone('/bin/cp', ['-cRP', ...paths, dest], { signal: controller.signal, timeout: 60_000 });
      }
    };
    // Wait for every writer to stop before the caller removes scratch space.
    const jobs = Array.from({ length: workers }, copy);
    try { await Promise.all(jobs); }
    catch (error) {
      stop();
      await Promise.allSettled(jobs);
      throw error;
    }
  } finally { signal?.removeEventListener('abort', stop); }
}

// The phone workspace runs the linked desktop's UI checks. The generated
// pointer is gitignored. Never hand its original destination to a build:
// the installed workspace links would send compiler output into the checkout.
const desktopLink = '.bimax-desktop-link.json';
const mobilePackages = [
  ['desktop-responder', 'apps/desktop-responder'],
  ['@bimax/protocol', 'packages/protocol'],
] as const;

async function linkedApp(root: string) {
  const file = path.join(root, desktopLink);
  const stat = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > 4096) throw new Error('Invalid desktop project link.');
  const raw = await fs.readFile(file, 'utf8');
  let desktopRoot: unknown;
  try { desktopRoot = JSON.parse(raw)?.desktopRoot; }
  catch { throw new Error('Invalid desktop project link.'); }
  if (typeof desktopRoot !== 'string' || !path.isAbsolute(desktopRoot)) throw new Error('Invalid desktop project link.');
  const app = path.join(desktopRoot, 'app');
  // The pointer alone is not authority to copy a different folder.
  for (const [name, relative] of mobilePackages) {
    const installed = path.join(app, 'node_modules', name);
    if (await fs.realpath(installed).catch(() => '') !== path.join(root, relative))
      throw new Error('The desktop dependencies are linked to another project. No check ran.');
  }
  return app;
}

async function mirrorDesktop(app: string, dir: string, work: string, signal?: AbortSignal) {
  const desktop = path.join(dir, 'desktop');
  const dest = path.join(desktop, 'app');
  await fs.mkdir(dest, { recursive: true });
  const inputs = ['scripts', 'src', 'package.json', 'package-lock.json'];
  // esbuild reads the desktop JSX transform from this config. Without it
  // a byte-for-byte renderer check compares two different builds.
  const config = await fs.lstat(path.join(app, 'tsconfig.json')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (config) {
    if (!config.isFile()) throw new Error('Unresolved desktop TypeScript config.');
    inputs.push('tsconfig.json');
  }
  for (const name of [...inputs, 'node_modules', 'node_modules/@bimax']) {
    const input = path.join(app, name);
    if (await fs.realpath(input) !== input) throw new Error('Unresolved desktop dependency.');
  }
  const engineSource = path.join(path.dirname(app), 'src');
  if (await fs.realpath(engineSource) !== engineSource) throw new Error('Unresolved desktop source.');
  await clone('/bin/cp', ['-cRP', engineSource, desktop], { signal, timeout: 60_000 });
  await clone('/bin/cp', ['-cRP', ...inputs.map(name => path.join(app, name)), dest], { signal, timeout: 60_000 });
  // The linked renderer parity check uses the desktop build's layout.
  // Mirror only its manifest and referenced CSS, never built scripts.
  const renderer = path.join(app, 'out', 'renderer');
  const manifest = path.join(renderer, 'index.html');
  if (await fs.realpath(manifest).catch(() => '') === manifest && (await fs.stat(manifest)).isFile()) {
    const html = await fs.readFile(manifest, 'utf8');
    const asset = html.match(/href="\.\/(assets\/index-[\w-]+\.css)"/)?.[1];
    if (asset) {
      const css = path.join(renderer, asset);
      if (await fs.realpath(css) !== css || !(await fs.stat(css)).isFile()) throw new Error('Unresolved desktop styles.');
      const output = path.join(dest, 'out', 'renderer');
      await fs.mkdir(path.join(output, 'assets'), { recursive: true });
      await fs.writeFile(path.join(output, 'index.html'), html);
      await fs.copyFile(css, path.join(output, asset), constants.COPYFILE_EXCL);
    }
  }
  const modules = path.join(dest, 'node_modules');
  await cloneDependencies(path.join(app, 'node_modules'), modules, signal);
  for (const [name, relative] of mobilePackages) {
    const installed = path.join(modules, name);
    if (!(await fs.lstat(installed)).isSymbolicLink() || await fs.realpath(path.dirname(installed)) !== path.dirname(installed))
      throw new Error('Expected a linked mobile dependency.');
    await fs.unlink(installed);
    await fs.symlink(path.join(work, relative), installed);
  }
  await fs.writeFile(path.join(work, desktopLink), JSON.stringify({ desktopRoot: desktop }));
  return desktop;
}

// Only the linked snapshot gets a page endpoint. Never expose the thread
// token or let a child supply the broker action, even on a partial write.
async function checkBrowser(directory: string) {
  const { BIMAX_THREAD_SOCKET: endpoint, BIMAX_THREAD_TOKEN: token } = process.env;
  if (!endpoint || !token || process.platform !== 'darwin') return undefined;
  const address = path.join(directory, 'ui.sock');
  const connections = new Set<net.Socket>();
  const server = net.createServer(client => {
    if (connections.size >= 2) { client.destroy(); return; }
    connections.add(client);
    const host = net.createConnection(endpoint);
    const finish = () => { connections.delete(client); client.destroy(); host.destroy(); };
    for (const socket of [client, host]) {
      socket.once('error', finish);
      socket.once('close', finish);
    }
    host.write(JSON.stringify({ action: 'offline-page', token }) + '\n');
    host.once('data', () => client.pipe(host));
    host.pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, resolve);
  });
  return { address, close() {
    server.close();
    for (const client of connections) client.destroy();
  } };
}

/** Build in a disposable snapshot of the same inputs used by Review. Never
 * run project code during preparation, or fall back to writing in the source. */
export async function prepareCheckWorkspace(cwd: string, signal?: AbortSignal) {
  const root = await fs.realpath(cwd);
  const files = new Map<string, { hash: string; mode: number }>();
  const snapshot = await captureWorkspaceRevisions(root, signal, [], files, true);
  signal?.throwIfAborted();
  if (!snapshot) throw new Error('Cannot capture a stable project snapshot. No check ran.');
  const revision = snapshot.review;
  // Keep check paths short enough for native Unix sockets even when the
  // host application has a long per-profile TMPDIR. mkdtemp is private.
  const tmp = await fs.realpath(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir());
  if (tmp === root || tmp.startsWith(root + path.sep)) throw new Error('Check scratch space must be outside the project.');
  const dir = await fs.mkdtemp(path.join(tmp, 'bimax-check-'));
  const work = path.join(dir, 'project');
  const home = path.join(dir, 'scratch');
  let loopback: ReturnType<typeof preparePrivateLoopback>;
  let browser: Awaited<ReturnType<typeof checkBrowser>>;
  const dispose = async () => {
    browser?.close();
    loopback?.dispose();
    // Electron presents .asar files as directories. Recursive removal then
    // retries every parent while the finished check waits for disposal.
    // Use the real filesystem only for our private copy, never a global toggle.
    const physical = process.getBuiltinModule?.('original-fs') as typeof import('node:fs') | undefined;
    await (physical?.promises ?? fs).rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
  };
  try {
    await fs.mkdir(work);
    await fs.mkdir(home, { mode: 0o700 });
    const packages = new Set([root]);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (const [file, input] of files) {
      signal?.throwIfAborted();
      if (file === root || input.hash === 'missing') continue;
      if (path.basename(file) === 'package.json') packages.add(path.dirname(file));
      const dest = path.join(work, path.relative(root, file));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(file, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      const copy = await fs.open(dest, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await copy.stat();
        if (!stat.isFile() || stat.mode !== input.mode || await hashWorkspaceInput(copy, stat.size, buffer, signal) !== input.hash)
          throw new Error('Project inputs changed while preparing the check. No check ran.');
      } finally { await copy.close(); }
    }
    // APFS clones preserve relative workspace links without sharing writable
    // files with the checkout. Never run an installer or follow external links.
    for (const folder of packages) {
      signal?.throwIfAborted();
      const modules = path.join(folder, 'node_modules');
      const stat = await fs.lstat(modules).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (!stat) continue;
      if (!stat.isDirectory() || await fs.realpath(modules) !== modules) throw new Error('Unresolved dependency directory.');
      await cloneDependencies(modules, path.join(work, path.relative(root, modules)), signal);
    }
    const app = await linkedApp(root);
    const desktop = app && await mirrorDesktop(app, dir, work, signal);
    loopback = preparePrivateLoopback(home, true);
    if (desktop && loopback) browser = await checkBrowser(loopback.dir);
    const env = { ...(browser && { BIMAX_CHECK_BROWSER: browser.address }), ...(desktop && { BIMAX_DESKTOP_REPO: desktop, BIMAX_MOBILE_REPO: work }), HOME: home, TMPDIR: home, TMP: home, TEMP: home, PWD: work,
      ...(process.platform === 'darwin' && { CFFIXED_USER_HOME: home }),
      XDG_CACHE_HOME: path.join(home, 'cache'), XDG_CONFIG_HOME: path.join(home, 'config'),
      XDG_RUNTIME_DIR: loopback?.dir ?? home, npm_config_cache: path.join(home, 'npm-cache'),
      ...(loopback && { NODE_OPTIONS: '--require=' + loopback.preload }) };
    const unchanged = async (signal?: AbortSignal) => {
      const after = await captureWorkspaceRevisions(root, signal, [], undefined, true);
      return after?.current === snapshot.current && after.review === revision &&
        await linkedApp(root).catch(() => null) === app;
    };
    if (!await unchanged(signal)) throw new Error('Check inputs changed before launch. No check ran.');
    return { dir, work, revision, snapshot: snapshot.current, unchanged, env, ipc: loopback?.dir, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export type CheckWorkspace = Awaited<ReturnType<typeof prepareCheckWorkspace>>;
