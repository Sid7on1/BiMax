import native from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createEditFileTool } from '../tools/implementations/edit.tool';
import { createMultiEditTool } from '../tools/implementations/multiedit.tool';
import { createGrepTool } from '../tools/implementations/search.tool';
import { createReadFileTool, createWriteFileTool } from '../tools/implementations/file.tool';
import { EXACT_PROJECT_EDIT } from '../core/interfaces';
import { createCodeSearchTool } from '../tools/implementations/code.search.tool';
import { fileEvidence, versionOfText } from '../context/evidence';
import type { CodeIndex } from '../memory/code.index';
import { readRunCheckpoint, reconcileRun, RunRecorder } from '../core/run.checkpoint';
import { checkToolArgs } from '../tools/args.validate';
import { normalizePatchArguments } from '../tools/edit.arguments';
import type { EditEvidence } from '../tools/edit.evidence';
import type { TypedOutcome } from '../tools/outcome';
import type { IGovernor } from '../core/interfaces';
import { requestDiffApproval } from '../engine/diffApproval';
import { GovernorVetoError } from '../core/errors';

jest.mock('../engine/diffApproval', () => ({ requestDiffApproval: jest.fn() }));

const decide = jest.mocked(requestDiffApproval);
const governor = { approveTaskExecution: jest.fn().mockResolvedValue(undefined) } as unknown as IGovernor;

let root: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'bimax-exact-patch-')));
  decide.mockReset().mockResolvedValue(true);
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

test('only the worker that created a module can revise its own fresh exports during a review', async () => {
  const restore = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_UNATTENDED: '1',
    BIMAX_SHIFT_BRANCH: 'bimax/night-owned', BIMAX_THREAD_ROOT: root, BIMAX_SHIFT_REVIEW: '1' });
  try {
    const approveTaskExecution = jest.fn().mockResolvedValue(undefined);
    const policy = { ...governor, approveTaskExecution };
    const create = createWriteFileTool(policy), edit = createEditFileTool(policy);
    const pathName = path.join(root, 'add.js');
    const change = async (oldString: string, newString: string) => {
      await edit.execute({ path: 'add.js', oldString, newString }, { cwd: root });
      return approveTaskExecution.mock.calls.at(-1)[1][EXACT_PROJECT_EDIT];
    };
    const content = 'const value = 1;\nconst count = 2;\nmodule.exports = { value };\n';
    await create.execute({ path: 'add.js', content }, { cwd: root });
    expect(await change('module.exports = { value };', 'export { value };')).toBe(true);
    expect(await change('export { value };', 'export { value, count };')).toBe(true);
    await fs.appendFile(pathName, '// external edit\n');
    expect(await change('export { value, count };', 'export { count };')).toBe(false);
    await fs.writeFile(pathName, content);
    expect(await change('module.exports = { value };', 'export { value };')).toBe(false);
  } finally { restore.restore(); }
});

test('a denied patch reports that execution never started, even after approval of its first target', async () => {
  const denial = new GovernorVetoError('Action declined.');
  const approveTaskExecution = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(denial);
  const tool = createMultiEditTool({ ...governor, approveTaskExecution });
  const reportToolNotRun = jest.fn();
  const paths = ['first.txt', 'second.txt'].map(file => path.join(root, file));
  for (const file of paths) await fs.writeFile(file, 'before');
  const edits = paths.map(file => ({ path: file, oldString: 'before', newString: 'after' }));
  await expect(tool.execute({ edits }, { cwd: root, reportToolNotRun })).rejects.toBe(denial);
  expect(reportToolNotRun).toHaveBeenCalledTimes(1);
  expect(decide).not.toHaveBeenCalled();
  for (const file of paths) expect(await fs.readFile(file, 'utf8')).toBe('before');
});

