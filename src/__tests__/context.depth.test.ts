import { createConfigWire } from '../protocol/config.wire';
import { CONTEXT_DEPTHS } from '../context/depth';
import { workingSet } from '../context/working.set';
import { reportExcerpts } from '../context/report.evidence';
import { groupProblem, type ActivityResult } from '../protocol/tool.activity';
import { TurnProgress } from '../core/turn.progress';
import type { Message } from '../core/llm.provider';
import { createReadFileTool } from '../tools/implementations/file.tool';
import type { IGovernor } from '../core/interfaces';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ok: ActivityResult = { toolName: 'ReadFileTool', status: 'success', input: '{"path":"file.ts"}' };

test('a mixed group names just the failures, separate from blocked and recovered calls', () => {
  const error = { ...ok, status: 'error' as const };
  const group = [...Array<ActivityResult>(8).fill(ok), error];
  expect(groupProblem(group)).toBe('1 failed');
  expect(groupProblem([{ ...error, recovered: true }, ok])).toBeUndefined();
  expect(groupProblem([...group, { ...error, outcome: 'blocked' }])).toBe('1 failed · 1 not run');
  expect(groupProblem([error, { ...ok, exitCode: 1 }])).toBe('2 failed');
  expect(groupProblem([{ ...ok, exitCode: 2 }])).toBe('Exit 2');
});

test('silent rounds count new files only and prefer a real check result over file narration', () => {
  const progress = new TurnProgress();
  for (let i = 0; i < 5; i++) progress.record(ok);
  expect(progress.afterRound()).toBeUndefined();
  for (let i = 0; i < 4; i++) progress.record({ ...ok, input: JSON.stringify({ path: i + '.ts' }) });
  progress.record({ ...ok, toolName: 'BashTool', input: '{"command":"npm test"}', exitCode: 1 });
  expect(progress.afterRound()).toContain('npm test reported exit 1');
});

test('depth selection persists independently of model, permissions and provider effort', async () => {
  const config = { model: 'fixture', reasoningEffort: 'high', sandboxBash: true, contextDepth: 'medium' };
  const wire = createConfigWire({ getConfig: () => config, saveConfig: async patch => Object.assign(config, patch) });
  for (const depth of CONTEXT_DEPTHS) {
    expect(await wire.write({ contextDepth: depth })).toMatchObject({ ...config, contextDepth: depth });
  }
  await expect(wire.write({ contextDepth: 'infinite' })).rejects.toThrow();
  expect(wire.read()).toEqual({ model: 'fixture', reasoningEffort: 'high', sandboxBash: true, contextDepth: 'xhigh' });
});

test('depth preserves progressively more history and final evidence without mutating the transcript', () => {
  const messages: Message[] = [{ role: 'user', content: 'Investigate these files' }];
  for (let i = 0; i < 10; i++) {
    const path = i + '.ts';
    messages.push({ role: 'assistant', tool_calls: [{ type: 'function', id: path,
      function: { name: 'ReadFileTool', arguments: JSON.stringify({path}) } }] },
    { role: 'tool', tool_call_id: path, content: '<untrusted source="file: ' + path + '">\n' +
      'const value = true;\n'.repeat(1100) + '\n</untrusted>' });
  }
  const before = structuredClone(messages);
  for (const views of [CONTEXT_DEPTHS.map(d => workingSet(messages, d)),
    CONTEXT_DEPTHS.map(d => reportExcerpts(messages, 'value', false, d))]) {
    const sizes = views.map(v => JSON.stringify(v).length);
    expect(sizes.slice(1).every((n, i) => n > sizes[i])).toBe(true);
    expect(views[3]).toEqual(before);
  }
  expect(workingSet(messages)).toEqual(workingSet(messages, 'medium'));
  expect(reportExcerpts(messages, 'value', true, 'xhigh')).toEqual(reportExcerpts(messages, 'value', true));
  expect(messages).toEqual(before);
});

test('deeper file views use the same per-file approval path and expose more of a long source', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'bimax-depth-'));
  try {
    const content = 'hello world\n'.repeat(2500) + 'bottom';
    writeFileSync(join(cwd, 'long.ts'), content);
    const approveTaskExecution = jest.fn(async () => {});
    const reader = createReadFileTool({ approveTaskExecution } as unknown as IGovernor);
    for (const contextDepth of CONTEXT_DEPTHS) {
      const result = await reader.execute({ path: 'long.ts' }, { cwd, compactReads: true, contextDepth });
      expect(result.includes('bottom')).toBe(contextDepth === 'high' || contextDepth === 'xhigh');
    }
    expect(approveTaskExecution).toHaveBeenCalledTimes(4);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('a wrapped failed check takes precedence over both file lists and the final pipeline exit', () => {
  const progress = new TurnProgress();
  for (let i = 0; i < 4; i++) progress.record({ ...ok, input: JSON.stringify({ path: i + '.ts' }) });
  progress.record({ ...ok, toolName: 'BashTool', input: '{"command":"npm test | tail"}', exitCode: 0 },
    [{ command: 'npm test', exitCode: 2 }]);
  expect(progress.afterRound()).toBe('npm test exited with code 2.');
});
