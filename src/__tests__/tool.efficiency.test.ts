import { readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createEditFileTool } from '../tools/implementations/edit.tool';
import { RunRecorder } from '../core/run.checkpoint';
import { floorChildEnv } from '../sandbox/exec.sandbox';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { IGovernor } from '../core/interfaces';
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
import { createReadFileTool } from '../tools/implementations/file.tool';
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
  expect(reportEditEvidence).toHaveBeenLastCalledWith({ file, hash: hashFileText(replacement), text: 'const b = 100;' });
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
  expect(reportEditEvidence).toHaveBeenCalledWith({ file, hash: hashFileText(huge), text: 'second\nthird' });
  expect(await read.execute({ path: file, startLine: 4 }, { cwd })).toBe('4: ');
  expect(await read.execute({ path: file, startLine: 5 }, { cwd })).toContain('cannot be greater');
});

test('the displayed shell result keeps both ends and warns about a masked check', async () => {
  const text = 'first' + 'x'.repeat(100_000) + 'last';
  expect(commandPreview(text)).toMatch(/^first.*\n.*truncated.*\n.*last$/);
  const result = JSON.parse(await createBashTool(governor).execute({ command: 'false | head -1' }, { cwd }));
  expect(result.exitCode).toBe(0);
  expect(result.note).toContain('earlier command may have failed');
  expect(isEvidenceCommand('npm test || true')).toBe(false);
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

test('the provider sees navigation on the first importer read and only resident repeats are condensed', async () => {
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
      const original = messages.find(m => m.tool_call_id === 'read-1')!;
      original.content = '[tool result cleared to save context]';
    }
    if (round === 4) put('code.ts', text + 'const changed = true;');
    if (round < 5) {
      yield { type: 'tool_call', id: 'read-' + round, name: 'ReadFileTool',
        args: JSON.stringify({ path: round ? 'code.ts' : 'bridge.ts' }) };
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
  expect(seen[2]).toContain('identical read');
  expect(seen[3]).toContain(text);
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

test('isolated npm commands cannot wait for a registry download or use a shared cache', () => {
  const env = process.env;
  try {
    process.env = { ...env, BIMAX_ISOLATED_PROJECT: '1', BIMAX_THREAD_ROOT: path.join(cwd, 'worktree') };
    expect(floorChildEnv()).toMatchObject({ npm_config_offline: 'true', npm_config_cache: path.join(cwd, 'scratch', 'npm-cache') });
  } finally { process.env = env; }
});

test('unknown command effects end the turn without additional provider requests or replaying steps', async () => {
  const tools = new ToolRegistry();
  tools.register({ ...createBashTool(governor), execute: async () => { throw new Error('Command timed out'); } });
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
  expect(reply).toContain('Open Review');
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
      'export function Card(p: Options) { return <div>{p.name}{p.subtitle}</div> }');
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
