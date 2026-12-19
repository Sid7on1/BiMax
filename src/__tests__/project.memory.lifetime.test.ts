import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectMemory } from '../memory/project.memory';
import { VectorStore, type VectorDocument } from '../memory/vector.store';
import { createRememberTool } from '../tools/implementations/remember.tool';
import type { IGovernor } from '../core/interfaces';

let dir: string;
let file: string;
const open = (folder = 'alpha', maxVectors = 500) =>
  new ProjectMemory(new VectorStore(null, null, { projectRoot: join(dir, folder), storePath: file, maxVectors }));
const rows = (): VectorDocument[] => JSON.parse(readFileSync(file, 'utf8'));
const manual = { source: 'manual' } as const;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'project-note-'));
  for (const project of ['alpha', 'beta']) mkdirSync(join(dir, project));
  file = join(dir, 'shared.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('correction retires old chunks and tags across restart and rejects stale updates after deletion', async () => {
  const a = open();
  const first = await a.remember('cacheDriver uses Akita', 'decision', ['akita']);
  const reader = open();
  expect(await reader.recallBlock('What does cacheDriver use?')).toContain('Akita');
  const next = await a.remember('cacheDriver uses Lumen', 'decision', [], { supersedes: first });
  expect(rows()).toMatchObject([
    { id: next, metadata: { projectNote: { source: 'agent', revision: 2, supersedes: first } } },
  ]);
  expect(JSON.stringify(rows())).not.toMatch(/akita/i);
  expect(await reader.recall('Akita')).toEqual([]);
  expect(await open().recall('cacheDriver')).toEqual(['cacheDriver uses Lumen']);
  expect(await a.forget(first)).toBe(false);
  expect(await reader.forget(next)).toBe(true);
  expect(await open().recall('cacheDriver')).toEqual([]);
  const recreated = await a.remember('cacheDriver uses Lumen');
  expect(recreated).not.toBe(next);
  await expect(reader.remember('stale result', 'note', [], { supersedes: next })).rejects.toThrow(/changed/);
});

test('same storage, same subject, separate scopes including raw search, deletion, aliases and eviction', async () => {
  const a = open('alpha', 1);
  const b = open('beta', 1);
  symlinkSync(join(dir, 'alpha'), join(dir, 'alias'));
  const [id, other] = await Promise.all([a.remember('cacheDriver uses Akita'), b.remember('cacheDriver uses Lumen')]);
  expect(await open('alias').recall('cacheDriver')).toEqual(['cacheDriver uses Akita']);
  expect(await b.backingStore.semanticSearch('Akita', 1, 0)).toEqual([]);
  await expect(b.remember('wrong scope', 'note', [], { supersedes: id })).rejects.toThrow(/missing/);
  expect(await b.forget(id)).toBe(false);
  await b.remember('another fact');
  expect(rows().map((d) => d.id)).not.toContain(other);
  await b.backingStore.deleteWhere(() => true);
  expect(rows().map((d) => d.id)).toEqual([id]);
});

