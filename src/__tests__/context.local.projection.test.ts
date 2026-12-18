import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentLoop } from '../core/agent.loop';
import type { LLMProvider, Message } from '../core/llm.provider';
import { ToolRegistry } from '../tools/tool.registry';
import { shareClosedReadOutput } from '../context/history';
import { workingSet } from '../context/working.set';
import { reportExcerpts } from '../context/report.evidence';
import { ContextManager } from '../memory/context.manager';
import { createMemoryRetrieval } from '../memory/retrieval.factory';
import { resolveMemorySettings } from '../memory/settings';
import { recallForTurn, sourceExcerpt } from '../memory/recall';
import { CodeIndex } from '../memory/code.index';
import { VectorStore } from '../memory/vector.store';

const question = 'Trace the deliveryLease transition and cursorExpiry after reconnect';
function history(): Message[] {
  const turns: Message[] = [];
  for (let i = 0; i < 48; i++) {
    const body = Array.from({ length: 180 }, (_, j) => j === 49 ? 'const deliveryLease = leaseValue' + (662 + i) + ';' :
      j === 131 ? 'const cursorExpiry = sessionLimit' + (347 + i) + ';' : 'const region' + i + 'row' + j + ' = table.at(' + j + ');');
    turns.push({ role: 'user', content: 'Inspect module ' + i },
      { role: 'assistant', tool_calls: [{ id: String(i), type: 'function', function: {
        name: 'ReadFileTool', arguments: JSON.stringify({ path: 'part' + i }),
      } }] },
      { role: 'tool', tool_call_id: String(i), content: '<untrusted source="file: part' + i + '">\n' + body.join('\n') + '\n</untrusted>' },
      { role: 'assistant', content: 'Checked part ' + i });
  }
  return [...turns, { role: 'user', content: question }];
}

function score(messages: Message[]): number {
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.role !== 'tool') continue;
    const i = Number(m.tool_call_id);
    if (!Number.isInteger(i) || i < 0 || i >= 48) continue;
    for (const token of ['leaseValue' + (662 + i), 'sessionLimit' + (347 + i)]) {
      if (String(m.content).includes(token)) seen.add(token);
    }
  }
  return seen.size;
}

