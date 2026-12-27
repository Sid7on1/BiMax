import { capabilitySnapshot, reportCapability, resetCapabilityStatus } from '../core/capability.status';
import { buildTool } from '../tools/tool.factory';
import { outcomeOk, type TypedOutcome } from '../tools/outcome';
import { isMainShift, shiftChecks, shiftInstructions, shiftSchema, shiftVerificationCommands } from '../core/shift.tools';
import { NODE_SHIFT_CHECK } from '../core/shift.project';
import { refusedCheckRetry } from '../core/failed.verification';
import { requestedVerificationCommands } from '../core/run.requirements';
import { createBashTool } from '../tools/implementations/bash.tool';
import type { IGovernor } from '../core/interfaces';

const env = { BIMAX_UNATTENDED: '1', BIMAX_THREAD_ROOT: '/project', BIMAX_SHIFT_BRANCH: 'bimax/night-123' };
const schema = (name: string) => ({
  name, description: 'standard',
  input_schema: { type: 'object', properties: { command: { type: 'string' }, action: { type: 'string' } } },
});

test('fixed check guidance survives a shortened display prompt only for ongoing main reviews', () => {
  const restore = jest.replaceProperty(process, 'env', { ...process.env, ...env, BIMAX_SHIFT_REVIEW: '1' });
  try {
    const query = 'Goal\n' + NODE_SHIFT_CHECK;
    expect(shiftVerificationCommands([], query)).toEqual(['node --test']);
    expect(shiftVerificationCommands(['make test'], query)).toEqual(['make test']);
    expect(shiftVerificationCommands([], query + ' && other')).toEqual([]);
    process.env.BIMAX_SUBAGENT_DEPTH = '1';
    expect(shiftVerificationCommands([], query)).toEqual([]);
    process.env.BIMAX_SUBAGENT_DEPTH = '0';
    delete process.env.BIMAX_SHIFT_REVIEW;
    expect(shiftVerificationCommands([], query)).toEqual([]);
  } finally { restore.restore(); }
});

test('shift tool guidance applies only to the assigned main checkout', () => {
  expect(isMainShift(env)).toBe(true);
  for (const override of [{ BIMAX_UNATTENDED: '0' }, { BIMAX_THREAD_ROOT: '' }, { BIMAX_SUBAGENT_DEPTH: '1' },
    { BIMAX_SHIFT_BRANCH: 'main' }, { BIMAX_SHIFT_BRANCH: '' }]) expect(isMainShift({ ...env, ...override })).toBe(false);
});

test('ongoing reviews omit integration controls and detect only actual check refusals', () => {
  const restore = jest.replaceProperty(process, 'env', { ...process.env, ...env, BIMAX_SHIFT_REVIEW: '1' });
  try {
    const actions = ['status', 'update_task', 'integrate_task', 'confirm_integration', 'finish'];
    const s = { ...schema('OutcomeTool'), input_schema: { properties: { action: { enum: actions } } } };
    expect(shiftSchema(s, false, []).input_schema.properties.action.enum).toEqual(['status', 'update_task', 'finish']);
    delete process.env.BIMAX_SHIFT_REVIEW;
    expect(shiftSchema(s, false, []).input_schema.properties.action.enum).toEqual(actions);
    expect(refusedCheckRetry('Check inputs changed since the failure. Review the changes and request a fresh check.')).toBe(true);
    expect(refusedCheckRetry('The tool stopped unexpectedly.')).toBe(false);
    expect(refusedCheckRetry('Check inputs changed since the failure.')).toBe(false);
  } finally { restore.restore(); }
});

test('later reviews still get measurable criteria and Git guidance', () => {
  const restore = jest.replaceProperty(process, 'env', { ...process.env, ...env, BIMAX_SHIFT_REVIEW: '1' });
  try {
    const original = { name: 'OutcomeTool', input_schema: { properties: {
      action: {enum: ['define', 'status', 'confirm_integration']},
      criteria: {items: { properties: { verification: { enum: ['build_test', 'visual', 'user', 'other'] } }, required: ['description'] }},
    } } };
    for (const first of [true, false]) {
      const projected = shiftSchema(original, first, []);
      expect(projected.description).toContain('Git status as tasks');
      const item = projected.input_schema.properties.criteria.items;
      expect(item.required).toContain('verification');
      expect(item.properties.verification.enum).toEqual(['build_test', 'visual']);
    }
    expect(original.input_schema.properties.criteria.items.properties.verification.enum).toContain('other');
    expect(shiftInstructions([])).toContain('Deletion is unavailable');
  } finally { restore.restore(); }
});

test('long run checks cannot bypass the foreground retry guard using background mode', async () => {
  const restore = jest.replaceProperty(process, 'env', { ...process.env, ...env });
  const approveTaskExecution = jest.fn();
  try {
    const tool = createBashTool({ approveTaskExecution } as unknown as IGovernor);
    await expect(tool.execute({ command: 'node --test', background: true }, { cwd: process.cwd() }))
      .rejects.toThrow(/foreground verification/);
    expect(approveTaskExecution).not.toHaveBeenCalled();
  } finally { restore.restore(); }
});

