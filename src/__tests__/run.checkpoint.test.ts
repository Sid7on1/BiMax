import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkpointFailure, readRunCheckpoint, reconcileRun, recoverVerification, RunRecorder, type RunCheckpoint } from '../core/run.checkpoint';
import { approvedRepairTestPasses, cancelVerification, javascriptRepairCommand, runCheckpointVerification } from '../core/run.verification';
import { MAX_RUN_STEPS, validRepairStages } from '../core/run.stages';
import { setTimeout as delay } from 'node:timers/promises';
import { captureWorkspaceRevision } from '../review/workspace.revision';
import { advanceReviewGeneration } from '../review/review.generation';
import { createBashTool } from '../tools/implementations/bash.tool';
import type { IGovernor } from '../core/interfaces';
import type { TypedOutcome } from '../tools/outcome';

let root: string, file: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-run-checkpoint-'));
  file = path.join(root, 'private', 'run.json');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('checkpoint failures identify the cause and whether dispatch was possible without leaking paths', () => {
  const error = Object.assign(new Error('private storage path'), { code: 'ENOSPC' });
  expect(checkpointFailure(error, false)).toMatch(/no space.*did not start/);
  expect(checkpointFailure(error, true)).toMatch(/no space.*may have changed files/);
  expect(checkpointFailure(error, true)).not.toContain(error.message);
});

test.each(['open', 'blocked', 'exhausted'] as const)('an older %s repair cannot turn into a passing receipt', async status => {
  const state: RunCheckpoint = { version: 1, id: 'prior', root, title: 'prior',
    status: 'running', repair: false, verify: true, steps: [], obligation: { status, reason: 'Check unresolved' } };
  const recorder = new RunRecorder(file, state);
  expect(recorder.repairBlocker).toBe('Check unresolved');
  expect(await reconcileRun(state)).toEqual({ complete: false, note: 'Check unresolved' });
});

test('routine reads remain available without using effect slots, including at the limit', () => {
  const state: RunCheckpoint = { version: 1, id: 'input', root, title: 'live',
    status: 'running', repair: false, verify: true, steps: [] };
  const run = new RunRecorder(file, state);
  const step = run.recordTool('BashTool', { command: 'npm test' })!;
  run.finish(step, true, 0);
  const saved = fs.readFileSync(file);
  for (let i = 0; i < MAX_RUN_STEPS + 2; i++) {
    expect(run.recordTool('ReadFileTool', { path: 'a.ts' })).toBeUndefined();
  }
  expect(fs.readFileSync(file)).toEqual(saved);
  while (state.steps.length < MAX_RUN_STEPS) state.steps.push({ ...step, id: String(state.steps.length) });
  expect(run.recordTool('GlobTool', { pattern: '*.ts' })).toBeUndefined();
  expect(() => run.recordTool('EditFileTool', { path: 'a.ts' })).toThrow(/checkpoint limit/);
});

test('checkpoint notifications observe durable writes through tool start and settlement', () => {
  const snapshots: Array<RunCheckpoint | null> = [];
  const notify = jest.fn((id: string) => {
    expect(id).toBe('input');
    snapshots.push(readRunCheckpoint(file, root));
  });
  const run = new RunRecorder(file, { version: 1, id: 'input', root, title: 'Run check',
    status: 'running', repair: false, verify: true, steps: [] }, false, undefined, notify);
  const check = run.begin('BashTool', { command: 'npm test' });
  run.finish(check, true, 0);
  run.settle('completed');
  expect(notify).toHaveBeenCalledTimes(4);
  expect(snapshots.map(value => [value?.status, value?.steps[0]?.state])).toEqual([
    ['running', undefined], ['running', 'started'], ['running', 'finished'], ['completed', 'finished'],
  ]);
});

function verifiedRun(): { run: RunRecorder; checkpoint: RunCheckpoint } {
  const run = new RunRecorder(file, { version: 1, id: 'input', root, title: 'Fix and verify',
    status: 'running', repair: true, verify: true, steps: [] });
  const edit = run.begin('EditFileTool', { path: 'fixture.ts', newString: 'unneeded source payload' });
  expect(readRunCheckpoint(file, root)?.steps[0].state).toBe('started');
  expect(fs.readFileSync(file, 'utf8')).not.toContain('unneeded source payload');
  fs.writeFileSync(path.join(root, 'fixture.ts'), 'repaired');
  run.finish(edit, true);
  const command = run.begin('BashTool', { command: 'npm test' });
  run.finish(command, true, 0);
  run.verification('npm test', true, 3, ['fixture.ts']);
  return { run, checkpoint: readRunCheckpoint(file, root)! };
}

test('recovery verifies saved effects without rewriting the edited file or checkpoint', async () => {
  const { checkpoint } = verifiedRun();
  const checkpointBytes = fs.readFileSync(file);
  const editTime = fs.statSync(path.join(root, 'fixture.ts')).mtimeMs;
  expect(checkpoint.verification?.passes).toBe(3);
  await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ complete: true, note: expect.stringContaining('3 tests passed') });
  expect(fs.statSync(path.join(root, 'fixture.ts')).mtimeMs).toBe(editTime);
  expect(fs.readFileSync(file)).toEqual(checkpointBytes);
});

test('a saved check cannot verify an unchanged edit when another test input changes', async () => {
  const { checkpoint } = verifiedRun();
  const dependency = path.join(root, 'dependency.ts');
  fs.writeFileSync(dependency, 'old input');
  const step = checkpoint.steps.at(-1)!;
  step.workspaceRevision = await captureWorkspaceRevision(root);
  expect(typeof step.workspaceRevision).toBe('string');
  await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ complete: true });
  fs.writeFileSync(dependency, 'new input');
  await expect(reconcileRun(checkpoint)).resolves.toMatchObject({
    complete: false, note: expect.stringContaining('workspace revision changed'),
  });
  expect(step.exitCode).toBe(0);
});