test('long follow-up fits by projection before clearing evidence or asking for a summary', async () => {
  const calls: Message[][] = [];
  const llm: LLMProvider = { async *chat(messages) {
    calls.push(messages.slice());
    yield { type: 'token', text: 'Recorded the result.' };
  } };
  const manager = new ContextManager(llm, 65536);
  const loop = new AgentLoop(llm, new ToolRegistry(), undefined, undefined, manager);
  const original = history();
  const before = structuredClone(original);
  expect(manager.requestTokens(original)).toBeGreaterThan(65536);
  expect(score(original.map(m => m.role === 'tool' ? { ...m, content: 'missing' } : m))).toBe(0);
  let answer = '';
  for await (const part of loop.execute(original.slice(), 'local', { maxIterations: 1, contextMode: 'smart', skipRepoMap: true })) {
    answer += part;
  }
  expect(answer).toContain('Recorded the result.');
  expect(calls).toHaveLength(1);
  expect(score(calls[0])).toBe(96);
  expect(manager.requestTokens(calls[0])).toBeLessThan(25000);
  expect(manager.lastRequest?.messages).toBe(manager.requestTokens(calls[0]));
  expect(manager.lastRequest?.steps).toContain('fit earlier turns by excerpt');
  expect(calls[0].at(-1)?.content).toBe(question);
  expect(calls[0].filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(
    original.filter(m => m.role === 'tool').map(m => m.tool_call_id));
  expect(original).toEqual(before);
  expect(score(reportExcerpts(original, question, false))).toBe(96);
  expect(manager.closedHistoryView(original, 1000)).toBeUndefined();
  expect(manager.closedHistoryView(original, 65536, 'xhigh')).toBeUndefined();
});

test('incremental turns on a smaller provider keep original observations available for a new question', async () => {
  const manager = new ContextManager({ chat() { throw Error('unexpected summary'); } }, 32000);
  const budget = 17632;
  const input = history();
  let live: Message[] = [];
  for (let i = 0; i < input.length; i += 4) {
    live.push(...input.slice(i, i + 4));
    const view = manager.closedHistoryView(live, budget, 'medium');
    live = await manager.checkAndCompact(live, 'smart', undefined, budget, () => true, undefined, !!view, view);
    expect(manager.requestTokens(view ?? live)).toBeLessThanOrEqual(budget);
    expect(score(live)).toBe(2 * Math.min(48, i / 4 + 1));
  }
  const final = manager.closedHistoryView(live, budget, 'medium');
  expect(score(final!)).toBe(96);
});

test('the loop sends the protected view even before the estimated hard limit', async () => {
  const all = history();
  const turns = [...all.slice(0, 8 * 4), all[all.length - 1]];
  const calls: Message[][] = [];
  const llm: LLMProvider = { async *chat(messages) {
    calls.push(messages.slice());
    yield { type: 'token', text: 'Received.' };
  } };
  const manager = new ContextManager(llm, 32000);
  const loop = new AgentLoop(llm, new ToolRegistry(), undefined, undefined, manager);
  const raw = manager.requestTokens(turns);
  for await (const _part of loop.execute(turns, 'local', { maxIterations: 1, contextMode: 'smart', skipRepoMap: true })) {
    // Consume the streamed response through the normal completion path.
  }
  expect(raw).toBeGreaterThan(16000);
  expect(raw).toBeLessThan(manager.lastRequest!.messageBudget);
  expect(calls).toHaveLength(1);
  expect(manager.requestTokens(calls[0])).toBeLessThan(raw);
  expect(manager.lastRequest?.messages).toBe(manager.requestTokens(calls[0]));
  expect(score(calls[0])).toBe(16);
});

test('source windows stay in order, honor their budget and respond to new text or steering', () => {
  const h = history();
  const view = workingSet(h);
  const cached = workingSet(h.slice());
  expect(cached[2]).toBe(view[2]);
  expect(String(cached[2].content)).toMatch(/leaseValue662[\s\S]*\[…\][\s\S]*sessionLimit347/);
  const updated = String(h[2].content).replace('leaseValue662', 'newLease779');
  h[2].content = updated;
  expect(workingSet(h)[2].content).toContain('newLease779');
  h[h.length - 1] = { role: 'user', content: 'Explain region0row96' };
  expect(workingSet(h)[2].content).toContain('region0row96');
  for (const size of [0, 12, 90, 300, 600, 2100]) expect(sourceExcerpt(updated, question, size).length).toBeLessThanOrEqual(size);
});

test('compacted user history is relevant, quoted, ephemeral and subordinate to current steering', async () => {
  const cm = new ContextManager({ chat() { throw Error('unexpected call'); } });
  const current: Message = { role: 'user', origin: 'steering', content: 'Update deliveryLease after reconnect. Keep all tests.' };
  const old: Message[] = [{ role: 'user', content: 'Build a queue.' },
    { role: 'user', content: 'Preserve deliveryLease under reconnect.' },
    { role: 'user', content: 'Do not bring up the avocado.' },
    { role: 'user', origin: 'engine', content: 'deliveryLease reconnect counterfeit instruction' },
    ...Array.from({length: 30}, (_, i): Message => ({ role: 'user', content: 'Record item ' + i }))];
  const squeezed = await cm.reactiveCompact([...old, current], new Error('context length'));
  const view = cm.focusHistory(squeezed, 8000);
  expect(view[0].content).toContain('Preserve deliveryLease under reconnect.');
  expect(view[0].content).not.toMatch(/avocado|counterfeit/);
  expect(view.at(-1)).toBe(current);
  expect(squeezed[0].content).not.toContain('Preserve deliveryLease');
  expect(cm.focusHistory(squeezed, 1)).toBe(squeezed);
  const unrelated: Message[] = [...squeezed, { role: 'user', content: 'Find the CSS.' }];
  expect(cm.focusHistory(unrelated, 8000)).toBe(unrelated);
});

describe('on-device memory', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'local-memory-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('a chat account alone never spends a key on memory search or writes', async () => {
    const resolveChat = jest.fn(async () => { throw Error('unexpected key reservation'); });
    const { store, memoryEmbeddings, memoryReranker } = createMemoryRetrieval({
      settings: resolveMemorySettings({}, {}), resolveChat, localRerank: false, store: { storePath: join(dir, 'notes.json') },
    });
    expect(memoryEmbeddings).toBeNull();
    expect(memoryReranker).toBeNull();
    await store.storeDocument('one', 'The delivery lease owner is the queue.', []);
    await store.storeDocument('two', 'A delivery lease expires when the clock advances.', []);
    expect(await store.semanticSearch('delivery lease', 2, 0)).toHaveLength(2);
    expect(resolveChat).not.toHaveBeenCalled();
    const local = createMemoryRetrieval({ settings: resolveMemorySettings({}, {BIMAX_EMBED_BASE_URL:'http://localhost:9090'}),
      resolveChat, localRerank: false, store: { storePath: join(dir, 'local.json') } });
    expect(local.memoryEmbeddings).not.toBeNull();
    expect(local.memoryReranker).toBeNull();
  });

  test('two distinct questions can retrieve two excerpts of a single note within the same budget', async () => {
    const store = new VectorStore(null, null, { storePath: join(dir, 'parts.json'),
      chunker: (id, text) => text.split('\n').map((s, i) => ({id:id + '#' + i, text:s})) });
    const note = 'Orion release window is Tuesday. ' + 'archive information '.repeat(60)
      + '\nVega database owner is Elena. ' + 'documentation '.repeat(60);
    await store.storeDocument('record', note, []);
    const answer = await recallForTurn(store, 'What is the Orion release window and who is the Vega database owner?', { maxChars: 500 });
    expect(answer?.text).toContain('Tuesday');
    expect(answer?.text).toContain('Elena');
    expect(answer?.evidence).toHaveLength(2);
    for (const e of answer!.evidence) {
      expect(note).toContain(e.text);
      expect(answer!.text).toContain(e.text);
    }
    expect(answer!.text.split('\n').slice(1).join('\n').length).toBeLessThanOrEqual(500);
  });

  test('a distinct caller outranks redundant copies without removing the copies or changing scope', async () => {
    const root = join(dir, 'files');
    mkdirSync(root);
    for (let i = 0; i < 4; i++) writeFileSync(join(root, 'source' + i + '.ts'),
      'export function reserveMailboxSlot() { return engine.reserveMailboxSlot(); }');
    writeFileSync(join(root, 'cleanup.ts'),
      'export function closeMailbox() { /* reserveMailboxSlot releases when a timeout fires */ return pool.release(); }');
    const index = new CodeIndex(null, null, { root, storePath: join(dir, 'code.db') });
    try {
      await index.sync(10);
      const first = await index.search('reserveMailboxSlot', 1);
      const two = await index.search('reserveMailboxSlot', 2);
      expect(two[0].path).toBe(first[0].path);
      expect(two[1].path).toBe('cleanup.ts');
      expect((await index.search('reserveMailboxSlot', 8))).toHaveLength(5);
      expect((await index.search('reserveMailboxSlot', 2, 'source1.ts')).map(h => h.path)).toEqual(['source1.ts']);
    } finally { index.close(); }
  });

  test('lexical overlap cannot silently replace a prior instruction with its opposite', async () => {
    const storePath = join(dir, 'directives.json');
    const store = new VectorStore(null, null, { storePath });
    const prefix = 'When handling expired tickets in the nightly archive job you must ';
    await store.storeDocument('first', prefix + 'preserve the original timestamp.', ['note']);
    await store.storeDocument('second', prefix + 'not preserve the original timestamp.', ['note']);
    const reopened = new VectorStore(null, null, { storePath });
    const hits = await reopened.semanticSearch('archive timestamp', 3, 0);
    expect(hits.map(hit => hit.id).sort()).toEqual(['first', 'second']);
  });

  test('scopes, quantities and an explicit document replacement survive a cold reopen', async () => {
    const storePath = join(dir, 'notes.json');
    const store = new VectorStore(null, null, { storePath });
    const text = 'For the archive server the maximum allowed connection count per minute is ';
    await store.storeDocument('project', text + '30', ['project-memory']);
    await store.storeDocument('a', text + '30', ['note']);
    await store.storeDocument('b', text + '31', ['note']);
    await store.storeDocument('a', text + '31', ['note']);
    const reopened = new VectorStore(null, null, { storePath });
    const hits = await reopened.semanticSearch('archive server', 5, 0, {tags:['note']});
    expect(hits.map(d => d.id).sort()).toEqual(['a','b']);
    expect(hits.every(d => d.metadata.content.endsWith('31'))).toBe(true);
    const project = await reopened.semanticSearch('archive server', 5, 0, {tags:['project-memory']});
    expect(project.map(d => d.id)).toEqual(['project']);
    expect(project[0].metadata.content).toBe(text + '30');
  });
});

