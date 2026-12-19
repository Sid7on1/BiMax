import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { compareCheck } from '../core/check.comparison';
import { engineEvents } from '../engine/events';
import { trackTurnEvidence } from '../protocol/turn.evidence';
import { testReportProblem, testFailureDetails, testTotals } from '../utils/test.report';

const unit = '----------------------------------------------------------------------\nRan 3 tests in 0.002s\n\n';
const pytest = '============ 1 failed, 2 passed, 1 warning in 0.04s ============';
const cargo = 'test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s';

test.each([unit + 'FAILED (failures=1)', unit + 'FAILED (unexpected successes=1)', pytest, cargo])(
  'a wrapper cannot hide a failed suite behind a later passing suite (%#)', output => {
    const result = JSON.stringify({ stderr: output + '\n' + unit + 'OK', stdout: '' });
    expect(testReportProblem(result)).toBe('failed');
  });

test.each([unit + 'OK (skipped=3)', 'no tests ran in 0.01s', '2 skipped, 1 deselected in 0.01s'])(
  'no exercised cases are not behavioral evidence (%#)', output => {
    expect(testReportProblem(output)).toBe('empty');
  });

test('ordinary logs, partial reports and skipped cases do not invent results', () => {
  for (const log of ['1 failed, 2 passed', 'FAILED (failures=1)', 'notes: 1 failed in 0.01s',
    '1 skipped, 2 passed in 1.00s', unit + 'OK (skipped=2)']) expect(testReportProblem(log)).toBeUndefined();
  expect(testFailureDetails('FAILED tests/a.py::test_limit - AssertionError: 6 != 5\n' + pytest))
    .toMatchObject({ failures: 1, diagnostics: [expect.stringContaining('test_limit')] });
});