test('reopening requires the requested verification receipt and leaves other confirmed work alone', async () => {
  const { checkpoint } = verifiedRun();
  const editPath = path.join(root, 'fixture.ts');
  const dirtyPath = path.join(root, 'dirty.ts');
  fs.writeFileSync(dirtyPath, 'user work');
  const editTime = fs.statSync(editPath).mtimeMs;
  const namedRun = new RunRecorder(file, { ...checkpoint, verificationCommand: 'node verify.cjs' });

  await expect(reconcileRun(readRunCheckpoint(file, root)!)).resolves.toMatchObject({
    complete: false, note: expect.stringContaining('requested verification'),
  });
  const check = namedRun.begin('BashTool', { command: 'node verify.cjs' });
  namedRun.finish(check, true, 0);
  namedRun.verification('node verify.cjs', true, 1);
  await expect(reconcileRun(readRunCheckpoint(file, root)!)).resolves.toMatchObject({
    complete: true, note: expect.stringContaining('node verify.cjs'),
  });
  expect(fs.statSync(editPath).mtimeMs).toBe(editTime);
  expect(fs.readFileSync(dirtyPath, 'utf8')).toBe('user work');
});

test('unknown command outcomes and overwritten edits prevent a completed recovery', async () => {
  const { run, checkpoint } = verifiedRun();
  fs.writeFileSync(path.join(root, 'fixture.ts'), 'subsequent user edit');
  await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ complete: false, note: expect.stringContaining('could not be confirmed') });
  run.begin('BashTool', { command: 'an unrelated later command' });
  const uncertain = readRunCheckpoint(file, root)!;
  expect(uncertain.verification).toBeUndefined();
  await expect(reconcileRun(uncertain)).resolves.toMatchObject({ complete: false, note: expect.stringContaining('may have had an effect') });
});

test('Resume advances an explicit staged repair and refuses to repeat saved effects', async () => {
  const stages = [
    { file: 'parser.py', command: 'python3 -B -m unittest tests.test_parser' },
    { file: 'formatting.py', command: 'python3 -B -m unittest tests.test_formatting' },
  ];
  expect(validRepairStages(stages)).toBe(true);
  expect(validRepairStages([{ ...stages[0], command: stages[0].command + ' && pwd' }, stages[1]])).toBe(false);
  const initial = new RunRecorder(file, {
    version: 1, id: 'input', root: fs.realpathSync(root), title: 'Staged repair',
    status: 'running', repair: true, verify: true, stages, steps: [],
  });
  const [first, second] = stages;
  for (const stage of stages) fs.writeFileSync(path.join(root, stage.file), 'broken');
  expect(() => initial.begin('BashTool', { command: first.command })).toThrow('only pending edit');
  const edit = initial.begin('EditFileTool', { path: first.file });
  fs.writeFileSync(path.join(root, first.file), 'repaired');
  initial.finish(edit, true);
  const check = initial.begin('BashTool', { command: first.command });
  initial.finish(check, true, 0);
  const saved = readRunCheckpoint(file, fs.realpathSync(root))!;
  await expect(reconcileRun(saved)).resolves.toMatchObject({ complete: false, resumable: true, note: expect.stringContaining(second.file) });
  const restored = new RunRecorder(file, saved, true);
  expect(() => restored.begin('EditFileTool', { path: first.file })).toThrow('only pending edit');
  expect(() => restored.begin('BashTool', { command: first.command })).toThrow('only pending edit');
  const remaining = restored.begin('EditFileTool', { path: second.file });
  fs.writeFileSync(path.join(root, second.file), 'repaired');
  restored.finish(remaining, true);
  await expect(restored.stagedResult()).resolves.toMatchObject({
    complete: false, resumable: true, note: expect.stringContaining(`The edit to ${second.file} is saved.`),
  });
  expect(() => restored.begin('EditFileTool', { path: second.file })).toThrow('pending verification');
  expect(() => restored.begin('BashTool', { command: first.command })).toThrow('pending verification');
  const finalCheck = restored.begin('BashTool', { command: second.command });
  restored.finish(finalCheck, true, 0);
  await expect(restored.stagedResult()).resolves.toMatchObject({ complete: true, note: expect.stringContaining(first.command) });
  fs.writeFileSync(path.join(root, first.file), 'concurrent edit');
  await expect(restored.stagedResult()).resolves.toMatchObject({ complete: false, note: expect.stringContaining('changed on disk') });
});

test('a command with a failing exit cannot produce a passing checkpoint', async () => {
  const { run } = verifiedRun();
  const command = run.begin('BashTool', { command: 'npm test' });
  run.finish(command, true, 1);
  run.verification('npm test', true, 99);
  const failed = readRunCheckpoint(file, root)!;
  expect(failed.verification).toBeUndefined();
  await expect(reconcileRun(failed)).resolves.toMatchObject({ complete: false });
});

function approvedTwoFileRun() {
  for (const target of ['home.tsx', '[id].tsx']) fs.writeFileSync(path.join(root, target), 'original');
  return new RunRecorder(file, {
    version: 1, id: 'two-files', root: fs.realpathSync(root), title: 'Two edits and lint',
    status: 'running', repair: true, verify: true, planApproval: 'approved', steps: [],
    stages: [{ file: 'home.tsx', additionalFiles: ['[id].tsx'], command: 'npm run lint',
      generalCheck: { cwd: '.', argv: ['npm', 'run', 'lint'], evidenceFile: 'package.json' } }],
  });
}

test('an unchanged validation rejection can be retried after reopening without consuming the pending edit', async () => {
  const run = approvedTwoFileRun();
  const home = run.begin('EditFileTool', { path: 'home.tsx' });
  fs.writeFileSync(path.join(root, 'home.tsx'), 'fixed');
  run.finish(home, true);
  const broken = run.begin('EditFileTool', { path: path.join(root, '[id].tsx') });
  run.finish(broken, false, undefined, 'Invalid JSX', true);
  expect(broken).toMatchObject({ state: 'failed', path: '[id].tsx', rejectedEditFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) });
  const saved = readRunCheckpoint(file, fs.realpathSync(root))!;
  await expect(reconcileRun(saved)).resolves.toMatchObject({ complete: false, resumable: true });
  const reopened = new RunRecorder(file, saved, true);
  expect(() => reopened.begin('BashTool', { command: 'npm run lint' })).toThrow('only pending edit');
  expect(() => reopened.begin('EditFileTool', { path: 'home.tsx' })).toThrow('only pending edit');
  const corrected = reopened.begin('EditFileTool', { path: '[id].tsx' });
  fs.writeFileSync(path.join(root, '[id].tsx'), 'corrected');
  reopened.finish(corrected, true);
  reopened.finish(reopened.begin('BashTool', { command: 'npm run lint' }), true, 0, '{"stdout":"lint completed"}');
  await expect(reopened.confirmedCompactRepairReceipt()).resolves.toContain('finished with exit code 0');
});