test('repeated text is refused with two actual match locations, including overlapping occurrences', async () => {
  const file = path.join(root, 'source.txt');
  const text = 'first marker\nsecond marker\naaa\n';
  await fs.writeFile(file, text);
  const tool = createEditFileTool(governor);
  const result = await tool.execute({ path: file, oldString: 'marker', newString: 'better' }, { cwd: root });
  expect(result).toMatch(/ambiguous.*1: first marker.*2: second marker/is);
  const overlap = await tool.execute({ path: file, oldString: 'aa', newString: 'b', replaceAll: true }, { cwd: root });
  expect(overlap).toMatch(/overlapping/);
  expect(decide).not.toHaveBeenCalled();
  expect(await fs.readFile(file, 'utf8')).toBe(text);
});

test('one exact batch applies two hunks in one file and preserves unrelated lines', async () => {
  const file = path.join(root, 'source.txt');
  await fs.writeFile(file, 'before\nmark one\nkeep dirty line\nmark two\nafter\n');
  const tool = createMultiEditTool(governor);
  const result = await tool.execute({ edits: [
    { file_path: 'source.txt', old_string: 'mark one', new_string: 'first' },
    { filePath: './source.txt', oldString: 'mark two', newString: 'second' },
  ] }, { cwd: root });
  expect(result).toMatch(/2 edit\(s\) across 1 file/);
  expect(result).toContain('Changed lines in the saved version include source.txt:2, source.txt:4');
  expect(decide).toHaveBeenCalledTimes(1);
  expect(await fs.readFile(file, 'utf8')).toBe('before\nfirst\nkeep dirty line\nsecond\nafter\n');
});

test.each(['EditFileTool', 'MultiEditTool'])('%s rejects an external edit made while approval is open', async name => {
  const file = path.join(root, 'source.txt');
  await fs.writeFile(file, 'begin\nconst count = 20;\nkeep\n');
  const latest = 'begin\nconst count = 30;\nkeep\n';
  decide.mockImplementationOnce(async () => { await fs.writeFile(file, latest); return true; });
  const hunk = { path: 'source.txt', oldString: 'const count = 20;', newString: 'const count = 21;' };
  const tool = name === 'EditFileTool' ? createEditFileTool(governor) : createMultiEditTool(governor);
  const result = await tool.execute(name === 'EditFileTool' ? hunk : { edits: [hunk] }, { cwd: root });
  expect(result).toMatch(/changed after.*const count = 30;/is);
  expect(await fs.readFile(file, 'utf8')).toBe(latest);
});

test('stale approval returns the current line even if the original text is gone', async () => {
  const file = path.join(root, 'source.txt');
  await fs.writeFile(file, 'begin\nx\nend\n');
  const latest = 'begin\nexternal revision\nend\n';
  decide.mockImplementationOnce(async () => { await fs.writeFile(file, latest); return true; });
  const result = await createEditFileTool(governor).execute(
    { path: 'source.txt', oldString: '\nx\n', newString: '\ny\n' }, { cwd: root },
  );
  expect(result).toMatch(/changed after.*2: external revision/is);
  expect(await fs.readFile(file, 'utf8')).toBe(latest);
});

