import { VectorStore } from '../memory/vector.store';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodeIndex, chunkSource } from '../memory/code.index';
import { SqliteCodeVectorStore } from '../memory/sqlite.code.store';
import { openSqlite } from '../core/sqlite';
import { RemoteEmbeddingBackend, type EmbeddingTransport } from '../memory/embeddings';
import { RemoteReranker, type RerankTransport, type RerankCandidate } from '../memory/rerank';

/**
 * The code index, graded on the properties that make it an index rather than a file dump:
 * symbol-shaped chunks with honest headers, incremental sync that neither misses changes nor
 * re-embeds the world, deletion that leaves no orphans, and search that scopes by subtree.
 */

const credentials = async () => ({ apiKey: 'k', baseURL: 'https://example.invalid/v1' });

/** Keyword-axis stand-in: text about keys → [1,0], text about rendering → [0,1]. */
const axisTransport: EmbeddingTransport = async (_url, init) => {
  const body = JSON.parse(init.body);
  const vec = (text: string): number[] => {
    const keys = /key|rotate|rotation|credential|pool|token/i.test(text) ? 1 : 0;
    const render = /render|paint|frame|animat|pixel|canvas/i.test(text) ? 1 : 0;
    return keys && !render ? [1, 0] : render && !keys ? [0, 1] : [keys, render];
  };
  return {
    ok: true,
    status: 200,
    json: async () => ({ data: body.input.map((t: string, i: number) => ({ embedding: vec(t), index: i })) }),
  };
};

const backend = (model = 'fixture/a') => new RemoteEmbeddingBackend({ resolve: credentials, transport: axisTransport, model, dimensions: 2 });

test('SQLite dense selection preserves scope, ID ties, floor and rebuilt vector spaces beyond depth', async () => {
  const documents = Array.from({ length: 230 }, (_, i) => ({
    id: `d-${String(i).padStart(3, '0')}`, text: `record-${i}`, tags: [i < 100 ? 'foreign' : 'owned', ...(i === 229 ? ['exclude'] : [])],
  }));
  const embedding = {
    id: 'selection@2', dimensions: 2,
    embed: async (texts: string[], role: 'query' | 'passage') => texts.map(text => role === 'query' || Number(text.split('-')[1]) !== 228 ? [1, 0] : [0.9, Math.sqrt(0.19)]),
  };
  const store = new SqliteCodeVectorStore(embedding, null, { storePath: path.join(tmp, 'selection.db'), maxVectors: 300 });
  expect(store.available()).toBe(true);
  expect(await store.storeDocuments(documents)).toBe(true);
  const options = { mode: 'dense' as const, tags: ['owned'], excludeTags: ['exclude'], where: (tags: readonly string[]) => tags.includes('owned') };
  const hits = await store.semanticSearch('query', 8, 0, options);
  expect(hits.map(doc => doc.id)).toEqual(documents.slice(100, 108).map(doc => doc.id));
  const unrelated = await store.semanticSearch('query', 300, 0, options);
  expect(unrelated.some(doc => doc.id === 'd-228')).toBe(false);
  const otherSpace = new SqliteCodeVectorStore({ ...embedding, id: 'new-space' }, null, { storePath: path.join(tmp, 'selection.db') });
  expect(await otherSpace.semanticSearch('query', 8, 0, options)).toEqual([]);
});

function reranker(): RemoteReranker {
  // Pass-through order (identity): the rerank STAGE is graded by the memory eval; here it only
  // needs to not corrupt the pipeline when present.
  const transport: RerankTransport = async (_u, init) => {
    const body = JSON.parse(init.body) as { passages: RerankCandidate[] };
    return { ok: true, status: 200, json: async () => ({ rankings: body.passages.map((p, i) => ({ index: i, logit: 1 })) }) };
  };
  return new RemoteReranker({ resolve: credentials, transport });
}

let tmp: string;
let cwd: string;

beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-codeidx-'));
  process.chdir(tmp);
});
afterEach(() => {
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('ranked passages follow file replacement and deletion after warming the row lookup', async () => {
  const index = new CodeIndex(null, null, { root: tmp, storePath: path.join(tmp, '.breakglass', 'index.db') });
  for (let i = 0; i < 9; i++) {
    fs.writeFileSync(`part${i}.ts`, `export function renderInvoiceRecord${i}() { return ${i}; }`);
  }
  const search = () => index.search('render invoice record', 9, undefined, 'lexical');
  await index.sync(100);
  const original = await search();
  expect(original).toHaveLength(9);
  fs.unlinkSync(original[0].path);
  fs.writeFileSync(original[1].path, 'export const completelyUnrelated = true;');
  fs.writeFileSync('replacement.ts', 'export function renderInvoiceRecord() { return "fresh"; }');
  await index.sync(100);
  const updated = await search();
  expect(updated).toHaveLength(8);
  expect(updated.map(hit => hit.path)).toContain('replacement.ts');
  for (const old of original.slice(0, 2)) expect(updated.map(hit => hit.path)).not.toContain(old.path);
});

test('natural queries find identifier parts without leaking other scopes or changing excerpts', async () => {
  const store = new SqliteCodeVectorStore(null, null, { storePath: path.join(tmp, 'words.db') });
  const text = 'export function shipInvoice() {}';
  const target = { id: 'code:src/actions.ts:L1', text, tags: ['owned', 'file:src/actions.ts'] };
  await store.storeDocuments([
    { id: 'code:other.ts:L1', text: 'shipping invoices', tags: ['foreign'] },
    { id: 'code:shipping/invoices.ts:L1', text: 'const empty = true;', tags: ['owned'] },
    target,
  ]);
  for (const query of ['shipping invoices', 'shipInvoice']) {
    const hits = await store.semanticSearch(query, 5, 0, { tags: ['owned'] });
    expect(hits.map(hit => hit.id)).toEqual([target.id]);
    expect(hits[0].metadata.content).toEqual(text);
  }
});

test('compound implementation names need body evidence and leave room for shared dependencies', async () => {
  const store = new SqliteCodeVectorStore(null, null, { storePath: path.join(tmp, 'imports.db') });
  const sources: Record<string, { s: number; i: string[] }> = {};
  const caller = 'dispatch invoice queue retries';
  const file = (path: string, text: string, ...imports: string[]) => {
    sources[path] = { s: 128, i: imports };
    return { id: 'code:' + path + ':L1', text, tags: ['owned'] };
  };
  await store.storeDocuments([
    file('relay.ts', caller, 'store.ts'), file('router.ts', caller, 'store.ts'),
    file('backup.ts', caller, 'other.ts'), file('sync.ts', caller, 'invoice.queue.ts'),
    file('socket.ts', caller, 'invoice.queue.ts'), file('invoice.queue.ts', 'invoice queue retries', 'other.ts'),
    file('store.ts', 'invoice queue retries', 'other.ts'), file('other.ts', 'unrelated'),
    file('lookup.ts', 'unrelated', 'store.ts'), file('dispatch.invoice.queue.ts', 'unrelated'),
  ]);
  // A large shared module may only have one relevant passage. A third,
  // unrelated caller should not veto the two independent matching ones.
  sources['store.ts'].s = 48000;
  const ids = (await store.semanticSearch(caller, 5, 0, { sources })).map(doc => doc.id);
  expect(ids[0]).toBe('code:invoice.queue.ts:L1');
  expect(ids).toContain('code:store.ts:L1');
  expect(ids).not.toContain('code:dispatch.invoice.queue.ts:L1');
  expect(new Set(ids).size).toBe(5);
});

test('a named implementation can outrank callers without changing the five retrieved files', async () => {
  const store = new SqliteCodeVectorStore(null, null, { storePath: path.join(tmp, 'callers.db') });
  const query = 'renew expired payment session credentials';
  const contents: Record<string, string> = {
    'dialog.ts': query,
    'renew.ts': 'renew expired payment credentials',
    'account.ts': 'renew payment credentials',
    'time.ts': 'expired session',
    'invoice.ts': 'payment session',
    'logger.ts': 'expired credentials',
    'report.ts': 'session account',
    'archive.ts': 'payment report',
    'unrelated.ts': 'other',
  };
  await store.storeDocuments(Object.entries(contents).map(([name, text]) => ({
    id: 'code:' + name + ':L1', text, tags: ['owned'],
  })));
  const rank = async (imports: Record<string, string[]>, limit = 5) => {
    const sources = Object.fromEntries(Object.keys(contents).map(name => [name, { s: 1000, i: imports[name] }]));
    return (await store.semanticSearch(query, limit, 0, { sources })).map(doc => doc.id);
  };
  const initial = await rank({});
  expect(initial[0]).toBe('code:dialog.ts:L1');
  const callers = { 'dialog.ts': ['renew.ts'], 'account.ts': ['renew.ts'] };
  const ranked = await rank(callers);
  expect(ranked[0]).toBe('code:renew.ts:L1');
  expect(await rank(callers, 1)).toEqual([ranked[0]]);
  expect([...ranked].sort()).toEqual([...initial].sort());
  // A cycle, a self-reference or an importer outside the results cannot
  // establish that the leading match is merely a caller.
  expect((await rank({ ...callers, 'renew.ts': ['dialog.ts'] }))[0]).toBe(initial[0]);
  expect((await rank({ 'renew.ts': ['renew.ts'], 'unrelated.ts': ['renew.ts'] }))[0]).toBe(initial[0]);
});

describe('keeping relevant files in a crowded shortlist', () => {
  test('a close implementation outranks its named caller only with full query coverage', async () => {
    const store = new SqliteCodeVectorStore(null, null, { storePath: path.join(tmp, 'labels.db') });
    const sources: Record<string, { s: number; i: string[] }> = {};
    const file = (name: string, text: string, ...imports: string[]) => {
      sources[name] = { s: 1400, i: imports };
      return { id: 'code:' + name + ':L1', text, tags: ['owned'] };
    };
    const query = 'render parcel tracking label';
    await store.storeDocuments([
      file('parcel.tracking.ts', query + ' from delivery database using helper', 'paint.ts'),
      file('paint.ts', query),
      ...['parcel', 'label', 'tracking', 'render', 'parcel'].map((word, i) => file('part' + i + '.ts', word)),
      ...Array.from({ length: 8 }, (_, i) => file('extra' + i + '.ts', 'other')),
    ]);
    const first = async () => (await store.semanticSearch(query, 1, 0, { sources }))[0].id;
    expect(await first()).toBe('code:paint.ts:L1');
    await store.storeDocuments([file('paint.ts', 'render parcel tracking')]);
    expect(await first()).toBe('code:parcel.tracking.ts:L1');
  });

  async function search(text: string, callers: string[], imports: string[] = []) {
    const store = new SqliteCodeVectorStore(null, null, { storePath: path.join(tmp, 'delivery.db') });
    const sources: Record<string, { s: number; i: string[] }> = {};
    const file = (name: string, content: string | string[], ...deps: string[]) => {
      if (callers.includes(name)) deps.push('shipment.ts');
      sources[name] = { s: name === 'shipment.ts' ? 14000 : 1400, i: deps };
      return [content].flat().map((body, i) => ({ id: 'code:' + name + ':L' + (i + 1), text: body, tags: ['owned'] }));
    };
    await store.storeDocuments([
      file('dispatch.ts', 'shipment routing priority courier', 'clock.ts', 'rule.ts'),
      file('hub.ts', 'shipment routing deadline courier', 'clock.ts'),
      file('batch.ts', 'shipment routing priority deadline', 'rule.ts'),
      file('clock.ts', 'routing deadline'),
      file('rule.ts', ['routing priority', 'routing priority']),
      file('shipment.ts', text, ...imports),
      file('car.ts', 'routing'),
      file('bike.ts', 'routing priority'),
      file('records.ts', 'deadline courier'),
      file('records2.ts', 'deadline'),
      file('records3.ts', 'courier'),
      ...Array.from({ length: 15 }, (_, i) => file('other' + i + '.ts', i < 2 ? 'routing deadline priority' : 'other')),
    ].flat());
    const hits = await store.semanticSearch('shipment routing priority deadline courier', 5, 0, { sources });
    return hits.map(hit => hit.id);
  }

  test('independent matching consumers can recover a helper with sparse text', async () => {
    expect(await search('shipment', ['dispatch.ts', 'hub.ts'])).toContain('code:shipment.ts:L1');
  });

  test('matching imports do not promote a filename without supporting code', async () => {
    expect(await search('unrelated', ['dispatch.ts', 'hub.ts'])).not.toContain('code:shipment.ts:L1');
  });

  test('a strong caller survives competing shared dependencies', async () => {
    const hits = await search('shipment deadline courier ' + 'other '.repeat(6), [], ['hub.ts']);
    expect(hits).toContain('code:shipment.ts:L1');
    expect(hits).toContain('code:hub.ts:L1');
  });
});

test('older indexes gain word search on reopen and discard postings on replace and delete', async () => {
  const storePath = path.join(tmp, 'legacy.db');
  const db = openSqlite(storePath)!;
  const id = 'code:src/actions.ts:L1';
  db.exec('CREATE TABLE docs (id TEXT PRIMARY KEY, tags TEXT NOT NULL, last_used INTEGER NOT NULL)');
  db.exec('CREATE VIRTUAL TABLE fts USING fts5(id UNINDEXED, content)');
  db.prepare('INSERT INTO docs VALUES (?, ?, ?)').run(id, '["code"]', 1);
  db.prepare('INSERT INTO fts VALUES (?, ?)').run(id, 'function reconcilePayment() {}');
  db.close();

  const store = new SqliteCodeVectorStore(null, null, { storePath });
  const ids = async (query: string) => (await store.semanticSearch(query, 5)).map(hit => hit.id);
  expect(await ids('reconciled payments')).toEqual([id]);
  expect(await store.storeDocuments([{ id, text: 'function cancelBooking() {}', tags: ['code'] }])).toBe(true);
  expect(await ids('reconciled payments')).toEqual([]);
  expect(await ids('cancelled bookings')).toEqual([id]);
  expect(await store.deleteWhere(doc => doc.id === id)).toBe(1);
  expect(await ids('cancelled bookings')).toEqual([]);
});

const SAMPLE_TS = `import { Logger } from '../utils';

const DEFAULT_MODEL = 'x';

export function rotateKey(pool: string[]): string {
  return pool[0];
}

export class KeyManager {
  private keys: string[] = [];
  pick(): string { return rotateKey(this.keys); }
}

const longTail = 1;
`;

describe('chunkSource', () => {
  test('chunks begin at declarations and carry the contextual header', () => {
    const chunks = chunkSource('src/credits/keys.ts', SAMPLE_TS, true);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    // The header rides into BOTH retrievers — that is the technique under test.
    expect(chunks[0].text.startsWith('src/credits/keys.ts :: ')).toBe(true);
    const fn = chunks.find((c) => c.symbol === 'rotateKey');
    expect(fn).toBeTruthy();
    expect(fn!.text).toContain('export function rotateKey');
    // Line tags are honest: the chunk's id line matches its declared start.
    expect(fn!.id).toBe(`code:src/credits/keys.ts:L${fn!.startLine}`);
  });

  test('headers can be switched off (the A/B position)', () => {
    const chunks = chunkSource('a.ts', 'function foo() {}\n', false);
    expect(chunks[0].text).not.toContain(' :: ');
  });

  test('consecutive chunks overlap so a seam never eats a declaration', () => {
    const lines = Array.from({ length: 300 }, (_, i) => (i % 40 === 0 ? `function f${i}() {` : `  // line ${i}`)).join('\n');
    const chunks = chunkSource('big.ts', lines, true);
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].endLine).toBeGreaterThan(chunks[i - 1].endLine);
      expect(chunks[i].symbol).toBe('f' + i * 40);
      expect(chunks[i].startLine).toBeLessThanOrEqual(chunks[i - 1].endLine + 1);
    }
  });
});

