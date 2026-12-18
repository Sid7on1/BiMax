import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { VectorStore } from '../memory/vector.store';
import { recallForTurn } from '../memory/recall';
import { contentStems, stem } from '../memory/sufficiency';

/**
 * Record 50 step 7: recall abstains when memory does not know what the question is about (benchmark S5, held-out H1),
 * and still recalls when it does (T1, H2).
 */

const NOTES: Record<string, string> = {
  'office-move': 'The office moves to the third floor in May; guests sign in at reception.',
  'timeout-june': '2026-06-10 decision: the request timeout is now 60 seconds, replacing the earlier value.',
  'timeout-idle': 'The idle timeout for websocket requests is 300 seconds.',
};

let temp: string;
let stores = 0;
beforeAll(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-recall-sufficiency-')); });
afterAll(() => { fs.rmSync(temp, { recursive: true, force: true }); });

async function storeWith(notes: Record<string, string>, embeddings: any = null): Promise<VectorStore> {
  const store = new VectorStore(embeddings, null, { storePath: path.join(temp, `store-${stores++}.json`), dedup: false });
  for (const [id, text] of Object.entries(notes)) await store.storeDocument(id, text, ['note']);
  return store;
}

test('a light stem joins the forms of a word, and question words are not content', () => {
  expect(['blocks', 'blocked', 'blocking', 'block'].map(stem)).toEqual(['block', 'block', 'block', 'block']);
  expect(['closes', 'guests', 'listens', 'process', 'watches'].map(stem)).toEqual(['close', 'guest', 'listen', 'process', 'watch']);
  expect(contentStems('What is the guest wifi password at the office?')).toEqual(['guest', 'wifi', 'password', 'office']);
});

test('recall injects nothing when most of the question is about something no memory mentions', async () => {
  const store = await storeWith(NOTES);
  expect(await recallForTurn(store, 'What is the guest wifi password at the office?')).toBeNull();
  // Controls: a question whose subject memory knows is recalled, even with a word memory has never seen.
  expect((await recallForTurn(store, 'What request timeout did we settle on?'))?.text).toContain('60 seconds');
  expect((await recallForTurn(store, 'Where do guests sign in at the office?'))?.text).toContain('reception');
});

test('strong paraphrases survive without shared words and weak neighbors never fill the remaining slots', async () => {
  const text = 'Our beagle Pancake has an appointment at the veterinary clinic on Friday.';
  const question = 'When are we taking the dog to see the vet?';
  const embeddings = { id: 'fixture-space', dimensions: 2, embed: async (texts: string[]) => texts.map(value =>
    value === question ? [1, 0] : value === text ? [0.8, 0.6] : [0, 1]) };
  const store = await storeWith({ ...NOTES, pet: text }, embeddings);
  const recalled = await recallForTurn(store, question);
  expect(store.lastSearchMode().dense).toBe(true);
  expect(recalled?.ids).toEqual(['pet']);
  expect(recalled?.text).toContain('Friday');
});

test('zero and near-topic vectors do not bypass lexical sufficiency', async () => {
  const embeddings = { id: 'fixture-space', dimensions: 2, embed: async (texts: string[], role?: string) => texts.map(value =>
    role === 'query' ? value.includes('neutrinos') ? [0, 1] : [0.38, Math.sqrt(1 - 0.38 ** 2)] : [1, 0]) };
  const store = await storeWith(NOTES, embeddings);
  expect(await recallForTurn(store, 'How do neutrinos oscillate across different flavors?')).toBeNull();
  expect(await recallForTurn(store, 'What is the guest wifi password at the office?')).toBeNull();
  expect((await recallForTurn(store, 'What request timeout did we settle on?'))?.text).toContain('60 seconds');
});

test.each([
  ['all-minilm@384', 0.43, true],
  ['all-minilm@384', 0.29, false],
  ['snowflake-arctic-embed:110m@768', 0.29, true],
  ['nomic-embed-text:v1.5@768', 0.55, false],
])('applies the calibrated floor for %s at cosine %s', async (id, score, expected) => {
  const embeddings = {
    id, dimensions: 2,
    embed: async (texts: string[], role: string) => texts.map(() => role === 'query'
      ? [1, 0]
      : [score, Math.sqrt(1 - score ** 2)]),
  };
  const store = await storeWith({ fruit: 'The orchard parcel contains seven Damson plums.' }, embeddings);
  expect(Boolean(await recallForTurn(store, 'What was in the shipment from the grower?'))).toBe(expected);
});

test('a close semantic runner-up abstains instead of injecting either document', async () => {
  const embeddings = {
    id: 'nomic-embed-text@768', dimensions: 2,
    embed: async (texts: string[], role: string) => texts.map((text) => {
      const score = role === 'query' ? 1 : text.includes('plums') ? 0.64 : 0.63;
      return [score, Math.sqrt(1 - score ** 2)];
    }),
  };
  const query = 'What was in the shipment from the grower?';
  const store = await storeWith({
    fruit: 'The orchard parcel contains seven Damson plums.',
    pottery: 'The gardening supplies are transported in small clay pots.',
  }, embeddings);
  expect(await recallForTurn(store, query)).toBeNull();
});

test.each([
  ['all-minilm@384', 0.294, ['umbrella']],
  ['all-minilm@384', 0.35, []],
  ['all-minilm@384', null, []],
  ['unmeasured@384', 0.294, []],
])('a below-floor paraphrase in %s requires a clear lead over an observed runner-up %s', async (id, rival, expected) => {
  const embeddings = {
    id, dimensions: 2,
    embed: async (texts: string[], role: string) => texts.map((text) => {
      const score = role === 'query' ? 1 : text.includes('umbrella') ? 0.395 : (rival ?? 0);
      return [score, Math.sqrt(1 - score ** 2)];
    }),
  };
  const store = await storeWith({
    umbrella: 'The missing umbrella was placed beside the chair in the vestibule.',
    ...(rival === null ? {} : { plants: 'The greenhouse shelter protects the seedling trays.' }),
  }, embeddings);
  const recall = await recallForTurn(store, 'Where did they put the rain cover someone left behind?');
  expect(recall?.ids ?? []).toEqual(expected);
});

test('requires the identifier and its qualifier, and abstains on an ambiguous bare ID', async () => {
  const embeddings = {
    id: 'nomic-embed-text@768', dimensions: 2,
    embed: async (texts: string[]) => texts.map(() => [1, 0]),
  };
  const store = await storeWith({
    playback: 'Identifier RX-8814 uses the Tern relay for snapshot playback.',
    drain: 'Identifier RX-8814 uses the Kestrel relay for queued message drain.',
    similar: 'Identifier RX-88140 uses the Petrel relay for queued message drain.',
    distant: 'Identifier RX-8814 is filed with the intake desk. ' +
      'Old registry page. '.repeat(20) + 'Queued message drain elsewhere uses the Rook relay.',
  }, embeddings);
  const correct = await recallForTurn(store, 'Which relay handles queued message drain for RX-8814?');
  expect(correct?.ids).toEqual(['drain']);
  expect(correct?.text).toContain('Kestrel');
  expect(await recallForTurn(store, 'What is RX-8814?')).toBeNull();
  const compound = await recallForTurn(store, 'Which relay handles queued message drain for RX-8814 and for RX-88140?');
  expect(compound?.ids.slice().sort()).toEqual(['drain', 'similar']);
});

test('asks for more than a related subject and preserves both facets when they have evidence', async () => {
  const embeddings = {
    id: 'nomic-embed-text@768', dimensions: 2,
    embed: async (texts: string[]) => texts.map(() => [1, 0]),
  };
  const store = await storeWith({
    room: 'The Bluebell showcase room is the Ivory Atrium.',
    credential: 'The Bluebell showcase keypad PIN for guests is 184127.',
    catering: 'The Bluebell showcase catering delivery is scheduled for the afternoon.',
  }, embeddings);
  expect(await recallForTurn(store, 'What is the Bluebell showcase evacuation capacity?')).toBeNull();
  const twoFacts = await recallForTurn(store, 'What room and keypad PIN should guests use for the Bluebell showcase?');
  expect(twoFacts?.ids.slice().sort()).toEqual(['credential', 'room']);
});

test('a calendar qualifier does not hide dated decisions, while a person’s name still scopes recall', async () => {
  const store = await storeWith({
    old: '2025-01-02: upload quota is 50MB.',
    new: '2025-11-02: upload quota is 80MB.',
  });
  const result = await recallForTurn(store, 'What was the upload quota before October 2025?');
  expect(result?.text).toContain('50MB');
  expect(await recallForTurn(store, 'What upload quota did April choose?')).toBeNull();
});

test('duplicate passages do not displace the second part of a question', async () => {
  const room = 'The Bluebell showcase room is the Ivory Atrium.';
  const store = await storeWith({
    a: room, b: room, c: room,
    d: 'The Bluebell showcase guest keypad PIN is 184127. ' + 'Visitors should use the east entrance. '.repeat(23),
  });
  const result = await recallForTurn(store, 'What is the Bluebell showcase room and PIN?', { limit: 2 });
  expect(result?.text.match(/Ivory Atrium/g)).toHaveLength(1);
  expect(result?.text).toContain('184127');
  expect(result?.evidence).toHaveLength(2);
  for (const span of result!.evidence) expect(result!.text).toContain(span.text);
});

test('different relevant notes about one facet leave room for a second facet', async () => {
  const store = await storeWith({
    a: 'The Bluebell showcase room is A.',
    b: 'The Bluebell showcase room is B.',
    c: 'The Bluebell showcase room is C.',
    d: 'The Bluebell showcase keypad PIN for guests is 184127. ' + 'Check the board near the entrance. '.repeat(23),
  });
  const result = await recallForTurn(store, 'What is the Bluebell showcase room and PIN?', { limit: 2 });
  expect(result?.ids).toHaveLength(2);
  expect(result?.ids).toContain('d');
  expect(result?.text).toContain('room is');
});

test('identical copies of a note are one answer to an identifier lookup, conflicting copies still abstain', async () => {
  const a = 'Identifier TX-7402 belongs to the Kelpie pool.';
  const store = await storeWith({ a, b: a });
  const question = 'What is TX-7402?';
  expect((await recallForTurn(store, question))?.ids).toHaveLength(1);
  await store.storeDocument('c', 'Identifier TX-7402 belongs to the Willow pool.', ['note']);
  expect(await recallForTurn(store, question)).toBeNull();
});

test('a concurrent rewrite or deletion during reranking cannot inject an old note', async () => {
  const storePath = path.join(temp, 'rerank-change.json');
  const writer = new VectorStore(null, null, {storePath, dedup: false});
  const reader = new VectorStore(null, {
    model: 'test', unavailableReason: () => null,
    async rerank() {
      await writer.storeDocument('changed', 'The upload quota is now 10MB.', ['note']);
      await writer.deleteWhere(doc => doc.id === 'removed');
      return null; // Even a failed rerank must recheck the fallback candidates.
    },
  }, {storePath, dedup: false});
  await writer.storeDocument('changed', 'The upload quota was 40MB.', ['note']);
  await writer.storeDocument('removed', 'The upload quota was 50MB.', ['note']);
  await writer.storeDocument('kept', 'The upload quota is per workspace.', ['note']);
  const result = await recallForTurn(reader, 'What was the upload quota?');
  expect(result?.ids).toEqual(['kept']);
  expect(result?.text).not.toMatch(/40MB|50MB/);
  expect(result?.evidence.map(span => span.sourceId)).toEqual(['memory:kept']);
});