test('a later invalid hunk aborts the entire batch before approval or any file write', async () => {
  const first = path.join(root, 'one.txt');
  const second = path.join(root, 'two.txt');
  await fs.writeFile(first, 'one marker');
  await fs.writeFile(second, 'two marker');
  const tool = createMultiEditTool(governor);
  const result = await tool.execute({ edits: [
    { path: first, oldString: 'one marker', newString: 'ONE' },
    { path: second, oldString: 'two  marker', newString: 'TWO' },
  ] }, { cwd: root });
  expect(result).toMatch(/Edit #2.*oldString not found/is);
  expect(decide).not.toHaveBeenCalled();
  expect(await fs.readFile(first, 'utf8')).toBe('one marker');
  expect(await fs.readFile(second, 'utf8')).toBe('two marker');
});

test('a stale second file does not allow the first file in a batch to be written', async () => {
  const first = path.join(root, 'first.txt');
  const second = path.join(root, 'second.txt');
  await fs.writeFile(first, 'first original');
  await fs.writeFile(second, 'second original');
  decide.mockImplementationOnce(async () => { await fs.writeFile(second, 'second external'); return true; });
  const result = await createMultiEditTool(governor).execute({ edits: [
    { path: first, oldString: 'original', newString: 'modified' },
    { path: second, oldString: 'original', newString: 'modified' },
  ] }, { cwd: root });
  expect(result).toMatch(/second\.txt changed/);
  expect(await fs.readFile(first, 'utf8')).toBe('first original');
  expect(await fs.readFile(second, 'utf8')).toBe('second external');
});

test.each([false, true])('commit failure rolls back only owned writes (external first-file edit: %s)', async external => {
  const first = path.join(root, 'first.txt');
  const second = path.join(root, 'second.txt');
  await fs.writeFile(first, 'first original');
  await fs.writeFile(second, 'second original');
  const nativeFs = require('node:fs') as typeof import('node:fs');
  const rename = nativeFs.renameSync;
  const fail = jest.spyOn(nativeFs, 'renameSync').mockImplementation((source, target) => {
    if (target === second) {
      if (external) nativeFs.writeFileSync(first, 'outside edit after the first replacement');
      throw new Error('injected rename failure');
    }
    rename(source, target);
  });
  try {
    const result = await createMultiEditTool(governor).execute({ edits: [
      { path: first, oldString: 'original', newString: 'modified' },
      { path: second, oldString: 'original', newString: 'modified' },
    ] }, { cwd: root });
    expect(result).toMatch(/injected rename failure/);
    expect(await fs.readFile(first, 'utf8')).toBe(external ? 'outside edit after the first replacement' : 'first original');
    expect(await fs.readFile(second, 'utf8')).toBe('second original');
  } finally { fail.mockRestore(); }
});

test.each(['grep', 'read'])('an exact %s excerpt can authorize a patch only at its captured revision', async kind => {
  const file = path.join(root, 'source.txt');
  await fs.writeFile(file, 'exact target\nseparately dirty\n');
  const evidence: EditEvidence[] = [];
  const reportEditEvidence = (span: EditEvidence) => evidence.push(span);
  if (kind === 'grep') await createGrepTool(governor).execute({ pattern: 'exact target', path: 'source.txt' }, { cwd: root, reportEditEvidence });
  else await createReadFileTool(governor).execute({ path: 'source.txt', startLine: 1, endLine: 1 }, { cwd: root, reportEditEvidence });
  expect(evidence.some(entry => entry.file === file && entry.text.includes('exact target'))).toBe(true);
  const edit = createEditFileTool(governor);
  const hunk = { path: file, oldString: 'exact target', newString: 'exact replacement' };
  await fs.writeFile(file, 'exact target\nother external edit\n');
  const rejected = await edit.execute(hunk, { cwd: root, editEvidence: evidence });
  expect(rejected).toMatch(/inspected file revision changed/);
  expect(decide).not.toHaveBeenCalled();
  evidence.length = 0;
  await createReadFileTool(governor).execute({ path: 'source.txt' }, { cwd: root, reportEditEvidence });
  expect(await edit.execute(hunk, { cwd: root, editEvidence: evidence })).toMatch(/^Edited /);
  expect(await fs.readFile(file, 'utf8')).toBe('exact replacement\nother external edit\n');
});

test.each([2, 3])('visible range reads can prove an exact anchor across the boundary at %i', async second => {
  const file = path.join(root, 'source.txt');
  const source = 'first\nsecond\nthird\nfourth\nunchanged\n';
  await fs.writeFile(file, source);
  const evidence: EditEvidence[] = [];
  const reportEditEvidence = (span: EditEvidence) => evidence.push(span);
  const read = (startLine: number, endLine: number) => createReadFileTool(governor).execute(
    { path: 'source.txt', startLine, endLine }, { cwd: root, reportEditEvidence });
  const edit = createEditFileTool(governor);
  const apply = () => edit.execute({ path: file, oldString: 'first\nsecond\nthird\nfourth', newString: 'replacement' },
    { cwd: root, editEvidence: evidence });
  await read(3, 4);
  await read(1, 1);
  expect(await apply()).toMatch(/exact excerpt.*startLine=1 and endLine=4/);
  await fs.writeFile(file, source + 'other\n');
  await read(1, 2);
  expect(await apply()).toMatch(/exact excerpt/);
  expect(decide).not.toHaveBeenCalled();
  await read(second, 4);
  expect(await apply()).toMatch(/^Edited /);
  expect(await fs.readFile(file, 'utf8')).toBe('replacement\nunchanged\nother\n');
});

test('aliases normalize before nested schema validation and conflicting aliases are refused', () => {
  const tool = createMultiEditTool(governor);
  const raw = { edits: [{ file_path: 'example.txt', old_string: 'x', new_string: '', replace_all: false }] };
  const args = normalizePatchArguments(tool.name, raw);
  expect(checkToolArgs(tool.schema, args)).toMatchObject({ args: { edits: [
    { path: 'example.txt', oldString: 'x', newString: '', replaceAll: false },
  ] }, violations: [] });
  expect(() => normalizePatchArguments(tool.name, { edits: [{ ...raw.edits[0], path: 'different.txt' }] })).toThrow(/conflicting/i);
});

test('code search exposes only the displayed lines of an admitted source revision', async () => {
  const file = path.join(root, 'source.txt');
  const content = Array.from({ length: 14 }, (_, i) => 'source line ' + (i + 1)).join('\n');
  await fs.writeFile(file, content);
  const index = {
    search: async () => [{ path: 'source.txt', startLine: 1, endLine: 14, symbol: 'sample', text: 'index header',
      evidence: fileEvidence(file, content, versionOfText(content)) }],
    stats: () => ({ lastMode: {} }),
    coverage: () => ({ pending: 0 }),
  } as unknown as CodeIndex;
  const excerpts: EditEvidence[] = [];
  const result = await createCodeSearchTool(governor, index).execute({ query: 'sample' }, {
    cwd: root, reportEditEvidence: (evidence: EditEvidence) => excerpts.push(evidence),
  });
  expect(result).toContain('source line 12');
  expect(result).not.toContain('source line 13');
  expect(excerpts).toHaveLength(1);
  expect(excerpts[0].text).not.toContain('source line 13');
  const edited = await createEditFileTool(governor).execute({ path: file, oldString: 'source line 12', newString: 'replacement' },
    { cwd: root, editEvidence: excerpts });
  expect(edited).toMatch(/^Edited /);
});

test('reopened approved stages recognize both files in the saved patch and refuse duplicate writes', async () => {
  for (const name of ['a.txt', 'b.txt']) await fs.writeFile(path.join(root, name), name + ' before');
  const checkpointFile = path.join(root, '.breakglass', 'audit-run.json');
  const run = new RunRecorder(checkpointFile, { version: 1, id: 'run', root, title: 'Patch and verify',
    status: 'running', repair: true, verify: true, planApproval: 'approved',
    stages: [{ file: 'a.txt', additionalFiles: ['b.txt'], command: 'npm test',
      generalCheck: { cwd: '.', argv: ['npm', 'test'], evidenceFile: 'package.json' } }],
    steps: [] });
  const args = { edits: [
    { path: 'a.txt', oldString: 'before', newString: 'after' },
    { path: 'b.txt', oldString: 'before', newString: 'after' },
  ] };
  const step = run.begin('MultiEditTool', args);
  let typed: TypedOutcome | undefined;
  await createMultiEditTool(governor).execute(args, { cwd: root, reportOutcome: (value: TypedOutcome) => { typed = value; } });
  run.finish(step, typed?.status === 'ok', undefined, undefined, false, typed?.editedFiles);
  run.settle('interrupted');
  const checkpoint = readRunCheckpoint(checkpointFile, root)!;
  expect(checkpoint.steps[0].edits?.map(edit => edit.path)).toEqual(['a.txt', 'b.txt']);
  expect(await reconcileRun(checkpoint)).toMatchObject({ resumable: true, note: expect.stringContaining('Run npm test') });
  const resumed = new RunRecorder(checkpointFile, { ...checkpoint, status: 'running' }, true);
  expect(() => resumed.begin('MultiEditTool', args)).toThrow(/pending verification/);
  expect(await fs.readFile(path.join(root, 'a.txt'), 'utf-8')).toBe('a.txt after');
  expect(await fs.readFile(path.join(root, 'b.txt'), 'utf-8')).toBe('b.txt after');
});

test.each(['deny', 'outside change', 'accept'])('a follow-up based on a diff gets its own approval (%s)', async mode => {
  const file = path.join(root, 'flags.ini');
  await fs.writeFile(file, 'name=default\nactive=false\n');
  const tool = createEditFileTool(governor);
  const evidence: EditEvidence[] = [];
  const result = await tool.execute({ path: file, oldString: 'default', newString: 'custom' }, {
    cwd: root, reportEditEvidence: (item: EditEvidence) => evidence.push(item),
  });
  expect(evidence).toHaveLength(1);
  expect(result).toContain(evidence[0].visibleDiff);
  expect(evidence[0].text).toContain('name=custom\nactive=false');
  expect(evidence[0].text).not.toContain('default');
  decide.mockImplementationOnce(async () => {
    if (mode === 'outside change') await fs.appendFile(file, 'other=true\n');
    return mode !== 'deny';
  });
  await tool.execute({ path: file, oldString: 'name=custom\nactive=false', newString: 'name=custom\nactive=true' },
    { cwd: root, editEvidence: evidence });
  expect(decide).toHaveBeenCalledTimes(2);
  expect(await fs.readFile(file, 'utf8')).toBe('name=custom\nactive=' + (mode === 'accept' ? 'true' : 'false') +
    '\n' + (mode === 'outside change' ? 'other=true\n' : ''));
});

test('an unavailable evidence sink cannot undo or misreport a successful write', async () => {
  const file = path.join(root, 'sample.txt');
  await fs.writeFile(file, 'draft');
  const result = await createEditFileTool(governor).execute({ path: file, oldString: 'draft', newString: 'final' }, {
    cwd: root, reportEditEvidence() { throw new Error('observer unavailable'); },
  });
  expect(result).toMatch(/^Edited /);
  expect(await fs.readFile(file, 'utf8')).toBe('final');
});

test.each(['EditFileTool', 'MultiEditTool'])('%s detects a same-size change even when file timestamps collide', async name => {
  const file = path.join(root, 'source.txt');
  await fs.writeFile(file, 'value = 20;\n');
  const before = native.lstatSync(file, { bigint: true });
  // Simulate a filesystem whose timestamps did not advance between writes.
  const collide = (stat: typeof before) => {
    if (stat.ino === before.ino && stat.dev === before.dev) {
      stat.mtimeNs = before.mtimeNs;
      stat.ctimeNs = before.ctimeNs;
    }
    return stat;
  };
  const byPath = native.lstatSync;
  const byHandle = native.fstatSync;
  const pathSpy = jest.spyOn(native, 'lstatSync').mockImplementation((...args) => {
    const stat = byPath(...args);
    return stat && 'mtimeNs' in stat ? collide(stat) : stat;
  });
  const handleSpy = jest.spyOn(native, 'fstatSync').mockImplementation((...args) => {
    const stat = byHandle(...args);
    return 'mtimeNs' in stat ? collide(stat) : stat;
  });
  try {
    decide.mockImplementationOnce(async () => { await fs.writeFile(file, 'value = 30;\n'); return true; });
    const hunk = { path: file, oldString: '20', newString: '21' };
    const tool = name === 'EditFileTool' ? createEditFileTool(governor) : createMultiEditTool(governor);
    const result = await tool.execute(name === 'EditFileTool' ? hunk : { edits: [hunk] }, { cwd: root });
    expect(result).toMatch(/changed after.*value = 30;/is);
    expect(await fs.readFile(file, 'utf8')).toBe('value = 30;\n');
  } finally {
    pathSpy.mockRestore();
    handleSpy.mockRestore();
  }
});
