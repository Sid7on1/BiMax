import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareCheck } from '../core/check.comparison';
import { runCheckpointVerification } from '../core/run.verification';
import { recoverVerification, RunRecorder, readRunCheckpoint, reconcileRun } from '../core/run.checkpoint';
import { trackTurnEvidence } from '../protocol/turn.evidence';
import { engineEvents } from '../engine/events';
import { testReportProblem } from '../utils/test.report';
import { hashFileText } from '../memory/file-state-cache';
import { checkScope } from '../core/check.scope';

function report(...cases: string[]) {
  const skipped = cases.filter(row => /# SKIP/.test(row)).length;
  const failed = cases.filter(row => row.startsWith('not ')).length;
  return ['TAP version 13', ...cases, '# tests ' + cases.length, '# suites 0',
    '# pass ' + (cases.length - failed - skipped), '# fail ' + failed,
    '# cancelled 0', '# skipped ' + skipped, '# todo 0', '# duration_ms 3'].join('\n');
}

const red = report('not ok 1 - private failing name', 'ok 2 - other');
const fixed = report('ok 1 - other', 'ok 2 - private failing name');
const first = compareCheck(undefined, 'original', red);

test.each([report('ok 1 - replacement', 'ok 2 - other'),
  report('ok 1 - private failing name # SKIP later', 'ok 2 - other'), 'pass'])('a disappearing failure is not a correction (%#)', output => {
  expect(compareCheck(first.baseline, 'original', output).missing).toBe(true);
  expect(compareCheck(first.baseline, 'original', fixed).missing).toBe(false);
  expect(JSON.stringify(first.baseline)).not.toContain('private');
});

test('tracks multiple failing cases across different runs and duplicate names', () => {
  const next = compareCheck(first.baseline, 'original', report('not ok 1 - new', 'ok 2 - new'));
  expect(compareCheck(next.baseline, 'original', fixed).missing).toBe(true);
  expect(compareCheck(next.baseline, 'original', report('ok 1 - new', 'ok 2 - private failing name')).missing).toBe(true);
  expect(compareCheck(next.baseline, 'original', report('ok 1 - new', 'ok 2 - private failing name', 'ok 3 - new')).missing).toBe(false);
});

test('changed assertion scripts cannot demonstrate the original failing check passed', () => {
  const failed = compareCheck(undefined, 'original', 'AssertionError');
  expect(compareCheck(failed.baseline, 'changed', 'success')).toMatchObject({ changed: true });
  expect(compareCheck(failed.baseline, 'original', 'success')).toMatchObject({ changed: false, missing: false });
  const text = JSON.stringify({ stdout: JSON.stringify({ changedCheckEntries: true, stdout: 'text' }), stderr: '' });
  expect(testReportProblem(text)).toBeUndefined();
});

test('a missing case in a zero-exit wrapper survives reload, and the matching repair settles it', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-compare-')));
  try {
    const file = path.join(root, 'private', 'run.json');
    const recorder = new RunRecorder(file, { version: 1, root, id: 'input', title: 'test', status: 'running',
      repair: false, verify: true, steps: [] });
    const command = 'npm test';
    const run = (r: RunRecorder, stdout: string) => {
      const step = r.begin('BashTool', { command });
      r.finish(step, true, 0, JSON.stringify({ stdout }));
      r.verification(command, true);
      return step;
    };
    expect(run(recorder, red).verificationProblem).toBe('failed');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('private failing name');
    expect(run(recorder, report('ok 1 - other'))).toMatchObject({ exitCode: 0, verificationProblem: 'missing' });
    expect((await reconcileRun(readRunCheckpoint(file, root)!)).complete).toBe(false);
    const step = recorder.begin('BashTool', { command });
    const job = recorder.armVerification(step, 5000, command);
    recorder.publishVerificationLaunch(step);
    await runCheckpointVerification(file, job, process.execPath, ['-e', 'console.log(' + JSON.stringify(report('ok 1 - other')) + ')'],
      { cwd: root, timeout: 5000, env: process.env });
    const disk = readRunCheckpoint(file, root)!;
    expect(await recoverVerification(file, disk)).toBe('finished');
    expect(disk.steps.at(-1)).toMatchObject({ exitCode: 0, verificationProblem: 'missing' });
    expect(disk.verification).toBeUndefined();
    recorder.finish(step, true, 0, JSON.stringify({ stdout: report('ok 1 - other') }));
    expect(run(recorder, fixed).verificationProblem).toBeUndefined();
    expect((await reconcileRun(readRunCheckpoint(file, root)!)).complete).toBe(true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('static input examples keep actual expected values, without trusting stale or invisible tests', () => {
  const file = '/work/check.mjs';
  const text = "import {deepEqual as eq} from 'node:assert/strict'; import {f} from './lib.mjs'; eq(f(2), 5)";
  const hash = hashFileText(text);
  const inputs = new Map([[file, { hash, mode: 420, entry: true }]]);
  const scope = (body: string) => checkScope('/work', inputs, new Map(), [{ file, hash, text: body }], '');
  expect(scope(text)?.assertionSites).toEqual([{ file: 'check.mjs', line: 1, expression: 'eq(f(2), 5)' }]);
  expect(scope(text + ' ')).toBeUndefined();
});

test('a zero exit without a confirmed retry stays incomplete and uses the existing correction opportunity once', () => {
  const command = 'npm test';
  const evidence = trackTurnEvidence(Date.now(), ['unit.mjs'], command);
  try {
    engineEvents.emit('review_evidence', { command, ok: false, problem: 'missing' });
    expect(evidence.report()).toMatchObject({ incomplete: true, text: expect.stringContaining('exited with code 0') });
    expect(evidence.verificationContinuation()).toBeDefined();
    expect(evidence.verificationContinuation()).toBeUndefined();
    engineEvents.emit('review_evidence', { command, ok: true });
    expect(evidence.report()?.incomplete).toBe(false);
  } finally { evidence.dispose(); }
});

test('real Bash receipts distinguish a changed check and a disappearing case from a corrected implementation', async () => {
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const { FailedVerificationCache } = await import('../core/failed.verification');
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'compare-bash-')));
  const tool = createBashTool({ approveTaskExecution: async () => true } as unknown as import('../core/interfaces').IGovernor);
  const cache = new FailedVerificationCache();
  const command = 'node --test --test-reporter=tap unit.mjs';
  const unit = "import {enabled, value} from './value.mjs'; import test from 'node:test'; import assert from 'node:assert/strict'; " +
    "test('control', () => {}); if (enabled) test('example', () => assert.equal(value, 7));";
  const save = (name: string, text: string) => {
    const file = path.join(cwd, name);
    fs.writeFileSync(file, text);
    cache.noteEdits([{ path: file, hash: hashFileText(text) }]);
  };
  const run = async () => {
    const attempt = (await cache.inspect(command, cwd))!;
    expect(attempt.refusal).toBeUndefined();
    const results: import('../tools/outcome').TypedOutcome[] = [];
    await tool.execute({ command }, { cwd, verificationAttempt: attempt,
      reportOutcome: (result: import('../tools/outcome').TypedOutcome) => results.push(result) });
    const result = results.at(-1)!;
    expect(result.verificationOutput).toBeDefined();
    attempt.record(result.exitCode, result.verificationOutput!);
    return [result.exitCode, result.verificationProblem];
  };
  try {
    save('unit.mjs', unit);
    save('value.mjs', 'export const enabled = true, value = 3;');
    expect(await run()).toEqual([1, undefined]);
    save('value.mjs', 'export const enabled = false, value = 3;');
    expect(await run()).toEqual([0, 'missing']);
    save('value.mjs', 'export const enabled = true, value = 3;');
    save('unit.mjs', unit.replace('value, 7', 'value, 3'));
    expect(await run()).toEqual([0, 'changed']);
    save('unit.mjs', unit);
    save('value.mjs', 'export const enabled = true, value = 7;');
    expect(await run()).toEqual([0, undefined]);
    expect((await cache.inspect(command, cwd))!.baseline).toBeUndefined();
    // A new edit after a genuine repair must not make the case disappear.
    save('value.mjs', 'export const enabled = false, value = 7;');
    expect(await run()).toEqual([0, 'missing']);
    save('value.mjs', 'export const enabled = true, value = 7;');
    expect(await run()).toEqual([0, undefined]);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('saved repairs retain case identity across later checks only for the same entry revision', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-regression-')));
  try {
    const file = path.join(root, 'private', 'run.json');
    const recorder = new RunRecorder(file, { version: 1, root, id: 'input', title: 'test', status: 'running',
      repair: false, verify: true, steps: [] });
    const command = 'npm test';
    const issue = (stdout: string, entry: string) => {
      const step = recorder.begin('BashTool', { command });
      step.checkEntries = hashFileText(entry);
      recorder.finish(step, true, 0, JSON.stringify({ stdout }));
      recorder.verification(command, true);
      return readRunCheckpoint(file, root)!.steps.at(-1)!;
    };
    expect(issue(red, 'first').verificationProblem).toBe('failed');
    expect(issue(fixed, 'first').repairedCases?.required).toHaveLength(1);
    expect(issue(report('ok 1 - other'), 'first').verificationProblem).toBe('missing');
    expect((await reconcileRun(readRunCheckpoint(file, root)!)).complete).toBe(false);
    expect(issue(fixed, 'first').verificationProblem).toBeUndefined();
    expect(issue(report('ok 1 - other'), 'new').verificationProblem).toBeUndefined();
    expect(fs.readFileSync(file, 'utf8')).not.toContain('private failing name');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