test.each(['during', 'after', 'unclassified'] as const)('blocks retry for %s changes or missing validation proof', async (when) => {
  const run = approvedTwoFileRun();
  const attempt = run.begin('EditFileTool', { path: '[id].tsx' });
  const target = path.join(root, '[id].tsx');
  if (when === 'during') fs.writeFileSync(target, 'intervening edit');
  run.finish(attempt, false, undefined, 'Failed', when !== 'unclassified');
  if (when === 'after') fs.writeFileSync(target, 'intervening edit');
  expect(() => run.begin('EditFileTool', { path: '[id].tsx' })).toThrow(/changed on disk|no pending staged edit/);
  await expect(run.stagedResult()).resolves.not.toHaveProperty('resumable');
});

test('background commands cannot be treated as finished even after a later passing test', async () => {
  const { run } = verifiedRun();
  const background = run.begin('BashTool', { command: 'npm run watch', background: true });
  run.finish(background, true, 0);
  const check = run.begin('BashTool', { command: 'npm test' });
  run.finish(check, true, 0);
  run.verification('npm test', true, 3);
  await expect(reconcileRun(readRunCheckpoint(file, root)!)).resolves.toMatchObject({ complete: false });
});

test('continuation refuses an already recorded edit and admits the first pending verification', async () => {
  const run = new RunRecorder(file, { version: 1, id: 'input', root, title: 'Fix and verify',
    status: 'interrupted', repair: true, verify: true, steps: [] });
  const edit = run.begin('EditFileTool', { path: 'fixture.ts' });
  fs.writeFileSync(path.join(root, 'fixture.ts'), 'repaired');
  run.finish(edit, true);
  const checkpoint = readRunCheckpoint(file, root)!;
  await expect(reconcileRun(checkpoint)).resolves.toMatchObject({ complete: false, resumable: true });
  const continuation = new RunRecorder(file, { ...checkpoint, status: 'running' }, true);
  expect(() => continuation.begin('EditFileTool', { path: 'fixture.ts' })).toThrow(/refused/i);
  const command = continuation.begin('BashTool', { command: 'npm test' });
  continuation.finish(command, true, 0);
  continuation.verification('npm test', true, 3);
  expect(() => continuation.begin('BashTool', { command: 'npm test' })).toThrow(/refused/i);
  expect(() => continuation.begin('BashTool', { command: 'node another-test.cjs' })).toThrow(/refused/i);
  await expect(reconcileRun(readRunCheckpoint(file, root)!)).resolves.toMatchObject({ complete: true });
});

const OLD_BOOT = '00000000-0000-4000-8000-000000000001';
const NEW_BOOT = '00000000-0000-4000-8000-000000000002';

function pendingVerification(earlierCommand = 'node inspect.cjs', verification = 'node verify.cjs') {
  const run = new RunRecorder(file, { version: 1, id: 'input', root, title: 'Fix and verify',
    status: 'running', repair: true, verify: true, steps: [] });
  const inspection = run.begin('BashTool', { command: earlierCommand });
  run.finish(inspection, true, 0);
  const edit = run.begin('EditFileTool', { path: 'fixture.ts' });
  fs.writeFileSync(path.join(root, 'fixture.ts'), 'repaired');
  run.finish(edit, true);
  const args = { command: verification, timeout: 5000 };
  const step = run.begin('BashTool', args);
  const job = run.armVerification(step, args.timeout, args.command, OLD_BOOT);
  return { run, step, job, args };
}

test('a durable check keeps the generation at launch across restart', () => {
  const generation = advanceReviewGeneration();
  const { step } = pendingVerification();
  advanceReviewGeneration();
  const saved = readRunCheckpoint(file, root)!.steps.find(item => item.id === step.id);
  expect(saved?.verificationGeneration).toBe(generation);
});

test('a killed verification can retry exactly its unfinished command and retain both attempts', async () => {
  const { run, step, args } = pendingVerification();
  run.interruptVerification(step);
  expect(() => run.begin('BashTool', args)).toThrow(/choose Resume/i);
  run.settle('failed');
  const checkpoint = readRunCheckpoint(file, root)!;
  expect(checkpoint.status).toBe('interrupted');
  const originalSteps = structuredClone(checkpoint.steps);
  const { retry } = await reconcileRun(checkpoint);
  expect(retry).toEqual({ stepId: step.id, ...args });
  const continuation = new RunRecorder(file, checkpoint, true, retry);
  expect(() => continuation.begin('BashTool', { ...args, command: 'node inspect.cjs' })).toThrow(/only retry/i);
  expect(() => continuation.begin('EditFileTool', { path: 'fixture.ts' })).toThrow(/only retry/i);
  expect(() => continuation.begin('BashTool', { ...args, timeout: 1 })).toThrow(/only retry/i);
  expect(() => continuation.begin('BashTool', { ...args, background: true })).toThrow(/only retry/i);
  const next = continuation.begin('BashTool', args);
  continuation.armVerification(next, args.timeout, args.command);
  continuation.publishVerificationLaunch(next);
  expect(next.retryOf).toBe(step.id);
  expect(next.id).not.toBe(step.id);
  expect(() => continuation.begin('BashTool', args)).toThrow(/once per attempt/i);
  continuation.finish(next, true, 0);
  continuation.verification(args.command, true, 3);
  const done = readRunCheckpoint(file, root)!;
  expect(done.steps.slice(0, 3)).toEqual(originalSteps);
  await expect(reconcileRun(done)).resolves.toMatchObject({ complete: true });
});