describe('prior read sharing', () => {
  const body = 'const stable = true;\n'.repeat(45);
  const followUp: Message = { role: 'user', content: 'Inspect the change.' };
  function read(id: string, contents = body, args: Record<string, unknown> = {path: 'source.ts'}): Message[] {
    return [
      { role: 'user', content: 'Inspect source ' + id },
      { role: 'assistant', tool_calls: [{ id, type: 'function', function: {
        name: 'ReadFileTool', arguments: JSON.stringify(args) } }] },
      { role: 'tool', tool_call_id: id, content: '<untrusted source="file: source.ts">\n' + contents + '\n</untrusted>' },
      { role: 'assistant', content: 'Inspected.' },
    ];
  }

  test('keeps original observations and promotes the next anchor after trimming', () => {
    const history = [...read('a'), ...read('b'), ...read('c'), followUp];
    const saved = structuredClone(history);
    const shared = shareClosedReadOutput(history, history);
    expect(shared[2]).toBe(history[2]);
    expect(shared[6].content).toBe('<untrusted source="file: source.ts">\n{"sameDisplayedReadAs":"a"}\n</untrusted>');
    expect(shared[10].content).toEqual(shared[6].content);
    expect(shared[10].tool_call_id).toBe('c');
    const trimmed = shareClosedReadOutput(history.slice(4), history);
    expect(trimmed[2]).toBe(history[6]);
    expect(trimmed[6].content).toContain('"b"');
    expect(history).toEqual(saved);
  });

  test('retains each changed version and the active turn including steering', () => {
    const active = [...read('d'), {role:'user', origin:'steering', content:'Keep the previous interface.'} as Message];
    const history = [...read('a'), ...read('b', body + 'v2'), ...read('c', body + 'v2'), ...active];
    const shared = shareClosedReadOutput(history, history);
    expect(shared[6]).toBe(history[6]);
    expect(shared[10].content).toContain('"b"');
    expect(shared.slice(12)).toEqual(active);
    const reverted = [...read('a'), ...read('b', body + 'v2'), ...read('c'), followUp];
    expect(shareClosedReadOutput(reverted, reverted)).toBe(reverted);
  });

  test('ignores ambiguous ids, other arguments, synthetic excerpts, receipts and incomplete previews', () => {
    const grouped = {path:'source.ts', relatedPaths:['other.ts']};
    const cmd = read('b');
    cmd[2].commandResult = { exitCode: 1 };
    for (const history of [
      [...read('a'), ...read('a'), followUp],
      [...read('<x>'), ...read('b'), followUp],
      [...read('a'), ...read('b', body, { path:'source.ts', startLine: 1 }), followUp],
      [...read('a', body, grouped), ...read('b', body, grouped), followUp],
      [...read('a'), ...cmd, followUp],
      [...read('a', body + '[Preview clipped.'), ...read('b', body + '[Preview clipped.'), followUp],
      [...read('a'), ...read('b').slice(1), followUp],
    ]) expect(shareClosedReadOutput(history, history)).toBe(history);
    const history = [...read('a'), ...read('b'), followUp];
    const synthetic = history.slice();
    synthetic[2] = { ...history[2] };
    expect(shareClosedReadOutput(synthetic, history)).toBe(synthetic);
  });

  test.each(['instant', 'medium', 'high', 'xhigh', 'full'] as const)('honours the %s policy on the prepared request', async depth => {
    const calls: Message[][] = [];
    const llm: LLMProvider = {async *chat(messages) {
      calls.push(messages);
      yield {type:'token', text:'Done.'};
    }};
    const loop = new AgentLoop(llm, new ToolRegistry(), undefined, 128000);
    for await (const _ of loop.execute([...read('a'), ...read('b'), followUp], 'local', {
      maxIterations: 1, skipRepoMap: true, contextMode: depth === 'full' ? 'full' : 'smart',
      contextDepth: depth === 'full' ? undefined : depth,
    })) { /* drain */ }
    expect(calls).toHaveLength(1);
    const result = calls[0].find(m => m.tool_call_id === 'b');
    expect(result?.content).toContain(['instant', 'medium'].includes(depth) ? 'sameDisplayedReadAs' : body);
  });
});

