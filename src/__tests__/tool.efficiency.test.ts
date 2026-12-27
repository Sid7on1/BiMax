import { previewTerms } from '../tools/read.preview';
import { RunState } from '../core/agent.run.state';
import io from 'node:fs/promises';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createEditFileTool } from '../tools/implementations/edit.tool';
import { createMultiEditTool } from '../tools/implementations/multiedit.tool';
import { RunRecorder } from '../core/run.checkpoint';
import { floorChildEnv } from '../sandbox/exec.sandbox';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { IGovernor } from '../core/interfaces';
import { directCheck, jsxReplacement } from '../core/tool.preparation';
import { AgentLoop } from '../core/agent.loop';
import type { LLMProvider, Message } from '../core/llm.provider';
import { ToolRegistry } from '../tools/tool.registry';
import { execFileSync } from 'node:child_process';
import { WorkflowEvidence } from '../core/workflow.evidence';
import { engineEvents } from '../engine/events';
import { fileStateCache, hashFileText } from '../memory/file-state-cache';
import { isEvidenceCommand } from '../mind/epistemic.ledger';
import { trackTurnEvidence } from '../protocol/turn.evidence';
import { createBashTool } from '../tools/implementations/bash.tool';
import { createReadFileTool, createWriteFileTool } from '../tools/implementations/file.tool';
import { createGrepTool, createGlobTool } from '../tools/implementations/search.tool';
import { commandPreview } from '../utils/command.output';

const governor = { approveTaskExecution: async () => {} } as unknown as IGovernor;
const grep = createGrepTool(governor);
const glob = createGlobTool(governor);
const read = createReadFileTool(governor);
let cwd: string;
beforeEach(() => { cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-efficiency-'))); });
afterEach(() => rmSync(cwd, { recursive: true, force: true }));
function put(file: string, text: string) {
  const absolute = path.join(cwd, file);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, text);
  return absolute;
}

test('limited searches stop at the first file without walking subdirectories or claiming a complete scan', async () => {
  put('root.ts', 'needle');
  put('nested/nested.ts', 'needle');
  const workflowEvidence = new WorkflowEvidence();
  const result = await grep.execute({ pattern: 'needle', maxResults: 1 }, { cwd, workflowEvidence });
  expect(result).toContain('root.ts:1:needle');
  expect(workflowEvidence.snapshot().inputs.map(i => i.path)).toEqual([cwd, path.join(cwd, 'root.ts')]);
  expect(workflowEvidence.gaps()).toContain('Result limit reached');
});

test('path filtering prunes unrelated trees and preserves brace, dot, globstar and negated patterns', async () => {
  for (const f of ['app/.x.ts', 'lib/a/b.ts', 'other/x.ts']) put(f, 'needle');
  const workflowEvidence = new WorkflowEvidence();
  const result = await glob.execute({ pattern: '{app,lib}/**/*.ts' }, { cwd, workflowEvidence });
  expect(result).toContain('app/.x.ts');
  expect(result).toContain('lib/a/b.ts');
  expect(workflowEvidence.snapshot().inputs.some(i => i.path.includes('/other'))).toBe(false);
  expect(await grep.execute({ pattern: 'needle', glob: '!app/**', outputMode: 'files' }, { cwd })).toContain('other/x.ts');
});

test('search ignores its own history, keeps project plans and accepts explicit history paths', async () => {
  put('.bimax/episodes/past.jsonl', 'needle');
  put('.bimax/undo/backup.ts', 'needle');
  put('.bimax/plans/current.md', 'needle');
  const result = await grep.execute({ pattern: 'needle' }, { cwd });
  expect(result).toContain('current.md');
  expect(result).not.toMatch(/backup|past/);
  expect(await glob.execute({ pattern: '.bimax/undo/**/*' }, { cwd })).toContain('backup.ts');
  expect(await grep.execute({ pattern: 'needle', path: '.bimax/episodes' }, { cwd })).toContain('past.jsonl');
});

test('overlapping windows preserve both matches and one exact contiguous excerpt', async () => {
  const text = 'before\nmatch one\nshared context\nmatch two\nafter';
  const file = put('a.ts', text);
  const reportEditEvidence = jest.fn();
  const result = await grep.execute({ pattern: 'match' }, { cwd, reportEditEvidence });
  expect(result).toContain('a.ts:2:match one');
  expect(result).toContain('a.ts:4:match two');
  expect(result.match(/shared context/g)).toHaveLength(1);
  expect(reportEditEvidence.mock.calls).toEqual([[{ file, hash: hashFileText(text), text }]]);
});

test('when auto context exceeds the budget, later hits survive and hidden lines grant no evidence', async () => {
  const rows = Array.from({ length: 100 }, () => 'x'.repeat(460));
  rows[20] = 'needle first';
  rows[75] = 'needle second';
  put('a.ts', rows.join('\n'));
  const reportEditEvidence = jest.fn();
  const result = await grep.execute({ pattern: 'needle' }, { cwd, reportEditEvidence });
  expect(result).toContain('needle first');
  expect(result).toContain('needle second');
  expect(result).toContain('clipped');
  expect(reportEditEvidence.mock.calls.map(([e]) => e.text).sort()).toEqual(['needle first', 'needle second']);
});

test('ranged reads reuse whole snapshots and refresh after an external edit, even after many cache hits', async () => {
  const file = put('code.ts', 'const a = 0;\nconst b = 1;');
  const reportEditEvidence = jest.fn();
  const context = { cwd, reportEditEvidence };
  for (let i = 0; i < 5; i++) expect(await read.execute({ path: file }, context)).toContain('const b = 1;');
  expect(await read.execute({ path: file, startLine: 0 }, context)).toBe('1: const a = 0;\n2: const b = 1;');
  expect(await read.execute({ path: file }, context)).toBe('const a = 0;\nconst b = 1;');
  const args = { path: file, startLine: 2, endLine: 2 };
  expect(await read.execute(args, context)).toBe('2: const b = 1;');
  const replacement = 'const a = 0;\nconst b = 100;';
  writeFileSync(file, replacement);
  expect(await read.execute(args, context)).toBe('2: const b = 100;');
  expect(reportEditEvidence).toHaveBeenLastCalledWith({ file, hash: hashFileText(replacement), text: 'const b = 100;', firstLine: 2 });
  fileStateCache.invalidate(file);
});

test('a multi-megabyte line stays bounded, later ranges remain exact across chunk boundaries', async () => {
  const huge = 'x'.repeat(2 * 1024 * 1024 - 2) + '🌿\r\nsecond\nthird\n';
  const file = put('generated.json', huge);
  const reportEditEvidence = jest.fn();
  for (const range of [{}, { startLine: 1, endLine: 1 }]) {
    const result = await read.execute({ path: file, ...range }, { cwd, reportEditEvidence });
    expect(result.length).toBeLessThan(16_200);
    expect(result).toContain('Preview clipped');
  }
  expect(reportEditEvidence).not.toHaveBeenCalled();
  expect(await read.execute({ path: file, startLine: 2, endLine: 3 }, { cwd, reportEditEvidence })).toBe('2: second\n3: third');
  expect(reportEditEvidence).toHaveBeenCalledWith({ file, firstLine: 2, hash: hashFileText(huge), text: 'second\nthird' });
  expect(await read.execute({ path: file, startLine: 4 }, { cwd })).toBe('4: ');
  expect(await read.execute({ path: file, startLine: 5 }, { cwd })).toContain('File ends at line 4');
});

test('the displayed shell result keeps both ends and warns about a masked check', async () => {
  const text = 'first' + 'x'.repeat(100_000) + 'last';
  expect(commandPreview(text)).toMatch(/^first.*\n.*truncated.*\n.*last$/);
  const result = JSON.parse(await createBashTool(governor).execute({ command: 'false | head -1' }, { cwd }));
  expect(result.exitCode).toBe(0);
  expect(result.note).toContain('earlier command may have failed');
  expect(isEvidenceCommand('npm test || true')).toBe(false);
  expect(isEvidenceCommand('echo "npm test"')).toBe(false);
  expect(isEvidenceCommand('npm test; echo done')).toBe(false);
  expect(isEvidenceCommand("jest -t 'red|blue'")).toBe(true);
});

test('a pipeline alone cannot complete a checked edit, a direct rerun can', () => {
  const evidence = trackTurnEvidence(Date.now());
  try {
    engineEvents.emit('review_change', { file: 'a.ts' });
    engineEvents.emit('verification_started', { command: 'ls | head' });
    expect(evidence.report()?.incomplete).toBe(false);
    const command = 'cd app && npm test 2>&1 | head -80';
    expect(isEvidenceCommand(command)).toBe(false);
    engineEvents.emit('verification_started', { command });
    expect(evidence.report()?.incomplete).toBe(true);
    engineEvents.emit('review_evidence', { command: 'npm test', ok: true });
    expect(evidence.report()?.incomplete).toBe(false);
  } finally { evidence.dispose(); }
});

test('smart schemas retain the full parameter contract and leave full mode intact', () => {
  const tools = new ToolRegistry();
  tools.register(createEditFileTool(governor));
  const full = tools.getSchemas();
  const compact = tools.getSchemas({ mode: 'smart' });
  expect(compact[0].description.length).toBeLessThan(full[0].description.length);
  expect(compact[0].description.length).toBeGreaterThan(0);
  expect(compact[0].input_schema).toEqual(full[0].input_schema);
  expect(tools.getSchemas()).toEqual(full);
});

test('compact previews bound unsolicited text but retain exact explicit ranges', async () => {
  const text = Array.from({ length: 300 }, (_, i) => String(i) + 'y'.repeat(80)).join('\n');
  put('medium.txt', text);
  const context = { cwd, compactReads: true, reportEditEvidence: jest.fn() };
  const result = await read.execute({ path: 'medium.txt' }, context);
  expect(result).toContain('showing lines 1–100');
  expect(context.reportEditEvidence.mock.calls[0][0].hash).toBe(hashFileText(text));
  expect(await read.execute({ path: 'medium.txt', startLine: 300 }, context)).toBe('300: 299' + 'y'.repeat(80));
  expect(await read.execute({ path: 'medium.txt' }, { cwd })).toBe(text);
});

test.each([false, true])('the provider sees navigation on the first importer read and only resident repeats are condensed (numbered: %s)', async numbered => {
  const source = 'import data from "./generated/build.json";';
  put('bridge.ts', source);
  put('screen.ts', 'import "./bridge";');
  const text = 'const x = 1;\n'.repeat(100);
  put('code.ts', text);
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', ['add', '.'], { cwd });
  const tools = new ToolRegistry();
  tools.register(read);
  let round = 0;
  const seen: string[] = [];
  const llm = { userModel: 'scripted', applyConfig() {}, async *chat(messages: Message[]) {
    if (round) seen.push(String(messages.find(m => m.tool_call_id === 'read-' + (round - 1))?.content));
    if (round === 3) {
      const original = messages.find(m => m.tool_call_id === (numbered ? 'read-2' : 'read-1'))!;
      original.content = '[tool result cleared to save context]';
    }
    if (round === 4) put('code.ts', text + 'const changed = true;');
    if (round < 5) {
      yield { type: 'tool_call', id: 'read-' + round, name: 'ReadFileTool',
        args: JSON.stringify({ path: round ? 'code.ts' : 'bridge.ts', ...(numbered && round > 1 ? { startLine: 2 } : {}) }) };
    } else yield { type: 'token', text: 'Done.' };
    round++;
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const token of loop.execute([{ role: 'user', content: 'Check the screen' }], 'sys', { maxIterations: 7 }, { cwd })) {
    expect(typeof token).toBe('string');
  }
  expect(seen[0]).toContain(source);
  expect(seen[0]).toContain('bridge.ts → screen.ts');
  expect(seen[1]).toContain(text);
  expect(seen[2]).toContain(numbered ? '2: const x = 1;' : 'identical read');
  expect(seen[3]).toContain(numbered ? '2: const x = 1;' : text);
  expect(seen[3]).toContain('times this turn');
  expect(seen[4]).not.toContain('times this turn');
  expect(seen[4]).toContain('const changed = true;');
});

test('a failed project check survives a correction and unrelated passing checks until it passes itself', () => {
  expect(isEvidenceCommand('npm run lint')).toBe(true);
  expect(isEvidenceCommand('npm run typecheck')).toBe(true);
  expect(isEvidenceCommand('npm run lint || true')).toBe(false);
  const evidence = trackTurnEvidence(Date.now());
  try {
    engineEvents.emit('review_change', { file: 'a.ts' });
    engineEvents.emit('review_evidence', { command: 'npm run lint', ok: false });
    expect(evidence.verificationContinuation()).toMatch(/failed/);
    engineEvents.emit('review_change', { file: 'a.ts' });
    engineEvents.emit('review_evidence', { command: 'npm run typecheck', ok: true });
    expect(evidence.report()).toMatchObject({ incomplete: true, text: expect.stringContaining('npm run lint') });
    expect(evidence.verificationContinuation()).toBeUndefined();
    engineEvents.emit('review_evidence', { command: 'npm run lint', ok: true });
    expect(evidence.report()?.incomplete).toBe(false);
  } finally { evidence.dispose(); }
});

test('a blocked verification does not prompt an automatic retry', () => {
  const evidence = trackTurnEvidence(Date.now());
  try {
    engineEvents.emit('review_change', { file: 'a.ts' });
    engineEvents.emit('review_evidence', { command: 'npm run lint', ok: false });
    engineEvents.emit('tool_call_result', { toolName: 'BashTool', input: '{"command":"npm run lint"}', outcome: 'blocked' });
    expect(evidence.verificationContinuation()).toBeUndefined();
    expect(evidence.report()?.incomplete).toBe(true);
  } finally { evidence.dispose(); }
});

test('related reads run each guard and do not grant evidence for clipped content', async () => {
  const approveTaskExecution = jest.fn(async () => {});
  const reader = createReadFileTool({ approveTaskExecution } as unknown as IGovernor);
  put('first.ts', 'first');
  put('second.ts', 'z'.repeat(6000) + 'hidden');
  const reportEditEvidence = jest.fn();
  const result = await reader.execute({ path: 'first.ts', relatedPaths: ['second.ts'] }, { cwd, reportEditEvidence });
  expect(approveTaskExecution).toHaveBeenCalledTimes(2);
  expect(result).toContain('first');
  expect(result).not.toContain('hidden');
  expect(reportEditEvidence.mock.calls.map(([e]) => e.text)).toEqual(['first', 'z'.repeat(6000)]);
  expect(await reader.execute({ path: 'first.ts', relatedPaths: ['./first.ts'] }, { cwd })).toMatch(/distinct/);
  expect(approveTaskExecution).toHaveBeenCalledTimes(2);
});

test.each([1, 3, 4])('nested groups share the outer budget of %i and retain request order', async limit => {
  const original = process.env.BIMAX_MAX_PARALLEL_TOOLS;
  process.env.BIMAX_MAX_PARALLEL_TOOLS = String(limit);
  try {
    const files = Array.from({ length: 8 }, (_, i) => 'part-' + i + '.txt');
    files.forEach((f, i) => put(f, 'value' + i));
    let active = 0, peak = 0;
    const approveTaskExecution = jest.fn(async (_type, { path: file }) => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, file === files[0] ? 30 : 5));
      active--;
    });
    const tools = new ToolRegistry();
    tools.register(createReadFileTool({ approveTaskExecution } as unknown as IGovernor));
    let rounds = 0;
    const llm = { userModel: 'scripted', applyConfig() {}, async *chat() {
      if (!rounds++) {
        for (const i of [0, 4]) yield { type: 'tool_call', name: 'ReadFileTool', id: 'r' + i,
          args: JSON.stringify({ path: files[i], relatedPaths: files.slice(i + 1, i + 4) }) };
      } else yield { type: 'token', text: 'Done.' };
      yield { type: 'done' };
    } } as unknown as LLMProvider;
    const loop = new AgentLoop(llm, tools);
    for await (const token of loop.execute([{ role: 'user', content: 'Compare the parts' }], 'sys', { maxIterations: 3 }, { cwd })) void token;
    const receipts = loop.messages.filter(m => m.role === 'tool');
    expect(receipts.map(m => m.tool_call_id)).toEqual(['r0', 'r4']);
    expect(receipts.map(m => m.content).join('').match(/value\d/g)).toEqual(files.map((_, i) => 'value' + i));
    expect(approveTaskExecution).toHaveBeenCalledTimes(8);
    expect(peak).toBe(limit);
  } finally {
    if (original === undefined) delete process.env.BIMAX_MAX_PARALLEL_TOOLS;
    else process.env.BIMAX_MAX_PARALLEL_TOOLS = original;
  }
});