describe('CodeIndex sync', () => {
  test('a fresh nested store path indexes on first launch and survives restart', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'fresh.ts'), 'export const FIRST_LAUNCH_SENTINEL = true;\n');
    const storePath = path.join(tmp, '.breakglass', 'memory', 'code-index.db');

    const firstIndex = new CodeIndex(null, null, { root: tmp, storePath });
    expect(await firstIndex.sync(100)).toMatchObject({ indexed: 1, pending: 0 });
    expect(firstIndex.stats().documents).toBeGreaterThan(0);
    expect((await firstIndex.search('FIRST_LAUNCH_SENTINEL', 3, undefined, 'lexical'))[0]?.path).toBe('src/fresh.ts');

    const restarted = new CodeIndex(null, null, { root: tmp, storePath });
    expect(await restarted.sync(100)).toMatchObject({ indexed: 0, pending: 0 });
    expect(restarted.stats().documents).toBe(firstIndex.stats().documents);
    expect((await restarted.search('FIRST_LAUNCH_SENTINEL', 3, undefined, 'lexical'))[0]?.path).toBe('src/fresh.ts');
  });

  test('migrates old windows incrementally and keeps a second matching file visible', async () => {
    const storePath = path.join(tmp, '.breakglass', 'memory', 'code-index.db');
    const repeated = Array.from({ length: 5 }, (_, i) =>
      'export function fn' + i + '() { return inventoryLookup(); }\n' + '// context\n'.repeat(16)).join('');
    fs.writeFileSync(path.join(tmp, 'one.ts'), repeated);
    fs.writeFileSync(path.join(tmp, 'two.ts'), 'export const value = inventoryLookup();\n' + '// padding\n'.repeat(50));
    const open = () => new CodeIndex(null, null, { root: tmp, storePath });
    const first = open();
    expect((await first.sync(100)).indexed).toBe(2);
    const manifest = storePath + '.manifest.json';
    const files = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    for (const key of Object.keys(files)) delete files[key].layout;
    fs.writeFileSync(manifest, JSON.stringify(files));
    expect(await open().sync(1)).toMatchObject({ indexed: 1, pending: 1 });
    const second = open();
    expect(await second.sync(1)).toMatchObject({ indexed: 1, pending: 0 });
    expect((await second.sync(1)).indexed).toBe(0);
    const hits = await second.search('inventoryLookup', 2, undefined, 'lexical');
    expect(new Set(hits.map(hit => hit.path))).toEqual(new Set(['one.ts', 'two.ts']));
    expect(await second.search('inventoryLookup', 2, 'one.ts', 'lexical')).toHaveLength(2);
  });

  test('a refused capacity write remains pending instead of poisoning the manifest', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), 'export const one = 1;\n');
    fs.writeFileSync(path.join(tmp, 'src', 'b.ts'), 'export const two = 2;\n');
    const storePath = path.join(tmp, 'limited.db');
    const limited = new CodeIndex(null, null, { root: tmp, storePath, maxVectors: 1 });
    const refused = await limited.sync(100);
    expect(refused.indexed).toBe(0);
    expect(refused.pending).toBe(2);

    const roomier = new CodeIndex(null, null, { root: tmp, storePath, maxVectors: 10 });
    const retried = await roomier.sync(100);
    expect(retried.indexed).toBe(2);
    expect(retried.pending).toBe(0);
  });

  test('commits in slices and yields, so timer-driven liveness survives a big batch', async () => {
    // A bounded batch is not a non-blocking one. Committing the whole budget in a single pass held
    // the event loop for ~15s on a 200-file batch, which stops every timer in the process — and
    // the engine's protocol heartbeat IS a timer, so the desktop supervisor killed the engine as
    // "unresponsive" mid-boot and then did it again on every restart. Two properties, together:
    // rows land WHILE the sync is still running, and a timer gets to run while it does.
    //
    // SIXTY files, not six. With six the whole sync could finish BETWEEN two ticks of the 1 ms
    // sampler, so "a tick saw a partial index" was a coin flip — measured 2 failures in 6 runs, on
    // the one test that guards the fix above. A flaky guard on a crash-loop fix is worse than none:
    // it teaches people to re-run instead of to look. Sixty yields give the sampler a wide window
    // without making the test slow (these files are one line each).
    fs.mkdirSync(path.join(tmp, 'src'));
    const FILES = 60;
    for (let i = 0; i < FILES; i += 1) {
      fs.writeFileSync(path.join(tmp, 'src', `f${i}.ts`), `export const value${i} = ${i};\n`);
    }
    const index = new CodeIndex(null, null, {
      root: tmp,
      storePath: path.join(tmp, 'sliced.db'),
      sliceBudgetMs: 0, // yield after every file — the boundary under test, not the 250ms default
    });

    const midFlight: number[] = [];
    const ticker = setInterval(() => midFlight.push(index.stats().documents), 1);
    let result: Awaited<ReturnType<typeof index.sync>>;
    try {
      result = await index.sync(FILES + 40);
    } finally {
      clearInterval(ticker);
    }

    // The timer ran at all (the loop was never held for the whole sync) AND saw a partial index
    // (the commit is incremental, not one write at the end).
    expect(midFlight.length).toBeGreaterThan(0);
    expect(midFlight.some((n) => n > 0 && n < index.stats().documents)).toBe(true);

    // Slicing must not cost correctness: every file lands, and a re-sync is still a no-op.
    expect(result).toMatchObject({ indexed: FILES, pending: 0 });
    expect((await index.search('value4', 3, undefined, 'lexical'))[0]?.path).toBe('src/f4.ts');
    expect(await index.sync(FILES + 40)).toMatchObject({ indexed: 0, pending: 0 });
  });

  test('a slice that fails to store leaves its files pending and keeps the old rows', async () => {
    // Per-slice all-or-nothing. `rescanned` drives the stale-row sweep, so a file whose
    // replacement never committed must not contribute its tag — otherwise the sweep deletes the
    // rows the failed write was supposed to replace and the file is left indexed by nothing.
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), 'export const alpha = 1;\n');
    const storePath = path.join(tmp, 'partial.db');

    const seeded = new CodeIndex(null, null, { root: tmp, storePath, sliceBudgetMs: 0 });
    expect(await seeded.sync(100)).toMatchObject({ indexed: 1 });
    const before = seeded.stats().documents;
    expect(before).toBeGreaterThan(0);

    // A one-byte disk ceiling refuses every write, even when the chunker combines both declarations
    // into one replacement chunk. The former maxVectors-only fixture did not actually refuse.
    fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), 'export const alpha = 2;\nexport const beta = 3;\n');
    const refusing = new CodeIndex(null, null, { root: tmp, storePath, maxVectors: 1, maxIndexBytes: 1, sliceBudgetMs: 0 });
    const refused = await refusing.sync(100);
    expect(refused.indexed).toBe(0);
    expect(refused.pending).toBe(1);
    expect(refusing.stats().documents).toBe(before); // old rows intact, nothing swept
  });

  test('indexes, then re-indexes only what changed, then forgets deletions', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), 'export const keyPool = rotate(creds);\n');
    fs.writeFileSync(path.join(tmp, 'src', 'b.ts'), 'export function paint(frame: number): void {}\n');

    const index = new CodeIndex(backend(), null, { storePath: path.join(tmp, 'idx.json') });
    const first = await index.sync(100);
    expect(first.indexed).toBe(2);
    expect(first.pending).toBe(0);
    expect(index.stats().documents).toBeGreaterThanOrEqual(2);

    // Unchanged tree → nothing to do.
    const second = await index.sync(100);
    expect(second.indexed).toBe(0);

    // A touch re-indexes exactly that file, not its neighbour.
    const later = Date.now() / 1000 + 5;
    fs.utimesSync(path.join(tmp, 'src', 'a.ts'), later, later);
    const third = await index.sync(100);
    expect(third.indexed).toBe(1);

    // Deleting the file removes its chunks — orphaned code outranks real code in every search.
    fs.rmSync(path.join(tmp, 'src', 'b.ts'));
    const fourth = await index.sync(100);
    expect(fourth.removed).toBeGreaterThanOrEqual(1);
    const hits = await index.search('paint frame', 10);
    expect(hits.every((h) => h.path !== 'src/b.ts')).toBe(true);
  });

  test('one embedding batch for a whole sync (not one HTTP call per file)', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    let calls = 0;
    const countingBackend = new RemoteEmbeddingBackend({
      resolve: credentials,
      transport: async (u, init) => {
        calls++;
        return axisTransport(u, init);
      },
    });
    for (let i = 0; i < 5; i++) {
      fs.writeFileSync(path.join(tmp, 'src', `f${i}.ts`), `export function rotate${i}(keys: string[]) { return keys; }\n`);
    }
    const index = new CodeIndex(countingBackend, null, { storePath: path.join(tmp, 'idx.json') });
    await index.sync(100);
    expect(calls).toBe(1); // 5 files, 5 chunks, one batch
  });

  test('similar files are NOT merged (dedup is off for code)', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'one.ts'), 'export function rotateKey(pool: string[]) { return pool[0]; }\n');
    fs.writeFileSync(path.join(tmp, 'src', 'two.ts'), 'export function rotateKey(pool: string[]) { return pool[0]; }\n');
    const index = new CodeIndex(backend(), null, { storePath: path.join(tmp, 'idx.json') });
    await index.sync(100);
    const both = await index.search('rotate key pool', 10);
    const paths = new Set(both.map((h) => h.path));
    expect(paths.has('src/one.ts')).toBe(true);
    expect(paths.has('src/two.ts')).toBe(true);
  });

  test('semantic search finds intent phrasings with no shared token, pathPrefix scopes', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.mkdirSync(path.join(tmp, 'app'));
    fs.writeFileSync(path.join(tmp, 'src', 'creds.ts'), 'export function pickFromPool(): string { /* credential rotation */ return ""; }\n');
    fs.writeFileSync(path.join(tmp, 'app', 'ui.ts'), 'export function repaint(): void { /* render frame */ }\n');

    const index = new CodeIndex(backend(), reranker(), { storePath: path.join(tmp, 'idx.json') });
    await index.sync(100);

    // "swap the token" shares no token with the file (which says credential/pool/rotate) — the
    // dense stage must carry it. 'token' lights the credentials axis of the fixture space only.
    const hits = await index.search('where do we swap the token before each request', 3);
    expect(hits[0]?.path).toBe('src/creds.ts');
    expect(index.stats().lastMode.dense).toBe(true);

    // Scoped search cannot leak outside its subtree.
    const scoped = await index.search('secret swap', 5, 'app');
    expect(scoped.every((h) => h.path.startsWith('app'))).toBe(true);
  });

  test('keyless lexical search returns an exact identifier inside a long chunk', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    const filler = Array.from({ length: 65 }, (_, i) => `const filler${i} = ${i};`).join('\n');
    fs.writeFileSync(path.join(tmp, 'src', 'long.ts'), `${filler}\nexport const UNIQUE_SENTINEL_XYZ = true;\n`);
    const index = new CodeIndex(null, null, { root: tmp, storePath: path.join(tmp, 'lexical.db') });
    await index.sync(100);
    const hits = await index.search('UNIQUE_SENTINEL_XYZ', 3, undefined, 'lexical');
    expect(hits[0]?.path).toBe('src/long.ts');
  });
});