test('a previously completed copy of the check or a changed edit blocks the retry', async () => {
  const duplicate = pendingVerification('node verify.cjs');
  duplicate.run.interruptVerification(duplicate.step);
  expect((await reconcileRun(readRunCheckpoint(file, root)!)).retry).toBeUndefined();
  const changed = pendingVerification();
  changed.run.interruptVerification(changed.step);
  fs.writeFileSync(path.join(root, 'fixture.ts'), 'manual edit since the process died');
  expect((await reconcileRun(readRunCheckpoint(file, root)!)).retry).toBeUndefined();
});

test.each(['stopped', 'timeout', 'unknown', 'spawn-error', 'missing', 'exit'])('a %s receipt cannot schedule another verification', async reason => {
  const { job } = pendingVerification();
  const checkpoint = readRunCheckpoint(file, root)!;
  if (reason === 'missing') checkpoint.steps.at(-1)!.job!.deadline = Date.now() - 1;
  else {
    const dir = path.join(path.dirname(file), 'verification');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, `${job.id}.json`), JSON.stringify({ id: job.id, reason, code: reason === 'exit' ? 1 : null,
      stdout: '', stderr: '', at: Date.now() }));
  }
  await recoverVerification(file, checkpoint);
  expect(await reconcileRun(checkpoint)).toMatchObject({ complete: false });
  expect((await reconcileRun(checkpoint)).retry).toBeUndefined();
});

test('a lost verification helper reports missing evidence promptly and never replays the command', async () => {
  const { run, job, step } = pendingVerification();
  run.publishVerificationLaunch(step);
  const marker = path.join(root, 'unexpected-run');
  const receipt = await runCheckpointVerification(file, { ...job, deadline: Date.now() + 30_000 },
    process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1],"ran")', marker],
    { cwd: root, env: { NODE_OPTIONS: '--invalid-supervisor-option' }, timeout: 20_000 });
  expect(receipt).toBeUndefined();
  expect(fs.existsSync(marker)).toBe(false);
}, 5000);

test.each(['SIGKILL', 'SIGTERM'] as const)('the detached supervisor preserves a confirmed interruption after %s', async signal => {
  const { run, job, step, args } = pendingVerification();
  run.publishVerificationLaunch(step);
  const pidFile = path.join(root, 'verification.pid');
  const waiting = runCheckpointVerification(file, job, process.execPath,
    ['-e', `
      const fs = require("node:fs"), file = process.argv[1];
      fs.writeFileSync(file + ".tmp", JSON.stringify([process.pid, process.ppid]));
      fs.renameSync(file + ".tmp", file);
      setInterval(() => {}, 500);
    `, pidFile],
    { cwd: root, env: process.env, timeout: args.timeout });
  for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await delay(20);
  const [pid, supervisor] = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as [number, number];
  expect(pid).toBeGreaterThan(1);
  process.kill(signal === 'SIGTERM' ? supervisor : pid, signal);
  await expect(waiting).resolves.toMatchObject({ code: null, reason: 'killed' });
  const checkpoint = readRunCheckpoint(file, root)!;
  await expect(recoverVerification(file, checkpoint, NEW_BOOT)).resolves.toBe('interrupted');
  expect(checkpoint.steps.at(-1)?.state).toBe('interrupted');
  expect((await reconcileRun(checkpoint)).retry).toEqual({ stepId: step.id, ...args });
});

test('the detached runner retains the terminal TAP receipt after noisy output', async () => {
  const { run, job, step, args } = pendingVerification();
  run.publishVerificationLaunch(step);
  const script = `process.stdout.write('TAP version 13\\n' + '# detail\\n'.repeat(9000) + 'ok 1 - spec\\n1..1\\n# tests 1\\n# suites 0\\n# pass 1\\n# fail 0\\n# cancelled 0\\n# skipped 0\\n# todo 0\\n# duration_ms 3\\n');`;
  const receipt = await runCheckpointVerification(file, job, process.execPath, ['-e', script], { cwd: root, env: process.env, timeout: args.timeout });
  expect(receipt?.code).toBe(0);
  expect(receipt?.stdout).toContain('middle omitted');
  expect(approvedRepairTestPasses(javascriptRepairCommand('node', 'fixture.test.cjs'), receipt!, root)).toBe(1);
});

test('the Bash display cap does not remove the final receipt from verification', async () => {
  fs.writeFileSync(path.join(root, 'fixture.test.cjs'), `
    const { test } = require('node:test');
    test('verbose fixture', () => console.log('verbose output '.repeat(8000)));
  `);
  const command = javascriptRepairCommand('node', 'fixture.test.cjs');
  const tool = createBashTool({ approveTaskExecution: async () => {} } as unknown as IGovernor);
  let outcome: TypedOutcome | undefined;
  const display = JSON.parse(await tool.execute({ command }, {
    cwd: root,
    reportOutcome(value: TypedOutcome) { outcome = value; },
  }));
  expect(display.stdout).toContain('truncated');
  expect(display.stdout).toContain('TAP version');
  expect(display.stdout).toMatch(/# pass 1/);
  expect(display.stdout.length).toBeLessThanOrEqual(50_000);
  expect(outcome?.exitCode).toBe(0);
  expect(approvedRepairTestPasses(command, JSON.parse(outcome!.verificationOutput!), root)).toBe(1);
});

test('a previous-boot prepared check is safe to retry because launch is gated by the persisted transition', async () => {
  const { step, job, args } = pendingVerification();
  await expect(runCheckpointVerification(file, job, process.execPath, ['-e', 'process.exit(0)'],
    { cwd: root, env: process.env, timeout: args.timeout })).rejects.toThrow('launch was not saved');
  const checkpoint = readRunCheckpoint(file, root)!;
  expect(checkpoint.steps.at(-1)?.job?.phase).toBe('prepared');
  await expect(recoverVerification(file, checkpoint, NEW_BOOT)).resolves.toBe('interrupted');
  expect((await reconcileRun(checkpoint)).retry).toEqual({ stepId: step.id, ...args });
});

test.each(['launching', 'stopped', 'invalid'])('a previous-boot %s attempt needs Review when no trustworthy result exists', async mode => {
  const { run, step, job } = pendingVerification();
  if (mode === 'launching') run.publishVerificationLaunch(step);
  if (mode === 'stopped') cancelVerification(file, job);
  if (mode === 'invalid') {
    const directory = path.join(path.dirname(file), 'verification');
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, `${job.id}.json`), '{');
  }
  const checkpoint = readRunCheckpoint(file, root)!;
  expect(checkpoint.steps.at(-1)!.job!.deadline).toBeGreaterThan(Date.now());
  await expect(recoverVerification(file, checkpoint, NEW_BOOT)).resolves.toBe('unconfirmed-after-restart');
  expect((await reconcileRun(checkpoint)).resumable).toBeUndefined();
});