test('real Node spec output preserves the failed case through a skipped retry and reporter change', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bimax-spec-'));
  try {
    writeFileSync(path.join(cwd, 'cases.cjs'), [
      "const test = require('node:test');",
      "test('control', () => {});",
      "test('boundary', { skip: process.env.MODE === 'skip' }, () => require('node:assert/strict').equal(process.env.MODE,'fixed'));",
    ].join('\n'));
    const run = (mode: string, reporter = 'spec') => execFileSync(process.execPath, ['-e',
      "require('node:child_process').spawnSync(process.execPath, ['--test', '--test-reporter=" + reporter + "', 'cases.cjs'], {stdio:'inherit'})"],
    { cwd, encoding: 'utf8', env: { ...process.env, MODE: mode, NO_COLOR: '1' } });
    const red = run('wrong');
    expect(testReportProblem(red)).toBe('failed');
    const { baseline } = compareCheck(undefined, 'same', red);
    expect(JSON.stringify(baseline)).not.toContain('boundary');
    expect(compareCheck(baseline, 'same', run('skip')).missing).toBe(true);
    expect(compareCheck(baseline, 'same', run('fixed', 'tap')).missing).toBe(false);
    expect(compareCheck(baseline, 'same', run('fixed')).missing).toBe(false);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('a distinct post-edit failure gets a correction without looping over an earlier failure', () => {
  const turn = trackTurnEvidence(Date.now(), ['source.cjs']);
  const fail = (command: string) => engineEvents.emit('review_evidence', { command, ok: false });
  try {
    expect(turn.verificationContinuation()).toBeUndefined();
    fail('npm test');
    expect(turn.verificationContinuation()).toContain('npm test');
    fail('npm test');
    expect(turn.verificationContinuation()).toBeUndefined();
    fail('npm run lint');
    const retry = turn.verificationContinuation();
    expect(retry).toContain('npm run lint');
    expect(retry).not.toContain('npm test');
    expect(turn.verificationContinuation()).toBeUndefined();
  } finally { turn.dispose(); }
});

test('a weaker completion snapshot cannot erase a missing behavioral receipt', () => {
  const start = Date.now(), command = 'npm test';
  const turn = trackTurnEvidence(start, ['source.cjs']);
  try {
    engineEvents.emit('review_evidence', { command, ok: false, problem: 'missing' });
    engineEvents.emit('completion_check', { checkedAt: start + 1, state: 'passed',
      results: [{ check: { kind: 'command', command }, ok: true }] });
    expect(turn.report()?.incomplete).toBe(true);
    expect(turn.verificationContinuation()).toContain('previously failing');
    engineEvents.emit('review_evidence', { command, ok: true, passes: 2 });
    expect(turn.report()?.incomplete).toBe(false);
  } finally { turn.dispose(); }
});

test('the scope of an unrelated success cannot erase a coverage gap or force a new command', () => {
  const turn = trackTurnEvidence(Date.now(), ['parser.cjs']);
  try {
    engineEvents.emit('review_evidence', { command: 'npm test', ok: true, executionGaps: ['parser.cjs'] });
    engineEvents.emit('review_evidence', { command: 'node verify.cjs', ok: true, executionGaps: [] });
    expect(turn.report()?.coverageNote).toContain('parser.cjs');
    expect(turn.verificationContinuation()).toBeUndefined();
    engineEvents.emit('review_evidence', { command: 'npm test', ok: true, executionGaps: [] });
    expect(turn.report()?.coverageNote).toBeUndefined();
  } finally { turn.dispose(); }
});

test('a quiet suite cannot be replaced by a silent exit after failure', () => {
  const { baseline } = compareCheck(undefined, undefined, pytest);
  expect(compareCheck(baseline, undefined, 'Done').missing).toBe(true);
  expect(compareCheck(baseline, undefined, '3 passed in 0.10s').missing).toBe(false);
});

test.each([
  ['tests/test_io.py::test_boundary FAILED [100%]\n1 failed in 0.05s',
    'tests/test_io.py::test_boundary PASSED [100%]\n1 passed in 0.04s'],
  ['test module::boundary ... FAILED\n' + cargo,
    'test module::boundary ... ok\n' + cargo.replace('FAILED', 'ok').replace('1 failed', '0 failed')],
  ['test_boundary (tests.Read) ... FAIL\n' + unit.replace('3 tests', '1 test') + 'FAILED (failures=1)',
    'test_boundary (tests.Read) ... ok\n' + unit.replace('3 tests', '1 test') + 'OK'],
])('only the original verbose case closes a failure (%#)', (failed, passed) => {
  const { baseline } = compareCheck(undefined, undefined, failed.replace('1 passed;', '0 passed;'));
  expect(compareCheck(baseline, undefined, passed.replace('boundary', 'different')).missing).toBe(true);
  expect(compareCheck(baseline, undefined, passed).missing).toBe(false);
});

test('a diagnostic on a newer workspace cannot certify an earlier result', () => {
  const command = 'npm test';
  const turn = trackTurnEvidence(Date.now(), ['source.cjs'], command);
  try {
    engineEvents.emit('review_evidence', { command, workspaceRevision: 'before', ok: true, passes: 3 });
    engineEvents.emit('verification_started', { command: 'node inspect.cjs', workspaceRevision: 'after' });
    expect(turn.report()).toMatchObject({ incomplete: true, pendingCheck: command });
    engineEvents.emit('review_evidence', { command, workspaceRevision: 'after', ok: true, passes: 4 });
    engineEvents.emit('tool_call_result', { toolName: 'BashTool', status: 'success', exitCode: 0,
      input: JSON.stringify({ command: 'node inspect.cjs' }), verificationProblem: 'changed' });
    expect(turn.report()).toMatchObject({ incomplete: true, pendingCheck: command });
  } finally { turn.dispose(); }
});

describe('Jest terminal reports through a successful wrapper', () => {
  const report = (suites: string, tests: string) =>
    `Test Suites: ${suites}\r\nTests:       ${tests}\r\nSnapshots:   0 total\r\nTime:        0.31 s\r\n`;
  const failed = report('1 failed, 1 total', '1 failed, 2 passed, 3 total');
  const green = report('1 passed, 1 total', '1 skipped, 2 passed, 3 total');
  it('retains failures across suites, empty runs and quiet retries', () => {
    expect(testReportProblem(JSON.stringify({ exitCode: 0, stderr: failed + green }))).toBe('failed');
    expect(testReportProblem(report('1 failed, 1 total', '0 total'))).toBe('failed');
    expect(testReportProblem(report('1 skipped, 0 of 1 total', '2 skipped, 1 todo, 3 total'))).toBe('empty');
    const { baseline } = compareCheck(undefined, 'same', failed);
    expect(compareCheck(baseline, 'same', '').missing).toBe(true);
    expect(compareCheck(baseline, 'same', green).missing).toBe(false);
  });
  it('counts executed cases only and rejects partial, inconsistent or standalone summaries', () => {
    expect(testTotals(green)).toEqual({ passes: 2, failures: 0 });
    expect(testTotals(green.replace('2 passed', '3 passed'))).toBeUndefined();
    expect(testTotals('Tests: 1 failed, 1 total')).toBeUndefined();
    expect(testTotals(green.split('Snapshots:')[0])).toBeUndefined();
  });
});