describe('SQLite embedding-space integrity', () => {
  test('changing the embedding model backfills every chunk into the active space', async () => {
    const storePath = path.join(tmp, 'space.db');
    const oldStore = new SqliteCodeVectorStore(backend('fixture/old'), null, { storePath });
    expect(await oldStore.storeDocuments([
      { id: 'code:src/a.ts:L1', text: 'rotate credential pool', tags: ['code'] },
    ])).toBe(true);
    expect(oldStore.stats()).toMatchObject({ embedded: 1, pending: 0 });

    const migrated = new SqliteCodeVectorStore(backend('fixture/new'), null, { storePath });
    expect(migrated.stats()).toMatchObject({ embedded: 0, pending: 1 });
    expect(await migrated.backfillPending(10)).toEqual({ embedded: 1, pending: 0 });
    expect(migrated.stats()).toMatchObject({ embedded: 1, pending: 0 });
  });

  test('dense-only search abstains when every cosine is below the configured floor', async () => {
    const store = new SqliteCodeVectorStore(backend(), null, {
      storePath: path.join(tmp, 'abstain.db'),
      minDenseScore: 0.2,
    });
    await store.storeDocuments([
      { id: 'code:src/a.ts:L1', text: 'rotate credential pool', tags: ['code'] },
    ]);
    expect(await store.semanticSearch('completely unrelated astronomy', 3, 0, { mode: 'dense' })).toEqual([]);
    expect(store.lastSearchMode().dense).toBe(false);
  });
});

