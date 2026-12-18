import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CheckpointManager } from '../sandbox/checkpoint.manager';
import { BudgetVeto } from '../governor/budget.veto';
import { SpendLedger } from '../governor/spend.ledger';
import { validatePolicy, SafetyPolicy } from '../governor/policy.engine';
import { foregroundTimeout } from '../tools/implementations/bash.tool';
import { deletesOutsideBin } from '../tools/thread.changes';
import { mapToolCall } from '../evidence/operation.map';
import { activeTaskGuard } from '../evidence/task.guard';
import { AgentLoop } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-audit-')); });
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

test('rewind and safety restore preserve staged, unstaged and untracked data after cwd changes', () => {
  const original = process.cwd();
  const env = { ...process.env, BIMAX_STATE_DIR: path.join(dir, 'state'),
    GIT_AUTHOR_NAME: 'Fixture', GIT_COMMITTER_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'x@localhost', GIT_COMMITTER_EMAIL: 'x@localhost' };
  jest.replaceProperty(process, 'env', env);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { env, cwd: repo, encoding: 'utf8' }).trim();
  const write = (text: string) => fs.writeFileSync(path.join(repo, 'file'), text);
  git('init','-q'); write('original'); git('add','file'); git('commit','-qm','base');
  process.chdir(repo);
  let manager: CheckpointManager;
  try { manager = new CheckpointManager(); } finally { process.chdir(original); }
  const before = manager.create('before')!;
  write('staged'); git('add','file'); write('unstaged');
  fs.writeFileSync(path.join(repo, 'extra'), 'keep');
  const safety = manager.restore(before.id)!.safety!;
  expect(git('show', ':file')).toBe('staged');
  expect(fs.readFileSync(path.join(repo, 'file'), 'utf8')).toBe('original');
  expect(fs.readFileSync(path.join(repo, 'extra'), 'utf8')).toBe('keep');
  manager.restore(safety.id);
  expect(git('show', ':file')).toBe('staged');
  expect(fs.readFileSync(path.join(repo, 'file'), 'utf8')).toBe('unstaged');
  expect(git('status', '--short')).toContain('?? extra');
});

test('direct and provider reservations share a cap and cancellation releases it', async () => {
  const ledger = path.join(dir, 'ledger.json');
  jest.replaceProperty(process, 'env', { ...process.env, BIMAX_SPEND_LEDGER_PATH: ledger, MAX_DAILY_SPEND: '1' });
  const a = new BudgetVeto(), b = new BudgetVeto();
  await a.checkVeto(0.8);
  expect(() => b.reserveProviderSpend('x', 0.4, 'test')).toThrow('Daily budget');
  await a.releaseReservation(0.8);
  const call = b.reserveProviderSpend('x', 0.4, 'test');
  call.dispatch();
  await expect(a.checkVeto(0.7)).rejects.toThrow('Daily budget');
  call.finish(0.3);
  await a.executeWithBudget(0.6, async () => ({ result: 'ok', actualCostUsd: 0.5 }));
  expect(new SpendLedger(ledger).read().total).toBeCloseTo(0.8);
});

test('policy validation is atomic and cannot drop the baseline protections', () => {
  expect(validatePolicy({ forbiddenExtensions: [] }).forbiddenExtensions).toContain('.pem');
  expect(() => validatePolicy({ maxDailySpendUsd: -1 })).toThrow();
  expect(() => validatePolicy({ allowedWorkspace: '/' })).toThrow();
  const original = SafetyPolicy.forbiddenPaths;
  expect(() => validatePolicy({ forbiddenPaths: ['/custom'], forbiddenRegex: ['['] })).toThrow();
  expect(SafetyPolicy.forbiddenPaths).toBe(original);
});

test('commands are classified as a whole and permanent deletes use the same refusal for qualified paths', () => {
  for (const command of ['cat a > b', 'git branch -D example', 'ls && touch file', 'find . -delete'])
    expect(mapToolCall('BashTool', { command }, dir).effects.readOnly).toBe(false);
  expect(mapToolCall('BashTool', {command: 'git status --short'}, dir).effects.readOnly).toBe(true);
  for (const cmd of ['/bin/rm file', 'ls && /usr/bin/unlink file', '"/bin/rm" file'])
    expect(deletesOutsideBin(cmd, dir)).toBe(true);
  expect(deletesOutsideBin('cat file', dir)).toBe(false);
});

test('foreground timer remains bounded even on invalid input', () => {
  for (const value of [undefined, null, 0, -1, NaN, 0.1]) {
    expect(foregroundTimeout(value, false)).toBe(30000);
    expect(foregroundTimeout(value, true)).toBe(600000);
  }
  expect(foregroundTimeout('500', false)).toBe(500);
});

test('parallel agent turns get independent guard lifetimes', async () => {
  const guards = new Set();
  const run = async () => {
    const loop = new AgentLoop({ async *chat() {
      const guard = activeTaskGuard();
      expect(guard).toBeTruthy();
      guards.add(guard);
      await new Promise(resolve => setImmediate(resolve));
      expect(activeTaskGuard()).toBe(guard);
      yield { type: 'token' as const, text: 'Done.' };
      yield { type: 'done' as const };
    } }, new ToolRegistry());
    for await (const _ of loop.execute([{role:'user', content:'hello'}], 'sys')) { /* drain */ }
  };
  await Promise.all([run(), run()]);
  expect(guards.size).toBe(2);
  expect(activeTaskGuard()).toBeNull();
});