test('a completed check from a previous boot is imported without authorizing another run', async () => {
  const { run, step, job, args } = pendingVerification('node inspect.cjs', 'npm test');
  run.publishVerificationLaunch(step);
  await expect(runCheckpointVerification(file, job, process.execPath, ['-e', 'process.exit(0)'],
    { cwd: root, env: process.env, timeout: args.timeout })).resolves.toMatchObject({ code: 0 });
  const checkpoint = readRunCheckpoint(file, root)!;
  await expect(recoverVerification(file, checkpoint, NEW_BOOT)).resolves.toBe('finished');
  expect(checkpoint.steps.at(-1)).toMatchObject({ state: 'finished', exitCode: 0 });
  expect(await reconcileRun(checkpoint)).toMatchObject({ complete: true });
  expect((await reconcileRun(checkpoint)).retry).toBeUndefined();
});

test('ordinary recovery rechecks a proven pre-write refusal and keeps unknown effects blocked', async () => {
  const state: RunCheckpoint = { version: 1, id: 'input', root: fs.realpathSync(root), title: 'live',
    status: 'running', repair: true, verify: true, steps: [] };
  const run = new RunRecorder(file, state);
  const target = path.join(root, 'chapter.ts');
  fs.writeFileSync(target, 'original');
  const broken = run.recordTool('EditFileTool', { path: 'chapter.ts' })!;
  run.finish(broken, false, undefined, 'Invalid syntax', true);
  const saved = readRunCheckpoint(file, fs.realpathSync(root))!;
  expect((await reconcileRun(saved)).resumable).toBe(true);
  fs.writeFileSync(target, 'external');
  expect((await reconcileRun(saved)).resumable).toBeFalsy();
  const corrected = run.recordTool('EditFileTool', { path: 'chapter.ts' })!;
  fs.writeFileSync(target, 'corrected');
  run.finish(corrected, true);
  expect((await reconcileRun(state)).resumable).toBe(true);
  run.finish(run.recordTool('UnknownTool', {})!, true);
  expect((await reconcileRun(state)).resumable).toBeFalsy();
});

test('resume admits only the unchanged rejected target and never repeats a confirmed edit', async () => {
  const dir = fs.realpathSync(root);
  const target = path.join(dir, 'a.ts');
  fs.writeFileSync(target, 'before');
  fs.writeFileSync(path.join(dir, 'b.ts'), 'elsewhere');
  const run = new RunRecorder(file, { version: 1, id: 'input', root: dir, title: 'edit',
    status: 'running', repair: true, verify: true, steps: [] });
  const edit = run.begin('EditFileTool', { path: 'a.ts' });
  run.finish(edit, false, undefined, 'invalid', true);
  const saved = readRunCheckpoint(file, dir)!;
  expect((await reconcileRun(saved)).resumable).toBe(true);
  const resumed = new RunRecorder(file, saved, true);
  expect(() => resumed.begin('EditFileTool', { path: 'b.ts' })).toThrow(/refused/i);
  const correction = resumed.begin('EditFileTool', { path: 'a.ts' });
  fs.writeFileSync(target, 'after');
  resumed.finish(correction, true);
  expect(() => resumed.begin('EditFileTool', { path: 'a.ts' })).toThrow(/refused/i);
  const command = resumed.begin('BashTool', { command: 'npm test' });
  resumed.finish(command, true, 1);
  expect((await reconcileRun(saved)).note).toContain('exited with code 1');
});

test('resume checks for target drift between recovery and execution', async () => {
  const dir = fs.realpathSync(root);
  const target = path.join(dir, 'a.ts');
  fs.writeFileSync(target, 'before');
  const run = new RunRecorder(file, { version: 1, id: 'input', root: dir, title: 'edit',
    status: 'running', repair: true, verify: true, steps: [] });
  run.finish(run.begin('EditFileTool', { path: 'a.ts' }), false, undefined, 'invalid', true);
  const saved = readRunCheckpoint(file, dir)!;
  expect((await reconcileRun(saved)).resumable).toBe(true);
  const resumed = new RunRecorder(file, saved, true);
  fs.writeFileSync(target, 'external');
  expect(() => resumed.begin('EditFileTool', { path: 'a.ts' })).toThrow(/refused/i);
  expect(fs.readFileSync(target, 'utf8')).toBe('external');
});

test('a swallowed runner failure survives reload and an unrelated green command until a matching retry', async () => {
  const state: RunCheckpoint = { version: 1, id: 'input', root, title: 'live',
    status: 'running', repair: false, verify: true, steps: [] };
  const run = new RunRecorder(file, state);
  const command = 'npm test';
  const stdout = '# tests 1\n# suites 0\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 3';
  const first = run.begin('BashTool', { command });
  run.finish(first, true, 0, JSON.stringify({ stdout }));
  run.verification(command, true);
  expect(state.verification).toBeUndefined();
  expect(readRunCheckpoint(file, root)!.steps[0]).toMatchObject({ exitCode: 0, verificationProblem: 'failed' });
  const other = run.begin('BashTool', { command: 'npm run lint' });
  run.finish(other, true, 0);
  run.verification(other.label, true);
  await expect(reconcileRun(readRunCheckpoint(file, root)!)).resolves.toMatchObject({ complete: false });
  const retry = run.begin('BashTool', { command });
  run.finish(retry, true, 0, JSON.stringify({ stdout: stdout.replace('pass 0', 'pass 1').replace('fail 1', 'fail 0') }));
  run.verification(command, true);
  await expect(reconcileRun(readRunCheckpoint(file, root)!)).resolves.toMatchObject({ complete: true });
});

