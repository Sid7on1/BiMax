import { focusedRepairChecks } from '../core/focused.repair';

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentLoop } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';
import type { ChatEvent, LLMProvider } from '../core/llm.provider';
import { FailedVerificationCache } from '../core/failed.verification';
import { compareCheck, entryRevision } from '../core/check.comparison';
import { createBashTool } from '../tools/implementations/bash.tool';
import type { IGovernor } from '../core/interfaces';
import { hashFileText } from '../memory/file-state-cache';
import { GovernorVetoError } from '../core/errors';
import { readRunCheckpoint, RunRecorder } from '../core/run.checkpoint';
import { createReadFileTool, createWriteFileTool } from '../tools/implementations/file.tool';
import { createGlobTool } from '../tools/implementations/search.tool';
import { createEditFileTool } from '../tools/implementations/edit.tool';

test.each([false, true])('replayed whole-file writes recheck disk without a second approval or checkpoint (external edit %s)', async changed => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-write-retry-')));
  const oldRoot = process.env.BIMAX_THREAD_ROOT;
  process.env.BIMAX_THREAD_ROOT = root;
  const file = path.join(root, 'source.txt');
  const checkpoint = path.join(root, 'run.json');
  try {
    const approveTaskExecution = jest.fn(async () => undefined);
    const tools = new ToolRegistry();
    tools.register(createWriteFileTool({ approveTaskExecution } as unknown as IGovernor));
    let round = 0;
    const llm = { userModel: 'scripted', applyConfig() {}, async *chat() {
      if (++round === 2 && changed) writeFileSync(file, 'external');
      if (round <= 2) yield { type: 'tool_call', id: 'write' + round, name: 'WriteFileTool',
        args: JSON.stringify({ path: round === 1 ? 'source.txt' : './source.txt', content: 'first' }) };
      else yield { type: 'token', text: 'Done.' };
      yield { type: 'done' };
    } } as unknown as LLMProvider;
    const loop = new AgentLoop(llm, tools);
    const run = new RunRecorder(checkpoint, {
      version: 1, id: 'write-retry', title: 'Write a file', root, status: 'running', repair: false, verify: false, steps: [],
    }, false, undefined, undefined, true);
    await run.within(async () => {
      for await (const event of loop.execute([{ role: 'user', content: 'Write a file' }], 'sys', { maxIterations: 4 }, { cwd: root })) { void event; }
    });
    expect(loop.messages.find(m => m.tool_call_id === 'write2')?.content).toContain(changed ? 'no longer matches' : 'already on disk');
    expect(approveTaskExecution).toHaveBeenCalledTimes(1);
    expect(readFileSync(file, 'utf8')).toBe(changed ? 'external' : 'first');
    expect(readRunCheckpoint(checkpoint, root)?.steps).toHaveLength(1);
  } finally {
    if (oldRoot === undefined) delete process.env.BIMAX_THREAD_ROOT;
    else process.env.BIMAX_THREAD_ROOT = oldRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

test('scope refusals and a denied command leave an ordinary project run able to read and edit', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-refused-search-')));
  const oldRoot = process.env.BIMAX_THREAD_ROOT;
  process.env.BIMAX_THREAD_ROOT = root;
  const file = path.join(root, 'source.txt');
  const checkpoint = path.join(root, 'run.json');
  try {
    writeFileSync(file, 'a unique line\n');
    const governor: IGovernor = { approveTaskExecution: async (type: string) => {
      if (type === 'OS_COMMAND') throw new GovernorVetoError('Action declined.');
    } } as IGovernor;
    const tools = new ToolRegistry();
    for (const tool of [createGlobTool(governor), createReadFileTool(governor), createEditFileTool(governor), createBashTool(governor)]) {
      tools.register(tool);
    }
    const call = (id: string, name: string, args: object): ChatEvent => ({ type: 'tool_call', id, name, args: JSON.stringify(args) });
    const rounds: ChatEvent[] = [
      call('outside-before', 'GlobTool', { path: '..', pattern: '*.txt' }),
      call('read', 'ReadFileTool', { path: 'source.txt' }),
      call('edit', 'EditFileTool', { path: 'source.txt', oldString: 'a unique line', newString: 'a better line' }),
      call('outside-after', 'GlobTool', { path: '..', pattern: '*.txt' }),
      call('deny', 'BashTool', { command: 'touch denied.txt' }),
      call('folder', 'ReadFileTool', { path: '.' }),
      call('verify', 'ReadFileTool', { path: 'source.txt' }),
    ];
    let round = 0;
    const llm = { userModel: 'scripted', applyConfig() {}, async *chat() {
      yield rounds[round++] ?? { type: 'token', text: 'Done.' }; yield { type: 'done' };
    } } as unknown as LLMProvider;
    const loop = new AgentLoop(llm, tools, null as any);
    const run = new RunRecorder(checkpoint, {
      version: 1, id: 'ordinary-edit', title: 'Make this better', root, status: 'running', repair: false, verify: false, steps: [],
    }, false, undefined, undefined, true);
    await run.within(async () => {
      for await (const _ of loop.execute([{ role: 'user', content: 'Make this better' }], 'sys', { maxIterations: 8 }, { cwd: root })) { /* Drain. */ }
    });
    const results = new Map(loop.messages.filter(m => m.role === 'tool').map(m => [m.tool_call_id, m.content]));
    expect(results.get('outside-before')).toContain('outside it');
    expect(results.get('outside-after')).toContain('outside it');
    expect(results.get('deny')).toContain('Action declined.');
    expect(results.get('folder')).toContain('[Directory ".". Immediate names only. No file contents read.]');
    expect(results.get('folder')).toContain('source.txt');
    expect(results.get('folder')).not.toContain('a better line');
    expect(results.get('verify')).toContain('a better line');
    expect(readFileSync(file, 'utf8')).toBe('a better line\n');
    expect(() => readFileSync(path.join(root, 'denied.txt'))).toThrow(/ENOENT/);
    const saved = readRunCheckpoint(checkpoint, root);
    expect(saved?.planApproval).toBeUndefined();
    expect(saved?.steps.map(step => [step.tool, step.state])).toEqual([
      ['EditFileTool', 'finished'], ['BashTool', 'failed'],
    ]);
  } finally {
    if (oldRoot === undefined) delete process.env.BIMAX_THREAD_ROOT;
    else process.env.BIMAX_THREAD_ROOT = oldRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

test('an edit requires text returned by a successful read in an earlier model response', async () => {
  const tools = new ToolRegistry();
  const edit = jest.fn(async () => 'Changed file');
  tools.register({ name: 'ReadFileTool', description: '', schema: {}, isDestructive: false, isConcurrencySafe: true,
    execute: async (_args, context) => {
      context.reportEditEvidence({ file: 'index.js', text: 'actual line', hash: hashFileText('actual line') });
      return 'actual line';
    } });
  tools.register({ name: 'EditFileTool', description: '', schema: {}, isDestructive: true, isConcurrencySafe: false,
    execute: async (args, context) => context.editEvidence.some((entry: { text: string }) => entry.text.includes(args.oldString))
      ? edit() : 'Edit deferred' });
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

describe('failed check retry', () => {
  const command = 'node --test check.test.mjs';
  let cwd: string;
  let dependency: string;
  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-failed-check-')));
    dependency = path.join(cwd, 'value.mjs');
    writeFileSync(path.join(cwd, 'check.test.mjs'), [
      "import assert from 'node:assert/strict';",
      "import { value } from './helper.mjs';",
      'assert.equal(value, 1);',
    ].join('\n'));
    writeFileSync(path.join(cwd, 'helper.mjs'), "export { value } from './value.mjs';");
    writeFileSync(dependency, 'export const value = 0;');
  });
  afterEach(() => { rmSync(cwd, { recursive: true, force: true }); });

  async function fail(checks: FailedVerificationCache, invocation = command) {
    const attempt = (await checks.inspect(invocation, cwd))!;
    expect(attempt.refusal).toBeUndefined();
    expect(await attempt.beforeLaunch()).toBeUndefined();
    attempt.record(1, 'one assertion failed');
  }

  test.each(['node --test', 'npm test', 'npm run test'])('%s can verify a recorded correction, but rechecks after approval', async invocation => {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node --test check.test.mjs' } }));
    const checks = new FailedVerificationCache();
    await fail(checks, invocation);
    const replacement = 'export const value = 1;';
    writeFileSync(dependency, replacement);
    checks.noteEdits([{ path: dependency, hash: hashFileText(replacement) }]);
    const retry = (await checks.inspect(invocation, cwd))!;
    expect(retry.refusal).toBeUndefined();
    expect(await retry.beforeLaunch()).toBeUndefined();
    const race = (await checks.inspect(invocation, cwd))!;
    writeFileSync(dependency, 'export const value = 2;');
    expect((await race.beforeLaunch())?.message).toMatch(/Check inputs changed/);
  });

  test.each(['test.js', 'test-parser.cjs', 'a-test.js', 'unit_test.mjs', 'test/sub/nested.js'])(
    'bare node --test rechecks discovery before launch when %s appears', async file => {
      const checks = new FailedVerificationCache();
      await fail(checks, 'node --test');
      const retry = (await checks.inspect('node --test', cwd))!;
      expect(retry.refusal).toBeUndefined();
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      writeFileSync(path.join(cwd, file), 'throw Error("new test")');
      expect((await retry.beforeLaunch())?.message).toMatch(/inputs changed/);
    });

  test('bare discovery refuses an untracked input change, missing entry or symlink', async () => {
    const checks = new FailedVerificationCache();
    await fail(checks, 'node --test');
    writeFileSync(dependency, 'export const value = 3;');
    expect((await checks.inspect('node --test', cwd))?.refusal?.message).toMatch(/inputs changed/);
    rmSync(path.join(cwd, 'check.test.mjs'));
    expect((await checks.inspect('node --test', cwd))?.refusal?.message).toMatch(/inputs changed/);
    symlinkSync(dependency, path.join(cwd, 'check.test.mjs'));
    expect((await checks.inspect('node --test', cwd))?.refusal?.message).toMatch(/inputs changed/);
  });

  test('adding a recorded local module to the implementation keeps the original test identity', async () => {
    const cache = new FailedVerificationCache();
    const first = (await cache.inspect('node --test', cwd))!;
    await first.beforeLaunch();
    first.record(1, 'failed');
    const extra = path.join(cwd, 'source.mjs');
    const text = 'export const x = 1;';
    const load = "import { x } from './source.mjs'; export const value = x;";
    writeFileSync(extra, text);
    writeFileSync(dependency, load);
    cache.noteEdits([{ path: dependency, hash: hashFileText(load) }]);
    expect((await cache.inspect('node --test', cwd))?.refusal).toBeDefined();
    cache.noteEdits([{ path: extra, hash: hashFileText(text) }], true);
    const retry = (await cache.inspect('node --test', cwd))!;
    expect(retry.refusal).toBeUndefined();
    expect(await retry.beforeLaunch()).toBeUndefined();
    expect(retry.extendedFrom?.()).toBeUndefined();
    expect(entryRevision(retry.observedInputs?.())).toBe(entryRevision(first.observedInputs?.()));
    expect(retry.observedInputs?.()?.has(extra)).toBe(true);
  });

  test('new recorded tests can extend discovery but cannot replace an earlier failing case', async () => {
    const checks = new FailedVerificationCache();
    const first = (await checks.inspect('node --test', cwd))!;
    await first.beforeLaunch();
    const report = (rows: string, passed: number, failed: number) => rows +
      `\nℹ tests ${passed + failed}\nℹ suites 0\nℹ pass ${passed}\nℹ fail ${failed}\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 5`;
    first.record(1, report('✖ named failure (1ms)', 0, 1));
    const file = path.join(cwd, 'extra.test.js');
    const text = "require('node:test')('extra', () => {})";
    writeFileSync(file, text);
    checks.noteEdits([{ path: file, hash: hashFileText(text) }]);
    expect((await checks.inspect('node --test', cwd))?.refusal).toBeDefined();
    checks.noteEdits([{ path: file, hash: hashFileText(text) }], true);
    const attempt = (await checks.inspect('node --test', cwd))!;
    expect(attempt.refusal).toBeUndefined();
    expect(attempt.extendedFrom?.()).toBeUndefined();
    expect(await attempt.beforeLaunch()).toBeUndefined();
    const from = attempt.extendedFrom?.();
    expect(from).toBe(entryRevision(first.observedInputs?.()));
    const current = entryRevision(attempt.observedInputs?.());
    const onlyNew = report('✔ extra (1ms)', 1, 0);
    const both = report('✔ extra (1ms)\n✔ named failure (1ms)', 2, 0);
    expect(compareCheck(attempt.baseline, current, onlyNew, from)).toMatchObject({ missing: true, changed: false });
    expect(compareCheck(attempt.baseline, current, both, from)).toMatchObject({ missing: false, changed: false,
      baseline: { entries: current }, comparison: { entryFiles: 'extended' } });
    expect(compareCheck(attempt.baseline, current, both, 'different').changed).toBe(true);
    const old = path.join(cwd, 'check.test.mjs');
    writeFileSync(old, text);
    checks.noteEdits([{ path: old, hash: hashFileText(text) }]);
    expect((await checks.inspect('node --test', cwd))?.refusal).toBeDefined();
  });

  test.each(['node --test check.test.mjs other.mjs', 'npm test'])('checks all entries before retrying %s', async invocation => {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node runner.mjs' } }));
    writeFileSync(path.join(cwd, 'runner.mjs'), [
      "import { spawnSync as run } from 'node:child_process';",
      "run(process.execPath, ['--test', '--test-reporter=tap', 'check.test.mjs', 'other.mjs'], {stdio:'inherit'});",
    ].join('\n'));
    const second = path.join(cwd, 'other.mjs');
    writeFileSync(second, 'export const other = 1;');
    const checks = new FailedVerificationCache();
    const first = (await checks.inspect(invocation, cwd))!;
    await first.beforeLaunch();
    first.record(0, '# tests 2\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 3');
    const replacement = 'export const value = 1;';
    writeFileSync(dependency, replacement);
    checks.noteEdits([{ path: dependency, hash: hashFileText(replacement) }]);
    const retry = (await checks.inspect(invocation, cwd))!;
    expect(retry.refusal).toBeUndefined();
    expect(await retry.beforeLaunch()).toBeUndefined();
    const race = (await checks.inspect(invocation, cwd))!;
    writeFileSync(second, 'export const other = 2;');
    expect((await race.beforeLaunch())?.message).toMatch(/Check inputs changed/);
    expect((await checks.inspect(invocation, cwd))?.refusal?.message).toMatch(/Check inputs changed/);
  });

  test.each([
    "spawnSync('node', ['check.test.mjs'])",
    "spawnSync(process.execPath, [process.argv[1]])",
    "spawnSync(process.execPath, ['check.test.mjs'], {cwd: 'elsewhere'})",
    "spawnSync(process.execPath, ['check.test.mjs'], {shell: true})",
    "spawnSync(process.execPath, ['--test', '*.mjs'])",
    "spawnSync(process.execPath, ['check.test.mjs']); process.exit(1)",
  ])('does not trust dynamic child inputs or options in %s', async body => {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node runner.mjs' } }));
    writeFileSync(path.join(cwd, 'runner.mjs'), "import { spawnSync } from 'node:child_process';\n" + body);
    const checks = new FailedVerificationCache();
    await fail(checks, 'npm test');
    expect((await checks.inspect('npm test', cwd))?.refusal?.message).toMatch(/could not confirm/);
  });

  test.each(['hook', 'config', 'wrapper', 'dynamic'])('does not auto-retry opaque npm tests (%s)', async mode => {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: {
      test: mode === 'wrapper' ? 'node check.test.mjs && echo ok' : 'node check.test.mjs',
      ...(mode === 'hook' ? { pretest: 'echo setup' } : {}),
    } }));
    if (mode === 'config') writeFileSync(path.join(cwd, '.npmrc'), 'script-shell=/bin/sh');
    if (mode === 'dynamic') writeFileSync(dependency, "import fs from 'node:fs/promises';");
    const checks = new FailedVerificationCache();
    await fail(checks, 'npm test');
    expect((await checks.inspect('npm test', cwd))?.refusal?.message).toMatch(/could not confirm/);
  });

  test('allows one retry after an unrelated edit and then holds the repeated failure', async () => {
    const checks = new FailedVerificationCache();
    await fail(checks);
    writeFileSync(path.join(cwd, 'README.md'), 'unrelated');
    await fail(checks, 'node  --test ./check.test.mjs');
    expect((await checks.inspect(command, cwd))?.refusal?.message).toMatch(/already used its retry/);
  });

  test('refuses a transitive input change before admission', async () => {
    const checks = new FailedVerificationCache();
    await fail(checks);
    writeFileSync(dependency, 'export const value = 1;');
    expect((await checks.inspect(command, cwd))?.refusal?.message).toMatch(/Check inputs changed/);
    expect((await new FailedVerificationCache().inspect(command, cwd))?.refusal).toBeUndefined();
  });

  test('checks again after shell approval and prevents the now passing command from launching', async () => {
    const checks = new FailedVerificationCache();
    await fail(checks);
    const retry = await checks.inspect(command, cwd);
    expect(retry?.refusal).toBeUndefined();
    const governor = { approveTaskExecution: async () => writeFileSync(dependency, 'export const value = 1;') } as unknown as IGovernor;
    const outcomes: Array<{ exitCode?: number }> = [];
    const result = await createBashTool(governor).execute({ command }, { cwd, verificationAttempt: retry,
      reportOutcome: (result: { exitCode?: number }) => outcomes.push(result) });
    expect(String(result)).toMatch(/Check inputs changed/);
    expect(outcomes.every(outcome => outcome.exitCode === undefined)).toBe(true);
  });

  test('a new check can verify a recorded exact repair of its input', async () => {
    const checks = new FailedVerificationCache();
    await fail(checks);
    const replacement = 'export const value = 1;';
    writeFileSync(dependency, replacement);
    checks.noteEdits([{ path: dependency, hash: createHash('sha256').update(replacement).digest('hex') }]);
    const fresh = (await checks.inspect(command, cwd))!;
    expect(fresh.refusal).toBeUndefined();
    expect(await fresh.beforeLaunch()).toBeUndefined();
    fresh.record(0, 'pass');
    expect((await checks.inspect(command, cwd))?.refusal).toBeUndefined();
  });

  test('plain project lint can verify an exact correction but cannot reuse approval after an external edit', async () => {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' } }));
    const checks = new FailedVerificationCache();
    await fail(checks, 'npm run lint');
    const corrected = 'export const value = 1;';
    writeFileSync(dependency, corrected);
    checks.noteEdits([{ path: dependency, hash: hashFileText(corrected) }]);
    const retry = (await checks.inspect('npm run lint', cwd))!;
    expect(retry.refusal).toBeUndefined();
    writeFileSync(dependency, 'external');
    expect((await retry.beforeLaunch())?.message).toMatch(/changed/);
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .', prelint: 'generate' } }));
    const opaque = new FailedVerificationCache();
    await fail(opaque, 'npm run lint');
    expect((await opaque.inspect('npm run lint', cwd))?.refusal?.message).toMatch(/could not confirm/);
  });

  test('unused re-exported functions stay revision-bound without blocking a retry', async () => {
    const io = path.join(cwd, 'io.mjs');
    writeFileSync(io, "import { readFile } from 'node:fs/promises'; export function load(f) { return readFile(f); }");
    writeFileSync(path.join(cwd, 'helper.mjs'), "export { value } from './value.mjs'; export { load } from './io.mjs';");
    const checks = new FailedVerificationCache();
    await fail(checks);
    const retry = (await checks.inspect(command, cwd))!;
    expect(retry.refusal).toBeUndefined();
    writeFileSync(io, 'export function load() {}');
    expect((await retry.beforeLaunch())?.message).toMatch(/changed/);
  });

  test.each(['direct', 'namespace', 'side effect', 'second import'])('still refuses unknown runtime inputs via %s', async mode => {
    writeFileSync(path.join(cwd, 'io.mjs'), "import { readFile } from 'node:fs/promises'; export function load(f) { return readFile(f); }" +
      (mode === 'side effect' ? " load('other');" : ''));
    writeFileSync(path.join(cwd, 'helper.mjs'), "export { value } from './value.mjs'; export { load } from './io.mjs';");
    const binding = mode === 'direct' ? '{ load }' : mode === 'namespace' ? '* as api' : '{ value }';
    writeFileSync(path.join(cwd, 'check.test.mjs'), `import ${binding} from './helper.mjs';` +
      (mode === 'second import' ? "import { load } from './io.mjs';" : ''));
    const checks = new FailedVerificationCache();
    await fail(checks);
    expect((await checks.inspect(command, cwd))?.refusal?.message).toMatch(/could not confirm/);
  });

  test('opaque runners and scripts with dynamic inputs require a fresh request', async () => {
    const checks = new FailedVerificationCache();
    await fail(checks, 'npm test');
    expect((await checks.inspect('npm test', cwd))?.refusal?.message).toMatch(/could not confirm/);
    writeFileSync(path.join(cwd, 'verify.cjs'), "require('node:fs').readFileSync(process.argv[2]);");
    await fail(checks, 'node verify.cjs');
    expect((await checks.inspect('node verify.cjs', cwd))?.refusal?.message).toMatch(/could not confirm/);
    expect(await checks.inspect('echo hi', cwd)).toBeUndefined();
  });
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
