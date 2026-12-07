import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TokenLedger, type TokenRequest } from '../governor/token.ledger';
import { readTokenUsage } from '../core/token.usage';
import { openSqlite } from '../core/sqlite';

const request: TokenRequest = {
  provider: 'fixture', model: 'unit-model', activity: 'conversation', scope: 'chat-a', run: 'run-1',
  estimate: { input: 55, output: 15 },
};

it('reserves against one Mac-wide cap and settles exactly once across independent handles', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bimax-token-ledger-'));
  const file = path.join(dir, 'tokens.sqlite3');
  const a = new TokenLedger(file);
  const b = new TokenLedger(file);
  try {
    a.setLimits({ daily: 100, perRun: 0 });
    const initial = a.reserve(request);
    expect(() => b.reserve({ ...request, scope: 'chat-b', run: 'run-2' })).toThrow(/daily token limit/);
    expect(b.dashboard('chat-a').total).toMatchObject({ input: 0, output: 0, pending: 70, requests: 1 });
    b.settle(initial, { input: 10, output: 5, cached: 7, reasoning: 2 });
    a.settle(initial, { input: 99, output: 99 });
    const second = b.reserve({ ...request, scope: 'chat-b', run: 'run-2', activity: 'embeddings' });
    b.settle(second);
    expect(a.dashboard('chat-a')).toMatchObject({
      total: { input: 10, output: 5, cached: 7, reasoning: 2, estimated: 70, pending: 0, requests: 2 },
      runs: [{ key: 'run-1', input: 10, output: 5 }],
      models: [{ key: 'unit-model', provider: 'fixture', requests: 2 }],
    });
  } finally { a.close(); b.close(); rmSync(dir, { recursive: true, force: true }); }
});

it('retains a run reservation across reopen and midnight, and releases a rejected request', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bimax-token-reopen-'));
  const file = path.join(dir, 'tokens.sqlite3');
  let now = Date.parse('2026-12-07T23:59:58Z');
  const previous = new TokenLedger(file, () => now);
  previous.setLimits({ daily: 100, perRun: 100 });
  const held = previous.reserve(request);
  previous.close();
  now += 4_000;
  const reopened = new TokenLedger(file, () => now);
  try {
    expect(reopened.dashboard('chat-a')).toMatchObject({
      total: { pending: 0 }, limits: { daily: 100, perRun: 100 }, runs: [{ pending: 70 }],
    });
    expect(() => reopened.reserve({ ...request, activity: 'worker' })).toThrow(/run’s token limit/);
    const rejected = reopened.reserve({ ...request, run: 'run-2' });
    reopened.cancel(rejected);
    expect(reopened.dashboard('chat-a').total.requests).toBe(0);
    reopened.settle(held, { input: 4, output: 2 });
    expect(() => reopened.reserve(request)).not.toThrow();
  } finally { reopened.close(); rmSync(dir, { recursive: true, force: true }); }
});

it('leaves partial provider usage estimated and treats cached and reasoning counts as subsets', () => {
  expect(readTokenUsage({ prompt_tokens: 12 })).toBeUndefined();
  expect(readTokenUsage({ total_tokens: 17 }, true)).toEqual({ input: 17, output: 0 });
  expect(readTokenUsage({ prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 5 },
    completion_tokens_details: { reasoning_tokens: 1 } })).toEqual({ input: 12, output: 3, cached: 5, reasoning: 1 });
});

it('migrates existing usage and reports only the current run’s model calls by phase across reopen', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bimax-token-phases-'));
  const file = path.join(dir, 'tokens.sqlite3');
  let now = Date.parse('2026-12-07T23:59:58Z');
  const db = openSqlite(file)!;
  db.exec(`CREATE TABLE token_requests (
    id TEXT PRIMARY KEY, day TEXT, startedAt INTEGER, scope TEXT, run TEXT, provider TEXT, model TEXT, activity TEXT,
    state TEXT, input INTEGER, output INTEGER, cached INTEGER DEFAULT 0, reasoning INTEGER DEFAULT 0
  ); INSERT INTO token_requests VALUES ('legacy', '2026-12-07', 0, 'chat-a', 'run-1', 'fixture', 'unit-model',
    'conversation', 'reported', 1, 1, 0, 0);`);
  db.close();
  const previous = new TokenLedger(file, () => now);
  previous.settle(previous.reserve({ ...request, phase: 'planning' }), { input: 17, output: 5 });
  previous.reserve({ ...request, phase: 'repair' });
  previous.reserve({ ...request, phase: 'repair', activity: 'embeddings' });
  previous.close();
  now += 4_000;
  const reopened = new TokenLedger(file, () => now);
  try {
    reopened.settle(reopened.reserve({ ...request, phase: 'resume' }));
    reopened.reserve({ ...request, phase: 'resume', scope: 'chat-b' });
    expect(reopened.runPhases('chat-a', 'run-1')).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'planning', requests: 1, input: 17, output: 5 }),
      expect.objectContaining({ phase: 'repair', requests: 1, pending: 70 }),
      expect.objectContaining({ phase: 'resume', requests: 1, estimated: 70 }),
    ]));
    expect(reopened.dashboard('chat-a').runs[0]).toMatchObject({ input: 18, output: 6 });
  } finally { reopened.close(); rmSync(dir, { recursive: true, force: true }); }
});