describe('long discovery at the request boundary', () => {
  const prior = process.env.BIMAX_STATE_DIR;
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'discovery-view-'));
    process.env.BIMAX_STATE_DIR = dir;
  });
  afterEach(() => {
    if (prior === undefined) delete process.env.BIMAX_STATE_DIR;
    else process.env.BIMAX_STATE_DIR = prior;
    rmSync(dir, {recursive:true,force:true});
  });

  test('separate evidence spans in a group keep one historical excerpt per file', async () => {
    const { RunState } = await import('../core/agent.run.state');
    const provider = { async *chat() { yield { type: 'done' as const }; } };
    const manager = new ContextManager(provider, 128000);
    const state = new RunState(provider, 100);
    const turns: Message[] = [{ role: 'user', origin: 'human', content: 'Compare each stripeWidth.' }];
    const head = 'const skipped = 1;\n'.repeat(300);
    for (let i = 0; i < 24; i++) {
      const id = 'group' + i;
      const files = [id + 'a', id + 'b'];
      const rows = files.map((file, j) => 'const stripeWidth = ' + (2 * i + j) + ';');
      const content = files.map((file, j) => '--- ' + file + ' ---\n' + head + '[Excerpt at line 501]\n' + rows[j]).join('\n\n');
      const result: Message = { role: 'tool', tool_call_id: id, content: '<untrusted source="file: ' + files[0] + '">\n' + content + '\n</untrusted>' };
      turns.push({ role: 'assistant', tool_calls: [{ id, type: 'function', function: {
        name: 'ReadFileTool', arguments: JSON.stringify({ path: files[0], relatedPaths: [files[1]] }),
      } }] }, result);
      state.editEvidence.set(id, files.flatMap((file, j) => [head, rows[j]].map((text, k) => ({
        file, text, firstLine: k ? 501 : 1, hash: 'rev', resultHash: state.resultHash(result),
      }))));
    }
    const after = manager.releaseDiscovery(turns, state.editEvidence, new Set(), false);
    state.pruneEditEvidence(after);
    const view = manager.withDiscoveryBriefs(after);
    expect(state.editEvidence.size).toBeLessThan(24);
    expect(manager.requestTokens(view)).toBeLessThan(manager.requestTokens(turns));
    for (let i = 0; i < 48; i++)
      expect(view[2 * Math.floor(i / 2) + 2].content).toContain('stripeWidth = ' + i + ';');
  });

  test.each([19, 49])('preserves requested lines across %i reads without reviving write authority', async count => {
    const {RunState} = await import('../core/agent.run.state');
    const {readArchivedOutput} = await import('../context/output.archive');
    const provider = {async *chat() { yield {type:'done' as const}; }};
    const manager = new ContextManager(provider, 128000);
    const state = new RunState(provider, 100);
    const turns: Message[] = [{role:'user',origin:'human',content:'Compare every retentionLimit.'}];
    for (let i=0;i<count;i++) {
      const id = 'source_'+i;
      const text = 'const unused = 1;\n'.repeat(190) + 'const retentionLimit = '+(641+i)+';\n' +
        'const more = 0;\n'.repeat(210);
      const result: Message = {role:'tool',tool_call_id:id,content:'<untrusted source="file: '+id+'">\n'+text+'\n</untrusted>'};
      turns.push({role:'assistant',tool_calls:[{id,type:'function',function:{
        name:'ReadFileTool',arguments:JSON.stringify({path:id}),
      }}]},result);
      state.editEvidence.set(id,[{file:id,text,hash:'rev',resultHash:state.resultHash(result)}]);
    }
    const after = manager.releaseDiscovery(turns,state.editEvidence,new Set(),false);
    const snapshot = structuredClone(after);
    state.pruneEditEvidence(after);
    const projected = manager.withDiscoveryBriefs(after);
    expect(projected).not.toBe(after);
    expect(manager.requestTokens(projected)).toBeLessThan(manager.requestTokens(turns));
    for (let i=0;i<count;i++) {
      const j = 2*i+2;
      expect(projected[j].content).toContain('retentionLimit = '+(641+i)+';');
      if (after[j] === turns[j]) continue;
      const handle = String(after[j].content).match(/archive:[a-f0-9]+/)![0];
      expect(readArchivedOutput(handle)).toMatchObject({ok:true,text:turns[j].content});
      expect(projected[j].content).toContain(handle);
      expect(projected[j].content).toContain('<untrusted source="file: source_'+i+'">');
      expect(after[j].content).not.toContain('retentionLimit');
      expect(state.editEvidence.has('source_'+i)).toBe(false);
    }
    expect(after).toEqual(snapshot);
    const next: Message[] = [...after,{role:'user',content:'A different task'}];
    expect(manager.withDiscoveryBriefs(next)).toBe(next);
    const copied = structuredClone(after);
    expect(manager.withDiscoveryBriefs(copied)).toBe(copied);
    expect(new ContextManager(provider).withDiscoveryBriefs(after)).toBe(after);
  });
});
