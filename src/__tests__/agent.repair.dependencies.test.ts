import { focusedRepairChecks, focusedRepairFiles } from '../core/focused.repair';

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentLoop } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';
import type { ChatEvent, LLMProvider } from '../core/llm.provider';
import { FailedVerificationCache } from '../core/failed.verification';

test('an edit requires text returned by a successful read in an earlier model response', async () => {
  const tools = new ToolRegistry();
  const edit = jest.fn(async () => 'Changed file');
  tools.register({ name: 'ReadFileTool', description: '', schema: {}, isDestructive: false, isConcurrencySafe: true, execute: async () => 'actual line' });
  tools.register({ name: 'EditFileTool', description: '', schema: {}, isDestructive: true, isConcurrencySafe: false, execute: edit });
  const call = (id: string, name: string, args: object): ChatEvent => ({ type: 'tool_call', id, name, args: JSON.stringify(args) });
  const replace = (id: string, oldString: string) => call(id, 'EditFileTool', { path: './index.js', oldString, newString: 'fixed' });
  const rounds: ChatEvent[][] = [
    [call('r', 'ReadFileTool', { path: 'index.js' }), replace('premature', 'actual line')],
    [replace('unseen', 'invented line')],
    [replace('seen', 'actual line')],
    [{ type: 'token', text: 'Finished the change.' }],
  ];
  let round = 0;
  const llm = { userModel: 'scripted', applyConfig() {}, async *chat() {
    yield* rounds[Math.min(round++, rounds.length - 1)]; yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools, null as any);
  for await (const _ of loop.execute([{ role: 'user', content: 'Fix the file' }], 'sys', { maxIterations: 5 })) { /* Drain the turn before checking its tool effects. */ }
  expect(edit).toHaveBeenCalledTimes(1);
  const receipts = loop.messages.filter(m => m.role === 'tool');
  expect(receipts.filter(m => String(m.content).includes('Edit deferred')).map(m => m.tool_call_id)).toEqual(['premature', 'unseen']);
});

test('failed verification is reusable until tracked or untracked project inputs change', async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bimax-failed-check-'));
  try {
    execFileSync('git', ['init', '-q', cwd]);
    const tracked = path.join(cwd, 'tracked.ts');
    const local = path.join(cwd, 'fixture.ts');
    writeFileSync(tracked, 'A');
    execFileSync('git', ['-C', cwd, 'add', 'tracked.ts']);
    writeFileSync(local, 'A');
    const checks = new FailedVerificationCache();
    const inspect = () => checks.inspect('node verify.cjs', cwd);
    for (const file of [local, tracked]) {
      const prior = await inspect();
      expect(prior?.failure).toBeUndefined();
      checks.record(prior, 1, 'one assertion failed');
      expect((await inspect())?.failure?.exitCode).toBe(1);
      writeFileSync(file, 'B');
    }
    expect((await inspect())?.failure).toBeUndefined();
    expect(await checks.inspect('echo hi', cwd)).toBeUndefined();
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('focused repair requires an explicit source path in the project and a verification request', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bimax-focused-repair-'));
  try {
    writeFileSync(path.join(cwd, 'index.js'), '');
    writeFileSync(path.join(cwd, 'verify.cjs'), '');
    expect(focusedRepairFiles('Fix the regression in index.js and ./index.js. Run node verify.cjs after the edit.', cwd)).toEqual(['index.js']);
    expect(focusedRepairFiles('Fix the regression in index.js.', cwd)).toEqual([]);
    expect(focusedRepairFiles('Fix a regression. Run node verify.cjs.', cwd)).toEqual([]);
    expect(focusedRepairFiles('Fix a regression in ../index.js. Run node verify.cjs.', cwd)).toEqual([]);
    expect(focusedRepairFiles('Fix a regression without changing index.js. Run node verify.cjs.', cwd)).toEqual([]);
    expect(focusedRepairFiles('Fix index.js. Do not read index.js. Run node verify.cjs.', cwd)).toEqual([]);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('prefetches the named check and its literal test inputs without running it', async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bimax-check-inputs-'));
  const external = mkdtempSync(path.join(tmpdir(), 'bimax-external-check-'));
  try {
    writeFileSync(path.join(cwd, 'repair-check.cjs'), 'require("node:assert").equal(1, 1);');
    writeFileSync(path.join(cwd, 'other-test.cjs'), '');
    const outside = path.join(external, 'outsider-test.cjs');
    writeFileSync(outside, '');
    symlinkSync(outside, path.join(cwd, 'linked-test.cjs'));
    writeFileSync(path.join(cwd, 'verify.cjs'), `
      throw new Error('the discovery step must never execute this');
      const unused = ['--test', 'other-test.cjs'];
      const args = ['--test', '--test-coverage-exclude=other-test.cjs', 'repair-check.cjs', 'linked-test.cjs'];
      spawnSync(process.execPath, args, { stdio: 'inherit' });
    `);
    expect(await focusedRepairChecks('Run node verify.cjs once.', cwd)).toEqual(['verify.cjs', 'repair-check.cjs']);
    expect(await focusedRepairChecks('Run node --test ./repair-check.cjs.', cwd)).toEqual(['repair-check.cjs']);
    expect(await focusedRepairChecks('Run node --test linked-test.cjs.', cwd)).toEqual([]);
    expect(await focusedRepairChecks('Do not read tests. Run node verify.cjs.', cwd)).toEqual([]);
    expect(await focusedRepairChecks('Run node ../verify.cjs.', cwd)).toEqual([]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(external, { recursive: true, force: true });
  }
});
