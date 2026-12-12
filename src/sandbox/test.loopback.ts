import { mkdtempSync, realpathSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { floorRoot } from './exec.sandbox';
import { isSovereign } from '../security/sovereign';

// Only an explicitly local, ephemeral Node listener and its own clients share a
// transport. No TCP exceptions, host service discovery or cross-process port map.
// This function is serialized into a standalone Node preload. Keep it self-contained.
function installLoopback(net: typeof import('node:net'), directory: string, monitor: symbol, thread: number) {
  const servers = new Map<number, { host: string; socket: string }>();
  const { listen, address } = net.Server.prototype;
  const { connect } = net.Socket.prototype;
  let port = 49152;
  type Options = { port?: number; host?: string; path?: string; fd?: number; handle?: unknown; signal?: AbortSignal; backlog?: number };
  const options = (args: unknown[]) => (typeof args[0] === 'object' ? args[0] : { port: args[0], host: args[1] }) as Options;
  const local = (host?: string): host is string => host === '127.0.0.1' || host === '::1' || host === 'localhost';
  net.Server.prototype.listen = function (this: import('node:net').Server, ...args: unknown[]) {
    const opts = options(args);
    if (opts?.port !== 0 || !local(opts.host) || opts.path || opts.fd != null || opts.handle || port > 65535)
      return Reflect.apply(listen, this, args);
    const id = port++;
    const host = opts.host;
    const socket = directory + '/' + process.pid + '-' + thread + '-' + id;
    const cb = typeof args.at(-1) === 'function' ? args.at(-1) : undefined;
    const cleanup = () => servers.delete(id);
    const ready = () => {
      this.off(monitor, failed);
      servers.set(id, { host, socket });
      this.once('close', cleanup);
      process.stderr.write('[Bimax] Isolated Node loopback uses a private Unix socket, not TCP.\n');
    };
    const failed = () => { this.off('listening', ready); };
    this.prependOnceListener('listening', ready);
    (this as import('node:events').EventEmitter).once(monitor, failed);
    try {
      return Reflect.apply(listen, this, [{ path: socket, signal: opts.signal, backlog: opts.backlog }, cb]);
    } catch (e) {
      this.off(monitor, failed);
      this.off('listening', ready);
      throw e;
    }
  };
  net.Server.prototype.address = function (this: import('node:net').Server) {
    const actual = address.call(this);
    if (typeof actual === 'string') {
      for (const [port, entry] of servers) {
        if (entry.socket === actual) return { port, address: entry.host === 'localhost' ? '127.0.0.1' : entry.host,
          family: entry.host === '::1' ? 'IPv6' : 'IPv4' };
      }
    }
    return actual;
  };
  net.Socket.prototype.connect = function (this: import('node:net').Socket, ...args: unknown[]) {
    // net.createConnection passes an already-normalized [options, callback].
    const list = Array.isArray(args[0]) ? args[0] : args;
    const opts = options(list);
    const entry = servers.get(Number(opts?.port));
    if (!entry || opts.path || !(opts.host === entry.host || entry.host === 'localhost' && opts.host === '127.0.0.1'))
      return Reflect.apply(connect, this, args);
    const cb = typeof list.at(-1) === 'function' ? list.at(-1) : undefined;
    return Reflect.apply(connect, this, [{ ...opts, path: entry.socket }, cb]);
  };
}

export function prepareTestLoopback(command: string, cwd: string) {
  const root = process.env.BIMAX_THREAD_ROOT;
  if (process.platform !== 'darwin' || process.env.BIMAX_ISOLATED_PROJECT !== '1' || !root || floorRoot() || isSovereign()) return undefined;
  const prefix = 'cd ' + cwd + ' && ';
  const invocation = (command.startsWith(prefix) ? command.slice(prefix.length) : command).trim().replace(/ 2>&1$/, '');
  if (!/^(?:(?:npm|pnpm|yarn) (?:run )?test(?::[\w-]+)*|node (?:--test|[\w./-]*test[\w.-]*\.[cm]?js)|(?:npx )?(?:jest|vitest))(?: +[\w./@+=:-]+)*$/.test(invocation)) return undefined;

  // macOS limits sockaddr_un paths to 103 bytes. Use a short, private alias
  // to an otherwise ordinary directory INSIDE the existing scratch boundary.
  const scratch = path.join(path.dirname(root), 'scratch');
  let dir: string | undefined;
  let alias: string | undefined;
  const dispose = () => {
    if (alias) try { rmSync(alias, { recursive: true, force: true }); } catch { /* Never mask the check result. */ }
    if (dir) try { rmdirSync(dir); } catch { /* Leftover sockets belong to scratch. */ }
  };
  try {
    if (!path.isAbsolute(root) || realpathSync(root) !== root || realpathSync(scratch) !== scratch) return undefined;
    dir = mkdtempSync(path.join(scratch, 'ipc-'));
    alias = mkdtempSync('/private/tmp/bimax-ipc-');
    const link = path.join(alias, 's');
    symlinkSync(dir, link);
    const preload = path.join(alias, 'local.cjs');
    writeFileSync(preload, '(' + installLoopback.toString() + ')(require("node:net"),' + JSON.stringify(link) + ',require("node:events").errorMonitor,require("node:worker_threads").threadId);', { flag: 'wx', mode: 0o600 });
    return { dir, preload, dispose };
  } catch {
    dispose();
    return undefined;
  }
}
