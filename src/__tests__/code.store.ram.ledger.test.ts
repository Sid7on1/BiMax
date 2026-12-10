import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'node:child_process';
import { SqliteCodeVectorStore } from '../memory/sqlite.code.store';
import { RemoteEmbeddingBackend, type EmbeddingTransport } from '../memory/embeddings';

/**
 * The RAM ledger — the number the SQLite store exists to move.
 *
 * The JSON VectorStore keeps every document text and every float vector resident: correct at 500
 * memories, catastrophic for a code index (6 KB of boxed floats per chunk). The SQLite store
 * keeps only a tag map (~100 bytes/doc) and streams everything else from disk. This test
 * measures both stores over the SAME synthetic corpus and asserts the gap, plus the structural
 * invariant (zero chunk text/vector resident) that holds even where a noisy heap delta might not.
 */

const credentials = async () => ({ apiKey: 'k', baseURL: 'https://example.invalid/v1' });

interface HeapSample {
  delta: number;
  documents: number;
  embedded: number;
  residentBytes?: number;
  indexBytes?: number;
  hit?: string;
}

function sampleHeap(kind: 'json' | 'sqlite', count: number): HeapSample {
  const runner = 'Bun' in globalThis ? [] : ['--expose-gc', '--require', require.resolve('tsx/cjs')];
  const script = path.join(__dirname, 'fixtures/code.store.ram.fixture.ts');
  const run = (operation: string) => execFileSync(process.execPath, [...runner, script, kind, operation], {
    cwd: tmp, env: { ...process.env, BIMAX_STATE_DIR: tmp }, encoding: 'utf8', timeout: 25_000,
  });
  run(String(count));
  return JSON.parse(run('sample'));
}

let tmp: string;
let cwd: string;

beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-ramledger-'));
  process.chdir(tmp);
});
afterEach(() => {
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('RAM ledger: JSON vs SQLite code store', () => {
  jest.setTimeout(120_000);
  const N = 4_000; // ~4k chunks: today's real scale, already past where JSON wants to live

  test('SQLite holds a fraction of the heap, and no chunk text or vector is resident', () => {
    const json = sampleHeap('json', N);
    const sqlite = sampleHeap('sqlite', N);

    // eslint-disable-next-line no-console
    console.log(
      `\n  RAM ledger over ${N} chunks (heap-used deltas):` +
      `\n    JSON store      ${(json.delta / 1e6).toFixed(1)} MB resident` +
      `\n    SQLite store    ${(sqlite.delta / 1e6).toFixed(1)} MB resident` +
      `\n    SQLite tag map  ${(sqlite.residentBytes! / 1e6).toFixed(2)} MB (the only per-doc state)` +
      `\n    index on disk   ${(sqlite.indexBytes! / 1e6).toFixed(1)} MB\n`,
    );

    expect(json).toMatchObject({ documents: N, embedded: N, hit: 'code:src/f377.ts:L1' });
    expect(sqlite).toMatchObject({ documents: N, embedded: N, hit: json.hit });

    // The only per-document resident state is the tag map. Text or vectors would exceed this bound.
    expect(sqlite.residentBytes).toBeLessThan(N * 200);
    expect(json.delta).toBeGreaterThan(0);
    expect(sqlite.delta).toBeLessThan(json.delta * 0.75);
  });

  test('quantized vectors keep ranking order (int8 is ranking-safe)', async () => {
    // SIGNED values, on purpose: quantization is q = v/scale + 127 — a decode that drops the
    // −127 offset turns negatives positive and reranks everything confidently. The first version
    // of this test used all-positive vectors and passed while the decode was wrong.
    const near = 'alpha shared topic words appear here';
    const far = 'zzzz unrelated material nothing alike';
    const signedTransport: EmbeddingTransport = async (_u, init) => {
      const body = JSON.parse(init.body);
      const vec = (text: string): number[] => {
        const v = new Array(64).fill(0);
        let h = 0;
        for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
        for (let i = 0; i < 10; i++) v[Math.abs(h + i * 7) % 64] = (i % 2 ? -1 : 1) / 10;
        return v;
      };
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: body.input.map((t: string, i: number) => ({ embedding: vec(t), index: i })) }),
      };
    };
    const signedBackend = new RemoteEmbeddingBackend({ resolve: credentials, transport: signedTransport });
    const store = new SqliteCodeVectorStore(signedBackend, null, { storePath: path.join(tmp, 'q.db') });
    await store.storeDocuments([
      { id: 'code:a.ts:L1', text: near, tags: ['code'] },
      { id: 'code:b.ts:L1', text: far, tags: ['code'] },
    ]);
    const hits = await store.semanticSearch('alpha shared topic', 2, 0);
    expect(hits[0]?.id).toBe('code:a.ts:L1');
    expect(store.stats().embedded).toBe(2);
  });
});