test('concurrent ranges share one authorized read, then observe an external rewrite', async () => {
  const file = put('ranges.txt', 'first\nsecond');
  const approveTaskExecution = jest.fn(async () => {});
  const reader = createReadFileTool({ approveTaskExecution } as unknown as IGovernor);
  const pendingReads = new Map();
  const context = { cwd, pendingReads, batchSnapshots: new Map() };
  const load = io.readFile;
  let loads = 0;
  const spy = jest.spyOn(io, 'readFile').mockImplementation(async (...args) => {
    if (args[0] === file) {
      loads++;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    return load(...args);
  });
  try {
    const readLine = (line: number) => reader.execute({ path: file, startLine: line, endLine: line }, context);
    expect(await Promise.all([readLine(1), readLine(2)])).toEqual(['1: first', '2: second']);
    expect(loads).toBe(1);
    expect(pendingReads.size).toBe(0);
    expect(await reader.execute({ path: file, startLine: 1, endLine: 2 }, context)).toBe('1: first\n2: second');
    expect(loads).toBe(1);
    writeFileSync(file, 'changed\nsecond');
    expect(await readLine(1)).toBe('1: changed');
    expect(loads).toBe(2);
    expect(approveTaskExecution).toHaveBeenCalledTimes(4);
  } finally { spy.mockRestore(); }
});

test('a running group can use a seat released by an unrelated call before a slow member finishes', async () => {
  const previous = process.env.BIMAX_MAX_PARALLEL_TOOLS;
  process.env.BIMAX_MAX_PARALLEL_TOOLS = '2';
  const names = ['slow', 'next', 'fast'];
  const actions: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(r => { release = r; });
  const timeout = setTimeout(release, 2000);
  try {
    for (const name of names) put(name, name);
    const tools = new ToolRegistry();
    tools.register(createReadFileTool({ approveTaskExecution: async (_kind: string, input: { path: string }) => {
      const name = path.basename(input.path);
      actions.push('start ' + name);
      if (name === 'slow') await held;
      if (name === 'next') release();
      actions.push('end ' + name);
    }} as unknown as IGovernor));
    const llm = { userModel: 'scripted', applyConfig() {}, async *chat(messages: Message[]) {
      if (!messages.some(m => m.role === 'tool')) {
        for (const args of [{path:'slow',relatedPaths:['next']},{path:'fast'}])
          yield { type:'tool_call', id:args.path, name:'ReadFileTool', args:JSON.stringify(args) };
      } else yield { type:'token', text:'All three files read.' };
      yield { type:'done' };
    }} as unknown as LLMProvider;
    const loop = new AgentLoop(llm, tools);
    for await (const token of loop.execute([{role:'user',content:'Compare files.'}], 'sys', {maxIterations:3}, {cwd})) void token;
    expect(actions).toHaveLength(6);
    expect(actions.indexOf('start next')).toBeLessThan(actions.indexOf('end slow'));
    expect(loop.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['slow','fast']);
  } finally {
    clearTimeout(timeout);
    if (previous === undefined) delete process.env.BIMAX_MAX_PARALLEL_TOOLS;
    else process.env.BIMAX_MAX_PARALLEL_TOOLS = previous;
  }
});

test('a thrown scope error stops queued reads and discards unfinished batch evidence', async () => {
  put('allowed.txt', 'first');
  const reportOutcome = jest.fn(), reportEditEvidence = jest.fn();
  const reader = createReadFileTool(governor);
  const inspectRelatedRead = jest.fn(async (file: string) => {
    if (file === 'denied.txt') throw new Error('blocked by scope');
  });
  await expect(reader.execute({ path: 'allowed.txt', relatedPaths: ['denied.txt', 'absent.txt'] }, {
    cwd, readConcurrency: 2, reportOutcome, reportEditEvidence, inspectRelatedRead,
  })).rejects.toThrow('blocked by scope');
  expect(inspectRelatedRead).toHaveBeenCalledTimes(2);
  expect(reportEditEvidence).not.toHaveBeenCalled();
});

test('steering stops queued group members and interrupted reads yield no edit evidence', async () => {
  let stopped = false;
  put('start.txt', 'first');
  const reportOutcome = jest.fn(), reportEditEvidence = jest.fn();
  const result = await read.execute({ path: 'start.txt', relatedPaths: ['next.txt'] }, {
    cwd, readConcurrency: 1, reportOutcome, reportEditEvidence, stopReads: () => stopped,
    inspectRelatedRead: () => { stopped = true; },
  });
  expect(result).toContain('[Read skipped]');
  expect(reportOutcome).toHaveBeenCalledWith(expect.objectContaining({ errorClass: 'interrupted' }));
  expect(reportEditEvidence).not.toHaveBeenCalled();
});

test('isolated npm commands cannot wait for a registry download or use a shared cache', () => {
  const env = process.env;
  try {
    process.env = { ...env, BIMAX_ISOLATED_PROJECT: '1', BIMAX_THREAD_ROOT: path.join(cwd, 'worktree') };
    expect(floorChildEnv()).toMatchObject({ npm_config_offline: 'true', npm_config_cache: path.join(cwd, 'scratch', 'npm-cache') });
  } finally { process.env = env; }
});

test('unknown command effects end the turn without additional provider requests or replaying steps', async () => {
  const tools = new ToolRegistry();
  tools.register({ ...createBashTool(governor), execute: async () => { throw Object.assign(new Error('Command timed out'), { errorClass: 'timeout' }); } });
  const readAfter = jest.fn();
  tools.register({ ...read, execute: readAfter });
  let requests = 0;
  const llm = { userModel: 'scripted', applyConfig() {}, async *chat() {
    requests++;
    yield { type: 'tool_call', id: 'timeout', name: 'BashTool', args: '{"command":"npm run lint | head"}' };
    yield { type: 'tool_call', id: 'later', name: 'ReadFileTool', args: '{"path":"a.ts"}' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  const run = new RunRecorder(path.join(cwd, 'run.json'), {
    version: 1, id: 'timeout', title: 'Verify', root: cwd, status: 'running', repair: false, verify: false, steps: [],
  }, false, undefined, undefined, true);
  let reply = '';
  await run.within(async () => {
    for await (const token of loop.execute([{ role: 'user', content: 'Verify' }], 'sys', { maxIterations: 3 }, { cwd })) reply += token;
  });
  expect(requests).toBe(1);
  expect(reply).toContain('timed out');
  expect(reply).toContain('may have changed files');
  expect(reply).not.toContain('did not start');
  expect(readAfter).not.toHaveBeenCalled();
  expect(loop.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['timeout', 'later']);
});

test.each(['serial', 'grouped', 'parallel'])('long multi-file run gives identical exact edits with %s read delivery', async mode => {
  const tools = new ToolRegistry();
  tools.register(read);
  tools.register(createEditFileTool(governor));
  const files = Array.from({ length: 24 }, (_, i) => 'unit-' + i + '.txt');
  for (const [i, f] of files.entries()) put(f, 'preserved\nold value ' + i + '\n');
  const call = (name: string, id: string, args: object) => ({ type: 'tool_call', name, id, args: JSON.stringify(args) });
  const rounds: ReturnType<typeof call>[][] = [];
  for (let i = 0; i < files.length; i += 4) {
    const group = files.slice(i, i + 4);
    const reads = group.map(f => call('ReadFileTool', 'r-' + f, { path: f }));
    if (mode === 'serial') rounds.push(...reads.map(c => [c]));
    else if (mode === 'parallel') rounds.push(reads);
    else rounds.push([call('ReadFileTool', 'r-' + i, { path: group[0], relatedPaths: group.slice(1) })]);
    for (const [j, f] of group.entries()) rounds.push([call('EditFileTool', 'e-' + f, {
      path: f, oldString: 'old value ' + (i + j), newString: 'new value ' + (i + j),
    })]);
  }
  let requests = 0;
  const llm = { userModel: 'scripted', applyConfig() {}, async *chat() {
    const calls = rounds[requests++];
    if (calls) yield* calls;
    else yield { type: 'token', text: 'Done.' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const _ of loop.execute([{ role: 'user', content: 'Update the units' }], 'sys', { maxIterations: 55 }, { cwd })) { /* drain */ }
  for (const [i, f] of files.entries()) expect(readFileSync(path.join(cwd, f), 'utf8')).toBe('preserved\nnew value ' + i + '\n');
  expect(requests).toBe(mode === 'serial' ? 49 : 31);
}, 30000);

test.each(['parallel', 'reverse', 'spread', 'evicted', 'edited', 'unrelated'])(
  'component navigation uses only resident, matching call sites (%s)', async mode => {
    const caller = 'routes/profile.tsx';
    const view = 'ui/Card.tsx';
    put(caller, 'import { Card as Panel } from "../ui/' + (mode === 'unrelated' ? 'Other' : 'Card') + '";\n' +
      'export const Profile = () => <Panel name="Alice" ' + (mode === 'spread' ? '{...options}' : '') + ' />;');
    put(view, 'import type { Options } from "./Card.types";\n' +
      'const internal = "do not display"; export function Card(p: Options) { return <div>My account{p.name}{p.subtitle}</div> }');
    const tools = new ToolRegistry();
    tools.register(read);
    tools.register(createEditFileTool(governor));
    const types = 'ui/Card.types.ts';
    put(types, 'export interface Options { name: string; subtitle?: string }');
    const files = mode === 'reverse' ? [view, caller, types] : [caller, view, types];
    let step = 0;
    const llm = { userModel: 'scripted', applyConfig() {}, async *chat(messages: Message[]) {
      if (step === 1 && mode === 'evicted') messages.find(m => m.tool_call_id === 'file0')!.content = '[released]';
      if (step === 1 && mode === 'edited') {
        yield { type: 'tool_call', id: 'change', name: 'EditFileTool',
          args: JSON.stringify({ path: caller, oldString: 'name="Alice"', newString: 'name="Alice" subtitle="Hi"' }) };
        step++;
      } else if (files.length) {
        for (const file of files.splice(0, mode === 'parallel' ? 2 : 1)) {
          yield { type: 'tool_call', id: 'file' + step++, name: 'ReadFileTool', args: JSON.stringify({ path: file }) };
        }
      } else yield { type: 'token', text: 'Done.' };
      yield { type: 'done' };
    } } as unknown as LLMProvider;
    const loop = new AgentLoop(llm, tools);
    for await (const _ of loop.execute([{ role: 'user', content: 'Check the profile' }], 'sys', { maxIterations: 5 }, { cwd })) { /* drain */ }
    const results = loop.messages.filter(m => m.role === 'tool').map(m => m.content).join('\n');
    expect(results).toContain('p.subtitle');
    if (mode === 'parallel' || mode === 'reverse') {
      expect(results).toContain('profile.tsx:2 renders <Panel> without subtitle');
      expect(results).toContain('Options in ./Card.types');
      expect(results).toContain('Options declares subtitle?: string');
      expect(results).toContain('Nearby JSX text: ["My account"]');
      expect(results).not.toContain('Nearby JSX text: ["do not display"');
    } else expect(results).not.toContain('Source navigation');
    if (mode === 'edited') expect(readFileSync(path.join(cwd, caller), 'utf8')).toContain('subtitle="Hi"');
  });

test('generated artifact searches keep all matches without unrelated source or hidden edit evidence', async () => {
  const line = 'import data from "../generated/panel-bundle.json";';
  for (const name of ['theme', 'adapter', 'screen']) put(name + '.ts', line + '\nconst unrelated = 1;');
  const reportEditEvidence = jest.fn();
  const query = { pattern: 'panel-bundle' };
  const result = await grep.execute(query, { cwd, reportEditEvidence });
  expect(result).toContain('Found 3 match(es)');
  expect(result).not.toContain('unrelated');
  expect(reportEditEvidence.mock.calls.map(([e]) => e.text)).toEqual([line, line, line]);
  expect(await grep.execute({ ...query, contextLines: 1 }, { cwd })).toContain('unrelated');
  put('feature.ts', 'const name = "panel-bundle";\nconst important = true;');
  expect(await grep.execute(query, { cwd })).toContain('important');
});

test('a generated dependency detour returns the exact resident caller and optional input across tools', async () => {
  const artifact = 'generated/widget.json';
  const caller = 'pages/item.tsx';
  const files = [caller, 'ui/Card.tsx', 'ui/Card.types.ts', 'ui/bridge.ts', artifact, artifact, artifact, artifact, '**/widget*'];
  put(caller, 'import { Card } from "../ui/Card";\nexport const Item = () => <Card name="A" />;');
  put('ui/Card.tsx', 'import { payload } from "./bridge";\nimport type { Options } from "./Card.types";\n' +
    'export function Card(p: Options) { return <div>{payload}{p.name}{p.subtitle}</div> }');
  put('ui/Card.types.ts', 'export interface Options { name: string; subtitle?: string }');
  put('ui/bridge.ts', 'import widget from "../generated/widget.json"; export const payload = widget.body;');
  put(artifact, JSON.stringify({ body: 'bundle'.repeat(16000) + ' '.repeat(100) + '(0,m.jsx)("div",{className:"subtitle",children:item.subtitle||"No title"})' + ' '.repeat(2_200_000) }));
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', ['add', '.'], { cwd });
  let step = 0;
  const tools = new ToolRegistry();
  tools.register(read);
  tools.register(grep);
  tools.register(glob);
  tools.register(createBashTool(governor));
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat() {
    const file = files.shift();
    if (file) {
      const search = step === 5;
      const shell = step === 6 || step === 7;
      const wildcard = step === 8;
      yield { type: 'tool_call', id: String(++step), name: shell ? 'BashTool' : wildcard ? 'GlobTool' : search ? 'GrepTool' : 'ReadFileTool',
        args: JSON.stringify(shell ? { command: 'cat ' + file + ' | head -' + step } : wildcard ? { pattern: file } : search ? { path: file, pattern: 'bundle' } : { path: file }) };
    } else yield { type: 'token', text: 'Done.' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const _ of loop.execute([{ role: 'user', content: 'Make the card friendlier' }], 'sys', { maxIterations: 10 }, { cwd })) { /* drain */ }
  const results = loop.messages.filter(m => m.role === 'tool').map(m => m.content);
  expect(results).toHaveLength(9);
  expect(results[4]).toContain('item.subtitle||');
  expect(results[4]).toContain('subtitle → <div> text child, fallback "No title"');
  expect(results[4]?.length).toBeLessThan(1000);
  expect(results[7]).toContain('Options declares subtitle?: string');
  expect(results.at(-1)).toContain(artifact);
  for (const result of results.slice(-6)) {
    expect(result).toContain('pages/item.tsx:2');
    expect(result).toContain('subtitle?: string');
    expect(result).not.toContain('bundlebundle');
  }
});

test('routine edits can finish on the diff and keep requested checks available without overstating a pipeline', async () => {
  put('a.txt', 'old text');
  put('verify.test.cjs', 'const assert = require("node:assert"); assert.equal(1, 1);');
  const tools = new ToolRegistry();
  tools.register(read);
  tools.register(createEditFileTool(governor));
  tools.register(createBashTool(governor));
  const calls = [
    ['ReadFileTool', { path: 'a.txt' }],
    ['EditFileTool', { path: 'a.txt', oldString: 'old text', newString: 'new text' }],
    ['BashTool', { command: 'node --test verify.test.cjs | head' }],
    ['BashTool', { command: 'node --test verify.test.cjs' }],
  ] as const;
  let step = 0;
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat() {
    const call = calls[step++];
    if (call) yield { type: 'tool_call', id: String(step), name: call[0], args: JSON.stringify(call[1]) };
    else yield { type: 'token', text: 'Finished' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const _ of loop.execute([{ role: 'user', content: 'Update the text and run the check' }], 'sys', {}, { cwd })) { /* drain */ }
  const results = loop.messages.filter(m => m.role === 'tool').map(m => m.content);
  expect(results).toHaveLength(4);
  expect(results[1]).toContain('new text');
  expect(results[1]).not.toContain('finish with the limits');
  expect(results[2]).not.toContain('finish here');
  expect(results[3]).not.toContain('finish here');
});

test.each(['recover', 'external change', 'released'] as const)(
  'a compacted caller is bounded, revision-bound and usable as exact evidence (%s)', async mode => {
    const { ContextManager } = await import('../memory/context.manager');
    const caller = 'routes/detail.tsx';
    const original = '<Panel title="Title" />';
    const location = put(caller, 'import { Panel } from "../ui/Panel";\n' +
      '/* large-unrelated-section */\nexport const Detail = () => <><h1>{ready ? "Local title" : title}</h1>' + original + '</>;');
    put('ui/Panel.tsx', 'import type { Options } from "./Options";\n' +
      'export function Panel(input: Options) { return <div>Fallback message{input.title}{input.subtitle}</div> }');
    put('ui/Options.ts', 'export interface Options { title: string; subtitle?: string }');
    const tools = new ToolRegistry();
    tools.register(read);
    tools.register(createEditFileTool(governor));
    const paths = [caller, 'ui/Panel.tsx', 'ui/Options.ts', caller, 'related.ts', 'another.ts', 'last.ts'];
    for (const name of paths.slice(4)) put(name, 'export const label = 42;');
    let step = 0;
    let restored = '';
    const llm = { userModel: 'fixture', applyConfig() {}, async *chat(messages: Message[]) {
      if (step < paths.length) {
        const file = paths[step];
        const args = step === 3 ? { path: file, startLine: 1, endLine: 1 } : { path: file };
        yield { type: 'tool_call', id: String(++step), name: 'ReadFileTool', args: JSON.stringify(args) };
      } else if (step++ === paths.length) {
        restored = String(messages.at(-1)?.content);
        if (mode === 'recover') yield { type: 'tool_call', id: 'edit', name: 'EditFileTool',
          args: JSON.stringify({ path: caller, oldString: original, newString: '<Panel title="Title" subtitle="Hi" />' }) };
        else yield { type: 'token', text: 'Done.' };
      } else yield { type: 'token', text: 'Done.' };
      yield { type: 'done' };
    } } as unknown as LLMProvider;
    const manager = new ContextManager(llm, 32000);
    const compact = manager.checkAndCompact.bind(manager);
    jest.spyOn(manager, 'checkAndCompact').mockImplementation(async (messages, contextMode, signal) => {
      if (step !== paths.length) return compact(messages, contextMode, signal);
      if (mode === 'external change') writeFileSync(location, 'external');
      if (mode === 'released') fileStateCache.markEvicted(location);
      return manager.reactiveCompact(messages, new Error('maximum context length exceeded'));
    });
    const loop = new AgentLoop(llm, tools, undefined, 32000, manager);
    for await (const _ of loop.execute([{ role: 'user', content: 'Show a friendly subtitle' }], 'sys', {}, { cwd })) { /* drain */ }
    expect(restored).not.toContain('large-unrelated-section');
    expect(loop.messages.some(m => m.tool_call_id === '1')).toBe(false);
    if (mode === 'recover') {
      expect(restored).toContain(original);
      expect(restored).toContain('subtitle?: string');
      expect(restored).toContain('Local title');
      expect(restored).not.toContain('Fallback message');
      expect(restored).toContain('<untrusted');
      expect(readFileSync(location, 'utf8')).toContain('subtitle="Hi"');
    } else {
      expect(restored).not.toContain(original);
      expect(readFileSync(location, 'utf8')).not.toContain('subtitle="Hi"');
    }
  });

test('a compact call site needs request headroom and only restores the active turn', async () => {
  const { ComponentNavigation } = await import('../core/component.navigation');
  const nav = new ComponentNavigation();
  const messages: Message[] = [];
  const files = [
    ['Post.tsx', 'import { Badge } from "./Badge"; export const Post = () => <Badge />;'],
    ['Badge.tsx', 'import type { Props } from "./Types"; export function Badge(p: Props) {return <span>{p.label}</span>}'],
    ['Types.ts', 'export interface Props { label?: string }'],
  ];
  for (const [name, text] of files) {
    const file = put(name, text);
    const response = await read.execute({ path: name }, { cwd });
    const notes = nav.observe(name, [{ file, hash: hashFileText(text), text }], response, messages, cwd);
    messages.push({ role: 'tool', tool_call_id: name, content: response + (notes ?? '') });
  }
  const tail: Message[] = [{ role: 'tool', tool_call_id: 'other', content: 'a useful result' }];
  expect(await nav.restore(tail, () => false)).toBe(tail);
  expect(nav.carried).toBeUndefined();
  const view = await nav.restore(tail, () => true);
  expect(view[0].content).toContain('<Badge />');
  expect(tail[0].content).toBe('a useful result');
  expect(nav.carried?.text).toBe('<Badge />');
  nav.clear();
  expect(await nav.restore(tail, () => true)).toBe(tail);
  expect(nav.carried).toBeUndefined();
});

test('a broken JSX literal is corrected once before approval, history and the exact write', async () => {
  const oldString = '<Panel title="Read" />';
  const file = put('Card.tsx', 'export const Card = () => ' + oldString + ';\n');
  const newString = '<Panel title="Try \\"quoted words\\"" />';
  const fixed = '<Panel title="Try &quot;quoted words&quot;" />';
  const approveTaskExecution = jest.fn(async () => {});
  const tools = new ToolRegistry();
  tools.register(read);
  tools.register(createEditFileTool({ approveTaskExecution } as unknown as IGovernor));
  const calls = [['ReadFileTool', { path: 'Card.tsx' }], ['EditFileTool', { path: 'Card.tsx', oldString, newString }]];
  let step = 0;
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat() {
    const call = calls[step++];
    if (call) yield { type: 'tool_call', id: String(step), name: call[0], args: JSON.stringify(call[1]) };
    else yield { type: 'token', text: 'Done.' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const _ of loop.execute([{ role: 'user', content: 'Change the title' }], 'sys', {}, { cwd })) { /* drain */ }
  expect(approveTaskExecution).toHaveBeenCalledTimes(1);
  expect(approveTaskExecution).toHaveBeenCalledWith('FILE_WRITE', expect.objectContaining({ oldString, newString: fixed }));
  expect(readFileSync(file, 'utf8')).toContain(fixed);
  const edit = loop.messages.flatMap(m => m.tool_calls ?? []).find(c => c.function.name === 'EditFileTool');
  expect(JSON.parse(edit!.function.arguments).newString).toBe(fixed);
});

test('JSX repair leaves partial evidence, valid code, ambiguous anchors and additional errors alone', () => {
  const original = '<Item />';
  const text = 'const x = ' + original + ';';
  const args = { path: 'Item.tsx', oldString: original, newString: '<Item label="A \\"word\\"" />' };
  const evidence = (source: string) => [[{ text: source, hash: hashFileText(source), file: path.join(cwd, args.path) }]];
  expect(jsxReplacement(args, cwd, evidence(text))).toContain('&quot;word&quot;');
  expect(jsxReplacement(args, cwd, [[{ ...evidence(text)[0][0], text: original }]])).toBeUndefined();
  expect(jsxReplacement(args, cwd, evidence(text + text))).toBeUndefined();
  expect(jsxReplacement({ ...args, newString: '<Item label={"A \\"word\\""} />' }, cwd, evidence(text))).toBeUndefined();
  expect(jsxReplacement({ ...args, newString: args.newString + '}' }, cwd, evidence(text))).toBeUndefined();
  expect(jsxReplacement({ ...args, replaceAll: true }, cwd, evidence(text))).toBeUndefined();
});

test.each(['Check the test', 'Parse `id|name|value` and verify it with `node --test fail.test.cjs`.'])(
  'numeric preview filters never mask a failing test for %s', async request => {
  const cmd = 'node --test fail.test.cjs';
  put('fail.test.cjs', 'throw new Error("intentional test failure");');
  const tools = new ToolRegistry();
  tools.register(createBashTool(governor));
  let step = 0;
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat() {
    if (!step++) yield { type: 'tool_call', id: 'check', name: 'BashTool',
      args: JSON.stringify({ command: cmd + ' 2>&1 | head -50' }) };
    else yield { type: 'token', text: 'Test failed.' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const _ of loop.execute([{ role: 'user', content: request }], 'sys', {}, { cwd })) { /* drain */ }
  const attempts = loop.messages.filter(m => m.role === 'tool');
  expect(attempts).toHaveLength(1);
  expect(attempts[0].commandResult?.exitCode).toBe(1);
  expect(attempts[0].content).toContain('intentional test failure');
  expect(attempts[0].content).not.toContain('finish here');
});

test('only a redundant current-directory prefix is removed before approval and checkpointing', () => {
  const command = 'cd /tmp/worktree && npm test';
  const cwd = '/tmp/worktree';
  expect(directCheck(command, 'repair it', cwd)).toBe('npm test');
  expect(directCheck(command + ' | tail -8', 'repair it', cwd)).toBe('npm test');
  expect(directCheck(command + ' 2>&1', 'repair it', cwd)).toBe('npm test');
  expect(directCheck('npm test 2>&1', 'repair it', cwd)).toBe('npm test');
  expect(directCheck('npm test 2>&1', 'run npm test 2>&1', cwd)).toBe('npm test 2>&1');
  for (const raw of ['npm test 2>file', 'npm test 2>&1 && false', 'npm test 2>&1 | cat', 'npm test 2>&1 >file']) {
    expect(directCheck(raw, 'repair it', cwd)).toBe(raw);
  }
  expect(directCheck(command, 'please run ' + command, cwd)).toBe(command);
  expect(directCheck(command, 'repair it', '/tmp')).toBe(command);
  for (const other of [command + ' && echo ok', command + '; false', command + ' | grep ok',
    'cd /tmp/worktree && echo hello', 'cd /tmp/worktree/sub && npm test', 'cd $HOME && npm test']) {
    expect(directCheck(other, 'repair it', cwd)).toBe(other);
  }
});

test('explicit pipes, chained commands, interactive tools and non-checks keep shell semantics', () => {
  const preview = 'npm test 2>&1 | head -50';
  expect(directCheck(preview, 'Handle a|b input and run npm test')).toBe('npm test');
  expect(directCheck(preview, 'Run npm test | grep checkout')).toBe(preview);
  expect(directCheck(preview, 'Please use npm test|head -50')).toBe(preview);
  const cmd = 'cd /tmp/worktree && npx tsc --noEmit --project mobile/tsconfig.json';
  expect(directCheck(cmd + ' 2>&1 | head -50', 'change this')).toBe(cmd);
  expect(directCheck('npm run lint | tail -n 12', 'lint')).toBe('npm run lint');
  for (const command of ['cat x | head -10', 'npm test | grep ok | head -10', 'tsc --watch | head -10',
    'echo done && npm test | tail -5', 'node --test | head -5 && echo done', 'npm run deploy | head -4',
    'cd $(pwd) && npm test | head -8', 'npm test | head -n 0', 'npx tsc | head -5 >file']) {
    expect(directCheck(command, 'change this')).toBe(command);
  }
  const exact = cmd + ' | head -50';
  expect(directCheck(exact, 'please run ' + exact)).toBe(exact);
});

test.each([
  ['jsx("span",{children:row.heading})', true],
  ['jsx(Formatted,{children:row.heading})', false],
  ['jsx("div",{children:render(row.heading)})', false],
  ['jsx("div",{dangerouslySetInnerHTML:{__html:row.heading}})', false],
  ['jsx("div",{children:row.heading.toLowerCase()})', false],
  ['jsx("div",{children:row.headingExtra})', false],
] as const)('generated string rendering evidence is limited to direct DOM children: %s', async (code, plain) => {
  const file = put('generated/view.json', JSON.stringify({ code }));
  const generatedRead = { hint: 'Observed', props: ['heading'], references: new Map() };
  const result = await read.execute({ path: file }, { cwd, generatedRead });
  expect(result.includes('text child')).toBe(plain);
});

test.each([{}, { startLine: 1, endLine: 2 }])('NVIDIA keeps the original human request once across source reads and steering (%j)', async range => {
  const { normalizeNvidiaMessages } = await import('../core/provider.quirks');
  const tools = new ToolRegistry();
  tools.register(read);
  put('invoice.ts', 'export const price = 10;\nexport const tax = 1;\nexport const total = price + tax;');
  const query = 'Give the receipt one short label.';
  const map: Message = { role: 'system', content: '[RepoMap] indexed definitions' };
  const rounds: Message[][] = [];
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat(messages: Message[]) {
    rounds.push(normalizeNvidiaMessages(messages));
    if (rounds.length === 1) {
      yield { type: 'tool_call', name: 'ReadFileTool', id: 'read', args: JSON.stringify({ path: 'invoice.ts', ...range }) };
    } else if (rounds.length === 2) {
      messages.push(map, { role: 'user', origin: 'steering', content: 'Use the existing format.' });
      yield { type: 'tool_call', name: 'ReadFileTool', id: 'absent', args: JSON.stringify({ path: 'missing.ts' }) };
    } else yield { type: 'token', text: 'Done.' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const _ of loop.execute([map, { role: 'user', origin: 'human', content: query }],
    'sys', { contextMode: 'smart', maxIterations: 4 }, { cwd })) { /* drain */ }
  expect(rounds).toHaveLength(3);
  for (const messages of rounds) expect(messages.filter(m => m.role === 'user' && m.content === query)).toHaveLength(1);
  expect(rounds[0][0].content).toContain('[RepoMap]');
  expect(rounds[1].map(m => m.role)).toEqual(['user', 'assistant', 'tool']);
  expect(rounds[1][2].content).toContain('export const price = 10;');
  expect(rounds[2][0].content).toContain('[RepoMap]');
  expect(rounds[2].filter(m => m.role === 'user').map(m => m.content)).toEqual([query, 'Use the existing format.']);
});

type TestCall = [string, object];
async function scriptedTurn(calls: (TestCall | TestCall[])[], before?: (step: number, messages: Message[]) => void) {
  const tools = new ToolRegistry();
  if (calls.some(([name]) => name === 'BashTool')) tools.register(createBashTool(governor));
  tools.register(read);
  tools.register(createEditFileTool(governor));
  tools.register(createMultiEditTool(governor));
  tools.register(createWriteFileTool(governor));
  let step = 0;
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat(messages: Message[]) {
    before?.(step, messages);
    const call = calls[step++];
    if (call) {
      const batch = (Array.isArray(call[0]) ? call : [call]) as TestCall[];
      for (const [index, [name, args]] of batch.entries())
        yield { type: 'tool_call', id: index ? step + '-' + index : String(step), name, args: JSON.stringify(args) };
    }
    else yield { type: 'token', text: 'Changes applied.' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const _ of loop.execute([{ role: 'user', content: 'Update the project' }], 'sys',
    { maxIterations: calls.length + 2 }, { cwd })) { /* drain */ }
  return loop.messages.filter(m => m.role === 'tool').map(m => String(m.content));
}

test.each(['current', 'external edit', 'compacted', 'ambiguous', 'clipped'])(
  'follow-up uses only visible exact lines of the approved revision (%s)', async mode => {
    const file = put('settings.ini', mode === 'ambiguous' ? 'port=10\nport=20\n' : 'port=10\n');
    const prefix = mode === 'clipped' ? '# filler\n'.repeat(100) : '';
    const results = await scriptedTurn([
      ['ReadFileTool', { path: 'settings.ini' }],
      ['EditFileTool', { path: 'settings.ini', oldString: 'port=10', newString: prefix + 'port=20' }],
      ['EditFileTool', { path: 'settings.ini', oldString: 'port=20', newString: 'port=30' }],
    ], (step, messages) => {
      if (step !== 2) return;
      if (mode === 'external edit') put('settings.ini', 'port=20\n# external\n');
      if (mode === 'compacted') messages.find(m => m.tool_call_id === '2')!.content = '[compacted]';
    });
    if (mode !== 'compacted') expect(results[1]).toContain('Edited settings.ini');
    const contents = readFileSync(file, 'utf8');
    if (mode === 'current') expect(contents).toBe('port=30\n');
    else {
      expect(contents).toContain('port=20');
      expect(contents).not.toContain('port=30');
      if (mode === 'external edit') expect(contents).toContain('# external');
    }
  },
);

test('successive edits to a multi-file patch cannot borrow a hunk from a different file', async () => {
  const left = put('red.txt', 'left\n');
  const right = put('blue.txt', 'right\n' + 'gap\n'.repeat(12) + 'apple\n');
  await scriptedTurn([
    ['ReadFileTool', { path: 'red.txt' }],
    ['ReadFileTool', { path: 'blue.txt', startLine: 1, endLine: 1 }],
    ['MultiEditTool', { edits: [
      { path: 'red.txt', oldString: 'left', newString: 'apple' },
      { path: 'blue.txt', oldString: 'right', newString: 'berry' },
    ] }],
    ['EditFileTool', { path: 'blue.txt', oldString: 'apple', newString: 'hidden' }],
    ['EditFileTool', { path: 'red.txt', oldString: 'apple', newString: 'plum' }],
    ['EditFileTool', { path: 'blue.txt', oldString: 'berry', newString: 'orange' }],
  ]);
  expect(readFileSync(left, 'utf8')).toBe('plum\n');
  expect(readFileSync(right, 'utf8')).toBe('orange\n' + 'gap\n'.repeat(12) + 'apple\n');
});

test.each(['caller', 'unrelated', 'rebuilt', 'released'])(
  'generated observations survive only while their own evidence is current (%s)', async mode => {
    const artifact = 'dist/report.json';
    const caller = 'pages/metrics.tsx';
    put(caller, 'import { Chart } from "../ui/Chart";\nexport const Metrics = () => <Chart />;');
    put('ui/Chart.tsx', 'import data from "../dist/report.json";\nimport type { Props } from "./types";\n' +
      'export function Chart(p: Props) { return <div>{data.body}{p.heading}</div> }');
    put('ui/types.ts', 'export interface Props { heading?: string }');
    put('other.txt', 'old');
    put(artifact, JSON.stringify({ body: ' '.repeat(70000) + 'jsx("h1",{children:p.heading||"Stats"})' }));
    execFileSync('git', ['init', '-q'], { cwd });
    execFileSync('git', ['add', '.'], { cwd });
    const results = await scriptedTurn([
      ['ReadFileTool', { path: caller }],
      ['ReadFileTool', { path: 'ui/Chart.tsx' }],
      ['ReadFileTool', { path: 'ui/types.ts' }],
      ['ReadFileTool', { path: artifact }],
      ['ReadFileTool', { path: 'other.txt' }],
      ['EditFileTool', mode === 'unrelated' ? { path: 'other.txt', oldString: 'old', newString: 'new' }
        : { path: caller, oldString: '<Chart />', newString: '<Chart heading="Report" />' }],
      ['ReadFileTool', { path: artifact, startLine: 1, endLine: 50 }],
    ], (step, messages) => {
      if (step !== 6) return;
      if (mode === 'rebuilt') put(artifact, ' '.repeat(70000) + '{}');
      if (mode === 'released') messages.find(m => m.tool_call_id === '4')!.content = '[released]';
    });
    if (mode !== 'released') expect(results[3]).toContain('heading → <h1> text child');
    expect(results[5]).toContain('Edited ');
    const last = results.at(-1)!;
    if (mode === 'unrelated' || mode === 'caller') expect(last).toContain('heading → <h1> text child');
    else expect(last).not.toContain('Stats');
    if (mode !== 'unrelated') expect(last).not.toContain('omits it');
    expect(last.length).toBeLessThan(1200);
  },
);

test.each(['visible', 'partial', 'lost read', 'lost patch', 'external'])(
  'a distant edit needs the entire visible chain of exact revisions (%s)', async mode => {
    const path = 'example.ini';
    const source = 'first=0\n' + '# filler\n'.repeat(28) + 'last=0\n';
    const file = put(path, source);
    const results = await scriptedTurn([
      ['ReadFileTool', { path, ...(mode === 'partial' ? { startLine: 1, endLine: 1 } : {}) }],
      ['EditFileTool', { path, oldString: 'first=0', newString: 'first=1' }],
      ['EditFileTool', { path, oldString: 'first=1', newString: 'first=2' }],
      ['EditFileTool', { path, oldString: 'last=0', newString: 'last=1' }],
    ], (step, messages) => {
      if (step !== 3) return;
      if (mode === 'external') put(path, source.replace('first=0', 'first=2') + '# external\n');
      if (mode.startsWith('lost')) messages.find(m => m.tool_call_id === (mode === 'lost read' ? '1' : '2'))!.content = '[released]';
    });
    expect(results[2]).toContain('Edited ');
    const updated = source.replace('first=0', 'first=2');
    expect(readFileSync(file, 'utf8')).toBe(mode === 'visible' ? updated.replace('last=0', 'last=1')
      : updated + (mode === 'external' ? '# external\n' : ''));
  },
);

test.each(['resident', 'changed', 'archived'])('nested source reads reuse only visible same-revision lines (%s)', async mode => {
  const rows = Array.from({ length: 50 }, (_, index) => 'export const value' + index + ' = ' + index + ';');
  const file = put('values.ts', rows.join('\n'));
  const results = await scriptedTurn([
    ['ReadFileTool', { path: 'values.ts', startLine: 1, endLine: 45 }],
    ['ReadFileTool', { path: 'values.ts', startLine: 5, endLine: 36 }],
    ['EditFileTool', { path: 'values.ts', oldString: rows[10], newString: 'export const value10 = 55;' }],
  ], (step, messages) => {
    if (step !== 1) return;
    if (mode === 'changed') put('values.ts', rows.join('\n') + '\n// external edit');
    if (mode === 'archived') messages.find(m => m.tool_call_id === '1')!.content = '[tool result cleared to save context]';
  });
  if (mode === 'resident') expect(results[1]).not.toContain(rows[10]);
  else expect(results[1]).toContain(rows[10]);
  expect(readFileSync(file, 'utf8')).toContain('value10 = 55');
});

test('a retained tool id alone cannot authorize an edit after the source body was cleared', async () => {
  const file = put('values.ts', 'export const answer = 6;');
  await scriptedTurn([
    ['ReadFileTool', { path: 'values.ts' }],
    ['EditFileTool', { path: 'values.ts', oldString: 'answer = 6', newString: 'answer = 7' }],
  ], (step, messages) => {
    if (step === 1) messages.find(m => m.tool_call_id === '1')!.content = '[tool result cleared to save context]';
  });
  expect(readFileSync(file, 'utf8')).toBe('export const answer = 6;');
});

test('long runs release compacted source buffers and edits whose underlying reads are gone', () => {
  const run = new RunState({} as LLMProvider, 100);
  const history: Message[] = Array.from({ length: 64 }, (_, i) => {
    const id = String(i);
    const text = id.padEnd(128 * 1024, 'x');
    const hash = hashFileText(text);
    run.editEvidence.set(id, [{ file: id, text, hash, resultHash: hash }]);
    return { role: 'tool', tool_call_id: id, content: text };
  });
  const retained = () => Array.from(run.editEvidence.values()).flat().reduce((sum, e) => sum + e.text.length, 0);
  run.pruneEditEvidence(history);
  expect(retained()).toBe(8 * 1024 * 1024);
  run.editEvidence.get('62')![0].lineage = [{ id: '0', hash: run.editEvidence.get('0')![0].hash }];
  history[61].content = 'archived';
  run.pruneEditEvidence(history.slice(-3));
  expect([...run.editEvidence.keys()]).toEqual(['63']);
  expect(retained()).toBe(128 * 1024);
});

test('120 replay-heavy tool rounds preserve the original request and newest read without auxiliary calls', async () => {
  const tools = new ToolRegistry();
  tools.register(read);
  const question = 'Inspect the exported constants in this fixture.';
  const count = 120;
  for (let i = 0; i < count; i++) {
    put('module' + i + '.ts', `export const number${i} = ${i};\nexport const entry${i} = "${'fixture '.repeat(200)}";\n`);
  }
  let rounds = 0, summaries = 0;
  const missing: number[] = [];
  const provider: LLMProvider & { maxTokens: number } = {
    maxTokens: 500,
    async *chat(messages, options) {
      if (options.system === undefined) {
        summaries++;
        yield { type: 'token', text: 'Earlier modules read.' };
        return;
      }
      const current = rounds++;
      const last = current - 1;
      const calls = messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []);
      const results = messages.filter(m => m.role === 'tool');
      if (!messages.some(m => m.role === 'user' && m.content === question) ||
          calls.length !== results.length || results.some((m, i) => m.tool_call_id !== calls[i]) ||
          (current && !String(results.at(-1)?.content).includes(`export const number${last} = ${last};`))) missing.push(current);
      if (current < count) {
        yield { type: 'thinking', replay: true, text: 'fixture '.repeat(400) };
        yield { type: 'tool_call', id: 'read-' + current, name: 'ReadFileTool', args: JSON.stringify({ path: 'module' + current + '.ts' }) };
      } else yield { type: 'token', text: 'Read all 120 numbered modules.' };
      yield { type: 'done' };
    },
  };
  const loop = new AgentLoop(provider, tools, undefined, 4000);
  let answer = '';
  for await (const part of loop.execute([{ role: 'user', origin: 'human', content: question }], 'sys',
    { maxIterations: count + 2, skipRepoMap: true }, { cwd })) answer += part;
  expect(answer).toContain('Read all 120 numbered modules.');
  expect({ rounds, summaries, missing }).toEqual({ rounds: 121, summaries: 0, missing: [] });
});

test('a visible patch does not suppress inspection of the new line numbers', async () => {
  const rows = Array.from({ length: 50 }, (_, i) => 'export const item' + i + ' = ' + i + ';');
  put('items.ts', rows.join('\n'));
  const results = await scriptedTurn([
    ['ReadFileTool', { path: 'items.ts' }],
    ['EditFileTool', { path: 'items.ts', oldString: rows[8], newString: 'export const item8 = 42;' }],
    ['ReadFileTool', { path: 'items.ts', startLine: 5, endLine: 38 }],
    ['ReadFileTool', { path: 'items.ts', startLine: 6, endLine: 36 }],
  ]);
  expect(results[2]).toContain('9: export const item8 = 42;');
  expect(results[3]).toContain('visible in the earlier numbered excerpt');
});

test.each(['visible', 'arguments removed', 'receipt removed', 'external edit'])(
  'a follow-up patch requires both halves of a confirmed write and its exact revision (%s)', async mode => {
    const content = 'const value = 1;\n' + '// source\n'.repeat(500);
    const file = path.join(cwd, 'created.ts');
    const results = await scriptedTurn([
      ['WriteFileTool', { path: 'created.ts', content }],
      ['EditFileTool', { path: 'created.ts', oldString: 'value = 1', newString: 'value = 2' }],
    ], (step, messages) => {
      if (step !== 1) return;
      expect(messages.find(m => m.tool_call_id === '1')?.content).toContain('Created');
      if (mode === 'arguments removed') messages.find(m => m.tool_calls?.length)!.tool_calls![0].function.arguments = '{}';
      if (mode === 'receipt removed') messages.find(m => m.tool_call_id === '1')!.content = '[cleared]';
      if (mode === 'external edit') writeFileSync(file, content + '// external');
    });
    expect(results[1]).toContain(mode === 'visible' ? 'Edited' : mode === 'external edit' ? 'revision changed' : 'oldString needs an exact excerpt');
    expect(readFileSync(file, 'utf8')).toBe(mode === 'visible' ? content.replace('value = 1', 'value = 2')
      : mode === 'external edit' ? content + '// external' : content);
  },
);

test.each(['visible', 'arguments removed', 'receipt removed', 'diff removed', 'external edit'])(
  'distant patches on a new file require the original write and all intervening diffs (%s)', async mode => {
    const file = path.join(cwd, 'example.txt');
    const content = ['first', ...Array(20).fill('padding'), 'middle', ...Array(20).fill('padding'), 'last'].join('\n');
    const partial = content.replace('first', 'one').replace('middle', 'two');
    await scriptedTurn([
      ['WriteFileTool', { path: 'example.txt', content }],
      ['EditFileTool', { path: 'example.txt', oldString: 'first', newString: 'one' }],
      ['EditFileTool', { path: 'example.txt', oldString: 'middle', newString: 'two' }],
      ['EditFileTool', { path: 'example.txt', oldString: 'last', newString: 'three' }],
    ], (step, messages) => {
      if (step !== 3) return;
      expect(readFileSync(file, 'utf8')).toBe(partial);
      if (mode === 'arguments removed') messages.find(m => m.tool_calls?.length)!.tool_calls![0].function.arguments = '{}';
      if (mode === 'receipt removed') messages.find(m => m.tool_call_id === '1')!.content = '[cleared]';
      if (mode === 'diff removed') messages.find(m => m.tool_call_id === '2')!.content = '[cleared]';
      if (mode === 'external edit') writeFileSync(file, partial + '\nexternal');
    });
    expect(readFileSync(file, 'utf8')).toBe(mode === 'visible' ? partial.replace('last', 'three')
      : mode === 'external edit' ? partial + '\nexternal' : partial);
  },
);

test('checkpoint refusals follow the inspected revision and can recover with fresh evidence', async () => {
  const file = put('source.txt', 'value=0');
  const run = new RunRecorder(path.join(cwd, 'run.json'), {
    version: 1, id: 'refresh', title: 'Edit', root: cwd, status: 'running', repair: false, verify: false, steps: [],
  });
  const calls: [string, object][] = [];
  for (let i = 0; i < 5; i++) {
    const patch: [string, object] = ['EditFileTool', { path: 'source.txt', oldString: 'value=' + i, newString: 'value=' + (i + 1) }];
    calls.push(patch, patch, ['ReadFileTool', {path: 'source.txt'}], patch);
  }
  // Another application invalidates the prior receipt before each new pair of attempts.
  const results = await run.within(() => scriptedTurn(calls, step => {
    if (step % 4 === 0 && step < calls.length) writeFileSync(file, 'value=' + step / 4 + '\nexternal ' + step);
  }));
  expect(results.filter(text => text.includes('Edited source.txt'))).toHaveLength(5);
  expect(readFileSync(file, 'utf8')).toBe('value=5\nexternal 16');
});

test('discovery can rank separated words without changing exact symbol resolution', async () => {
  const { discoverNodes, resolveNodeId } = await import('../graph/node.search');
  const nodes = new Map(['formatLine', 'formatInvoice', 'formatInvoiceLine'].map(name => [name, {
    id: name, name, type: 'FUNCTION', filePath: name + '.ts',
  }]));
  const store = { getGraph: () => ({ nodes }), getNode: () => undefined } as unknown as import('../graph/models').IGraphStore;
  expect(discoverNodes(store, 'invoice format line')[0].name).toBe('formatInvoiceLine');
  expect(resolveNodeId(store, 'invoice format line')).toEqual({});
  expect(discoverNodes(store, 'formatInvoiceLine')).toHaveLength(1);
});

test('implementation retires cold discovery reads once and preserves evidence and call pairing', async () => {
  const { ContextManager } = await import('../memory/context.manager');
  const context = new ContextManager({} as LLMProvider);
  const state = new RunState({} as LLMProvider, 100);
  const messages: Message[] = [{ role: 'user', content: 'Update invoice totals' }];
  for (let i = 0; i < 12; i++) {
    const id = String(i);
    const content = (i === 1 ? 'invoice totals' : 'other') + ' text'.repeat(400);
    messages.push({ role: 'assistant', tool_calls: [{ id, type: 'function',
      function: { name: 'ReadFileTool', arguments: JSON.stringify({ path: id }) } }] });
    const result: Message = { role: 'tool', tool_call_id: id, content };
    messages.push(result);
    state.editEvidence.set(id, [{ file: id, text: content, hash: hashFileText(content), resultHash: state.resultHash(result) }]);
  }
  state.editEvidence.set('edit', [{ file: '2', hash: '', text: '', visibleDiff: 'patch' }]);
  const after = context.releaseDiscovery(messages, state.editEvidence, new Set(['3']));
  expect(after.map(m => m.tool_call_id)).toEqual(messages.map(m => m.tool_call_id));
  expect(after[2].content).toContain('tool result cleared');
  state.pruneEditEvidence(after);
  expect(state.editEvidence.has('0')).toBe(false);
  for (const id of ['1', '2', '3', '11']) expect(state.editEvidence.has(id)).toBe(true);
  expect(after[0]).toBe(messages[0]);
});

test('an unchanged full postimage need not be sent twice, but external edits must be visible', async () => {
  const tools = new ToolRegistry();
  tools.register(read);
  tools.register(createEditFileTool(governor));
  const file = 'colors.txt';
  const body = 'color example\n'.repeat(100);
  put(file, body + 'red');
  const calls = [['ReadFileTool', { path: file }],
    ['EditFileTool', { path: file, oldString: 'red', newString: 'blue' }],
    ['ReadFileTool', { path: file }], ['ReadFileTool', { path: file }]];
  let index = 0;
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat() {
    if (index === 3) put(file, body + 'green');
    const call = calls[index++];
    if (call) yield { type: 'tool_call', id: String(index), name: call[0], args: JSON.stringify(call[1]) };
    else yield { type: 'token', text: 'Finished' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const token of loop.execute([{ role: 'user', content: 'Update the colors' }], 'sys', {}, { cwd })) { expect(typeof token).toBe('string'); }
  const results = loop.messages.filter(m => m.role === 'tool').map(m => m.content);
  expect(results[1]).toContain('+blue');
  expect(results[2]).toContain('matches the visible edit');
  expect(results[3]).toContain('green');
});

test.each([false, true])('numbered reads authorize successive exact edits only on the observed revision (external change %s)', async external => {
  const tools = new ToolRegistry();
  tools.register(read);
  tools.register(createEditFileTool(governor));
  const file = 'parser.js';
  const body = 'const prefix = 1;\n' + '// another unrelated line\n'.repeat(80) + 'const suffix = 2;\n';
  put(file, body);
  const calls = [
    ['ReadFileTool', { path: file }],
    ['EditFileTool', { path: file, oldString: 'prefix = 1', newString: 'prefix = 4' }],
    ['EditFileTool', { path: file, oldString: 'suffix = 2', newString: 'suffix = 5' }],
  ];
  let index = 0;
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat() {
    if (external && index === 2) put(file, body.replace('prefix = 1', 'prefix = 8'));
    const call = calls[index++];
    if (call) yield { type: 'tool_call', id: String(index), name: call[0], args: JSON.stringify(call[1]) };
    else yield { type: 'token', text: 'Finished' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const token of loop.execute([{ role: 'user', content: 'Update parser constants' }], 'sys',
    { maxIterations: 6, onTextBoundary() {} }, { cwd })) void token;
  const results = loop.messages.filter(m => m.role === 'tool').map(m => m.content);
  expect(results[0]).toContain('1: const prefix = 1;');
  expect(results[1]).toContain('+const prefix = 4;');
  if (external) expect(results[2]).toContain('revision changed');
  else expect(results[2]).toContain('+const suffix = 5;');
});

test('running out of continuations with work still open cannot yield a completed turn', async () => {
  const { createTodoWriteTool, clearActiveTodos } = await import('../tools/implementations/todo.tool');
  const tools = new ToolRegistry();
  tools.register(createTodoWriteTool(governor));
  let first = true;
  const llm = { userModel: 'fixture', applyConfig() {}, async *chat() {
    if (first) {
      first = false;
      yield { type: 'tool_call', id: 'plan', name: 'TodoWriteTool',
        args: JSON.stringify({ todos: [{ content: 'Update styles', status: 'in_progress' }] }) };
    } else yield { type: 'token', text: 'All styling is complete.' };
    yield { type: 'done' };
  } } as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  const evidence = trackTurnEvidence(Date.now());
  try {
    for await (const token of loop.execute([{ role: 'user', content: 'Update styles' }], 'sys', { maxIterations: 10 }, { cwd })) {
      expect(typeof token).toBe('string');
    }
    expect(evidence.failed).toBe(true);
    expect(evidence.limited).toBe(false);
  } finally {
    evidence.dispose();
    clearActiveTodos();
  }
});

test.each(['intact', 'prefix removed', 'suffix only', 'external change'])(
  'overlapping reads share numbered lines only with visible evidence at the same revision (%s)', async mode => {
    const rows = Array.from({ length: 70 }, (_, i) => `record-${i + 1} = ${'x'.repeat(60)}`);
    const file = put('records.txt', rows.join('\n'));
    const anchor = mode === 'suffix only' ? rows[42] : rows.slice(39, 41).join('\n');
    const results = await scriptedTurn([
      ['ReadFileTool', { path: 'records.txt', startLine: 1, endLine: 40 }],
      ['ReadFileTool', { path: 'records.txt', startLine: 21, endLine: 60 }],
      ['EditFileTool', { path: 'records.txt', oldString: anchor, newString: 'corrected' }],
    ], (step, messages) => {
      if (step === 1 && mode === 'external change') put('records.txt', rows.join('\n') + '\nexternal');
      if (step === 2 && (mode === 'prefix removed' || mode === 'suffix only'))
        messages.find(m => m.tool_call_id === '1')!.content = '[compacted]';
    });
    expect(results[1]).toContain('41: ' + rows[40]);
    expect(results[1].includes('21: ' + rows[20])).toBe(mode === 'external change');
    const disk = rows.join('\n') + (mode === 'external change' ? '\nexternal' : '');
    expect(readFileSync(file, 'utf8')).toBe(mode === 'prefix removed' ? disk : disk.replace(anchor, 'corrected'));
  },
);

test('one list-shaped selection preserves wire history, per-file approvals, ranges and exact edits', async () => {
  const allowed: string[] = [];
  const tools = new ToolRegistry();
  const authorize = { approveTaskExecution: async (_type: string, args: {path: string}) => {
    allowed.push(args.path);
  }} as unknown as IGovernor;
  tools.register(createReadFileTool(authorize));
  tools.register(createEditFileTool(governor));
  put('one.ts','const a = 1;');
  const second = put('two.ts','const b = 1;\nconst c = 3;');
  const rounds = [
    {paths:['one.ts','two.ts']},
    {paths:['two.ts'],startLine:2,endLine:2},
    {path:'two.ts',oldString:'const b = 1;',newString:'const b = 2;'},
  ];
  let i = 0;
  const llm = { userModel:'fixture', applyConfig() {}, async *chat(messages: Message[], options: any) {
    const schema = options.tools.find((t: any) => t.name === 'ReadFileTool').input_schema;
    expect(schema.required).toEqual(['paths']);
    expect(schema.properties.paths).toMatchObject({type:'array', minItems:1,maxItems:4});
    if (i === 1) {
      expect(JSON.parse(messages.at(-2)!.tool_calls![0].function.arguments)).toEqual(rounds[0]);
      expect(messages.at(-1)?.content).toContain('--- two.ts ---');
    }
    if (i === 2) expect(messages.at(-1)?.content).toContain('2: const c = 3;');
    if (i < rounds.length) {
      const id = i++;
      yield { type:'tool_call', id:String(id),name:id === 2 ? 'EditFileTool' : 'ReadFileTool',args:JSON.stringify(rounds[id]) };
    } else yield {type:'token',text:'Updated the second file.'};
    yield {type:'done'};
  }} as unknown as LLMProvider;
  const loop = new AgentLoop(llm,tools);
  for await (const token of loop.execute([{role:'user',content:'Update the second file.'}],'sys',{maxIterations:4},{cwd})) void token;
  expect(allowed.sort()).toEqual(['one.ts','two.ts','two.ts']);
  expect(readFileSync(second,'utf8')).toBe('const b = 2;\nconst c = 3;');
});

test('a bracketed README and two folder reads finish in one round with accurate activity', async () => {
  const file = put('README.md', 'readme-sentinel');
  put('apps/mobile/src/hidden.ts', 'nested-sentinel');
  put('apps/mobile/package.json', 'manifest-sentinel');
  put('packages/core/index.ts', 'nested-sentinel');
  const calls: import('../engine/events').ToolCallEntry[] = [];
  const record = (call: import('../engine/events').ToolCallEntry) => { calls.push(call); };
  engineEvents.on('tool_call_result', record);
  try {
    const [readme, mobile, packages] = await scriptedTurn([[
      ['ReadFileTool', { paths: '[' + file + ']' }],
      ['ReadFileTool', { path: 'apps/mobile' }],
      ['ReadFileTool', { path: 'packages' }],
    ]]);
    expect(readme).toContain('readme-sentinel');
    expect(mobile).toContain('apps/mobile/src/');
    expect(mobile).toContain('apps/mobile/package.json');
    expect(packages).toContain('packages/core/');
    expect(mobile + packages).not.toMatch(/hidden.ts|index.ts|sentinel/);
    expect(calls.map(c => c.status)).toEqual(['success', 'success', 'success']);
    expect(calls.find(c => c.id === '1')?.input).toBe(JSON.stringify({path:file}));
    expect(calls.find(c => c.id === '1-1')).toMatchObject({listedDirectories:['apps/mobile']});
    expect(calls.find(c => c.id === '1-2')).toMatchObject({listedDirectories:['packages']});
  } finally { engineEvents.off('tool_call_result', record); }
});

test('serialized arrays keep literal commas, ordering and the requested range', async () => {
  put('one,two', 'skip\nfirst-sentinel');
  put('three', 'skip\nsecond-sentinel');
  const [result] = await scriptedTurn([['ReadFileTool', { paths: JSON.stringify(['one,two', 'three']), startLine: 2 }]]);
  expect(result).toMatch(/first-sentinel[\s\S]*second-sentinel/);
  expect(result).not.toContain('skip');
});

test('equivalent read spellings share a parallel slot, never a range or a write barrier', async () => {
  const file = put('README.md', 'old content\nsecond');
  const results = await scriptedTurn([[
    ['ReadFileTool', {paths: '[' + file + ']'}],
    ['ReadFileTool', {path: './README.md'}],
    ['ReadFileTool', {paths: ['README.md']}],
    ['ReadFileTool', {path: 'README.md', endLine: 1}],
    ['ReadFileTool', {endLine: 1, paths: [file]}],
    ['WriteFileTool', {path: 'README.md', content: 'new content'}],
    ['ReadFileTool', {paths: [file]}],
  ]]);
  expect(results).toHaveLength(4);
  expect(results[0]).toContain('old content\nsecond');
  expect(results[1]).toContain('1: old content');
  expect(results[1]).not.toContain('second');
  expect(results[3]).toContain('new content');
});

test('the desktop projects aliases once but restores a later copy if the original leaves context', async () => {
  const text = 'a line of source\n'.repeat(50);
  const file = put('README.md', text);
  const tools = new ToolRegistry();
  tools.register(read);
  let step = 0;
  const llm = { userModel:'fixture', applyConfig() {}, async *chat(messages: Message[]) {
    if (step === 2) {
      expect(messages.find(m => m.tool_call_id === 'r0')?.content).toContain('1: a line of source');
      expect(messages.find(m => m.tool_call_id === 'r1')?.content).not.toContain('a line of source');
      messages.find(m => m.tool_call_id === 'r0')!.content = '[removed]';
    }
    if (step === 3) {
      expect(messages.find(m => m.tool_call_id === 'r1')?.content).toContain('1: a line of source');
      put('README.md', 'changed\n' + text);
    }
    if (step === 4) expect(messages.at(-1)?.content).toContain('1: changed');
    if (step < 4) yield {type:'tool_call', id:'r' + step, name:'ReadFileTool',
      args:JSON.stringify(step === 0 ? {paths:'[' + file + ']'} : {path:step === 1 ? 'README.md' : './README.md'})};
    else yield {type:'token',text:'Done.'};
    step++;
    yield {type:'done'};
  }} as unknown as LLMProvider;
  const loop = new AgentLoop(llm, tools);
  for await (const token of loop.execute([{role:'user',content:'Check the file'}], 'sys',
    {maxIterations:6, onTextBoundary() {}}, {cwd})) void token;
  expect(step).toBe(5);
  expect(loop.messages.find(m => m.tool_call_id === 'r1')?.content).toContain('1: a line of source');
});

test('folder listings stay shallow, bounded, fresh and separate from grouped file evidence', async () => {
  const file = put('README.md', 'real evidence');
  mkdirSync(path.join(cwd, 'packages'));
  const reportEditEvidence = jest.fn(), reportOutcome = jest.fn();
  const context = { cwd, reportEditEvidence, reportOutcome };
  expect(await read.execute({path:'packages'}, context)).toContain('Empty directory');
  put('packages/core/index.ts', 'child contents');
  put('packages/node_modules/ignored', 'hidden');
  const group = await read.execute({path:'packages',relatedPaths:['README.md']}, context);
  expect(group).toContain('packages/core/');
  expect(group).not.toMatch(/index.ts|child contents|node_modules/);
  expect(reportOutcome).toHaveBeenLastCalledWith(expect.objectContaining({status:'ok',listedDirectories:['packages']}));
  expect(reportEditEvidence.mock.calls).toEqual([[expect.objectContaining({file, text:'real evidence'})]]);
  for (let i = 0; i < 80; i++) put('packages/item-' + i, 'hidden');
  const listing = await read.execute({path:'packages'}, context);
  expect(listing).toContain('Partial listing');
  expect(listing.split('\n').length).toBeLessThanOrEqual(66);
  expect(listing).not.toContain('hidden');
  expect(reportEditEvidence).toHaveBeenCalledTimes(1);
  await read.execute({path:'packages', startLine:1}, context);
  expect(reportOutcome).toHaveBeenLastCalledWith(expect.objectContaining({status:'error',errorClass:'invalid_args'}));
});

test('folder reads and repaired paths cannot escape the Thread through a symlink', async () => {
  const original = process.env;
  const parent = cwd;
  const root = path.join(cwd, 'root');
  put('root/README.md', 'allowed');
  put('other/private.ts', 'outside content');
  await io.symlink(path.join(cwd, 'other'), path.join(root, 'link'));
  try {
    process.env = {...original, BIMAX_THREAD_ROOT:root};
    cwd = root;
    const [folder, file] = await scriptedTurn([['ReadFileTool',{path:'link'}], ['ReadFileTool',{paths:'[link/private.ts]'}]]);
    expect(folder).toContain('outside it');
    expect(file).toContain('outside it');
    expect(folder).not.toContain('private.ts');
    expect(file).not.toContain('outside content');
  } finally { process.env = original; cwd = parent; }
});

test('mixed read range spellings preserve both bounds and never ignore a conflict', async () => {
  put('range.txt','before-range\nonly-this-line\nafter-range\n');
  const [line, conflict] = await scriptedTurn([
    ['ReadFileTool', { paths: ['range.txt'], startLine: 2, end_line: '2' }],
    ['ReadFileTool', { path: 'range.txt', start_line: 1, startLine: 2 }],
  ]);
  expect(line).toContain('only-this-line');
  expect(line).not.toMatch(/before-range|after-range/);
  expect(conflict).toContain('Conflicting values for startLine');
  expect(conflict).not.toContain('only-this-line');
});

test.each([{paths:'[one,two]'},{paths:'[one'},{paths:'["one",2]'},{paths:'[one]',path:'one'},
  {paths:'[one]',relatedPaths:['two']},{paths:'[[one]]'},{paths:'[one\ntwo]'},{paths:'[one,]'},
  {paths:[]},{paths:['one','two'],path:'one'},{paths:['one',2]},{paths:['one','two'],startLine:0},
  {paths:['one',...Array.from({length:12},(_,i)=>String(i))]}])('invalid lists never act on a subset %j', async args => {
  put('one','private content');
  const results = await scriptedTurn([['ReadFileTool',args]]);
  expect(results).toHaveLength(1);
  expect(results[0]).not.toContain('private content');
  expect(results[0]).toMatch(/ascending|required|missing|four|at most|maximum|items/i);
});

test('grouped and individual reads share only live, exact text and retain complete original results', async () => {
  const base = 'head\n--- b ---\n' + 'a'.repeat(1200);
  const changed = base + '\ntail';
  put('a',base);
  put('b','independent');
  const seen: string[] = [];
  const results = await scriptedTurn([
    ['ReadFileTool',{path:'a'}],
    ['ReadFileTool',{path:'b',relatedPaths:['./a']}],
    ['ReadFileTool',{path:'b'}],
    ['ReadFileTool',{path:'./a'}],
    ['ReadFileTool',{path:'a',relatedPaths:['b']}],
  ], (step,messages) => {
    if (step >= 2) seen.push(String(messages.find(m => m.tool_call_id === '2')!.content));
    if (step === 2) messages.find(m => m.tool_call_id === '1')!.content = '[removed]';
    if (step === 4) put('a',changed);
    if (step === 5) expect(messages.at(-1)?.content).toContain(changed);
  });
  expect(seen[0]).toContain('independent');
  expect(seen[0]).toContain('identical read');
  expect(seen[0]).not.toContain(base);
  expect(seen[1]).toContain(base);
  expect(results[1]).toContain(base);
});

test('long discovery accounts for entire grouped reads while retaining a needed sibling', async () => {
  const { ContextManager } = await import('../memory/context.manager');
  const manager = new ContextManager({} as LLMProvider);
  const state = new RunState({} as LLMProvider, 100);
  const history: Message[] = [{role:'user',content:'Find the billing implementation'}];
  for (let i = 0; i < 16; i++) {
    const id = 'group-' + i;
    const members = ['first','other','third','last'].map(name => ({
      file:name+i, text:name.repeat(1100), hash:'fixture',
    }));
    const content = members.map(m => m.text).join('\n');
    history.push({role:'assistant', tool_calls:[{id,type:'function',function:{name:'ReadFileTool',arguments:'{}'}}]},
      {role:'tool',tool_call_id:id,content});
    state.editEvidence.set(id,members.map(m=>({...m,resultHash:state.resultHash(history.at(-1)!)})));
  }
  const after = manager.releaseDiscovery(history,state.editEvidence,new Set(['other0']),false);
  expect(after[2]).toEqual(history[2]);
  expect(after[4].content).toContain('archive:');
  expect(after.at(-1)).toEqual(history.at(-1));
  state.pruneEditEvidence(after);
  expect(state.editEvidence.size).toBeLessThan(9);
  expect(state.editEvidence.get('group-0')).toHaveLength(4);
});

test('long discovery bounds old ranges before editing and preserves the newest parallel group', async () => {
  const { ContextManager } = await import('../memory/context.manager');
  const context = new ContextManager({} as LLMProvider);
  const state = new RunState({} as LLMProvider, 100);
  const history: Message[] = [{ role: 'user', origin: 'human', content: 'Inspect the invoices.' }];
  for (let i = 0; i < 20; i += 2) {
    const ids = [String(i), String(i + 1)];
    history.push({ role: 'assistant', tool_calls: ids.map(id => ({ id, type: 'function',
      function: { name: 'ReadFileTool', arguments: '{}' } })) });
    for (const id of ids) {
      const content = id + ' repeated'.repeat(1100);
      const m: Message = { role: 'tool', tool_call_id: id, content };
      history.push(m);
      state.editEvidence.set(id, [{ file: 'report.txt', text: content, hash: 'same', resultHash: state.resultHash(m) }]);
    }
  }
  const after = context.releaseDiscovery(history, state.editEvidence, new Set(), false);
  expect(after[2].content).toContain('archive:');
  expect(after[2].content).toContain('earlier excerpts around lines 1–1');
  expect(after.slice(-3)).toEqual(history.slice(-3));
  expect(after.map(m => m.tool_call_id)).toEqual(history.map(m => m.tool_call_id));
  state.pruneEditEvidence(after);
  expect(state.editEvidence.size).toBeLessThan(10);
  expect(context.releaseDiscovery(after, state.editEvidence, new Set(), false)).toBe(after);
});

test.each(['fresh', 'drained', 'changed'])('a later full read can stand alone when the previous edit is compacted (%s)', async mode => {
  const source = 'first=0\n' + '# filler\n'.repeat(90) + 'last=0\n';
  const path = 'sample.ini';
  const file = put(path, source);
  put('other.ini', 'unrelated=true');
  const results = await scriptedTurn([
    ['ReadFileTool', { path }],
    ['EditFileTool', { path, oldString: 'first=0', newString: 'first=1' }],
    ['ReadFileTool', { path: 'other.ini' }],
    ['ReadFileTool', { path }],
    ['EditFileTool', { path, oldString: 'last=0', newString: 'last=1' }],
  ], (step, messages) => {
    if (step !== 4) return;
    for (const id of mode === 'drained' ? ['1', '2', '4'] : ['1', '2']) {
      messages.find(m => m.tool_call_id === id)!.content = '[released]';
    }
    if (mode === 'changed') put(path, source.replace('first=0', 'first=1') + '# external\n');
  });
  expect(results[4]).toContain(mode === 'fresh' ? 'Edited ' : mode === 'changed' ? 'revision changed' : 'needs an exact excerpt');
  expect(readFileSync(file, 'utf8')).toBe(source.replace('first=0', 'first=1').replace('last=0', mode === 'fresh' ? 'last=1' : 'last=0') +
    (mode === 'changed' ? '# external\n' : ''));
});

test('a complete visible replacement retires obsolete reads while partial calls and dependent excerpts retain them', async () => {
  const { ContextManager } = await import('../memory/context.manager');
  const context = new ContextManager({} as LLMProvider);
  const state = new RunState({} as LLMProvider, 100);
  const file = 'a.js';
  const content = 'let a = 2;';
  const old = 'let a = 1;' + ' // abc'.repeat(500);
  const messages: Message[] = [{role: 'user', content: 'change a'}];
  for (const [id, name, text] of [['a','ReadFileTool',old], ['b','WriteFileTool',content]]) {
    const result: Message = {role: 'tool', tool_call_id: id, content: id === 'a' ? text : 'written'};
    messages.push({role: 'assistant', tool_calls: [{id, type: 'function',
      function: {name, arguments: JSON.stringify({path: file, content: id === 'b' ? content : undefined})}}]}, result);
    state.editEvidence.set(id, [{file, text, hash: hashFileText(text), resultHash: state.resultHash(result),
      writtenPath: id === 'b' ? file : undefined}]);
  }
  const compact = () => context.releaseDiscovery(messages, state.editEvidence, new Set());
  expect(compact()[2].content).toContain('tool result cleared');
  state.editEvidence.set('c', [{file, hash: '', text: '', lineage: [{id: 'a', hash: hashFileText(old)}]}]);
  expect(compact()[2].content).toBe(old);
  state.editEvidence.delete('c');
  messages[3].tool_calls![0].function.arguments = '{}';
  expect(compact()[2].content).toBe(old);
});

test('only removes superseded annotations for the same test graph, keeping command failures and pairing', () => {
  const state = new RunState({} as LLMProvider, 100);
  const first: Message = {role: 'tool', tool_call_id: 'a', content: 'failed with static inputs'};
  const second: Message = {role: 'tool', tool_call_id: 'b', content: 'passed with static inputs'};
  const history = [first];
  state.replaceCheckScope([], first, 'A', 'failed');
  state.replaceCheckScope(history, second, 'A', 'passed');
  expect(history).toEqual([{role: 'tool', tool_call_id: 'a', content: 'failed'}]);
  history.push(second);
  state.replaceCheckScope(history, first, 'B', 'failed');
  expect(history[1]).toBe(second);
});

test('identical successful command results share a visible copy without caching execution or crossing user turns', async () => {
  const { shareCommandOutput } = await import('../context/history');
  const { fenceUntrusted } = await import('../mind/taint');
  const result = (id: string, value = 'a'): Message => ({role: 'tool', tool_call_id: id, commandResult: {exitCode: 0},
    content: fenceUntrusted('BashTool', JSON.stringify({command: id}), JSON.stringify({exitCode: 0, stdout: value.repeat(900)}))});
  const a = result('one'), b = result('two'), c = result('three', 'b');
  const original = [a,b,c];
  const projected = shareCommandOutput(original);
  expect(projected[0]).toBe(a);
  expect(projected[1].content).toContain('"sameDisplayedResultAs":"one"');
  expect(projected[1].content).toContain('<untrusted source="shell: two">');
  expect(projected[2]).toBe(c);
  expect(original[1].content).toContain('a'.repeat(900));
  expect(shareCommandOutput([b,c])[0]).toBe(b);
  expect(shareCommandOutput([a,{role: 'user', content: 'again'},b])[2]).toBe(b);
  for (const flag of [{exitCode:1}, {stale:true}, {unexercisedFiles:2}, {verificationProblem:'failed' as const}]) {
    const variant = {...b, commandResult:{exitCode:0, ...flag}};
    expect(shareCommandOutput([a,variant])[1]).toBe(variant);
  }
});

test.each([false, true])('missing related file preserves evidence for only the visible sibling revision (external change %s)', async changed => {
  const file = put('valid.txt', 'previous value\n');
  const results = await scriptedTurn([
    ['ReadFileTool', {path:'absent.txt', relatedPaths:['valid.txt']}],
    ['EditFileTool', {path:'valid.txt', oldString:'previous value', newString:'updated value'}],
  ], step => {
    if (changed && step === 1) put('valid.txt', 'previous value\nexternal edit\n');
  });
  expect(results[0]).toContain('File not found');
  expect(results[0]).toContain('previous value');
  expect(readFileSync(file, 'utf8')).toBe(changed ? 'previous value\nexternal edit\n' : 'updated value\n');
});

test('budget cleanup retains the base of a recent patch but hard overflow still revokes its authority', async () => {
  const { ContextManager } = await import('../memory/context.manager');
  const context = new ContextManager({} as LLMProvider);
  const state = new RunState({} as LLMProvider, 20);
  const messages: Message[] = [{role:'user', content:'repair'}];
  for (let i = 0; i < 10; i++) {
    const id = String(i);
    const content = 'visible source ' + id + ' text'.repeat(450);
    const result: Message = {role:'tool', tool_call_id:id, content};
    messages.push({role:'assistant', tool_calls:[{id, type:'function', function:{name:'ReadFileTool', arguments:'{}'}}]}, result);
    state.editEvidence.set(id, [{file:id, hash:hashFileText(content), text:content, resultHash:state.resultHash(result)}]);
  }
  const patch = state.editEvidence.get('9')![0];
  patch.lineage = ['0','1'].map(id => ({id, hash:state.editEvidence.get(id)![0].resultHash!}));
  const retained = context.reactiveDrain(messages, state.editEvidence).messages;
  expect(retained[2]).toBe(messages[2]);
  expect(retained[4]).toBe(messages[4]);
  expect(retained[6].content).toContain('tool result cleared');
  state.pruneEditEvidence(retained);
  expect(state.editEvidence.has('9')).toBe(true);
  state.pruneEditEvidence(context.reactiveDrain(retained).messages);
  expect(state.editEvidence.has('9')).toBe(false);
});

test('one bounded read covers every requested file with independent revision evidence', async () => {
  const paths = ['first.ts', 'second.ts'];
  for (const name of paths) put(name, 'omit\n' + name + '\nkeep\nhidden');
  const reportEditEvidence = jest.fn();
  const content = await read.execute({ path: paths[0], relatedPaths: paths.slice(1), startLine: 2, endLine: 3 }, { cwd, reportEditEvidence });
  expect(content).not.toMatch(/omit|hidden/);
  for (const name of paths) {
    expect(content).toContain('2: ' + name + '\n3: keep');
    expect(reportEditEvidence).toHaveBeenCalledWith(expect.objectContaining({
      file: path.join(cwd, name), text: name + '\nkeep', firstLine: 2, hash: hashFileText('omit\n' + name + '\nkeep\nhidden'),
    }));
  }
  const [result] = await scriptedTurn([['ReadFileTool', { paths, startLine: 2, endLine: 3 }]]);
  expect(result).toContain('2: first.ts');
  expect(result).toContain('2: second.ts');
  expect(result).not.toContain('hidden');
});

test('grouped ranges bound each excerpt, reject inverted ranges and never grant hidden text', async () => {
  put('a.ts', 'first\n' + 'x'.repeat(14000) + 'hidden');
  put('b.ts', 'second\nshort');
  const reportEditEvidence = jest.fn();
  const args = { path: 'a.ts', relatedPaths: ['b.ts'], startLine: 1, endLine: 3 };
  const context = { cwd, reportEditEvidence };
  expect(await read.execute({ ...args, endLine: 0 }, context)).toMatch(/ascending/);
  expect(reportEditEvidence).not.toHaveBeenCalled();
  const result = await read.execute(args, context);
  expect(result).toContain('2: short');
  expect(result).toContain('Preview only');
  expect(result).not.toContain('hidden');
  expect(reportEditEvidence.mock.calls[0][0].text).toBe('first\n' + 'x'.repeat(12000 - '1: first\n2: '.length));
});

test('automatic test display filters retain the producer and deadline without forcing a second call', () => {
  const command = 'timeout 600 npm test 2>&1 | grep -iE "pass|fail" | head -50';
  expect(directCheck(command, 'assess this project')).toBe('timeout 600 npm test');
  expect(directCheck(command, 'run ' + command)).toBe(command);
  expect(directCheck(command, 'filter the results')).toBe(command);
  expect(directCheck('npm test 2>&1 | grep "$(pwd)" | head -5', 'check')).toContain('$(pwd)');
});

test('wrapped check exits survive filters, redirects and a green shell without trusting printed status', async () => {
  put('test.cjs', 'console.log("EXIT CODE: 0");process.exit(7)');
  put('check.cjs', 'console.log("ok")');
  const run = async (command: string) => JSON.parse(await createBashTool(governor).execute({ command }, { cwd }));
  const fail = { command: 'node test.cjs', exitCode: 7 };
  const pass = { command: 'node check.cjs', exitCode: 0 };
  const filtered = await run('node test.cjs 2>&1 | grep -E "EXIT|unexpected" | head -50');
  expect(filtered).toMatchObject({ exitCode: 0, checks: [fail], verificationProblem: 'failed' });
  expect(filtered.stdout).toBe('EXIT CODE: 0');
  const combined = await run('node test.cjs > log 2>&1; echo "result $?"; tail -1 log; node check.cjs; echo "result $?"');
  expect(combined).toMatchObject({ exitCode: 0, checks: [fail, pass], verificationProblem: 'failed' });
  expect(combined.stdout).toBe('result 7\nEXIT CODE: 0\nok\nresult 0');
  expect(await run('node test.cjs && node check.cjs')).toMatchObject({ exitCode: 7, checks: [fail] });
  expect(await run('echo "node test.cjs; exit 0"')).not.toHaveProperty('checks');
});

test('review receives separate scoped receipts for compound checks through the agent', async () => {
  put('test.cjs', 'process.exit(7)');
  put('check.cjs', 'console.log("ok")');
  const evidence = jest.fn();
  const env = process.env;
  engineEvents.on('review_evidence', evidence);
  try {
    process.env = { ...env, BIMAX_THREAD_ROOT: cwd };
    await scriptedTurn([['BashTool', { command: 'node test.cjs; node check.cjs; echo done' }]]);
    expect(evidence.mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({ command: 'node test.cjs', ok: false, repoWide: false, workspaceRevision: expect.any(String) }),
      expect.objectContaining({ command: 'node check.cjs', ok: true, repoWide: false, workspaceRevision: expect.any(String) }),
    ]);
  } finally {
    process.env = env;
    engineEvents.off('review_evidence', evidence);
  }
});

test('local compiler previews preserve the actual runner and exit, including the portable shell case', async () => {
  const command = 'node_modules/.bin/tsc --noEmit';
  const runner = put('node_modules/.bin/tsc', '#!/bin/sh\nexit 2\n');
  await io.chmod(runner, 0o700);
  for (const status of ['$?', '${PIPESTATUS[0]}']) {
    const preview = command + ' 2>&1 | tail -25; echo "EXIT:' + status + '"';
    expect(directCheck(preview, 'assess this project')).toBe(command);
    expect(directCheck(preview, 'run ' + preview)).toBe(preview);
  }
  const shell = createBashTool(governor);
  const original = command + ' 2>&1 | tail -20; echo "EXIT:$?"';
  const receipt = { command, exitCode: 2 };
  expect(JSON.parse(await shell.execute({ command: original }, { cwd }))).toMatchObject({ exitCode: 0, checks: [receipt], verificationProblem: 'failed' });
  expect(JSON.parse(await shell.execute({ command }, { cwd }))).toMatchObject({ exitCode: 2, checks: [receipt] });
  expect(directCheck(command + ' | tail -20; echo "done"', 'check')).toContain('echo');
});

test('a suite of test scripts retains individual exits and never guesses a dynamic loop result', async () => {
  put('pkg/test/a.mjs', 'process.exit(1)');
  put('pkg/test/b.mjs', 'console.log("done")');
  const run = async (command: string) => JSON.parse(await createBashTool(governor).execute({ command }, { cwd }));
  const suite = await run('node pkg/test/a.mjs 2>&1 | tail -8; echo separator; node pkg/test/b.mjs 2>&1 | tail -6');
  expect(suite.checks).toEqual([{ command: 'node pkg/test/a.mjs', exitCode: 1 }, { command: 'node pkg/test/b.mjs', exitCode: 0 }]);
  expect(suite.verificationProblem).toBe('failed');
  const dynamic = await run('for name in a b; do node pkg/test/$name.mjs | tail -6; done');
  expect(dynamic).not.toHaveProperty('checks');
  expect(dynamic.note).toContain('earlier command may have failed');
});

test('tracing a check before a quoted diagnostic does not authorize the script', async () => {
  const { traceShellChecks, offlineProjectCheck } = await import('../tools/shell.checks');
  const command = 'npm test | tail -5; node -e "console.log(1)"';
  expect(traceShellChecks(command)?.commands).toEqual(['npm test']);
  expect(offlineProjectCheck(command)).toBe(false);
  expect(traceShellChecks(command + ' && npm run deploy')).toBeUndefined();
});

test('only a literal current-directory prefix is removed from project inspections and filtered checks', async () => {
  const { projectInvocation, offlineProjectCheck } = await import('../tools/shell.checks');
  const prefix = 'cd ' + cwd + ' && ';
  for (const command of ['npm run check 2>&1 | tail -60',
    'npm run lint 2>&1 | tail -20 && echo "=== TEST ===" && npm test 2>&1 | tail -70',
    'npm test 2>&1 | grep -Ei "pass|fail" | tail -80']) {
    expect(projectInvocation(prefix + command, cwd, 'inspect')).toBe(command);
    expect(offlineProjectCheck(command)).toBe(true);
  }
  const read = "sed -n '1,60p' scripts/test.mjs";
  expect(projectInvocation(prefix + read, cwd, 'inspect')).toBe(read);
  expect(projectInvocation(prefix + read, cwd, prefix + read)).toBe(prefix + read);
  expect(projectInvocation(prefix + read, cwd + '/other', 'inspect')).toBe(prefix + read);
  for (const other of ['npm test | tail -7 file', 'npm test && npm run deploy', 'npm test && rm f',
    'npm test | grep -E "$(touch file)"', 'npm test > file', 'npm test | tail -5; node -e "code"']) {
    expect(offlineProjectCheck(other)).toBe(false);
  }
});

test.each([false, true])('same-turn check reuse validates the live revision (external edit: %s)', async changed => {
  const env = process.env;
  try {
    process.env = { ...env, BIMAX_THREAD_ROOT: cwd };
    put('package.json', JSON.stringify({ scripts: { lint: 'echo lint-ok' } }));
    const result = await scriptedTurn([
      ['BashTool', {command: 'npm run lint'}],
      ['BashTool', {command: 'cd ' + cwd + ' && npm run lint 2>&1 | tail -10'}],
    ], step => { if (step === 1 && changed) put('changed.ts', 'export {}'); });
    expect(result[0]).toContain('lint-ok');
    expect(result[1]).toContain(changed ? 'lint-ok' : 'No new command ran');
  } finally { process.env = env; }
});

test('a shared range past one EOF keeps its siblings and grants no unseen lines', async () => {
  const reportOutcome = jest.fn(), reportEditEvidence = jest.fn();
  put('long.ts', 'one\ntwo\nthree');
  put('short.ts', 'only');
  put('huge.ts', 'x'.repeat(120000));
  const context = { cwd, compactReads: true, reportOutcome, reportEditEvidence };
  const output = await read.execute({ path: 'long.ts', relatedPaths: ['short.ts', 'huge.ts'], startLine: 3, endLine: 8 }, context);
  expect(output).toContain('3: three');
  expect(output.match(/File ends at line 1/g)).toHaveLength(2);
  expect(reportOutcome.mock.calls.some(([o]) => o.status !== 'ok')).toBe(false);
  expect(reportEditEvidence.mock.calls.map(([e]) => e.text)).toEqual(['three']);
  expect(await read.execute({ path: 'short.ts', startLine: 3 }, context)).toContain('File ends at line 1');
  expect(reportEditEvidence).toHaveBeenCalledTimes(1);
});

test('smart grouped reads use spare capacity to avoid fetching the same file twice', async () => {
  const reportEditEvidence = jest.fn();
  put('small.ts', 'small');
  put('other.ts', 'other\n'.repeat(1200) + 'last line');
  const args = { path: 'small.ts', relatedPaths: ['other.ts'] };
  const result = await read.execute(args, { cwd, compactReads: true, reportEditEvidence });
  expect(result).toContain('last line');
  expect(reportEditEvidence.mock.calls[1][0].text).toContain('last line');
  put('small.ts', 'small\n'.repeat(2100));
  const limited = await read.execute(args, { cwd, compactReads: true });
  expect(limited).not.toContain('last line');
  expect(limited).toContain('Continue at line 1001');
});

test('one report replaces repeated model-selected filters, never retries or explicit commands', () => {
  const producer = 'timeout 60 npm test';
  const filters = producer + ' 2>&1 | grep -cE "ok|pass"; echo "--- failures ---"; ' + producer + ' 2>&1 | grep -iE "error" | head -20';
  expect(directCheck(filters, 'inspect this project')).toBe(producer);
  for (const request of ['run npm test twice', 'run ' + filters, 'show the grep results', 'retry', '']) {
    expect(directCheck(filters, request)).toBe(filters);
  }
  for (const other of [filters.replace('timeout 60', 'timeout 90'), filters.replace('npm test', 'npm run lint'),
    filters.replace(';', ' ||'), filters.replace(';', ' &&'), filters + '; touch marker',
    filters.replace('head -20', 'head -20 file'), filters.replace('error', '$(id)')]) {
    expect(directCheck(other, 'inspect this project')).toBe(other);
  }
});

test('a new preview of a visible failure is not a retry, but an actual direct retry can run', async () => {
  const env = process.env;
  const root = jest.spyOn(await import('../mind/self.model'), 'mindSingletonRoot').mockReturnValue(cwd);
  const evidence = jest.fn();
  engineEvents.on('review_evidence', evidence);
  try {
    process.env = { ...env, BIMAX_THREAD_ROOT: cwd };
    put('package.json', JSON.stringify({ scripts: { lint: 'eslint .' } }));
    const runner = put('node_modules/.bin/eslint', '#!/bin/sh\necho failing; exit 7\n');
    await io.chmod(runner, 0o700);
    put('index.ts', 'export {}');
    const result = await scriptedTurn([
      ['BashTool', {command:'npm run lint'}],
      ['BashTool', {command:'npm run lint 2>&1 | tail -5'}],
      ['BashTool', {command:'npm run lint'}],
    ]);
    expect(result[0]).toContain('failing');
    expect(result[1]).toContain('No new command ran');
    expect(result[1]).toContain('previousExitCode');
    expect(result[2]).toContain('failing');
    expect(evidence.mock.calls.map(([event]) => event.ok)).toEqual([false, false]);
  } finally {
    root.mockRestore();
    process.env = env;
    engineEvents.off('review_evidence', evidence);
  }
});

test('compaction keeps a masked check failure without trusting printed command status', async () => {
  const { ContextManager } = await import('../memory/context.manager');
  const context = new ContextManager({} as LLMProvider);
  const messages: Message[] = Array.from({length: 10}, (_, i) => [
    {role:'assistant' as const, tool_calls:[{id:String(i),type:'function' as const,function:{ name:'BashTool',arguments:'{}' }}]},
    {role:'tool' as const, tool_call_id:String(i), content:'console.log("verification passed");\n'.repeat(100),
      commandResult:{exitCode:0, verificationProblem:'failed' as const}}
  ]).flat();
  const drained = context.reactiveDrain(messages).messages;
  expect(drained[1].content).toContain('"verificationProblem":"failed"');
  expect(drained[1].content).toContain('"shellExit":0');
  expect(drained[1].content).not.toContain('verification passed');
  expect(drained.at(-1)).toBe(messages.at(-1));
});

test('a changed input invalidates a previous failure preview without authorizing the changed check', async () => {
  const env = process.env;
  try {
    process.env = { ...env, BIMAX_THREAD_ROOT: cwd };
    put('package.json', JSON.stringify({ scripts: { lint: 'eslint .' } }));
    const runner = put('node_modules/.bin/eslint', '#!/bin/sh\necho failing; exit 7\n');
    await io.chmod(runner, 0o700);
    put('index.ts', 'export {}');
    const result = await scriptedTurn([
      ['BashTool', {command:'npm run lint'}],
      ['BashTool', {command:'npm run lint | tail -5'}],
    ], step => { if (step === 1) put('index.ts', 'export const changed = true'); });
    expect(result[1]).toContain('Check inputs changed');
    expect(result[1]).not.toContain('reused');
  } finally { process.env = env; }
});

test('grouped reads accept either bound alone and retain only the displayed lines', async () => {
  put('a.ts', 'one\ntwo\nthree');
  put('b.ts', 'four\nfive');
  const reportEditEvidence = jest.fn();
  const args = { path: 'a.ts', relatedPaths: ['b.ts'] };
  const ctx = { cwd, reportEditEvidence };
  const head = await read.execute({ ...args, endLine: 1 }, ctx);
  expect(head).toContain('1: four');
  expect(head).not.toContain('two');
  const rest = await read.execute({ ...args, startLine: 2 }, ctx);
  expect(rest).toBe('--- a.ts ---\n2: two\n3: three\n\n--- b.ts ---\n2: five');
  const [result] = await scriptedTurn([['ReadFileTool', { paths: ['a.ts','b.ts'], startLine: 2 }]]);
  expect(result).toContain(rest);
  for (const endLine of [0, 1, 2.5, null])
    expect(await read.execute({ ...args, startLine: 2, endLine }, ctx)).toContain('ascending');
  expect(reportEditEvidence.mock.calls.map(([e]) => [e.firstLine, e.text])).toEqual([
    [1, 'one'], [1, 'four'], [2, 'two\nthree'], [2, 'five'],
  ]);
  expect(await read.execute({ ...args, startLine: -1 }, ctx)).toContain('ascending');
});

test('different inspection commands can expose overlap without suppressing fresh output', async () => {
  const content = 'This line is long enough to count as a source observation.';
  put('part.txt', content + '\n' + content);
  const responses = await scriptedTurn([
    ['BashTool', { command: 'cat part.txt' }],
    ['BashTool', { command: 'head -5 part.txt' }],
  ], step => {
    if (step === 1) put('part.txt', content + '\nA new line with different contents.');
  });
  expect(responses[0]).not.toContain('longLinesSeenEarlierThisTurn');
  expect(responses[1]).toContain('A new line with different contents.');
  expect(responses[1]).toContain('"longLinesSeenEarlierThisTurn":{"repeated":1,"distinct":2}');
  expect(new RunState({} as LLMProvider, 100).inspectionOverlap(content)).toBeUndefined();
});

test('grouped numbered rereads reference a visible range only on the same revision and offsets', async () => {
  const row = 'visible'.repeat(80);
  put('a', 'top\n' + row + '\nend');
  put('b', 'first\nnew sibling\nlast');
  const observed: string[] = [];
  const group: [string, object] = ['ReadFileTool',{path:'a',relatedPaths:['b'],startLine:2,endLine:2}];
  const results = await scriptedTurn([
    ['ReadFileTool',{path:'a',startLine:1,endLine:3}], group, group, group,
  ], (step,messages) => {
    if (step >= 2) observed.push(String(messages.at(-1)?.content));
    if (step === 2) put('a','different\n' + row + '\nend');
    if (step === 3) messages.find(m => m.tool_call_id === '3')!.content = '[removed]';
  });
  expect(observed[0]).toContain('Lines 2–2 unchanged');
  expect(observed[0]).toContain('2: new sibling');
  expect(observed[0]).not.toContain(row);
  expect(observed[1]).toContain(row);
  expect(observed[2]).toContain(row);
  expect(results[1]).toContain(row);
});

test('overlap diagnostics do not duplicate identical shell output or conceal changed stderr', async () => {
  const {shareCommandOutput} = await import('../context/history');
  const {fenceUntrusted} = await import('../mind/taint');
  const result = (id: string, stderr = ''): Message => ({role:'tool', tool_call_id:id, commandResult:{exitCode:0},
    content:fenceUntrusted('BashTool', JSON.stringify({command:id}), JSON.stringify({exitCode:0, stdout:'a'.repeat(800), stderr,
      ...(id !== 'a' && {longLinesSeenEarlierThisTurn:{repeated:1,distinct:1}})}, null, id === 'a' ? 2 : undefined))});
  const [first, same, diff] = shareCommandOutput([result('a'),result('b'),result('c','changed')]);
  expect(first.content).toContain('a'.repeat(800));
  expect(same.content).toContain('"sameDisplayedResultAs":"a"');
  expect(diff.content).toContain('changed');
});

test('proactive trimming retains bounded short observations only for this request, never on overflow', async () => {
  const {ContextManager} = await import('../memory/context.manager');
  const manager = new ContextManager({} as LLMProvider);
  const short = (n:number):Message => ({role:'tool',tool_call_id:String(n),commandResult:{exitCode:0},
    content:JSON.stringify({stdout:'file'.repeat(220), exitCode:0})});
  const history:Message[] = [short(-1), {role:'user',content:'Review this project'},
    ...Array.from({length:6},(_,i)=>short(i)), {role:'assistant',content:''}, short(6)];
  const compact = (brief:boolean):Message[] => (manager as any).microCompact(history,1,undefined,undefined,brief);
  const soft = compact(true);
  expect(soft[0].content).toContain('cleared');
  expect(soft[2].content).toContain('cleared');
  expect(soft[7]).toBe(history[7]);
  expect(compact(false)[7].content).toContain('cleared');
});

test('different filters on an offline script reuse a visible failure, never a stale result or a redirected command', async () => {
  const env = process.env;
  const root = jest.spyOn(await import('../mind/self.model'), 'mindSingletonRoot').mockReturnValue(cwd);
  const producer = 'node scripts/check-ui.mjs';
  const first = producer + ' 2>&1 | tail -40';
  const again = producer + ' 2>&1 | grep -nE \'"passed"|FAIL|Error:\' | head -60';
  for (const command of [first, again]) {
    expect(directCheck(command, 'review this')).toBe(producer);
    expect(directCheck(command, 'please run ' + command)).toBe(command);
  }
  for (const command of [producer+' > output.log 2>&1', 'node scripts/update.js | tail -20',
    'node -e "require(\'fs\')" | tail -20', producer+' | tail -40; touch out'])
    expect(directCheck(command, 'review this')).toBe(command);
  try {
    process.env = {...env, BIMAX_THREAD_ROOT:cwd};
    put('scripts/check-ui.mjs', 'console.error("initial report"); process.exitCode=3;');
    const results = await scriptedTurn([
      ['BashTool',{command:first}], ['BashTool',{command:again}], ['BashTool',{command:first}]
    ], step => { if (step === 2) put('scripts/check-ui.mjs', 'console.log("fresh report");'); });
    expect(results[0]).toContain('initial report');
    expect(results[1]).toContain('"previousExitCode":3');
    // An outside change must still hit the failed-input guard.
    expect(results[2]).not.toContain('previousExitCode');
    expect(results[2]).toMatch(/confirm the check inputs|inputs changed/);
  } finally { root.mockRestore(); process.env = env; }
});

test('an absent sibling is a partial result, never an outage or a successful file read', async () => {
  const {capabilitySnapshot,resetCapabilityStatus} = await import('../core/capability.status');
  resetCapabilityStatus();
  put('present','visible content');
  const reportOutcome = jest.fn(), reportEditEvidence = jest.fn();
  const output = await read.execute({path:'present',relatedPaths:['absent']},{cwd,reportOutcome,reportEditEvidence});
  expect(output).toContain('Partial read. Missing: absent');
  expect(output).toContain('visible content');
  expect(reportOutcome).toHaveBeenCalledWith(expect.objectContaining({status:'error', errorClass:'not_found'}));
  expect(reportEditEvidence).toHaveBeenCalledTimes(1);
  expect(capabilitySnapshot().find(c => c.id==='tool:ReadFileTool')).toBeUndefined();
});

test('reacquiring an evicted observation protects only a bounded set without granting edit authority', () => {
  const state = new RunState({} as LLMProvider, 40);
  for (let i=0;i<10;i++) {
    const e = {file:String(i),hash:'rev',text:'same content',firstLine:1};
    expect(state.observeRead(e)).toBe(1);
    expect(state.observeRead({...e,hash:'other'})).toBe(1);
    expect(state.observeRead(e)).toBe(2);
  }
  expect([...state.revisitedFiles]).toEqual(['6','7','8','9']);
  expect(state.editEvidence.size).toBe(0);
});

test('single reads handle EOF without inventing content or granting edit authority', async () => {
  const reportEditEvidence = jest.fn(), reportOutcome = jest.fn();
  for (const width of [1, 1200]) {
    put('lines' + width, Array(100).fill('x'.repeat(width)).join('\n'));
    const file = 'lines' + width;
    const ctx = {cwd, reportEditEvidence, reportOutcome};
    reportEditEvidence.mockClear();
    expect(await read.execute({path:file, startLine:150},ctx)).toContain('File ends at line 100');
    expect(reportEditEvidence).not.toHaveBeenCalled();
    expect(await read.execute({path:file, startLine:99, endLine:150},ctx)).toContain('100: x');
    expect(await read.execute({path:file, startLine:150, endLine:10},ctx)).toContain('cannot be greater');
  }
});

test('a path hint is never a substitute read or edit evidence', async () => {
  put('src/code.ts','private file body');
  const reportEditEvidence = jest.fn(), reportOutcome = jest.fn();
  const result = await read.execute({path:'other/code.ts'}, {cwd,reportOutcome,reportEditEvidence,
    listedPaths: () => ['src/code.ts','another.ts']});
  expect(result).toContain('Previously listed paths: src/code.ts');
  expect(result).not.toContain('private file body');
  expect(reportEditEvidence).not.toHaveBeenCalled();
  expect(reportOutcome).toHaveBeenCalledWith(expect.objectContaining({errorClass:'not_found'}));
});

test('silent rounds summarize distinct areas and exact outcomes without repeating the call list', async () => {
  const {TurnProgress} = await import('../core/turn.progress');
  const progress = new TurnProgress();
  const reads = () => {
    for (let i = 0; i < 5; i++) progress.record({toolName:'ReadFileTool',status:'success',
      input: JSON.stringify({path:'src/session/index.ts', relatedPaths:['src/crypto/key.ts']})});
    return progress.afterRound();
  };
  expect(reads()).toContain('session and crypto');
  expect(reads()).toBeUndefined();
  for (let i = 0; i < 5; i++) progress.record({toolName:'BashTool',input:'{"command":"npm test"}',status:'error',exitCode:1});
  expect(progress.afterRound()).toContain('npm test reported exit 1');
});

test('a denied command cannot prompt twice in one turn and a new turn still requires permission', async () => {
  const { GovernorVetoError } = await import('../core/errors');
  const ask = jest.spyOn(governor, 'approveTaskExecution').mockRejectedValue(new GovernorVetoError('Action declined.'));
  try {
    const denied: [string, object] = ['BashTool', { command: 'touch denied' }];
    const output = await scriptedTurn([denied, denied, ['BashTool', { command: 'touch other' }]]);
    expect(output[1]).toContain('already declined');
    expect(ask).toHaveBeenCalledTimes(2);
    await scriptedTurn([denied]);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(existsSync(path.join(cwd, 'denied'))).toBe(false);
  } finally { ask.mockRestore(); }
});

test('search sharing requires a successful, unchanged result still visible in this turn', () => {
  const state = new RunState({} as LLMProvider, 100);
  const result = (id: string, text: string, args = '{}'): Message => {
    const m: Message = { role: 'tool', tool_call_id: id,
      content: '<untrusted source="file: code">\n' + text.repeat(400) + '\n</untrusted>' };
    state.rememberSearch(m, 'GrepTool', args);
    return m;
  };
  const first = result('1', 'A');
  const second = result('2', 'A');
  const pair = [first, second];
  const view = state.shareReadOutput(pair);
  expect(view[1].content).toContain('Same search results');
  expect(view[1].content).toContain('</untrusted>');
  expect(second.content).toEqual(first.content);
  const changed = result('3', 'B');
  for (const history of [[second], [first, changed], [first, changed, second],
    [first, result('4', 'A', '{"path":"elsewhere"}')],
    [first, { role: 'user' as const, content: 'Look again' }, second]]) {
    expect(state.shareReadOutput(history)).toBe(history);
  }
  state.editEvidence.set('5', [{ file: 'source', text: 'A', hash: 'new-revision' }]);
  const fresh = [first, result('5', 'A')];
  expect(state.shareReadOutput(fresh)).toBe(fresh);
  first.content = '[archived]';
  expect(state.shareReadOutput(pair)).toBe(pair);
});

test.each(['disjoint', 'introduced', 'compacted', 'ambiguous', 'external'])(
  'same-response edits reuse only untouched, previously visible source (%s)', async mode => {
    const file = put('settings.ini', 'left=red\nright=blue\nbottom=gray\n');
    const edit = (oldString: string, newString: string): TestCall => ['EditFileTool', { path: file, oldString, newString }];
    const afterEdit = (entry: { toolName: string }) => {
      if (mode === 'external' && entry.toolName === 'EditFileTool' && !readFileSync(file, 'utf8').includes('external'))
        writeFileSync(file, readFileSync(file, 'utf8') + 'external\n');
    };
    engineEvents.on('tool_call_result', afterEdit);
    try {
      const next = mode === 'ambiguous' ? 'right=blue' : 'left=green';
      const results = await scriptedTurn([
        ['ReadFileTool', { path: file }],
        [edit('left=red', next), edit(mode === 'introduced' ? next : 'right=blue', 'right=orange'),
          edit('bottom=gray', 'bottom=purple')],
      ], (step, messages) => {
        if (mode === 'compacted' && step === 1) messages.find(m => m.tool_call_id === '1')!.content = '[pruned]';
      });
      const disk = readFileSync(file, 'utf8');
      expect(results.length).toBeGreaterThanOrEqual(3);
      expect(disk.includes('right=orange')).toBe(mode === 'disjoint');
      if (mode === 'disjoint') expect(disk).toBe('left=green\nright=orange\nbottom=purple\n');
      if (mode === 'compacted') expect(disk).toContain('left=red');
      if (mode === 'external') expect(disk).toContain('external');
    } finally { engineEvents.off('tool_call_result', afterEdit); }
  });

test.each([true, false])('one response shares overlapping numbered reads in request order (forward: %s)', async forward => {
  const rows = Array.from({ length: 80 }, (_, i) => 'record ' + i + ' ' + 'content'.repeat(7));
  const file = put('lines.txt', rows.join('\n'));
  const readRange = (startLine: number): TestCall => ['ReadFileTool', { path: file, startLine, endLine: startLine + 39 }];
  const anchor = rows.slice(forward ? 38 : 18, forward ? 42 : 22).join('\n');
  const results = await scriptedTurn([
    [readRange(forward ? 1 : 21), readRange(forward ? 21 : 1)],
    ['EditFileTool', { path: file, oldString: anchor, newString: 'crossed' }],
  ]);
  expect(results[0]).toContain(rows[25]);
  expect(results[1]).not.toContain(rows[25]);
  expect(results[1]).toContain(rows[forward ? 52 : 5]);
  expect(readFileSync(file, 'utf8')).toBe(rows.join('\n').replace(anchor, 'crossed'));
});

test('foreground checks with display-only shell status decorations keep one producer identity', () => {
  for (const producer of ['npm test', 'pnpm run lint', 'node --test verification.cjs']) {
    for (const suffix of [' 2>&1 | tail -40; echo "=== result: ${PIPESTATUS[0]} ==="',
      '; echo "exit code: $?"', ' 2>&1 | grep -E "^(ok|not ok)"; echo "status=$?"',
      ' | tail -n 12; echo $?', ' 2>&1 | grep -E "FAIL|ERROR"']) {
      const command = producer + suffix;
      expect(directCheck(command, 'Check the change')).toBe(producer);
      expect(directCheck(command, 'Run ' + command)).toBe(command);
    }
  }
  for (const command of ['npm test; echo "status $?"; false', 'npm test; echo "$(pwd) $?"',
    'npm test; echo "$?" > log', 'npm test | tail -5; echo "$HOME $?"', 'npm test && echo "$?"',
    'npm test; echo "status $?"; node --test other.cjs', 'npm test; echo "done"', 'npm test 2>&1 | grep -E "x" file']) {
    expect(directCheck(command, 'Check the change')).toBe(command);
  }
});

test('a wrapped exit cannot settle an explicit request without its own matching receipt', () => {
  const evidence = trackTurnEvidence(Date.now(), [], 'npm test');
  try {
    engineEvents.emit('review_change', { file: 'a.ts' });
    engineEvents.emit('review_evidence', { command: 'npm test', ok: true, wrapped: true, workspaceRevision: 'v1' });
    expect(evidence.report()?.incomplete).toBe(true);
    expect(evidence.verificationContinuation()).toContain('npm test');
    engineEvents.emit('review_evidence', { command: 'npm test', ok: true, passes: 3, workspaceRevision: 'v1' });
    expect(evidence.report()).toMatchObject({ incomplete: false, text: expect.stringContaining('3 passing tests') });
  } finally { evidence.dispose(); }
});

test('six requested files share one ordered result across bounded batches', async () => {
  const paths = Array.from({length:6}, (_,i) => 'part'+i);
  paths.forEach(file => put(file, 'value-'+file));
  for (const args of [{paths}, {path:paths[0], relatedPaths:paths.slice(1)}]) {
    const results = await scriptedTurn([['ReadFileTool',args]]);
    expect(results).toHaveLength(1);
    expect(results[0].match(/value-part\d/g)).toEqual(paths.map(file => 'value-'+file));
  }
});

test('duplicate provider paths return the requested bytes once', async () => {
  put('first','first-value');
  put('second','second-value');
  const results = await scriptedTurn([['ReadFileTool',{paths:['first','second','first','./first',path.join(cwd,'second')]}]]);
  expect(results[0].match(/first-value/g)).toHaveLength(1);
  expect(results[0]).toContain('second-value');
});

test('display-only exit labels after a successful pipeline do not need a second shell action', () => {
  const label = 'npm run typecheck 2>&1 | tail -30 && echo "TYPECHECK_EXIT=$?"';
  expect(directCheck(label, 'Inspect this project')).toBe('npm run typecheck');
  expect(directCheck(label, 'Please run ' + label)).toBe(label);
  for (const other of [label + ' && git push', label + ' > file', label.replace('$?', '$(id)')])
    expect(directCheck(other, 'Inspect this project')).toBe(other);
});

test.each([480, 2600])('smart grouped previews preserve requested late identifiers and only visible edit evidence after %i rows', async rows => {
  const body = 'export const header = 1;\n' + '// some filler text\n'.repeat(rows) +
    'privateGap();\nconst queueClock = 47;\n';
  const files = ['alpha.ts', 'beta.ts'];
  files.forEach(file => put(file, body));
  const reportEditEvidence = jest.fn();
  const args = { path: files[0], relatedPaths: files.slice(1) };
  const context = { cwd, compactReads: true, reportEditEvidence, previewTerms: () => previewTerms('Find queueClock') };
  const plain = String(await read.execute(args, { cwd, compactReads: true }));
  const shown = String(await read.execute(args, context));
  expect(shown.length).toBeLessThanOrEqual(plain.length);
  expect(shown.match(/queueClock/g)).toHaveLength(2);
  expect(shown).not.toContain('privateGap');
  expect(reportEditEvidence).toHaveBeenCalledTimes(4);
  for (const [piece] of reportEditEvidence.mock.calls) {
    expect(shown).toContain(piece.text);
    expect(piece.text).not.toContain('privateGap');
    expect(body.split('\n').slice(piece.firstLine - 1).join('\n').startsWith(piece.text)).toBe(true);
  }
  expect(await read.execute({ ...args, startLine: 1, endLine: 2 }, context)).not.toContain('queueClock');
});

test('a root import miss exposes in-scope subpaths separately without authorizing edits', async () => {
  put('src/a.ts', 'export { a } from "@vendor/pkg/api";');
  put('src/b.ts', "const x = require('@vendor/pkg/node');");
  put('src/c.ts', 'import z from "@vendor/pkg-other/internal";');
  put('other/x.ts', 'import z from "@vendor/pkg/private";');
  const reportEditEvidence = jest.fn();
  const q = {pattern: `from ["']@vendor/pkg["']|require\\(["']@vendor/pkg["']\\)`, glob:'src/*.ts'};
  const result = await grep.execute(q,{cwd,reportEditEvidence});
  expect(result).toContain('No matches');
  expect(result).toContain('src/a.ts:1:from "@vendor/pkg/api"');
  expect(result).toContain("src/b.ts:1:require('@vendor/pkg/node'");
  expect(result).not.toMatch(/pkg-other|private/);
  expect(reportEditEvidence).not.toHaveBeenCalled();
  expect(await grep.execute({...q,outputMode:'count'},{cwd})).not.toContain('subpath');
  expect(await grep.execute(q,{cwd,workflowEvidence:new WorkflowEvidence()})).not.toContain('subpath');
  put('src/exact.ts', 'import z from "@vendor/pkg";');
  expect(await grep.execute(q,{cwd})).not.toContain('subpath');
});
