import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RunRecorder, type RunCheckpoint } from '../core/run.checkpoint';
import { saveSolution, solutionHint } from '../mind/solution.receipt';
import { captureWorkspaceRevision } from '../review/workspace.revision';

const command = 'node --test --test-reporter=tap pigment.test.js';
const query = 'pigment.js pigment.test.js';
const body = 'module.exports = 7;\n';
const testSource =
  "const test = require('node:test'); const assert = require('node:assert');\n" +
  "test('pigment', () => assert.equal(require('./pigment.js'), 7));\n";
const prior = process.env.BIMAX_STATE_DIR;
let temp: string, root: string;
const write = (file: string, text: string) => fs.writeFileSync(path.join(root, file), text);
const git = (...args: string[]) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@localhost',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd: root, encoding: 'utf8' },
  );
beforeEach(() => {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-receipts-')));
  root = path.join(temp, 'project');
  fs.mkdirSync(root);
  process.env.BIMAX_STATE_DIR = path.join(temp, 'state');
  write('pigment.js', 'module.exports = 0;');
  write('pigment.test.js', testSource);
});
afterEach(() => {
  if (prior === undefined) delete process.env.BIMAX_STATE_DIR;
  else process.env.BIMAX_STATE_DIR = prior;
  fs.rmSync(temp, { force: true, recursive: true });
});

async function passed() {
  const run: RunCheckpoint = {
    id: 'sample',
    version: 1,
    title: 'private task text',
    status: 'running',
    repair: false,
    verify: true,
    root,
    steps: [],
  };
  const recorder = new RunRecorder(path.join(temp, 'checkpoint.json'), run);
  const edit = recorder.begin('EditFileTool', { path: 'pigment.js' });
  write('pigment.js', body);
  recorder.finish(edit, true);
  const check = recorder.begin('BashTool', { command });
  check.workspaceRevision = await captureWorkspaceRevision(root);
  const result = execFileSync(process.execPath, command.split(' ').slice(1), { cwd: root, encoding: 'utf8' });
  expect(result).toMatch(/# pass 1/);
  recorder.finish(check, true, 0, JSON.stringify({ stdout: result, stderr: '' }));
  expect(run.verification?.passes).toBe(1);
  recorder.settle('completed');
  expect(recorder.completedSolution).toBeDefined();
  return recorder.completedSolution!;
}

test('same commit is insufficient, unrelated commits do not invalidate the recorded inputs', async () => {
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const head = git('rev-parse', 'HEAD').trim();
  await saveSolution(await passed());
  const folder = path.join(temp, 'state', '.breakglass');
  const raw = fs.readFileSync(path.join(folder, fs.readdirSync(folder).find((f) => f.endsWith('.json'))!), 'utf8');
  expect(raw).not.toContain('private task text');
  expect(JSON.parse(raw)[0]).toMatchObject({
    baseCommit: head,
    check: { step: expect.any(String), command, passes: 1, exitCode: 0 },
  });
  write('pigment.js', 'module.exports = 0;');
  expect(git('rev-parse', 'HEAD').trim()).toEqual(head);
  expect(await solutionHint(root, query)).toContain('inputs changed');
  write('pigment.js', body);
  write('other.txt', 'unrelated');
  git('add', 'other.txt');
  git('commit', '-qm', 'unrelated');
  expect(await solutionHint(root, query)).toContain('recorded inputs match');
  expect(await solutionHint(root, query)).toContain('no current verification');
  write('pigment.test.js', testSource + '// change');
  expect(await solutionHint(root, query)).toContain('inputs changed');
  fs.unlinkSync(path.join(root, 'pigment.test.js'));
  expect(await solutionHint(root, query)).toContain('inputs changed');
});

test('non-Git receipts stay in their folder, including with shared state and replaced files', async () => {
  await saveSolution(await passed());
  expect(await solutionHint(root, query)).toContain('recorded inputs match');
  const sibling = path.join(temp, 'sibling');
  fs.cpSync(root, sibling, { recursive: true });
  expect(await solutionHint(sibling, query)).toBe('');
  fs.unlinkSync(path.join(root, 'pigment.js'));
  fs.symlinkSync(path.join(sibling, 'pigment.js'), path.join(root, 'pigment.js'));
  expect(await solutionHint(root, query)).toContain('inputs changed');
});

test('never promote an incomplete, failed or stale check', async () => {
  const run = await passed();
  await saveSolution({ ...run, status: 'interrupted' });
  await saveSolution({ ...run, steps: [run.steps[0], { ...run.steps[1], exitCode: 1 }] });
  await saveSolution({ ...run, steps: [run.steps[0], { ...run.steps[1], executionGaps: ['pigment.js'] }] });
  expect(await solutionHint(root, query)).toBe('');
  write('pigment.test.js', testSource + '// changed before save');
  await saveSolution(run);
  expect(await solutionHint(root, query)).toBe('');
});