test('the requested project check survives projection without accepting shell fragments', () => {
  const requested = requestedVerificationCommands('Fix this. Run node --test. Then inspect the diff.');
  const checks = shiftChecks([...requested, 'node -e "alert()"', 'npm install', 'node --test && echo done', 'npm test | head -10']);
  expect(checks).toEqual(['node --test']);
  const shell = schema('BashTool');
  expect(shiftInstructions(checks)).toContain('node --test');
  expect(shiftSchema(shell, true, checks).input_schema.properties.command.enum).toEqual(checks);
  expect(shiftSchema(shell, false, []).input_schema.properties.command.enum).toBeUndefined();
  expect(shiftSchema(shell, false, ['npm run lint']).input_schema.properties.command.enum).toBeUndefined();
  expect(shell).toEqual(schema('BashTool'));
});

test('inspection and contract definition precede editing, with explicit milestone paths', () => {
  const git = schema('GitTool');
  const actions = (defining: boolean) => shiftSchema(git, defining, []).input_schema.properties.action.enum;
  expect(actions(true)).toEqual(['status', 'diff', 'log']);
  expect(actions(false)).toEqual(['status', 'diff', 'log', 'commit']);
  expect(shiftSchema(git, false, []).input_schema.properties.paths.description).toMatch(/Required for commit/);
  expect(shiftSchema(git, false, []).input_schema.properties.message.description).toContain('milestone: ');
  expect(shiftSchema(schema('OutcomeTool'), true, []).description).toContain('Required before editing');
  for (const tool of ['EditFileTool', 'MultiEditTool', 'WriteFileTool', 'CreateDirectoryTool']) {
    expect(shiftSchema(schema(tool), true, [])).toBeUndefined();
    expect(shiftSchema(schema(tool), false, [])?.name).toBe(tool);
  }
  expect(shiftSchema(schema('WriteFileTool'), false, []).description).toContain('EditFileTool');
  expect(shiftSchema(schema('AskUserTool'), false, [])).toBeUndefined();
  expect(git).toEqual(schema('GitTool'));
});

test('automated criteria request a verification type and keep other valid evidence available', () => {
  const original = { name: 'OutcomeTool', input_schema: { properties: { criteria: {
    items: { properties: { verification: { enum: ['build_test', 'visual'] } }, required: ['description'] },
  } } } };
  const items = shiftSchema(original, true, []).input_schema.properties.criteria.items;
  expect(items.required).toEqual(['description', 'verification']);
  expect(items.properties.verification.enum).toEqual(['build_test', 'visual']);
  expect(items.properties.verification.description).toContain('build_test');
  expect(original.input_schema.properties.criteria.items.required).toEqual(['description']);
});

test('unattended Git inspections are redirected before the isolated shell loses repository access', async () => {
  const restore = jest.replaceProperty(process, 'env', { ...process.env, ...env, BIMAX_THREAD_ROOT: process.cwd(), BIMAX_SHIFT_REVIEW: '1' });
  const approveTaskExecution = jest.fn();
  try {
    const tool = createBashTool({ approveTaskExecution } as unknown as IGovernor);
    for (const command of ['git status --short', 'git diff HEAD -- lib.js', 'git log -1']) {
      await expect(tool.execute({ command }, { cwd: process.cwd() })).rejects.toThrow(/GitTool/);
    }
    expect(approveTaskExecution).not.toHaveBeenCalled();
    expect(shiftSchema(schema('WriteFileTool'), false, [])?.description).toContain('debug');
  } finally { restore.restore(); }
});

test('a shell response alone does not announce recovery from a blocked check', async () => {
  const governor = { approveTaskExecution: jest.fn() } as unknown as IGovernor;
  let result: TypedOutcome = outcomeOk('failed', { exitCode: 1 });
  const tool = buildTool({ name: 'BashTool', description: '', schema: {}, isDestructive: false,
    execute: async () => result }, governor);
  resetCapabilityStatus();
  const state = () => capabilitySnapshot().find(item => item.id === 'tool:BashTool')?.state;
  try {
    reportCapability({ id: 'tool:BashTool', label: 'BashTool', state: 'unavailable', reason: 'Blocked', impact: '', action: '' });
    const run = () => tool.execute({ command: 'node --test' }, { cwd: process.cwd() });
    await run();
    expect(state()).toBe('unavailable');
    result = outcomeOk('masked', { exitCode: 0, verificationProblem: 'failed' });
    await run();
    expect(state()).toBe('unavailable');
    result = outcomeOk('ok', { exitCode: 0 });
    await run();
    expect(state()).toBe('ready');
  } finally { resetCapabilityStatus(); }
});
