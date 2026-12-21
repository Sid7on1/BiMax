import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RunRecorder, runOwner, readRunCheckpoint, reconcileRun, type RunCheckpoint } from '../core/run.checkpoint';
import { checkRunOwner } from '../protocol/headless.recovery';

let dir: string, root: string, file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-scheduled-'));
  root = path.join(dir, 'checkout');
  fs.mkdirSync(root);
  file = path.join(dir, 'amber.json');
  fs.writeFileSync(path.join(root, 'example.ts'), 'before');
});
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });
function start() {
  const owner = runOwner('amber', root, 'change example');
  const state: RunCheckpoint = { version: 1, id: 'turn', root, owner, title: 'change example',
    status: 'running', repair: false, verify: false, steps: [] };
  return new RunRecorder(file, state, false, undefined, undefined, true);
}
const saved = () => readRunCheckpoint(file, root)!;
const full = () => jest.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
  throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
});

test.each(['before', 'after'])('a crash %s writing a file cannot authorize another edit without a receipt', async edge => {
  const run = start();
  const step = run.recordTool('EditFileTool', { path: 'example.ts' })!;
  if (edge === 'after') fs.writeFileSync(path.join(root, 'example.ts'), 'after');
  const checkpoint = saved();
  expect(checkpoint.steps[0]).toMatchObject({ id: step.id, state: 'started', before: [{ path: 'example.ts', hash: expect.any(String) }] });
  const result = await reconcileRun(checkpoint);
  expect(result.complete).toBe(false);
  expect(result.resumable).not.toBe(true);
  expect(() => checkRunOwner(file, root, 'turn', checkpoint.title, checkpoint.owner!)).toThrow(/saved run/);
  expect(fs.readFileSync(path.join(root, 'example.ts'), 'utf8')).toEqual(edge);
});

test('confirmed postimages survive restart and are independently checked before continuation', async () => {
  const run = start();
  const step = run.recordTool('EditFileTool', { path: 'example.ts' })!;
  const target = path.join(root, 'example.ts');
  fs.writeFileSync(target, 'after');
  run.finish(step, true);
  const checkpoint = saved();
  expect(checkpoint.steps[0].hash).toHaveLength(64);
  const reopened = new RunRecorder(file, checkpoint, true);
  expect(() => reopened.recordTool('EditFileTool', { path: 'example.ts' })).toThrow(/previous effects/);
  fs.writeFileSync(target, 'drift');
  expect((await reconcileRun(saved())).note).toMatch(/could not be confirmed/);
});

test('storage exhaustion cannot turn an uncommitted result into a late settlement or a second command', () => {
  const run = start();
  expect(run.recordTool('ReadFileTool', { path: 'example.ts' })).toBeUndefined();
  expect(fs.existsSync(file)).toBe(false);
  const step = run.recordTool('BashTool', { command: 'touch one' })!;
  expect(saved().steps[0].id).toEqual(step.id);
  const bytes = fs.readFileSync(file);
  full();
  expect(() => run.finish(step, true, 0)).toThrow('disk full');
  expect(() => run.recordTool('BashTool', { command: 'touch two' })).toThrow(/storage/);
  expect(() => run.settle('completed')).toThrow(/storage/);
  expect(fs.readFileSync(file)).toEqual(bytes);
  expect(saved().steps[0].state).toBe('started');
  expect(fs.readdirSync(dir)).toHaveLength(2);
});

test('no effect can start after a failed first publication', () => {
  const run = start();
  full();
  expect(() => run.recordTool('BashTool', { command: 'touch one', background: true })).toThrow(/disk full/);
  expect(fs.existsSync(file)).toBe(false);
  expect(() => run.recordTool('EditFileTool', { path: 'example.ts' })).toThrow(/storage/);
});

test('recovery rejects substituted instructions, copied ledgers, duplicate step IDs and replaced roots', async () => {
  const run = start();
  run.recordTool('BashTool', { command: 'touch one' });
  const state = saved();
  expect(() => checkRunOwner(file, root, state.id, 'something else', state.owner!, state)).toThrow(/instruction/);
  const other = path.join(dir, 'indigo.json');
  fs.copyFileSync(file, other);
  expect(() => readRunCheckpoint(other, root)).toThrow(/different Thread/);
  fs.writeFileSync(other, JSON.stringify({ ...state, owner: { ...state.owner, thread: 'indigo' }, steps: [...state.steps, ...state.steps] }));
  expect(() => readRunCheckpoint(other, root)).toThrow(/operation identity/);
  fs.renameSync(root, root + '-old');
  fs.mkdirSync(root);
  expect(() => run.validateOwner()).toThrow(/folder/);
  expect(() => saved()).toThrow(/folder/);
  expect((await reconcileRun(state)).resumable).not.toBe(true);
});