test('restart imports a masked failure without treating it as a pass or launching another command', async () => {
  const { run, step, job, args } = pendingVerification('node inspect.cjs', 'npm test');
  run.publishVerificationLaunch(step);
  const stdout = '# tests 1\n# suites 0\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1';
  await runCheckpointVerification(file, job, process.execPath, ['-e', 'console.log(' + JSON.stringify(stdout) + ')'],
    { cwd: root, env: process.env, timeout: args.timeout });
  const checkpoint = readRunCheckpoint(file, root)!;
  await expect(recoverVerification(file, checkpoint, NEW_BOOT)).resolves.toBe('finished');
  expect(checkpoint.steps.at(-1)).toMatchObject({ state: 'finished', exitCode: 0, verificationProblem: 'failed' });
  expect(checkpoint.verification).toBeUndefined();
  const result = await reconcileRun(checkpoint);
  expect(result.complete).toBe(false);
  expect(result.retry).toBeUndefined();
});

test('resume preserves the scope of a passing check without leaking gaps into a later check', async () => {
  const { run } = verifiedRun();
  const command = 'npm test';
  const check = run.begin('BashTool', { command });
  run.finish(check, true, 0, '{}', false, undefined, undefined, ['fixture.ts']);
  run.verification(command, true, 1);
  const result = await reconcileRun(readRunCheckpoint(file, root)!);
  expect(result.note).toContain('1 test passed');
  expect(result.note).toContain('left code unexercised in fixture.ts');
  const next = run.begin('BashTool', { command });
  run.finish(next, true, 0, '{}');
  run.verification(command, true, 2);
  expect((await reconcileRun(readRunCheckpoint(file, root)!)).note).not.toContain('unexercised');
});

test('a pre-dispatch command refusal preserves only the prior revision-bound result and cannot authorize replay', async () => {
  file = path.join(root, '.bimax', 'execution', 'run.json');
  const { run } = verifiedRun();
  const check = run.begin('BashTool', { command: 'npm test' });
  check.workspaceRevision = await captureWorkspaceRevision(root);
  run.finish(check, true, 0, '{}');
  run.verification('npm test', true, 3);
  const refused = run.begin('BashTool', { command: 'node extra.cjs' });
  expect(readRunCheckpoint(file, root)?.verification).toBeUndefined();
  run.toolNotStarted(refused);
  const saved = readRunCheckpoint(file, root)!;
  expect(saved.steps.at(-1)).toMatchObject({ state: 'failed', notStarted: true });
  expect(saved.verification).toMatchObject({ step: check.id, passes: 3 });
  const result = await reconcileRun(saved);
  expect(result.complete).toBe(false);
  expect(result.note).toContain('3 tests passed');
  expect(result.note).toContain('later command did not start');
  const finished = { ...saved, status: 'completed' as const };
  expect(await reconcileRun(finished)).toMatchObject({complete:true, note:expect.stringContaining('later command did not start')});
  expect((await reconcileRun({...finished, steps:finished.steps.map(s => s.notStarted ? {...s,label:'npm test'} : s)})).complete).toBe(false);
  expect(result.retry).toBeUndefined();
  expect(result.resumable).toBeUndefined();
  fs.writeFileSync(path.join(root, 'dependency.ts'), 'new input');
  expect((await reconcileRun(saved)).note).toContain('workspace revision changed');
});

test('a confirmed later check supersedes a refused command but never an uncertain launch', async () => {
  file = path.join(root, '.bimax', 'execution', 'run.json');
  const { run } = verifiedRun();
  run.toolNotStarted(run.begin('BashTool', { command: 'node extra.cjs' }));
  const check = run.begin('BashTool', { command: 'npm test' });
  check.workspaceRevision = await captureWorkspaceRevision(root);
  run.finish(check, true, 0, '{}');
  run.verification('npm test', true, 4);
  const saved = readRunCheckpoint(file, root)!;
  expect((await reconcileRun(saved)).complete).toBe(true);
  delete saved.steps.at(-2)!.notStarted;
  expect((await reconcileRun(saved)).note).toContain('may have had an effect');
});

test('a supplemental check only retains a prior successful receipt at the same revision', async () => {
  file = path.join(root, '.bimax', 'execution', 'run.json');
  const { run } = verifiedRun();
  const project = run.begin('BashTool', {command: 'npm test'});
  project.workspaceRevision = await captureWorkspaceRevision(root);
  run.finish(project, true, 0);
  run.verification('npm test',true,3);
  const supplement = run.begin('BashTool',{command:'node -e "0"'});
  supplement.workspaceRevision = project.workspaceRevision;
  run.finish(supplement,true,0,undefined,false,undefined,undefined,undefined,true);
  const saved = readRunCheckpoint(file,root)!;
  expect(saved.verification).toMatchObject({step:project.id,command:'npm test',passes:3});
  expect((await reconcileRun(saved)).complete).toBe(true);
  fs.writeFileSync(path.join(root,'outside.txt'),'after');
  expect((await reconcileRun(saved)).complete).toBe(false);
  const stale = run.begin('BashTool',{command:'node -e "1"'});
  stale.workspaceRevision = await captureWorkspaceRevision(root);
  run.finish(stale,true,0,undefined,false,undefined,undefined,undefined,true);
  expect(readRunCheckpoint(file,root)!.verification).toBeUndefined();
});