describe('graph expansion and retrieval modes', () => {
  test('the HitExpander attaches structural neighbours to the top hits, and survives failure', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), 'export function rotateToken(pool: string[]): string { return pool[0]; }\n');
    let fail = false;
    const index = new CodeIndex(backend(), null, {
      storePath: path.join(tmp, 'idx.json'),
      expandHit: async (hit) => {
        if (fail) throw new Error('graph exploded');
        return [`src/other.ts · caller (${hit.symbol})`];
      },
    });
    await index.sync(100);
    const hits = await index.search('rotate the token pool', 3);
    expect(hits[0]?.related).toEqual(['src/other.ts · caller (rotateToken)']);
    // A dead graph must cost the annotation, never the hit.
    fail = true;
    const still = await index.search('rotate the token pool', 3);
    expect(still[0]?.path).toBe('src/a.ts');
    expect(still[0]?.related).toEqual([]);
  });

  test('mode: lexical makes zero embedding calls; dense skips BM25; hybrid runs both', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), 'export function rotateToken(pool: string[]): string { return pool[0]; }\n');
    let embedCalls = 0;
    const counting = new RemoteEmbeddingBackend({
      resolve: credentials,
      transport: async (u, init) => { embedCalls++; return axisTransport(u, init); },
    });
    const index = new CodeIndex(counting, null, { storePath: path.join(tmp, 'idx.json') });
    await index.sync(100); // the sync's own embeds
    const afterSync = embedCalls;

    await index.search('rotate the token pool', 3, undefined, 'lexical');
    expect(embedCalls).toBe(afterSync); // no query embed — the point of the mode

    await index.search('rotate the token pool', 3, undefined, 'dense');
    expect(embedCalls).toBe(afterSync + 1);

    await index.search('rotate the token pool', 3, undefined, 'hybrid');
    expect(embedCalls).toBe(afterSync + 2);
  });
});

