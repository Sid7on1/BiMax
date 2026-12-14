import net from 'node:net';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { ThreadManager } from './thread.manager';

export interface ThreadBrokerOptions {
  checkPage?: (socket: net.Socket) => Promise<unknown>;
  /** Move items inside a thread's folder to the Bin (main/bin.ts); returns where each landed, stopping at the first failure. */
  moveToBin?: (paths: string[], root: string) => Promise<{ moved: Array<{ path: string; trashPath: string | null }>; error: string | null }>;
}

/** Private local socket. An engine token identifies the sender; arguments cannot impersonate it. */
export async function createThreadBroker(manager: ThreadManager, authorizeLink: (from:string,to:string) => Promise<boolean> = async () => false, options: ThreadBrokerOptions = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bimax-threads-'));
  await fs.chmod(dir, 0o700);
  const socketPath = path.join(dir, 'broker.sock');
  const tokens = new Map<string,string>();
  const pages = new Map<net.Socket,string>();
  const server = net.createServer(socket => {
    let raw = ''; let handled = false;
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', async data => {
      if (handled) return;
      raw += data.toString('utf8');
      if (raw.length > 256_000) { socket.destroy(); return; }
      if (!raw.includes('\n')) return;
      handled = true;
      try {
        const request = JSON.parse(raw.slice(0,raw.indexOf('\n')));
        const sender = tokens.get(request.token);
        if (!sender) throw new Error('Thread capability expired');
        if (request.action === 'offline-page' && options.checkPage) {
          socket.setTimeout(0);
          pages.set(socket, sender);
          socket.once('close', () => pages.delete(socket));
          await options.checkPage(socket);
          return;
        }
        // A thread's `rm` and DeleteTool: the app moves the items to the Bin — only inside that thread's folder.
        if (request.action === 'trash') {
          if (!options.moveToBin) throw new Error('Moving items to the Bin is not available.');
          const paths = Array.isArray(request.paths) ? request.paths.filter((p: unknown): p is string => typeof p === 'string') : [];
          if (!paths.length || paths.length > 2000) throw new Error('Give between 1 and 2000 paths to move to the Bin.');
          socket.setTimeout(120_000, () => socket.destroy());
          const result = await options.moveToBin(paths, manager.get(sender).summary.root);
          socket.end(JSON.stringify({ ok: true, result }) + '\n');
          return;
        }
        if (request.action === 'link') {
          manager.get(request.to);
          socket.setTimeout(120_000,() => socket.destroy());
          const allowed = await authorizeLink(sender,request.to);
          if (!allowed || socket.destroyed || tokens.get(request.token) !== sender) throw new Error('Collaboration was not approved.');
          manager.link(sender,request.to,true);
          socket.end(JSON.stringify({ ok:true,result:'The user linked these threads. You may now exchange relevant task messages.' })+'\n');
          return;
        }
        const result = request.action === 'list'
          ? manager.list().filter(t => t.id !== sender).map(t => ({ id:t.id, title:t.title, status:t.status, linked:manager.get(sender).summary.peers.includes(t.id) }))
          : request.action === 'send' ? manager.peerMessage(sender, request.to, request.message)
          : (() => { throw new Error('Unknown thread action'); })();
        socket.end(JSON.stringify({ ok:true, result })+'\n');
      } catch (error) { socket.end(JSON.stringify({ ok:false, error:String((error as Error).message) })+'\n'); }
    });
  });
  await new Promise<void>((resolve,reject) => { server.once('error',reject); server.listen(socketPath,resolve); });
  await fs.chmod(socketPath,0o600);
  return {
    environment(id: string): Record<string,string> {
      // Revoke old generations before exposing a replacement process capability.
      for (const [token,owner] of tokens) if (owner === id) tokens.delete(token);
      for (const [page,owner] of pages) if (owner === id) page.destroy();
      const token = randomBytes(32).toString('hex'); tokens.set(token,id);
      return { BIMAX_THREAD_SOCKET:socketPath, BIMAX_THREAD_TOKEN:token, BIMAX_THREAD_ID:id };
    },
    close(): void { tokens.clear(); for (const page of pages.keys()) page.destroy(); server.close(); void fs.rm(dir,{ recursive:true, force:true }); },
  };
}
