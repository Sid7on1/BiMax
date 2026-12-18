import { once } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import { ThreadStorage } from './thread.storage';

if (parentPort && typeof workerData === 'object') {
  const port = parentPort;
  const storage = new ThreadStorage(workerData.dir);
  void storage.searchArchive(workerData.query, workerData.scope).then(result => port.postMessage({ result, recovery: storage.recoverable() }));
} else if (parentPort) {
  const port = parentPort;
  const storage = new ThreadStorage(workerData);
  void (async () => {
    for (const record of storage.scan()) {
      // Transfer one decoded conversation at a time to bound queued history memory.
      const accepted = once(port, 'message');
      port.postMessage({ type: 'thread', record });
      await accepted;
    }
    port.postMessage({ type: 'done', recovery: storage.recoverable() });
  })();
}