describe('retrieval during service changes', () => {
  test('a failed replacement cannot rank newly indexed content with its old vector', async () => {
    const embeddings = backend();
    const store = new SqliteCodeVectorStore(embeddings, null, { storePath: path.join(tmp, 'refresh.db') });
    const replace = (text: string) => store.storeDocuments([{ id: 'a', tags: [], text }]);
    await replace('rotate credentials');
    jest.spyOn(embeddings, 'embed').mockResolvedValueOnce(null);
    await replace('render pixels');
    expect(store.stats().pending).toBe(1);
    expect(await store.semanticSearch('pool', 1, 0, { mode: 'dense' })).toEqual([]);
    expect(await store.semanticSearch('pixels', 1, 0)).toHaveLength(1);
    expect(await store.backfillPending()).toEqual({ embedded: 1, pending: 0 });
    expect(await store.semanticSearch('canvas', 1, 0, { mode: 'dense' })).toHaveLength(1);
  });

  test('backfill uses the observed width and discards responses for replaced or deleted documents', async () => {
    const storePath = path.join(tmp, 'rebuild.db');
    await new SqliteCodeVectorStore(null, null, { storePath }).storeDocuments(
      ['keep', 'change', 'delete'].map(id => ({ id, tags: [], text: 'rotate credentials' })),
    );
    const embeddings = new RemoteEmbeddingBackend({ resolve: credentials, transport: axisTransport, model: 'fixture/b', dimensions: 99 });
    const store = new SqliteCodeVectorStore(embeddings, null, { storePath });
    const embed = embeddings.embed.bind(embeddings);
    jest.spyOn(embeddings, 'embed').mockImplementationOnce(async (texts, role) => {
      await store.deleteWhere(doc => doc.id === 'delete');
      jest.spyOn(embeddings, 'embed').mockResolvedValueOnce(null);
      await store.storeDocuments([{ id: 'change', tags: [], text: 'render frame' }]);
      return embed(texts, role);
    });
    expect(await store.backfillPending()).toEqual({ embedded: 1, pending: 1 });
    expect(embeddings.dimensions).toBe(2);
    expect((await store.semanticSearch('pool', 5, 0, { mode: 'dense' })).map(item => item.id)).toEqual(['keep']);
    expect(store.stats()).toMatchObject({ documents: 2, embedded: 1 });
  });

  test('late corpus terms survive a long request even when embeddings are offline', async () => {
    const store = new SqliteCodeVectorStore(null, null, { storePath: path.join(tmp, 'late.db') });
    await store.storeDocuments([{ id: 'a', tags: [], text: 'rotate credentials' }]);
    const preamble = Array.from({ length: 55 }, (_, i) => 'unknown' + i).join(' ');
    expect(await store.semanticSearch(preamble + ' credentials', 1, 0)).toHaveLength(1);
  });

  test('empty and out-of-scope searches send nothing to the provider', async () => {
    const embeddings = backend();
    const spy = jest.spyOn(embeddings, 'embed');
    const code = new SqliteCodeVectorStore(embeddings, null, { storePath: path.join(tmp, 'empty.db') });
    const memory = new VectorStore(embeddings, null, { storePath: path.join(tmp, 'memory.json') });
    for (const store of [memory, code]) expect(await store.semanticSearch('rotation')).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    await memory.storeDocument('a', 'rotate credentials', ['other']);
    await code.storeDocuments([{ id: 'a', tags: ['other'], text: 'rotate credentials' }]);
    spy.mockClear();
    for (const store of [memory, code]) expect(await store.semanticSearch('rotation', 1, 0, { excludeTags: ['other'] })).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});

test('parent retrieval excludes sibling worktree sources but a worker still indexes its own checkout', async () => {
  const copy = path.join(tmp, '.bimax', 'worktrees', 'worker');
  fs.mkdirSync(copy, {recursive: true});
  fs.writeFileSync(path.join(tmp, 'main.ts'), 'export const parentOnly = 1;');
  fs.writeFileSync(path.join(copy, 'branch.ts'), 'export const siblingOnly = 2;');
  const parent = new CodeIndex(null, null, {root: tmp});
  const worker = new CodeIndex(null, null, {root: copy});
  expect(await parent.sync()).toMatchObject({indexed: 1, pending: 0});
  expect(await parent.search('siblingOnly', 3, undefined, 'lexical')).toHaveLength(0);
  await worker.sync();
  expect((await worker.search('siblingOnly', 3, undefined, 'lexical'))[0]?.path).toBe('branch.ts');
});

test('report retrieval admits only current re-exports in this turn and checkout', async () => {
  const {setActiveCodeIndex} = await import('../memory/code.index');
  const {moduleEvidence} = await import('../context/report.evidence');
  const index = new CodeIndex(null, null, { root:tmp, storePath:path.join(tmp,'.breakglass','index.db') });
  const facade = '/** Public API */\nexport {\n type A,\n b,\n} from "@example/library";';
  for (const [name,source] of Object.entries({a:facade, b:'export const b=3;', c:facade+'\nlaunch();',
    d:'export * from "./other";', e:'// export * from "comment";'})) {
    fs.mkdirSync(name);
    fs.writeFileSync(name+'/sample.ts',source);
  }
  try {
    await index.sync();
    setActiveCodeIndex(index);
    const history: import('../core/llm.provider').Message[] = [
      {role:'user',content:'Earlier'}, {role:'tool',content:'d/sample.ts'},
      {role:'user',content:'Explain'}, {role:'tool',content:'./a/sample.ts\nb/sample.ts\nc/sample.ts\ne/sample.ts'},
    ];
    const message = await moduleEvidence(history,tmp);
    expect(message?.content).toContain('@example/library');
    expect(message?.content).toContain('a/sample.ts');
    expect(message?.content).not.toMatch(/[bcde]\/sample|launch\(|comment/);
    expect(await moduleEvidence(history,path.join(tmp,'a'))).toBeUndefined();
    fs.writeFileSync('a/sample.ts',facade.replace('library','changed'));
    expect(await moduleEvidence(history,tmp)).toBeUndefined();
    if (process.platform!=='win32') {
      fs.writeFileSync('other.ts',facade);
      fs.unlinkSync('a/sample.ts');
      fs.symlinkSync('../other.ts','a/sample.ts');
      expect(await moduleEvidence(history,tmp)).toBeUndefined();
    }
  } finally {setActiveCodeIndex(null);index.close();}
});

test('report retrieval decodes a shell inventory before matching names and never treats omissions as negative evidence', async () => {
  const { setActiveCodeIndex } = await import('../memory/code.index');
  const { moduleEvidence } = await import('../context/report.evidence');
  const { fenceUntrusted } = await import('../mind/taint');
  const index = new CodeIndex(null, null, {root:tmp, storePath:path.join(tmp,'.breakglass','index.db')});
  for (const dir of ['east', 'west', 'nwest', 'real']) {
    fs.mkdirSync(dir);
    fs.writeFileSync(dir+'/math.ts', dir==='real' ? 'export const n=8;' : 'export * from "../real/math";');
  }
  try {
    await index.sync();
    setActiveCodeIndex(index);
    const content = fenceUntrusted('BashTool','{}',JSON.stringify({
      stdout:'summary\n./east/math.ts\nwest/math.ts\nreal/math.ts\n', exitCode:0,
    }));
    const view = await moduleEvidence([{role:'user',content:'Compare modules'},{role:'tool',content}],tmp);
    expect(view?.content).toContain('east/math.ts');
    expect(view?.content).toContain('west/math.ts');
    expect(view?.content).not.toContain('nwest/math.ts');
    expect(view?.content).toContain('partial');
  } finally { setActiveCodeIndex(null); index.close(); }
});

test('report declarations resolve observed names against current exported literals, never assumptions or stale source', async () => {
  const { setActiveCodeIndex } = await import('../memory/code.index');
  const { moduleEvidence } = await import('../context/report.evidence');
  const index = new CodeIndex(null,null,{root:tmp,storePath:path.join(tmp,'.breakglass','index.db')});
  fs.mkdirSync('widgets');
  fs.writeFileSync('widgets/options.ts',[
    '// export const GHOST_SIZE = 91;',
    'export const WIDGET_SIZE = (7 as const);',
    'export const CAN_RESIZE = false;',
    'export const PRIVATE_KEY = "not-sent";',
    'const LOCAL_SIZE = 8;',
    'export let MAY_CHANGE = 92;',
    'export const HAS_CALL = f();',
    'export const NEVER_MENTIONED = 11;',
  ].join('\n'));
  fs.writeFileSync('widgets/other.ts','export const WIDGET_SIZE = 13;');
  try {
    await index.sync();
    setActiveCodeIndex(index);
    const history:import('../core/llm.provider').Message[] = [
      {role:'user',content:'Explore options'},
      {role:'tool',content:'widgets/options.ts\nWIDGET_SIZE = 4\nCAN_RESIZE PRIVATE_KEY LOCAL_SIZE MAY_CHANGE HAS_CALL GHOST_SIZE'},
    ];
    const evidence = String((await moduleEvidence(history,tmp))?.content);
    expect(evidence).toContain('"line":2,"name":"WIDGET_SIZE","value":7');
    expect(evidence).toContain('"name":"CAN_RESIZE","value":false');
    expect(evidence).not.toMatch(/other.ts|GHOST_SIZE|PRIVATE_KEY|not-sent|LOCAL_SIZE|MAY_CHANGE|HAS_CALL|NEVER_MENTIONED/);
    const controller = new AbortController();
    controller.abort();
    expect(await moduleEvidence(history,tmp,controller.signal)).toBeUndefined();
    expect(await moduleEvidence(history, tmp+'/widgets')).toBeUndefined();
    fs.appendFileSync('widgets/options.ts','\n// changed');
    expect(await moduleEvidence(history,tmp)).toBeUndefined();
  } finally { setActiveCodeIndex(null); index.close(); }
});

test('separate SQLite clients share the cap and see each other’s writes and deletions', async () => {
  const options = { storePath: path.join(tmp, 'shared.db'), maxVectors: 1 };
  const writer = new SqliteCodeVectorStore(null, null, options);
  const peer = new SqliteCodeVectorStore(null, null, options);
  const target = { id: 'one', text: 'quartz', tags: ['source'] };
  try {
    expect(await writer.storeDocuments([target])).toBe(true);
    expect(await peer.storeDocuments([{ ...target, id: 'other' }])).toBe(false);
    expect((await peer.semanticSearch('quartz', 3, 0, { mode: 'lexical' })).map(d => d.id)).toEqual(['one']);
    expect(await peer.deleteWhere(d => d.id === 'one')).toBe(1);
    expect(await writer.semanticSearch('quartz')).toHaveLength(0);
  } finally { writer.close(); peer.close(); }
});

describe('local project index writers', () => {
  const open = (storePath: string) => new CodeIndex(null, null, { root: tmp, storePath, coordinateWrites: true });

  test('four live clients index each change once and independently return fresh evidence', async () => {
    const file = path.join(tmp, 'parcel.ts');
    const store = path.join(tmp, 'project.db');
    const clients = Array.from({ length: 4 }, () => open(store));
    const sync = async () => {
      const results = await Promise.all(clients.map(index => index.sync()));
      expect(results.every(result => result.pending === 0)).toBe(true);
      return results.reduce((n, r) => n + r.indexed + r.removed, 0);
    };
    try {
      for (const marker of ['firstparcel', 'secondparcel']) {
        fs.writeFileSync(file, `export const ${marker} = 1;`);
        expect(await sync()).toBe(1);
        for (const index of clients) {
          const [hit] = await index.search(marker);
          expect(hit.evidence?.text).toContain(marker);
        }
        expect(await sync()).toBe(0);
      }
      fs.unlinkSync(file);
      expect(await sync()).toBe(1);
      for (const index of clients) expect(await index.search('secondparcel')).toHaveLength(0);
    } finally {
      clients.forEach(index => index.close());
    }
  });

  test('a waiting writer yields to other stores', async () => {
    fs.writeFileSync('parcel.ts', 'export const parcel = 1;');
    const store = path.join(tmp, 'one.db');
    const waiting = open(store);
    const other = open(path.join(tmp, 'two.db'));
    const lock = openSqlite(store + '.writer')!;
    try {
      lock.exec('BEGIN IMMEDIATE');
      const pending = waiting.sync();
      try {
        expect(await other.sync()).toMatchObject({ indexed: 1 });
        expect(waiting.coverage().syncing).toBe(true);
        expect(fs.existsSync(store)).toBe(false); // Even schema setup waits for the writer.
        expect(fs.existsSync(store + '.manifest.json')).toBe(false);
      } finally {
        lock.exec('ROLLBACK');
        await pending;
      }
      expect((await waiting.search('parcel'))[0].path).toBe('parcel.ts');
    } finally {
      lock.close();
      other.close();
      waiting.close();
    }
  });

  test('closing a queued client prevents it from opening the database later', async () => {
    const store = path.join(tmp, 'closed.db');
    const waiting = open(store);
    const lock = openSqlite(store + '.writer')!;
    try {
      lock.exec('BEGIN IMMEDIATE');
      const pending = waiting.sync();
      waiting.close();
      await expect(pending).rejects.toThrow('Code index closed');
      expect(fs.existsSync(store)).toBe(false);
    } finally {
      lock.close();
    }
  });

  test('a stale hit still forces repair when the next writer reloads a newer manifest', async () => {
    const store = path.join(tmp, 'stale.db');
    const client = open(store);
    const peer = open(path.join(tmp, 'peer.db'));
    try {
      fs.writeFileSync('parcel.ts', 'export const oldparcel = 1;');
      await client.sync();
      fs.writeFileSync('parcel.ts', 'export const newparcel = 1;');
      await peer.sync();
      // Reproduce a published manifest that describes the new source over old rows.
      fs.renameSync(path.join(tmp, 'peer.db.manifest.json'), store + '.manifest.json');
      expect(await client.search('oldparcel')).toEqual([]);
      expect((await client.search('newparcel'))[0].evidence?.text).toContain('newparcel');
    } finally {
      client.close();
      peer.close();
    }
  });
});
