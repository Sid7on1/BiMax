import { mkdtemp, realpath, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentLoop, type AgentLoopOptions } from '../core/agent.loop';
import { singleFileEdit } from '../core/focused.repair';
import type { IGovernor } from '../core/interfaces';
import type { LLMProvider, Message } from '../core/llm.provider';
import { clearSteer, pushSteer } from '../core/steering';
import { createReadFileTool } from '../tools/implementations/file.tool';
import { createEditFileTool } from '../tools/implementations/edit.tool';
import { ToolRegistry } from '../tools/tool.registry';

const request = 'In clock.ts, fix the initial tick. Edit only that file, using the file tools. Do not use shell commands or run tests.';
const source = 'export const firstTick = 0;\n';
const change = { name: 'EditFileTool', args: { path: 'clock.ts', oldString: 'firstTick = 0', newString: 'firstTick = 1' } };
let cwd: string;
beforeEach(async () => {
  cwd = await realpath(await mkdtemp(path.join(tmpdir(), 'scoped-edit-')));
  await writeFile(path.join(cwd, 'clock.ts'), source);
  await writeFile(path.join(cwd, 'other.ts'), source);
});
afterEach(async () => {
  clearSteer();
  await rm(cwd, { recursive: true, force: true });
});

test('requires unambiguous scope, no checks and an existing, small, local source file', async () => {
  expect(singleFileEdit(request, cwd)).toBe('clock.ts');
  expect(singleFileEdit('Update only `clock.ts` to start at 1. No shell, no tests.', cwd)).toBe('clock.ts');
  await symlink(path.join(cwd, 'clock.ts'), path.join(cwd, 'alias.ts'));
  for (const file of ['../clock.ts', '/clock.ts', 'alias.ts', 'gone.ts', '.env']) {
    expect(singleFileEdit(request.replace('clock.ts', file), cwd)).toBeUndefined();
  }
  for (const extra of [' Read other.ts too.', ' Do not open anything.', ' Use the previous conversation.']) {
    expect(singleFileEdit(request + extra, cwd)).toBeUndefined();
  }
  for (const instruction of ['Read clock.ts', 'In clock.ts, fix the initial tick and run tests.',
    'Update only clock.ts and run the full check.', 'In clock.ts, update the tick. No shell, no tests.']) {
    expect(singleFileEdit(instruction, cwd)).toBeUndefined();
  }
  await writeFile(path.join(cwd, 'clock.ts'), 'x'.repeat(13000));
  expect(singleFileEdit(request, cwd)).toBeUndefined();
});

type Action = { name: string; args: object };
async function run(actions: Action[][], opts: AgentLoopOptions = {}, history: Message[] = [], steer = false, prompt = request) {
  const approvals: string[] = [];
  const governor = { approveTaskExecution: async (type: string) => { approvals.push(type); } } as unknown as IGovernor;
  const registry = new ToolRegistry();
  registry.register(createReadFileTool(governor));
  registry.register(createEditFileTool(governor));
  const other = jest.fn(async () => 'unexpected task');
  registry.register({ name: 'TodoWriteTool', description: 'Record a task', isDestructive: false,
    isConcurrencySafe: false, schema: { type: 'object', properties: {} }, execute: other });
  const requests: { stage?: string; tools: string[]; system?: string; messages: Message[] }[] = [];
  const llm: LLMProvider = { async *chat(messages, options) {
    requests.push({ stage: options.fileEditStage, tools: options.tools?.map(tool => tool.name) ?? [], system: options.system, messages: messages.slice() });
    const calls = actions[requests.length - 1];
    if (steer && requests.length === 1) pushSteer('Instead, inspect the rest of the project.');
    if (calls) {
      for (const [i, call] of calls.entries()) yield { type: 'tool_call', id: 'call-' + requests.length + '-' + i,
        name: call.name, args: JSON.stringify(call.args) };
    } else yield { type: 'token', text: 'Result from the model.' };
    yield { type: 'done' };
  } };
  const loop = new AgentLoop(llm, registry, undefined, 64000);
  const human: Message = { role: 'user', origin: 'human', content: prompt };
  for await (const chunk of loop.execute([...history, human], 'general guidance', {
    fileEditPrompt: 'project policy', maxIterations: 6, onTextBoundary() {}, ...opts,
  }, { cwd })) void chunk;
  return { requests, approvals, other, messages: loop.messages };
}

