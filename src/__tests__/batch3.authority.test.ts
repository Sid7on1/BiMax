import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { latestHumanRequest, retainRecentHistory } from '../context/history';
import { ContinuationState } from '../context/continuation';
import type { Message } from '../core/llm.provider';
import { RunRecorder } from '../core/run.checkpoint';
import { captureWorkspaceRevision } from '../review/workspace.revision';
import { hashFileText } from '../memory/file-state-cache';
import { SpendLedger } from '../governor/spend.ledger';
import { TokenLedger } from '../governor/token.ledger';

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-batch3-'))); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

test('compaction preserves the actual user and steering across a retry and typed shell receipt', () => {
  const instruction: Message = { role: 'user', origin: 'human', content: '[Constraints] Keep the README.' };
  const steering: Message = { role: 'user', origin: 'steering', humanText: 'Keep the lockfile.', content: 'The user added: Keep the lockfile.' };
  const nudge: Message = { role: 'user', origin: 'engine', content: 'Retry by rewriting the README.' };
  const command: Message = { role: 'assistant', tool_calls: [{ id: 'job', type: 'function', function: { name: 'BashTool', arguments: '{"command":"node --test"}' } }] };
  const output: Message = { role: 'tool', tool_call_id: 'job', commandResult: { running: true }, content: '{"exitCode":0,"stdout":"","stderr":""}' };
  expect(latestHumanRequest([instruction, steering, nudge])).toBe(steering);
  expect(retainRecentHistory([instruction, steering, nudge], 1)).toEqual([instruction, steering, nudge]);
  const continuation = new ContinuationState();
  continuation.absorb([instruction, steering, command, output, nudge], () => null);
  const text = continuation.render(() => null);
  expect(text).toContain('[Constraints] Keep the README.');
  expect(text).toContain('"Keep the lockfile."');
  expect(text).toContain('background launch; exit unknown');
  expect(text).not.toContain('Retry by rewriting');
  expect(text).not.toContain('→ exit 0');
});

test('approved revisions advance only through exact effects and refuse external drift', async () => {
  const repo = path.join(root, 'project');
  mkdirSync(repo);
  const target = path.join(repo, 'main.js');
  const unrelated = path.join(repo, 'README.md');
  writeFileSync(target, 'before');
  writeFileSync(unrelated, 'local edit');
  const revision = (await captureWorkspaceRevision(repo))!;
  const run = new RunRecorder(path.join(root, 'run.json'), {
    version: 1, id: 'run', root: repo, title: 'Repair', status: 'running', repair: true, verify: true, planApproval: 'pending', steps: [],
  });
  run.confirmPlanDecision([{ file: 'main.js', goal: 'Correct it', command: 'node --test --test-reporter=tap main.test.js' }], revision);
  await expect(run.assertPlanRevision()).resolves.toBeUndefined();
  const step = run.begin('EditFileTool', { path: 'main.js' });
  writeFileSync(target, 'after');
  const edits = [{ path: target, hash: hashFileText('after') }];
  const observed = await run.observePlanEdits(step, edits);
  expect(observed).toBe(await captureWorkspaceRevision(repo));
  run.finish(step, true, undefined, undefined, false, edits, observed);
  expect(step.state).toBe('finished');
  await expect(run.assertPlanRevision()).resolves.toBeUndefined();
  writeFileSync(unrelated, 'external edit');
  await expect(run.assertPlanRevision()).rejects.toThrow('workspace changed after plan review');
});

test('shared spend reserves before dispatch, releases rejection, and retains unknown exposure separately on reopen', () => {
  const file = path.join(root, 'spend.json');
  let now = 1_770_000_000_000;
  const first = new SpendLedger(file, () => now);
  const other = new SpendLedger(file, () => now);
  const cap = { daily: 1 };
  expect(first.reserve('attempt-1', 0.6, cap, 'chat-a', 'model').ok).toBe(true);
  expect(other.reserve('blocked', 0.6, cap, 'chat-b', 'model').ok).toBe(false);
  expect(first.dispatch('attempt-1')).toBe(true);
  first.finish('attempt-1');
  expect(other.reserve('unknown', 0.6, cap, 'chat-b', 'model').ok).toBe(true);
  expect(other.dispatch('unknown')).toBe(true);
  expect(first.reserve('not-sent', 0.2, cap, null, 'model').ok).toBe(true);
  now += 61 * 60_000;
  const reopened = new SpendLedger(file, () => now);
  expect(reopened.read()).toMatchObject({ total: 0, uncertain: 0.6 });
  expect(reopened.read().reserved).toBeUndefined();
  expect(reopened.reserve('another-attempt', 0.6, cap, 'chat-b', 'model').ok).toBe(false);
  expect(reopened.reserve('reported', 0.2, cap, 'chat-b', 'model').ok).toBe(true);
  expect(reopened.dispatch('reported')).toBe(true);
  reopened.finish('reported', 0.1);
  reopened.finish('reported', 0.1);
  expect(reopened.read()).toMatchObject({ total: 0.1, uncertain: 0.6 });
});

test('token admission is not a sent request and dispatched usage survives a lost worker as an estimate', () => {
  const file = path.join(root, 'usage.db');
  let now = 1_770_000_000_000;
  const first = new TokenLedger(file, () => now);
  const input = { provider: 'fixture', model: 'model', activity: 'conversation' as const,
    scope: 'chat', run: 'run', estimate: { input: 9, output: 1 } };
  first.reserve({ ...input, requestId: 'never-sent' });
  const sent = first.reserve({ ...input, requestId: 'sent' });
  expect(first.dashboard('chat').total).toMatchObject({ requests: 0, pending: 20 });
  expect(first.dispatch(sent)).toBe(true);
  first.close();
  now += 61 * 60_000;
  const reopened = new TokenLedger(file, () => now);
  try {
    expect(reopened.dashboard('chat').total).toMatchObject({ requests: 1, estimated: 10, pending: 0 });
    expect(reopened.dispatch('never-sent')).toBe(false);
  } finally { reopened.close(); }
});

test('a response after UTC rollover settles once on its original reservation day', () => {
  let now = Date.parse('2026-12-10T23:59:59Z');
  const ledger = new SpendLedger(path.join(root, 'spend.json'), () => now);
  expect(ledger.reserve('last', 0.8, { daily: 1 }, 'chat', 'model').ok).toBe(true);
  expect(ledger.dispatch('last')).toBe(true);
  now += 2000;
  expect(ledger.reserve('next', 0.8, { daily: 1 }, 'chat', 'model').ok).toBe(true);
  ledger.finish('last', 0.15);
  expect(ledger.read().total).toBe(0);
  expect(ledger.summary().days[0]).toMatchObject({ date: '2026-12-10', total: 0.15 });
});

test('a provider rejection remains a dispatched request and releases its token charge', () => {
  const ledger = new TokenLedger(path.join(root, 'usage.db'));
  const request = { provider: 'fixture', model: 'model', activity: 'conversation' as const,
    scope: 'chat', run: 'run', estimate: { input: 9, output: 1 } };
  try {
    ledger.setLimits({ daily: 10, perRun: 10 });
    const id = ledger.reserve({ ...request, requestId: 'rejected' });
    expect(ledger.dispatch(id)).toBe(true);
    ledger.reject(id);
    const retry = ledger.reserve({ ...request, requestId: 'retry' });
    expect(ledger.dispatch(retry)).toBe(true);
    ledger.settle(retry, { input: 2, output: 1 });
    expect(ledger.dashboard('chat').total).toMatchObject({ requests: 2, pending: 0, estimated: 0, input: 2, output: 1 });
  } finally { ledger.close(); }
});
