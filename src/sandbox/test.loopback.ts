import { mkdtempSync, realpathSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { floorRoot } from './exec.sandbox';
import { isSovereign } from '../security/sovereign';

// Explicit local Node listeners use private Unix sockets. Only disposable
// snapshots share named sockets across their own child processes. No TCP.
// This function is serialized into a standalone Node preload. Keep it self-contained.
/* istanbul ignore next -- serialized into another Node process without the parent coverage runtime */
function installLoopback(net: typeof import('node:net'), directory: string, monitor: symbol, thread: number, shared: boolean, fs: typeof import('node:fs'),
  childProcess: typeof import('node:child_process'), Readable: typeof import('node:stream').Readable) {
  const servers = new Map<number, { host: string; socket: string }>();
  const { listen, address } = net.Server.prototype;
  const { connect } = net.Socket.prototype;
  let port = 49152;
  type Options = { port?: number; host?: string; path?: string; fd?: number; handle?: unknown; signal?: AbortSignal; backlog?: number };
  const options = (args: unknown[]) => (typeof args[0] === 'object' ? args[0] : { port: args[0], host: args[1] }) as Options;
  const local = (host?: string): host is string => host === '127.0.0.1' || host === '::1' || host === 'localhost';
  const named = (host?: string, id?: number) => shared && local(host) && Number.isInteger(id) && id! > 0 && id! <= 65535
    ? directory + '/' + (host === '::1' ? 'v6-' : 'v4-') + id : undefined;
  // All participating processes share a directory, never a TCP namespace.
  const reserve = (host: string): number | undefined => {
    while (port <= 65535) {
      const id = port++;
      if (!shared) return id;
      const name = named(host, id)!;
      try {
        fs.mkdirSync(name + '.reserved');
        if (!fs.existsSync(name)) return id;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    return undefined;
  };

  // Miniflare launches a native listener which cannot see Node's net shim.
  // Use workerd's own Unix address support inside the same private directory.
  // Translate only its readiness metadata, never HTTP traffic or test output.
  if (shared) {
    const spawn = childProcess.spawn;
    childProcess.spawn = function (...invocation: [string, string[]?, import('node:child_process').SpawnOptions?]) {
      const [file, args, options] = invocation;
      if (!/(?:^|\/)workerd$/.test(file) || !Array.isArray(args) || args[0] !== 'serve' ||
          !args.includes('--control-fd=3') || !Array.isArray(options?.stdio) || options.stdio[3] !== 'pipe')
        return Reflect.apply(spawn, childProcess, invocation);

      const ports = new Map<string, number>();
      const mapped = args.map(arg => {
        const match = /^--(socket|external)-addr=([\w.-]+)=(127\.0\.0\.1|localhost|\[::1\]):(\d+)$/.exec(arg);
        if (!match) return arg;
        const [, kind, name, address, value] = match;
        const host = address === '[::1]' ? '::1' : address;
        const id = kind === 'socket' && value === '0' ? reserve(host) : Number(value);
        const socket = named(host, id);
        if (!socket || !id) return arg;
        if (kind === 'socket') ports.set(name, id);
        return '--' + kind + '-addr=' + name + '=unix:' + socket;
      });
      const child = spawn(file, mapped, options);
      const control = child.stdio[3];
      if (!ports.size || !(control instanceof Readable)) return child;
      process.stderr.write('[Bimax] Native test listeners use private Unix sockets.\n');
      child.stdio[3] = Readable.from((async function* () {
        let tail = '';
        for await (const chunk of control.setEncoding('utf8')) {
          const lines = (tail + chunk).split('\n');
          tail = lines.pop()!;
          if (tail.length > 65536) throw new Error('Oversized runtime control message');
          for (const line of lines) {
            let event;
            try { event = JSON.parse(line); } catch { /* pass through to the runtime client */ }
            const id = event?.event === 'listen' && event.port === 0 && ports.get(event.socket);
            yield (id ? JSON.stringify({ ...event, port: id }) : line) + '\n';
          }
        }
        if (tail) yield tail;
      })(), { objectMode: false });
      return child;
    } as typeof spawn;
  }
  net.Server.prototype.listen = function (this: import('node:net').Server, ...args: unknown[]) {
    const opts = options(args);
    const fixed = named(opts?.host, opts?.port);
    if ((!fixed && opts?.port !== 0) || !local(opts.host) || opts.path || opts.fd != null || opts.handle || port > 65535)
      return Reflect.apply(listen, this, args);
    const host = opts.host;
    const id = fixed ? opts.port! : reserve(host);
    if (!id) return Reflect.apply(listen, this, args);
    const socket = named(host, id) ?? (directory + '/' + process.pid + '-' + thread + '-' + id);
    // SIGKILL leaves a Unix socket on disk. Reclaim only that same socket
    // after its registered owner has exited. A live listener still conflicts.
    const owner = socket + '.owner';
    if (fixed) {
      try {
        const stat = fs.lstatSync(socket);
        const [pid, ino] = fs.readFileSync(owner, 'utf8').split(':').map(Number);
        if (stat.isSocket() && stat.ino === ino && Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ESRCH' && fs.lstatSync(socket).ino === ino) fs.unlinkSync(socket);
          }
        }
      } catch { /* New listener or unknown owner: use normal bind semantics. */ }
    }
    const cb = typeof args.at(-1) === 'function' ? args.at(-1) : undefined;
    const cleanup = () => servers.delete(id);
    const ready = () => {
      this.off(monitor, failed);
      if (fixed) {
        try {
          fs.rmSync(owner, { force: true });
          fs.writeFileSync(owner, process.pid + ':' + fs.lstatSync(socket).ino, { flag: 'wx' });
        } catch { /* No proof of ownership means no reclamation. */ }
      }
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
    const socket = entry && (opts.host === entry.host || entry.host === 'localhost' && opts.host === '127.0.0.1')
      ? entry.socket : named(opts?.host, Number(opts?.port));
    if (!socket || opts.path) return Reflect.apply(connect, this, args);
    const cb = typeof list.at(-1) === 'function' ? list.at(-1) : undefined;
    return Reflect.apply(connect, this, [{ ...opts, path: socket }, cb]);
  };
}

export function prepareTestLoopback(command: string, cwd: string) {
  const root = process.env.BIMAX_THREAD_ROOT;
  if (process.platform !== 'darwin' || process.env.BIMAX_ISOLATED_PROJECT !== '1' || !root || floorRoot() || isSovereign()) return undefined;
  const prefix = 'cd ' + cwd + ' && ';
  const invocation = (command.startsWith(prefix) ? command.slice(prefix.length) : command).trim().replace(/ 2>&1$/, '');
  if (!/^(?:(?:npm|pnpm|yarn) (?:run )?test(?::[\w-]+)*|node (?:--test|[\w./-]*test[\w.-]*\.[cm]?js)|(?:npx )?(?:jest|vitest))(?: +[\w./@+=:-]+)*$/.test(invocation)) return undefined;

  return preparePrivateLoopback(path.join(path.dirname(root), 'scratch'));
}

export function preparePrivateLoopback(scratch: string, shared = false) {
  if (process.platform !== 'darwin' || floorRoot() || isSovereign()) return undefined;
  // macOS limits sockaddr_un paths to 103 bytes. Use a short, private alias
  // to an otherwise ordinary directory INSIDE the existing scratch boundary.
  let dir: string | undefined;
  let alias: string | undefined;
  const dispose = () => {
    if (alias) try { rmSync(alias, { recursive: true, force: true }); } catch { /* Never mask the check result. */ }
    if (dir) try { rmdirSync(dir); } catch { /* Leftover sockets belong to scratch. */ }
  };
  try {
    if (!path.isAbsolute(scratch) || realpathSync(scratch) !== scratch) return undefined;
    dir = mkdtempSync(path.join(scratch, 'ipc-'));
    alias = mkdtempSync('/private/tmp/bimax-ipc-');
    const link = path.join(alias, 's');
    symlinkSync(dir, link);
    const preload = path.join(alias, 'local.cjs');
    // tsx can inject a module-scoped function-name helper. A standalone
    // preload runs in a different process without the parent's module scope.
    const body = installLoopback.toString();
    const helper = /\b__name\(/.test(body)
      ? 'const __name=(fn,name)=>Object.defineProperty(fn,"name",{value:name,configurable:true});\n' : '';
    writeFileSync(preload, helper + '(' + body + ')(require("node:net"),' + JSON.stringify(link) + ',require("node:events").errorMonitor,require("node:worker_threads").threadId,' + shared + ',require("node:fs"),require("node:child_process"),require("node:stream").Readable);', { flag: 'wx', mode: 0o600 });
    return { dir, preload, dispose };
  } catch {
    dispose();
    return undefined;
  }
}