test('an explicit inspection restriction preserves project policy and rejects unsolicited edits', async () => {
  const prompt = 'Review clock.ts and explain the value. Use only file reads.';
  const opts = { overview: { system: 'project policy', turnContext: 'folder guidance' } };
  const read = { name: 'ReadFileTool', args: { path: 'clock.ts' } };
  const { requests, messages } = await run([[read], [change]], opts, [], false, prompt);
  expect(requests[0].tools).toEqual(['ReadFileTool']);
  expect(requests[0].system).toContain('project policy');
  expect(messages.filter(m => m.role === 'tool' && m.observationFailed)).toHaveLength(1);
  expect(await readFile(path.join(cwd, 'clock.ts'), 'utf8')).toBe(source);
  const steered = await run([[read]], opts, [], true, prompt);
  expect(steered.requests[1].tools).toContain('EditFileTool');
  const mixed = await run([], opts, [], false, 'Inspect clock.ts. Use only file reads for the first step then edit it.');
  expect(mixed.requests[0].tools).toContain('EditFileTool');
});

test('one approved source read and patch suffice, without a second read, plan or task list', async () => {
  const { requests, approvals, messages } = await run([[change]]);
  expect(requests.map(r => r.tools)).toEqual([['EditFileTool'], ['EditFileTool']]);
  expect(requests[0].system).toContain('project policy');
  expect(requests[0].messages.map(m => m.role)).toEqual(['user']);
  expect(requests[0].messages[0].humanText).toBe(request);
  expect(requests[1].messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool']);
  expect(requests.map(r => r.stage)).toEqual(['edit', 'review']);
  expect(requests[1].messages[0].content).toBe(request);
  expect(requests[1].messages[1].tool_calls?.[0].id).toBe(requests[1].messages[2].tool_call_id);
  const saved = String(requests[1].messages.at(-1)?.content).split('Recorded results in order:')[0];
  expect(saved).toContain(source.replace('0', '1'));
  expect(saved).not.toContain(source);
  expect(messages[0].content).toBe(request);
  expect(messages[1].tool_calls?.[0].function.name).toBe('ReadFileTool');
  expect(requests[0].messages.at(-1)?.content).toContain(source);
  expect(requests[0].messages.at(-1)?.content).toContain('<untrusted');
  expect(requests[1].messages.at(-1)?.content).toContain('firstTick = 1');
  expect(approvals).toEqual(['TOOL_EXECUTION', 'FILE_WRITE']);
  expect(messages.filter(m => m.role === 'tool')).toHaveLength(2);
  expect(await readFile(path.join(cwd, 'clock.ts'), 'utf8')).toBe(source.replace('0', '1'));
});

test('refuses unsolicited tools, grouped paths and wrong targets even if the provider ignores the schema', async () => {
  const { messages, other } = await run([[
    { name: 'TodoWriteTool', args: {} },
    { name: 'ReadFileTool', args: { paths: ['clock.ts', 'other.ts'] } },
    { name: 'EditFileTool', args: { ...change.args, path: 'other.ts' } },
  ]]);
  expect(other).not.toHaveBeenCalled();
  expect(await readFile(path.join(cwd, 'other.ts'), 'utf8')).toBe(source);
  const failures = messages.filter(m => m.role === 'tool' && m.observationFailed);
  expect(failures).toHaveLength(3);
});

test('an unoffered read cannot repeat a saved edit, even when the provider ignores tool selection', async () => {
  const { approvals, messages, requests } = await run([[change], [{ name: 'ReadFileTool', args: { path: 'clock.ts' } }]]);
  expect(approvals).toEqual(['TOOL_EXECUTION', 'FILE_WRITE']);
  expect(messages.find(m => m.observationFailed)?.content).toContain('No read or edit tool');
  expect(requests[2].tools).toEqual([]);
  expect(requests[2].messages.at(-1)?.content).toContain('redundant request was skipped');
});

test('a failed patch makes a fresh read available and a second patch can use it', async () => {
  const { requests, messages } = await run([[{ ...change, args: { ...change.args, oldString: 'not in this file' } }],
    [{ name: 'ReadFileTool', args: { path: 'clock.ts' } }], [change]]);
  expect(requests[1].tools).toContain('ReadFileTool');
  expect(requests[1].stage).toBe('edit');
  expect(requests[2].messages.at(-1)?.observationFailed).toBeFalsy();
  expect(messages.filter(m => m.observationFailed)).toHaveLength(1);
  expect(await readFile(path.join(cwd, 'clock.ts'), 'utf8')).toBe(source.replace('0', '1'));
});

test('retains both saved diffs when a second change depends on the first', async () => {
  const next = { ...change, args: { ...change.args, oldString: 'firstTick = 1', newString: 'firstTick = 2' } };
  const { requests, messages } = await run([[change], [next]]);
  const [saved, receipts] = String(requests[2].messages.at(-1)?.content).split('Recorded results in order:');
  expect(saved).toContain(source.replace('0', '2'));
  expect(receipts.match(/Edited clock.ts/g)).toHaveLength(2);
  expect(requests[2].tools).toEqual(['EditFileTool']);
  expect(messages.some(m => m.observationFailed)).toBe(false);
  expect(await readFile(path.join(cwd, 'clock.ts'), 'utf8')).toBe(source.replace('0', '2'));
});

test('a corrected edit replaces stale source after a missing replacement without losing the rejection', async () => {
  const incomplete = { name: 'EditFileTool', args: { path: 'clock.ts', oldString: 'firstTick = 0' } };
  const { requests, messages } = await run([[incomplete], [change]]);
  expect(requests[1].messages.at(-1)?.observationFailed).toBe(true);
  expect(requests[2].messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool']);
  const [saved, receipts] = String(requests[2].messages.at(-1)?.content).split('Recorded results in order:');
  expect(saved).toContain(source.replace('0', '1'));
  expect(saved).not.toContain(source);
  expect(receipts).toContain('newString: required');
  expect(receipts).toContain('Edited clock.ts');
  expect(messages.filter(m => m.role === 'tool')).toHaveLength(3);
});

test('preserves full discovery on prior work, explicit scope, plan mode, required checks and new instructions', async () => {
  for (const options of [{ contextMode: 'full' as const }, { planMode: true }, { askForCompletionCheck: true },
    { toolNames: ['ReadFileTool'] }]) {
    const { requests } = await run([], options);
    expect(requests[0].system).toContain('general guidance');
    expect(requests[0].messages.at(-1)?.role).toBe('user');
  }
  const prior = await run([], {}, [{ role: 'user', content: 'Earlier task' }]);
  expect(prior.requests[0].system).toContain('general guidance');
  const steered = await run([], {}, [], true);
  expect(steered.requests.at(-1)?.system).toContain('general guidance');
  expect(steered.requests.at(-1)?.tools).toContain('TodoWriteTool');
});

test('a failed broad insertion proposes a unique approved line without executing a guessed patch', async () => {
  const wrong = 'export async function invented() {\n' + source;
  const attempt = { name: change.name, args: { path: 'clock.ts', oldString: wrong,
    newString: wrong.replace(source, 'const step = 1;\n' + source) } };
  const { requests, messages } = await run([[attempt]]);
  expect(messages.find(m => m.observationFailed)?.content).toContain('oldString not found');
  expect(requests[1].messages.map(m => m.role)).toEqual(['user']);
  expect(requests[1].messages[0].content).toContain('unique nearby line');
  expect(requests[1].messages[0].content).not.toContain('invented');
  expect(await readFile(path.join(cwd, 'clock.ts'), 'utf8')).toBe(source);
  await writeFile(path.join(cwd, 'clock.ts'), source.repeat(2));
  const ambiguous = await run([[attempt]]);
  expect(ambiguous.requests[1].messages.at(-1)?.observationFailed).toBe(true);
});

test('an identical replacement immediately after a save closes without a second write', async () => {
  const noop = { ...change, args: { ...change.args, oldString: change.args.newString } };
  const { requests, approvals, messages } = await run([[change], [noop]]);
  expect(approvals).toEqual(['TOOL_EXECUTION', 'FILE_WRITE']);
  expect(requests[2].tools).toEqual([]);
  expect(requests[2].messages.at(-1)?.content).toContain('firstTick = 1');
  expect(messages.filter(m => m.observationFailed)).toHaveLength(1);
});
