import { once } from 'node:events';
import { MessageChannel } from 'node:worker_threads';
import { JobClient } from '../engine/job.client';

test('withdrawal racing a grant never starts work, and cancellation after admission waits for actual release', async () => {
  const { port1, port2 } = new MessageChannel();
  try {
    const client = new JobClient(port1);
    const first = new AbortController();
    const grant = client.acquire('index', first.signal);
    expect((await once(port2, 'message'))[0]).toEqual({ id: 1, op: 'ask', kind: 'index' });
    port2.postMessage({ id: 1, granted: true });
    first.abort();
    await expect(grant).rejects.toMatchObject({ name: 'AbortError' });
    expect((await once(port2, 'message'))[0]).toEqual({ id: 1, op: 'withdraw' });
    const second = new AbortController();
    const next = client.acquire('command', second.signal);
    expect((await once(port2, 'message'))[0].id).toBe(2);
    port2.postMessage({ id: 2, granted: true });
    const release = await next;
    second.abort();
    release(); release();
    expect((await once(port2, 'message'))[0]).toEqual({ id: 2, op: 'release' });
    const pending = client.acquire('search');
    expect((await once(port2, 'message'))[0].id).toBe(3);
    const signal = client.signal();
    port2.close();
    await expect(pending).rejects.toThrow(/scheduler/);
    expect(signal.aborted).toBe(true);
    await expect(client.acquire('command')).rejects.toThrow(/scheduler/);
  } finally { port1.close(); port2.close(); }
});

test('a scan publishes only on release, with a separate digest for each reader grant', async () => {
  const { port1, port2 } = new MessageChannel();
  try {
    const client = new JobClient(port1);
    const writer: import('../engine/job.client').IndexHandoff = {};
    const writing = client.acquire('index', undefined, writer);
    expect((await once(port2, 'message'))[0]).toEqual({ id: 1, op: 'ask', kind: 'index', shareIndex: true });
    port2.postMessage({ id: 1, granted: true, publish: true });
    const release = await writing;
    expect(writer.publish).toBe(true);
    writer.scanStart = process.hrtime.bigint();
    writer.revision = '1'.repeat(64);
    release();
    expect((await once(port2, 'message'))[0]).toEqual({
      id: 1, op: 'release', scanStart: writer.scanStart, revision: writer.revision,
    });
    const reader: import('../engine/job.client').IndexHandoff = {};
    const reading = client.acquire('index', undefined, reader);
    await once(port2, 'message');
    port2.postMessage({ id: 2, granted: true, revision: writer.revision });
    (await reading)();
    expect(reader.revision).toBe(writer.revision);
    expect((await once(port2, 'message'))[0]).toEqual({ id: 2, op: 'release' });
  } finally { port1.close(); port2.close(); }
});