// The desktop stores checkpoints outside the revision being measured.
describe('multi-check recovery', () => {
  let scratch: string;
  beforeEach(() => {
    scratch = root;
    root = path.join(scratch, 'project');
    fs.mkdirSync(root);
  });
  afterEach(() => { root = scratch; });
  test('resume carries only confirmed checks, rejects duplicate work, and closes after the missing check', async () => {
    const { checkpoint } = verifiedRun();
    checkpoint.verificationCommands = ['npm test', 'npm run lint'];
    checkpoint.verificationCommand = 'npm test';
    checkpoint.status = 'interrupted';
    const revision = await captureWorkspaceRevision(root);
    expect(revision).toBeTruthy();
    checkpoint.steps[1].workspaceRevision = revision;
    const recorder = new RunRecorder(file, checkpoint);
    recorder.settle('interrupted', 'npm run lint');
    const saved = readRunCheckpoint(file, root)!;
    expect(saved.pendingCheck).toBe('npm run lint');
    const resumed = await reconcileRun(saved);
    expect(resumed).toMatchObject({ resumable: true, complete: false, restored: [{ label: 'npm test' }] });
    const continuation = new RunRecorder(file, saved, true);
    expect(() => continuation.begin('EditFileTool', { path: 'fixture.ts' })).toThrow(/previous effects/);
    for (const command of ['npm   test', 'npm run build']) {
      expect(() => continuation.begin('BashTool', { command })).toThrow(/previous effects/);
    }
    const lint = continuation.begin('BashTool', { command: 'npm run lint' });
    lint.workspaceRevision = revision;
    continuation.finish(lint, true, 0);
    continuation.verification('npm run lint', true);
    continuation.settle('completed');
    const complete = readRunCheckpoint(file, root)!;
    expect(complete.pendingCheck).toBeUndefined();
    expect(complete.steps).toHaveLength(3);
    expect(await reconcileRun(complete)).toMatchObject({ complete: true, note: expect.stringMatching(/npm run lint.*npm test/) });
    fs.writeFileSync(path.join(root, 'external.ts'), 'unrelated');
    expect(await reconcileRun(complete)).toMatchObject({ complete: false, note: expect.stringContaining('revision changed') });
  });

  test('an unconfirmed or denied command cannot be replayed as a missing check', async () => {
    const { checkpoint } = verifiedRun();
    checkpoint.verificationCommand = 'npm test';
    checkpoint.verificationCommands = ['npm test', 'npm run lint'];
    checkpoint.steps[1].workspaceRevision = await captureWorkspaceRevision(root);
    const run = new RunRecorder(file, checkpoint);
    const denied = run.begin('BashTool', { command: 'npm run lint' });
    expect((await reconcileRun(checkpoint)).resumable).toBeFalsy();
    run.toolNotStarted(denied);
    const result = await reconcileRun(checkpoint);
    expect(result.complete).toBe(false);
    expect(result.resumable).toBeFalsy();
    checkpoint.verificationCommands[1] = 'npm test && echo unsafe';
    new RunRecorder(file, checkpoint);
    expect(() => readRunCheckpoint(file, root)).toThrow(/Invalid run checkpoint/);
  });
});

test('failed and corrected observations preserve the verified edit without hiding either exit', async () => {
  file = path.join(root, '.bimax', 'execution', 'run.json');
  const {run} = verifiedRun();
  const check = run.begin('BashTool',{command:'npm test'});
  check.workspaceRevision = await captureWorkspaceRevision(root);
  run.finish(check,true,0);
  run.verification('npm test',true,1);
  for (const code of [1, 0]) {
    const probe = run.begin('BashTool',{command:'node -e "process.exit('+code+')"'} );
    expect(run.priorVerificationRevision(probe)).toEqual(check.workspaceRevision);
    probe.workspaceRevision = check.workspaceRevision;
    run.finish(probe,true,code,undefined,false,undefined,undefined,undefined,true);
  }
  const saved = readRunCheckpoint(file,root)!;
  expect(saved.verification).toMatchObject({step:check.id,passes:1});
  expect((await reconcileRun(saved)).complete).toBe(false);
  expect(await reconcileRun({...saved,status:'completed'})).toMatchObject({
    complete:true,note:expect.stringContaining('diagnostic exits: 1')
  });
  const failed = run.begin('BashTool',{command:'npm test'});
  failed.workspaceRevision = check.workspaceRevision;
  run.finish(failed,true,1,undefined,false,undefined,undefined,undefined,true);
  expect(readRunCheckpoint(file,root)!.verification).toBeUndefined();
});

test.each(['WriteFileTool','EditFileTool','MultiEditTool'])('a refused %s preserves the verified revision without proving a write', async tool => {
  file = path.join(root, '.bimax', 'execution', 'run.json');
  const { run } = verifiedRun();
  const check = run.begin('BashTool', { command: 'npm test' });
  check.workspaceRevision = await captureWorkspaceRevision(root);
  run.finish(check, true, 0);
  run.verification('npm test', true, 3);
  const refused = run.begin(tool, { path:'scratch.js', edits:[{ path:'fixture.ts' }] });
  expect(readRunCheckpoint(file, root)?.verification).toBeUndefined();
  run.toolNotStarted(refused);
  const saved = readRunCheckpoint(file,root)!;
  expect(saved.steps.at(-1)).toMatchObject({ state:'failed', notStarted:true });
  expect(saved.verification?.step).toBe(check.id);
  expect(await reconcileRun(saved)).toMatchObject({complete:false,note:expect.stringContaining('edit did not start')});
  expect((await reconcileRun(saved)).retry).toBeUndefined();
  const next = run.begin('BashTool',{command:'node -e "0"'});
  expect(run.priorVerificationRevision(next)).toBe(check.workspaceRevision);
  next.workspaceRevision = check.workspaceRevision;
  run.finish(next,true,0,undefined,false,undefined,undefined,undefined,true);
  run.settle('completed');
  const completed = readRunCheckpoint(file,root)!;
  expect(completed.verification?.step).toBe(check.id);
  expect((await reconcileRun(completed)).note).toContain('3 tests passed');
  delete completed.steps.find(s=>s.id===refused.id)!.notStarted;
  expect((await reconcileRun(completed)).note).toContain('may have had an effect');
  fs.writeFileSync(path.join(root,'external.ts'),'drift');
  expect((await reconcileRun(saved)).note).toContain('workspace revision changed');
});

