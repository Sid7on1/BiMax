import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { VectorStore } from '../../memory/vector.store';
import { SqliteCodeVectorStore } from '../../memory/sqlite.code.store';
import { RemoteEmbeddingBackend, type EmbeddingTransport } from '../../memory/embeddings';

/** Deterministic 64-dimensional vectors: text hash seeds a few nonzero dims — ranking is irrelevant here. */
const transport: EmbeddingTransport = async (_url, init) => {
  const body = JSON.parse(init.body);
  const vec = (text: string): number[] => {
    const v = new Array(64).fill(0);
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    for (let i = 0; i < 8; i++) v[Math.abs(h + i * 7) % 64] = 1 / 8;
    return v;
  };
  return {
    ok: true,
    status: 200,
    json: async () => ({ data: body.input.map((t: string, i: number) => ({ embedding: vec(t), index: i })) }),
  };
};

const backend = () => new RemoteEmbeddingBackend({ resolve: async () => ({ apiKey: 'k', baseURL: 'https://example.invalid/v1' }), transport });

function corpus(n: number): { id: string; text: string; tags: string[] }[] {
  const out: { id: string; text: string; tags: string[] }[] = [];
  for (let i = 0; i < n; i++) {
    const filler = Array.from({ length: 40 }, (_, j) => `token${i}_${j} line of source`).join('\n');
    out.push({ id: `code:src/f${i}.ts:L1`, text: `src/f${i}.ts :: fn${i} (lines 1-40)\n${filler}`, tags: ['code', `file:src/f${i}.ts`] });
  }
  return out;
}

// Each store is measured in a fresh runtime, outside Jest's transform cache and previous tests.
const bun = (globalThis as typeof globalThis & { Bun?: { gc(full: boolean): void } }).Bun;
const collectHeap = bun ? () => bun.gc(true) : global.gc;

async function measure() {
  const [, , kind, operation] = process.argv;
  if (kind !== 'json' && kind !== 'sqlite') throw new Error('Unknown RAM ledger store');
  const openStore = () => kind === 'json'
    ? new VectorStore(backend(), null, { storePath: path.resolve('json-store.json'), dedup: false,
      chunker: (id, text) => [{ id, text }], maxVectors: 100_000 })
    : new SqliteCodeVectorStore(backend(), null, { storePath: path.resolve('sqlite-store.db'), maxVectors: 100_000 });
  if (operation !== 'sample') {
    const count = Number(operation);
    if (!Number.isInteger(count) || count < 1) throw new Error('Invalid RAM ledger corpus size');
    await openStore().storeDocuments(corpus(count));
    return;
  }
  if (!collectHeap) throw new Error('RAM ledger requires explicit garbage collection');

  // Reopen a populated index so ingestion and its outstanding allocations cannot taint the delta.
  await setImmediate();
  collectHeap();
  const before = process.memoryUsage().heapUsed;
  const store = openStore();
  const [hit] = await store.semanticSearch('fn377', 1, 0, { tags: ['code'] });
  const id = hit?.id;
  await setImmediate();
  collectHeap();
  const delta = process.memoryUsage().heapUsed - before;

  const { documents, embedded } = store.stats();
  const residentBytes = store instanceof SqliteCodeVectorStore ? store.residentBytes() : undefined;
  const indexBytes = store instanceof SqliteCodeVectorStore ? store.stats().indexBytes : undefined;
  process.stdout.write(JSON.stringify({ delta, documents, embedded, residentBytes, indexBytes, hit: id }));
}

void measure().catch(error => {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
});