test('concurrent writers cannot overwrite a newer revision', async () => {
  const id = await open().remember('cacheDriver uses Akita');
  const updates = await Promise.allSettled(
    ['Maple', 'Lumen'].map((name) => open().remember('cacheDriver uses ' + name, 'note', [], { supersedes: id })),
  );
  expect(updates.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  expect(rows()).toHaveLength(1);
  expect(rows()[0].metadata.projectNote?.revision).toBe(2);
});

test('worker shares only a committed fact and cannot impersonate the user or replace a user note', async () => {
  const memory = open();
  const id = await memory.remember('artifacts stored in Vault', 'note', [], manual);
  const published: string[] = [];
  const tool = createRememberTool(
    { approveTaskExecution: jest.fn().mockResolvedValue(true) } as unknown as IGovernor,
    memory,
    (text) => published.push(rows().find((d) => d.metadata.content === text)!.metadata.content),
    'worker',
  );
  await expect(tool.execute({ content: 'artifacts stored elsewhere', supersedes: id })).rejects.toThrow(/manual/);
  expect(published).toEqual([]);
  await tool.execute({ content: 'collect manifests', tags: ['manual'] });
  expect(published).toEqual(['collect manifests']);
  expect(rows()[1].metadata.tags).not.toContain('manual');
  expect(rows().map((d) => d.metadata.projectNote?.source)).toEqual(['manual', 'worker']);
  expect(await memory.remember('collect manifests')).toBe(rows()[1].id);
});

test('nearby text and identical embeddings cannot merge conflicting notes', async () => {
  const memory = new ProjectMemory(
    new VectorStore({ id: 'test', dimensions: 2, embed: async (texts) => texts.map(() => [1, 0]) }, null, { storePath: file }),
  );
  await memory.remember('Do enable external catalog mirroring for this environment.');
  await memory.remember('Do not enable external catalog mirroring for this environment.');
  expect(rows()).toHaveLength(2);
});

test('a unique exact symbol survives surrounding prose but ambiguous names, prefixes and other versions do not', async () => {
  const memory = open();
  const query = 'What is the logBucket? Consult the saved project notes.';
  await memory.remember('logBucketArchive stores raw events.');
  expect(await memory.recallBlock(query)).toBe('');
  await memory.remember('logBucket stores summaries.');
  expect(await memory.recallBlock(query)).toContain('summaries');
  expect(await memory.recallBlock(query + ' For v29.')).toBe('');
  await memory.remember('logBucket stores metrics.');
  expect(await memory.recallBlock(query)).toBe('');
});

test('exact project symbols reject prefix collisions and require a qualifier when facts compete', async () => {
  const memory = open();
  const search = (query: string) => memory.backingStore.semanticSearch(query, 3, 0,
    { passages: true, requireRelevantEvidence: true });
  const query = 'Which staging cacheDriver do we use?';
  await memory.remember('The staging cacheDriverBackup uses Hazel.');
  expect(await memory.recallBlock(query)).toBe('');
  expect(await search(query)).toEqual([]);
  await memory.remember('The staging cacheDriver uses Cedar.');
  const other = await memory.remember('The production cacheDriver uses Pine.');
  expect((await search(query)).map(d => d.metadata.content)).toEqual(['The staging cacheDriver uses Cedar.']);
  expect(await memory.recallBlock('Which cacheDriver do we use?')).toBe('');
  await memory.forget(other);
  expect(await memory.recallBlock('Which cacheDriver do we use?')).toContain('Cedar');
  await memory.remember('The staging cacheDriverBackup v2 uses Elm.');
  expect(await memory.recallBlock('Which staging cacheDriver v2 do we use?')).toBe('');
  await memory.remember('The staging cacheDriver v2 uses Birch.');
  expect(await memory.recallBlock('Which staging cacheDriver v2 do we use?')).toContain('Birch');
});

test('dense-only recall cannot revive a different project symbol after lexical rejection', async () => {
  const memory = new ProjectMemory(new VectorStore({
    id: 'equal', dimensions: 2, embed: async texts => texts.map(() => [1, 0]),
  }, null, { storePath: file }));
  await memory.remember('The primary billing_cache_archive uses Hazel for overnight exports.');
  expect(await memory.recallBlock('Which billing_cache do we use?')).toBe('');
  await memory.remember('The primary billing_cache uses Cedar.');
  expect(await memory.recallBlock('Which billing_cache do we use?')).toContain('Cedar');
});

test('legacy project notes are usable in their original project-local store, quarantined in shared storage', async () => {
  const legacy = {
    id: 'pmem-note-old',
    metadata: { tags: ['project-memory', 'note'], content: 'cacheDriver uses Akita' },
  };
  writeFileSync(file, JSON.stringify([legacy]));
  expect(await open().recall('cacheDriver')).toEqual([]);
  await open().remember('other note');
  expect(rows()).toContainEqual(legacy);
  file = join(dir, 'alpha', '.breakglass', 'memory', 'vectors.json');
  mkdirSync(join(dir, 'alpha', '.breakglass', 'memory'), { recursive: true });
  writeFileSync(file, JSON.stringify([legacy]));
  expect(await open().recall('cacheDriver')).toEqual([legacy.metadata.content]);
  await open().remember('cacheDriver uses Lumen', 'note', [], { ...manual, supersedes: legacy.id });
  expect(await open().recall('cacheDriver')).toEqual(['cacheDriver uses Lumen']);
});