describe('worker shutdown between a failed check and its retry', () => {
  async function interrupted(drift = false) {
    const project = fs.realpathSync(fs.mkdtempSync(path.join(root, 'project-')));
    const target = path.join(project, 'a.ts');
    fs.writeFileSync(target, 'old');
    const command = 'npm test';
    const run = new RunRecorder(file, { version: 1, id: 'resume', root: project, title: 'repair',
      status: 'running', repair: true, verify: true, verificationCommand: command, steps: [] });
    const failed = run.begin('BashTool', { command });
    failed.workspaceRevision = await captureWorkspaceRevision(project);
    run.armVerification(failed, 5000, command);
    run.publishVerificationLaunch(failed);
    run.finish(failed, true, 1);
    const step = run.begin('EditFileTool', { path: 'a.ts' });
    fs.writeFileSync(target, 'new');
    if (drift) fs.writeFileSync(path.join(project, 'external.ts'), 'changed');
    const edits = [{ path: target, hash: createHash('sha256').update('new').digest('hex') }];
    const revision = await run.observePlanEdits(step, edits);
    run.finish(step, true, undefined, undefined, false, edits, revision);
    run.markInterrupted();
    return readRunCheckpoint(file, project)!;
  }

  test('resume admits the exact check once and never repeats the edit', async () => {
    const saved = await interrupted();
    expect(saved.status).toBe('interrupted');
    expect(saved.verification).toBeUndefined();
    const result = await reconcileRun(saved);
    expect(result).toMatchObject({ complete: false, resumable: true, retry: { command: 'npm test', timeout: 5000 } });
    const resumed = new RunRecorder(file, { ...saved, status: 'running' }, true, result.retry);
    const args = { command: 'npm test', timeout: 5000 };
    expect(() => resumed.begin('EditFileTool', { path: 'a.ts' })).toThrow();
    expect(() => resumed.begin('BashTool', { ...args, background: true })).toThrow();
    const step = resumed.begin('BashTool', args);
    await resumed.confirmRetry(step);
    resumed.finish(step, true, 0);
    resumed.verification(args.command, true, 1);
    expect(() => resumed.begin('BashTool', args)).toThrow();
    expect((await reconcileRun(readRunCheckpoint(file, saved.root)!)).complete).toBe(true);
  });

  test('drift before recording or while awaiting approval blocks the retry', async () => {
    expect((await reconcileRun(await interrupted(true))).resumable).toBeFalsy();
    const saved = await interrupted();
    const { retry } = await reconcileRun(saved);
    expect(retry).toBeDefined();
    const resumed = new RunRecorder(file, { ...saved, status: 'running' }, true, retry);
    const step = resumed.begin('BashTool', { command: 'npm test', timeout: 5000 });
    fs.writeFileSync(path.join(saved.root, 'tests.js'), 'external');
    await expect(resumed.confirmRetry(step)).rejects.toThrow(/changed/);
  });

  test('an unrelated check or a missing receipt never grants a retry', async () => {
    const saved = await interrupted();
    expect((await reconcileRun({ ...saved, verificationCommand: 'npm run lint' })).retry).toBeUndefined();
    delete saved.steps[0].job;
    expect((await reconcileRun(saved)).retry).toBeUndefined();
  });
});

test.each(['SymbolEditTool', 'DocumentTool', 'NotebookEditTool'])('%s has durable edit evidence', tool => {
  const dir = fs.realpathSync(root);
  const name = 'source.txt';
  fs.writeFileSync(path.join(dir, name), 'before');
  const run = new RunRecorder(file, { version: 1, id: 'input', root: dir, title: 'change', status: 'running',
    repair: false, verify: false, steps: [] });
  if (tool === 'NotebookEditTool') expect(run.recordTool(tool, { action: 'read', path: name })).toBeUndefined();
  const step = run.recordTool(tool, { path: name, action: tool === 'DocumentTool' ? 'create' : 'edit' })!;
  expect(step.kind).toBe('edit');
  fs.writeFileSync(path.join(dir, name), 'changed');
  run.finish(step, true);
  expect(readRunCheckpoint(file, dir)).toMatchObject({ repair: true, verify: true,
    steps: [expect.objectContaining({ kind: 'edit', hash: expect.any(String) })] });
});

test('a missing check binary saves a launch failure instead of losing its receipt', async () => {
  const { run, job, step } = pendingVerification();
  run.publishVerificationLaunch(step);
  const result = await runCheckpointVerification(file, job, path.join(root, 'missing-command'), [],
    { cwd: root, env: process.env, timeout: 3000 });
  expect(result).toMatchObject({code: null, reason: 'spawn-error', stderr: expect.stringContaining('ENOENT')});
});

test.each([true, false])('home-relative tool paths confirm the actual in-project revision (existing %s)', existing => {
  const home = fs.realpathSync(root);
  const homeLookup = jest.spyOn(os, 'homedir').mockReturnValue(home);
  try {
    const project = path.join(home, 'project');
    fs.mkdirSync(project);
    const target = path.join(project, 'index.ts');
    if (existing) fs.writeFileSync(target, 'before');
    const run = new RunRecorder(file, { version: 1, id: 'tilde', root: project, title: 'Edit',
      status: 'running', repair: true, verify: false, steps: [] });
    const edit = run.begin(existing ? 'EditFileTool' : 'WriteFileTool', { path: '~/project/index.ts' });
    fs.writeFileSync(target, 'after');
    const hash = createHash('sha256').update('after').digest('hex');
    run.finish(edit, true, undefined, undefined, false, [{ path: target, hash }]);
    expect(readRunCheckpoint(file, project)?.steps[0]).toMatchObject({ path: 'index.ts', hash, state: 'finished' });
    const outside = path.join(home, 'index.ts');
    fs.writeFileSync(outside, 'after');
    const other = run.begin('EditFileTool', { path: '~/index.ts' });
    run.finish(other, true, undefined, undefined, false, [{ path: outside, hash }]);
    expect(other.state).toBe('failed');
  } finally {
    homeLookup.mockRestore();
  }
});
