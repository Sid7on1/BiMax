import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discoverRepairStages } from '../core/repair.plan';
import { reconcileRun, RunRecorder, type RunCheckpoint } from '../core/run.checkpoint';
import { validRepairStages } from '../core/run.stages';
import { approvedRepairTestPasses, checkpointVerificationCommand, javascriptRepairCommand,
  pythonUnittestPasses } from '../core/run.verification';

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

test('fallback discovery finds evidence buried in project contents and can read a different excerpt of the same file', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-content-plan-')));
  try {
    const note = 'packets/zone-a/notes/flow.md';
    mkdirSync(path.dirname(path.join(root, note)), { recursive: true });
    const write = (file: string, contents: string) => writeFileSync(path.join(root, file), contents);
    write(note, `# Welcome\n${'Background documentation.\n'.repeat(3000)}\nPacket integrity: run node inspect.cjs in packets/zone-a.\nPACKETS ACCEPTED\n`);
    write('.env.local', 'Packet integrity: hidden credentials');
    write('draft.txt', 'untracked');
    write('source.cjs', 'module.exports = 0;');
    write('packets/zone-a/inspect.cjs', 'require("node:fs").writeFileSync("ran-check", "executed");');
    for (let i = 0; i < 75; i++) write(`filler-${i}.txt`, 'unrelated');
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    write('new-note.txt', 'Packet integrity: untracked');
    const check = { cwd: 'packets/zone-a', argv: ['node', 'inspect.cjs'], evidenceFile: note, successLine: 'PACKETS ACCEPTED' };
    const stages = await discoverRepairStages({
      async *chat(messages) {
        const toolResults = messages.filter(message => message.role === 'tool');
        if (toolResults.length === 0) {
          expect(messages[0].content).not.toContain(note);
          yield { type: 'tool_call', id: 'find', name: 'FindProjectFiles', args: JSON.stringify({ query: 'PACKET INTEGRITY', in: 'contents' }) } as const;
        } else if (toolResults.length === 1) {
          expect(JSON.parse(String(toolResults[0].content))).toEqual({ paths: [note], matches: 1 });
          yield { type: 'tool_call', id: 'read', name: 'ReadProjectFiles', args: JSON.stringify({ files: [note, 'source.cjs'] }) } as const;
          yield { type: 'tool_call', id: 'focus', name: 'ReadProjectFiles', args: JSON.stringify({ files: [note], around: 'packet integrity' }) } as const;
        } else {
          expect(toolResults[1].content).toContain('# Welcome');
          expect(toolResults[1].content).not.toContain('PACKETS ACCEPTED');
          expect(JSON.parse(String(toolResults[2].content)).files).toEqual([{ file: note, startLine: 3003, truncated: true,
            excerpt: 'Packet integrity: run node inspect.cjs in packets/zone-a.\nPACKETS ACCEPTED\n' }]);
          yield { type: 'token', text: JSON.stringify([{ files: ['source.cjs'], goal: 'Restore packet integrity', check }]) } as const;
        }
        yield { type: 'done' } as const;
      },
    }, root, 'Fix the packet bug', signal);
    expect(stages).toEqual([{ file: 'source.cjs', goal: 'Restore packet integrity', command: 'cd packets/zone-a && node inspect.cjs', generalCheck: check }]);
    expect(execFileSync('git', ['status', '--short', '--untracked-files=all'], { cwd: root, encoding: 'utf8' })).not.toContain('ran-check');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an invalid model plan can recover a tracked Expo route and a declared lint check for review', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-route-plan-')));
  try {
    const source = 'apps/mobile/app/(chat)/[id].tsx';
    mkdirSync(path.join(root, path.dirname(source)), { recursive: true });
    writeFileSync(path.join(root, source), 'export const welcome = "Hello";');
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' } }));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    const llm = { async *chat() {
      yield { type: 'token' as const, text: '[]' };
      yield { type: 'done' as const };
    } };
    const prompt = 'The mobile chat feels empty. Make it more welcoming.';
    const plan = await discoverRepairStages(llm, root, prompt, signal, [source]);
    expect(plan).toEqual([{
      file: source, goal: 'Make the requested change', command: 'npm run lint',
      generalCheck: { cwd: '.', argv: ['npm', 'run', 'lint'], evidenceFile: 'package.json' },
    }]);
    expect(validRepairStages([{ ...plan![0], file: 'apps/../[id].tsx' }])).toBe(false);
    await expect(discoverRepairStages(llm, root, prompt, signal, [source], 'npm test')).resolves.toBeUndefined();
    await expect(discoverRepairStages(llm, root, prompt, signal, ['apps/mobile/app/[unknown].tsx'])).resolves.toBeUndefined();
    expect(execFileSync('git', ['diff', '--exit-code'], { cwd: root, encoding: 'utf8' })).toBe('');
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

test('a later approved stage can revisit a file and run the same command with its own receipt', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-revisit-run-')));
  const file = path.join(root, 'run.json');
  const source = path.join(root, 'source.js');
  try {
    writeFileSync(source, 'original');
    const stage = (successLine: string) => ({ file: 'source.js', command: 'node check.js', generalCheck: {
      cwd: '.', argv: ['node', 'check.js'], evidenceFile: 'check.js', successLine,
    } });
    const stages = [stage('FIRST PASS'), stage('SECOND PASS')];
    const checkpoint: RunCheckpoint = { version: 1, id: 'revisit', root, title: 'Repair in two steps', status: 'running',
      repair: true, verify: true, planApproval: 'approved', stages, steps: [] };
    expect(validRepairStages(stages)).toBe(true);
    const run = new RunRecorder(file, checkpoint);
    const firstEdit = run.begin('EditFileTool', { path: 'source.js' });
    writeFileSync(source, 'first');
    run.finish(firstEdit, true);
    const firstCheck = run.begin('BashTool', { command: 'node check.js' });
    run.finish(firstCheck, true, 0, JSON.stringify({ stdout: 'FIRST PASS' }));
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ resumable: true });
    const resumed = new RunRecorder(file, checkpoint, true);
    expect(resumed.pendingCompactRepairReads()).toEqual(['source.js']);
    expect(() => resumed.begin('BashTool', { command: 'node check.js' })).toThrow('pending edit');
    writeFileSync(source, 'user change');
    expect(() => resumed.begin('EditFileTool', { path: 'source.js' })).toThrow();
    await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ complete: false, note: expect.stringContaining('changed on disk') });
    writeFileSync(source, 'first');
    const secondEdit = resumed.begin('EditFileTool', { path: 'source.js' });
    writeFileSync(source, 'second');
    resumed.finish(secondEdit, true);
    const secondCheck = resumed.begin('BashTool', { command: 'node check.js' });
    expect(resumed.generalVerification(secondCheck)).toEqual(stages[1].generalCheck);
    resumed.finish(secondCheck, true, 0, JSON.stringify({ stdout: 'SECOND PASS' }));
    await expect(resumed.confirmedCompactRepairReceipt()).resolves.toContain('SECOND PASS');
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
