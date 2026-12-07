import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ChatOptions } from '../core/llm.provider';
import { discoverRepairStages, findRepairCandidates, proposeRepairStages } from '../core/repair.plan';
import { reconcileRun, RunRecorder, type RunCheckpoint } from '../core/run.checkpoint';
import { validRepairStages } from '../core/run.stages';
import { approvedRepairTestPasses, checkpointVerificationCommand, javascriptRepairCheck, javascriptRepairCommand,
  packageRepairDirectory, pythonUnittestPasses } from '../core/run.verification';

const pairs = [
  { file: 'parse.py', command: 'python3 -B -m unittest tests.test_parse' },
  { file: 'format.py', command: 'python3 -B -m unittest tests.test_format' },
];
const signal = new AbortController().signal;

test('the fallback plans from read-only project evidence and refuses ungrounded or shell-shaped proposals', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-general-plan-')));
  try {
    writeFileSync(path.join(root, 'amount.js'), 'module.exports = value => value;');
    writeFileSync(path.join(root, 'draft.js'), 'not tracked');
    writeFileSync(path.join(root, 'verify-amount.cjs'), 'throw new Error("inspect this without executing"); // AMOUNT VERIFIED');
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', 'amount.js', 'verify-amount.cjs'], { cwd: root });
    const candidate = { files: ['amount.js'], goal: 'Preserve zero', check: { cwd: '.', argv: ['node', 'verify-amount.cjs'],
      evidenceFile: 'verify-amount.cjs', successLine: 'AMOUNT VERIFIED' } };
    const discover = (plan: unknown, truncateOnce = false) => discoverRepairStages({
      async *chat(messages, options) {
        const retry = messages.length > 3;
        expect(options.tools?.map(tool => tool.name)).toEqual(retry ? [] : ['FindProjectFiles', 'ReadProjectFiles']);
        if (messages.length === 1) {
          yield { type: 'tool_call', id: 'read', name: 'ReadProjectFiles', args: JSON.stringify({
            files: ['amount.js', 'draft.js', 'README.md', 'LICENSE', 'package.json', 'Makefile', 'verify-amount.cjs'],
          }) } as const;
        } else if (truncateOnce && !retry) {
          yield { type: 'truncated' } as const;
        } else {
          const evidence = messages.find(message => message.role === 'tool')?.content;
          expect(evidence).toContain('AMOUNT VERIFIED');
          expect(evidence).not.toContain('not tracked');
          yield { type: 'token', text: JSON.stringify([plan]) } as const;
        }
        yield { type: 'done' } as const;
      },
    }, root, 'Fix the amount bug', signal);
    await expect(discover(candidate, true)).resolves.toEqual([{
      file: 'amount.js', command: 'node verify-amount.cjs', goal: 'Preserve zero', generalCheck: candidate.check,
    }]);
    await expect(discover({ ...candidate, files: ['draft.js'] })).resolves.toBeUndefined();
    await expect(discover({ ...candidate, files: ['verify-amount.cjs'] })).resolves.toBeUndefined();
    await expect(discover({ ...candidate, check: { ...candidate.check, argv: ['node', 'verify-amount.cjs', '&&', 'other'] } })).resolves.toBeUndefined();
    await expect(discover({ ...candidate, check: { ...candidate.check, successLine: 'MADE UP' } })).resolves.toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an approved custom check requires its saved evidence and resumes from only the pending stage', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-general-run-')));
  const file = path.join(root, 'run.json');
  try {
    for (const target of ['a.js', 'b.js', 'verify.cjs']) writeFileSync(path.join(root, target), 'original');
    const stage = (name: string) => ({ file: `${name}.js`, command: `node verify.cjs ${name}`, generalCheck: {
      cwd: '.', argv: ['node', 'verify.cjs', name], evidenceFile: 'verify.cjs', successLine: `CHECK ${name} PASSED`,
    } });
    const [first, second] = [stage('a'), stage('b')];
    const checkpoint: RunCheckpoint = { version: 1, id: 'general', root, title: 'Repair both bugs', status: 'running',
      repair: true, verify: true, planApproval: 'approved', stages: [first, second], steps: [] };
    const edit = (run: RunRecorder, name: string) => {
      const step = run.begin('EditFileTool', { path: name });
      writeFileSync(path.join(root, name), 'fixed');
      run.finish(step, true);
    };
    const run = new RunRecorder(file, checkpoint);
    edit(run, first.file);
    const verified = run.begin('BashTool', { command: first.command });
    expect(run.generalVerification(verified)).toEqual(first.generalCheck);
    run.finish(verified, true, 0, JSON.stringify({ stdout: 'CHECK a PASSED' }));
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ resumable: true });
    const resumed = new RunRecorder(file, checkpoint, true);
    expect(resumed.pendingCompactRepairReads()).toEqual([second.file]);
    expect(() => resumed.begin('EditFileTool', { path: first.file })).toThrow(/only pending edit is b.js/);
    edit(resumed, second.file);
    expect(() => resumed.begin('BashTool', { command: first.command })).toThrow(/pending verification/);
    resumed.finish(resumed.begin('BashTool', { command: second.command }), true, 0, JSON.stringify({ stdout: 'CHECK b PASSED (dry run)' }));
    expect(resumed.generalCheckNeedsReview).toBe(true);
    await expect(resumed.confirmedCompactRepairReceipt()).resolves.toBeUndefined();
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ complete: false, note: expect.stringContaining('CHECK b PASSED') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('discovers only ordinary tracked Python file and test pairs without running them', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-plan-')));
  try {
    mkdirSync(path.join(root, 'tests'));
    for (const file of ['parse.py', 'format.py', 'tests/test_parse.py', 'tests/test_format.py', 'tests/test_link.py']) {
      writeFileSync(path.join(root, file), 'raise RuntimeError("Planning must never import this")\n');
    }
    symlinkSync('parse.py', path.join(root, 'link.py'));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    writeFileSync(path.join(root, 'draft.py'), 'unfinished');
    writeFileSync(path.join(root, 'tests/test_draft.py'), 'unfinished');
    await expect(findRepairCandidates(root, signal)).resolves.toEqual([pairs[1], pairs[0]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('discovers native JS/TS test groups from tracked imports without executing the project', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-plan-node-')));
  const grouped = { file: 'label.cjs', additionalFiles: ['normalize.cjs'], command: 'node --test --test-reporter=tap tests/label.test.cjs' };
  const typed = { file: 'count.ts', command: 'node --test --test-reporter=tap tests/count.test.ts' };
  try {
    mkdirSync(path.join(root, 'tests'));
    const files = {
      'label.cjs': "require('./normalize.cjs'); require('./linked.cjs'); throw new Error('do not execute');",
      'normalize.cjs': '', 'count.ts': '', 'unrelated.cjs': '',
      'tests/label.test.cjs': "require('node:test'); require('../label.cjs'); require('../draft.cjs');",
      'tests/count.test.ts': "import { test } from 'node:test'; import { count } from '../count.ts';",
      'tests/other.test.ts': "import { test } from 'vitest'; import '../unrelated.cjs';",
    };
    for (const [file, contents] of Object.entries(files)) writeFileSync(path.join(root, file), contents);
    symlinkSync('unrelated.cjs', path.join(root, 'linked.cjs'));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    writeFileSync(path.join(root, 'draft.cjs'), 'untracked');
    await expect(findRepairCandidates(root, signal)).resolves.toEqual([typed, grouped]);

    const propose = (selected: string[]) => proposeRepairStages({
      async *chat() {
        yield { type: 'token', text: JSON.stringify([{ id: 1, files: selected, goal: 'Repair labels' }, { id: 2, goal: 'Render zero' }]) } as const;
        yield { type: 'done' } as const;
      },
    }, 'Repair both bugs', [grouped, typed], signal);
    await expect(propose(['label.cjs', 'normalize.cjs'])).resolves.toEqual([
      { ...grouped, goal: 'Repair labels' }, { ...typed, goal: 'Render zero' },
    ]);
    await expect(propose(['normalize.cjs'])).resolves.toMatchObject([{ file: 'normalize.cjs' }, { file: 'count.ts' }]);
    await expect(propose(['label.cjs', 'unrelated.cjs'])).resolves.toBeUndefined();
    await expect(propose(['label.cjs', 'label.cjs'])).resolves.toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('discovers declared, installed package runners without running package scripts', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-package-plan-')));
  try {
    const write = (file: string, content: string) => {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    };
    write('package.json', JSON.stringify({ devDependencies: { jest: '^30.0.0', vitest: '^4.0.0' }, scripts: { test: 'exit 99' } }));
    write('node_modules/jest/bin/jest.js', 'throw new Error("discovery must not execute the runner")');
    write('node_modules/vitest/vitest.mjs', 'throw new Error("discovery must not execute the runner")');
    write('src/bucket.ts', '');
    write('src/cap.cjs', '');
    write('__tests__/cap.test.cjs', "const {test}=require('@jest/globals'); require('../src/cap.cjs');");
    write('tests/bucket.test.ts', "import {test} from 'vitest'; import '../src/bucket';");
    write('tests/ambiguous.test.ts', "import '../src/bucket'; test('ambiguous', () => {});");
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', 'package.json', 'src', '__tests__', 'tests'], { cwd: root });
    await expect(findRepairCandidates(root, signal)).resolves.toEqual([
      { file: 'src/cap.cjs', command: javascriptRepairCommand('jest', '__tests__/cap.test.cjs') },
      { file: 'src/bucket.ts', command: javascriptRepairCommand('vitest', 'tests/bucket.test.ts') },
    ]);
    rmSync(path.join(root, 'node_modules', 'vitest'), { recursive: true });
    await expect(findRepairCandidates(root, signal)).resolves.toEqual([
      { file: 'src/cap.cjs', command: javascriptRepairCommand('jest', '__tests__/cap.test.cjs') },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('workspace stages bind hoisted and local checks to the owning package', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-workspace-plan-')));
  try {
    const write = (file: string, value: string) => {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, value);
    };
    const alpha = 'packages/alpha';
    const beta = 'packages/beta';
    const test = 'tests/score.test.ts';
    write('package.json', JSON.stringify({ workspaces: { packages: ['packages/*'] }, devDependencies: { vitest: '4' } }));
    write('node_modules/vitest/vitest.mjs', 'throw new Error("do not run during discovery");');
    write(`${beta}/node_modules/jest/bin/jest.js`, 'throw new Error("do not run during discovery");');
    write(`${alpha}/package.json`, '{}');
    write(`${beta}/package.json`, JSON.stringify({ devDependencies: { jest: '30' } }));
    write(`${alpha}/score.ts`, "import '../beta/score.ts';");
    write(`${beta}/score.ts`, '');
    write(`${alpha}/${test}`, "import {test} from 'vitest'; import '../score';");
    write(`${beta}/${test}`, "import {test} from '@jest/globals'; import '../score';");
    write('examples/loose/package.json', '{}');
    write('examples/loose/score.ts', '');
    write(`examples/loose/${test}`, "import {test} from 'node:test'; import '../score.ts';");
    write('.gitignore', 'node_modules/\n');
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    const stages = await findRepairCandidates(root, signal);
    expect(stages).toEqual([
      { file: `${alpha}/score.ts`, packageDir: alpha, command: `cd ${alpha} && node ../../node_modules/vitest/vitest.mjs run --reporter=json ${test}` },
      { file: `${beta}/score.ts`, packageDir: beta, command: `cd ${beta} && node ./node_modules/jest/bin/jest.js --runInBand --runTestsByPath --json ${test}` },
    ]);
    expect(validRepairStages(stages)).toBe(true);
    expect(validRepairStages([{ ...stages[0], additionalFiles: [`${beta}/other.ts`] }, stages[1]])).toBe(false);
    expect(validRepairStages([{ ...stages[0], packageDir: beta }, stages[1]])).toBe(false);
    const check = javascriptRepairCheck(stages[0].command)!;
    expect(check.file).toBe(`${alpha}/${test}`);
    expect(packageRepairDirectory(root, check)).toBe(path.join(root, alpha));
    expect(checkpointVerificationCommand(stages[0].command + ' && node extra.js')).toBe(false);
    rmSync(path.join(root, alpha, test));
    symlinkSync(path.join(root, beta, test), path.join(root, alpha, test));
    expect(packageRepairDirectory(root, check)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.each(['jest', 'vitest'] as const)('%s checks require a complete positive report for the selected file', runner => {
  const root = '/fixture';
  const file = 'tests/repair.test.ts';
  const command = javascriptRepairCommand(runner, file);
  const suite = { name: `${root}/${file}`, status: 'passed', assertionResults: [{ status: 'passed' }, { status: 'pending' }] };
  const report = { success: true, numTotalTests: 2, numPassedTests: 1, numFailedTestSuites: 0, numFailedTests: 0, testResults: [suite] };
  const parse = (value: unknown) => approvedRepairTestPasses(command, { stdout: JSON.stringify(value) }, root);
  expect(checkpointVerificationCommand(command)).toBe(true);
  expect(checkpointVerificationCommand(command + ' --watch')).toBe(false);
  expect(parse(report)).toBe(1);
  expect(parse({ ...report, testResults: [{ ...suite, name: '/fixture/other/tests/repair.test.ts' }] })).toBeUndefined();
  expect(parse({ ...report, testResults: [suite, suite] })).toBeUndefined();
  expect(parse({ ...report, numPassedTests: 0 })).toBeUndefined();
  expect(parse({ ...report, numPassedTests: 2 })).toBeUndefined();
  expect(approvedRepairTestPasses(command, { stdout: JSON.stringify(report) + '\n...[truncated]' }, root)).toBeUndefined();
});

test('a grouped stage can resume only its remaining files and needs a verified check to advance', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-plan-grouped-')));
  const file = path.join(root, 'run.json');
  const command = 'node --test --test-reporter=tap tests/label.test.cjs';
  const next = 'node --test --test-reporter=tap tests/count.test.ts';
  const stdout = 'TAP version 13\n1..2\n# tests 2\n# suites 0\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1.23\n';
  const checkpoint: RunCheckpoint = {
    version: 1, id: 'grouped', title: 'Fix both bugs', root, status: 'running', repair: true, verify: true,
    planApproval: 'approved', stages: [{ file: 'label.cjs', additionalFiles: ['normalize.cjs'], command }, { file: 'count.ts', command: next }], steps: [],
  };
  const recordEdit = (run: RunRecorder, target: string) => {
    const step = run.begin('EditFileTool', { path: target });
    writeFileSync(path.join(root, target), 'fixed');
    run.finish(step, true);
  };
  try {
    for (const target of ['label.cjs', 'normalize.cjs', 'count.ts']) writeFileSync(path.join(root, target), 'broken');
    const initial = new RunRecorder(file, checkpoint);
    expect(initial.pendingCompactRepairReads()).toEqual(['label.cjs', 'normalize.cjs', 'tests/label.test.cjs']);
    recordEdit(initial, 'normalize.cjs');
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ resumable: true, note: expect.stringContaining('Edit label.cjs, then run') });
    const resumed = new RunRecorder(file, checkpoint, true);
    expect(resumed.pendingCompactRepairReads()).toEqual(['label.cjs', 'tests/label.test.cjs']);
    expect(() => resumed.begin('BashTool', { command })).toThrow(/only pending edit is label/);
    expect(() => resumed.begin('EditFileTool', { path: 'normalize.cjs' })).toThrow(/only pending edit is label/);
    expect(() => resumed.begin('EditFileTool', { path: 'count.ts' })).toThrow(/only pending edit is label/);
    recordEdit(resumed, 'label.cjs');
    expect(resumed.pendingCompactRepairReads()).toEqual([]);
    expect(() => resumed.begin('BashTool', { command: next })).toThrow(/pending verification/);
    resumed.finish(resumed.begin('BashTool', { command }), true, 0, JSON.stringify({ stdout }));
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ resumable: true, note: expect.stringContaining('2 passing tests') });
    await expect(resumed.confirmedCompactRepairReceipt()).resolves.toBeUndefined();
    expect(resumed.pendingCompactRepairReads()).toEqual(['count.ts', 'tests/count.test.ts']);
    expect(() => resumed.begin('BashTool', { command })).toThrow(/only pending edit is count/);
    expect(() => resumed.begin('EditFileTool', { path: 'label.cjs' })).toThrow(/only pending edit is count/);
    const second = new RunRecorder(file, checkpoint, true);
    recordEdit(second, 'count.ts');
    const last = second.begin('BashTool', { command: next });
    second.finish(last, true, 0, JSON.stringify({ stdout }));
    await expect(second.confirmedCompactRepairReceipt()).resolves.toEqual(expect.stringContaining(next + ' finished with exit code 0 and 2 passing tests'));
    writeFileSync(path.join(root, 'normalize.cjs'), 'changed by user');
    await expect(second.confirmedCompactRepairReceipt()).resolves.toBeUndefined();
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ note: expect.stringContaining('changed on disk') });
    expect(approvedRepairTestPasses(command, { stdout: stdout.replace('# pass 2', '# pass 0').replace('# skipped 0', '# skipped 2') })).toBeUndefined();
    expect(approvedRepairTestPasses(command, { stdout: stdout + 'unexpected trailing output' })).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the planner selects known IDs and has no execution tools', async () => {
  const withResponse = (text: string) => ({
    async *chat(_messages: unknown, options: ChatOptions) {
      expect(options.tools).toEqual([]);
      yield { type: 'token', text } as const;
      yield { type: 'done' } as const;
    },
  });
  const request = 'Fix both the whitespace and zero formatting regressions.';
  await expect(proposeRepairStages(withResponse(JSON.stringify([
    { id: 1, goal: 'Keep internal spaces', command: 'npm install' }, { id: 2, goal: 'Show zero' },
  ])), request, pairs, signal)).resolves.toEqual([
    { ...pairs[0], goal: 'Keep internal spaces' }, { ...pairs[1], goal: 'Show zero' },
  ]);
  await expect(proposeRepairStages(withResponse('[{"id":1,"goal":"Keep spaces"},{"id":9,"goal":"Show zero"}]'),
    request, pairs, signal)).resolves.toBeUndefined();
  await expect(proposeRepairStages(withResponse('[{"id":1,"goal":"Keep spaces"},{"id":1,"goal":"Show zero"}]'),
    request, pairs, signal)).resolves.toBeUndefined();
});

test('a plan must be approved before any tool can run or Resume can continue', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-plan-approval-')));
  try {
    const checkpoint: RunCheckpoint = {
      version: 1, id: 'first', title: 'Repair two bugs', root, status: 'running',
      repair: true, verify: false, planApproval: 'pending', steps: [],
    };
    const run = new RunRecorder(path.join(root, 'run.json'), checkpoint);
    expect(() => run.begin('EditFileTool', { path: 'parse.py' })).toThrow(/approve/i);
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ complete: false, note: expect.stringContaining('not approved') });
    run.confirmPlanDecision(pairs);
    writeFileSync(path.join(root, 'parse.py'), 'broken');
    const edit = run.begin('EditFileTool', { path: 'parse.py' });
    writeFileSync(path.join(root, 'parse.py'), 'fixed');
    run.finish(edit, true);
    const check = run.begin('BashTool', { command: pairs[0].command });
    run.finish(check, true, 0, JSON.stringify({ stderr: '----------------------------------------------------------------------\nRan 0 tests in 0.000s\n\nOK' }));
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ complete: false, note: expect.stringContaining('unconfirmed or failed') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an exit-zero suite with only skips cannot advance a plan', () => {
  const output = (total: number, options = '') => `----------------------------------------------------------------------\nRan ${total} tests in 0.001s\n\nOK${options}`;
  expect(pythonUnittestPasses(output(2, ' (skipped=1)'))).toBe(1);
  expect(pythonUnittestPasses(output(2, ' (skipped=2)'))).toBeUndefined();
  expect(pythonUnittestPasses(output(0))).toBeUndefined();
});
