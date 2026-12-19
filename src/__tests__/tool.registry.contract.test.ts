import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { DEFAULTS, loadConfig } from '../engine/config';
import { createContainer } from '../core/container';
import { registerEmbeddedHostTools } from '../tools/embedded.host';
import type { BuiltTool } from '../tools/tool.factory';
import { outputBinding } from '../../app/src/main/outputs.service';
import { OutputsStore } from '../../app/src/main/outputs.store';

/**
 * Every registered tool, checked as the MODEL sees it.
 *
 * Per-tool tests cover behavior, and the schema each tool
 * hands the model — the only thing a weak model has to go on — was checked nowhere. This repo has
 * already shipped a schema/runtime mismatch (the MCP surface advertised `seconds` while the runtime
 * read `ms`), and weak models are the deliberate strategy here, so a malformed schema is a product
 * defect, not a lint.
 *
 * The structural rules below are ENFORCED. Parameter descriptions are not yet universal, so the
 * count of missing ones is pinned instead: it may shrink, never grow.
 */
jest.setTimeout(120_000);

// The registry is the subject; the optional subsystems are not. Without these the container spawns
// the codebase-memory MCP SERVER — a real child process asking for a 4 GB budget on an 8 GB box —
// which then outlives the suite and makes jest force-kill the worker. These are the same four flags
// a ⌘2 task runs with, so nothing about the tool set changes.
process.env.BIMAX_DISABLE_CODEMEM = '1';
process.env.BIMAX_DISABLE_CODEBASE_MEMORY = '1';
process.env.BIMAX_AUTO_INDEX = '0';
process.env.BIMAX_DRIVES_BOOT = '0';

interface Finding { tool: string; detail: string }

let tools: BuiltTool[] = [];
let registered: string[] = [];
let restoreWorkerSetting: (() => void) | undefined;
const project = mkdtempSync(join(tmpdir(), 'bimax-tool-catalog-'));
const ports = new MessageChannel();

beforeAll(async () => {
  // Stale launch flags must not register the retired capability in either product surface.
  process.env.BIMAX_COMPUTER_LOOK = '1';
  process.env.BIMAX_COMPUTER_USE = '1';
  process.env.BIMAX_COMPUTER_PRESS = '1';
  process.env.BIMAX_THREAD_ID = 'tool-contract';
  process.env.BIMAX_THREAD_ROOT = project;
  const config = await loadConfig();
  const previous = config.subAgentsEnabled;
  restoreWorkerSetting = () => { config.subAgentsEnabled = previous; };
  config.subAgentsEnabled = DEFAULTS.subAgentsEnabled;
  const { toolRegistry, governor } = await createContainer(config);
  const outputs = outputBinding(new OutputsStore(join(project, 'outputs')), 'tool-contract', () => 'fixture', () => {});
  registerEmbeddedHostTools(toolRegistry, governor, {
    bimaxEngineRoot: project, bimaxEnginePort: ports.port1,
    bimaxEmbeddedTools: outputs.tools, bimaxEmbeddedToolsPort: ports.port2,
  });
  registered = toolRegistry.getToolNames({ includeDisabled: true });
  expect(toolRegistry.getTool('SpawnSubagentTool')).toBeUndefined();
  tools = toolRegistry.getToolNames().map(name => toolRegistry.getTool(name)!);
});

afterAll(() => {
  restoreWorkerSetting?.();
  ports.port1.close();
  ports.port2.close();
  rmSync(project, { recursive: true });
  delete process.env.BIMAX_THREAD_ID;
  delete process.env.BIMAX_THREAD_ROOT;
  for (const name of ['BIMAX_COMPUTER_LOOK', 'BIMAX_COMPUTER_USE', 'BIMAX_COMPUTER_PRESS']) delete process.env[name];
});

test('every built-in tool stops before doing work when its turn is already cancelled', async () => {
  const cancelled = new Error('Tool turn cancelled');
  const signal = AbortSignal.abort(cancelled);
  for (const tool of tools) {
    await expect(tool.execute({}, { signal })).rejects.toBe(cancelled);
  }
});

test('the real model registry has coding tools and no Computer Use, even with old flags enabled', () => {
  const names = tools.map(t => t.name);
  expect(names).toContain('BashTool');
  for (const name of ['BimaxCuTool', 'LookAtAppTool', 'PressInAppTool', 'TypeInAppTool', 'ScrollInAppTool']) {
    expect(names).not.toContain(name);
  }
});

test('Desktop registers 54 tools and exposes all except worker spawning by default', () => {
  expect(registered).toHaveLength(54);
  expect(registered).toContain('SpawnSubagentTool');
  const visible = tools.map(tool => tool.name);
  expect(visible).toEqual(registered.filter(name => name !== 'SpawnSubagentTool'));
  expect(visible).toContain('OutputTool');
});

test('every tool has a usable name and description', () => {
  const bad: Finding[] = [];
  for (const t of tools) {
    if (!t.name || !/^[A-Za-z0-9_-]{1,64}$/.test(t.name)) bad.push({ tool: String(t.name), detail: 'name is not a plain identifier' });
    if (!t.description || t.description.trim().length < 10) bad.push({ tool: t.name, detail: 'description missing or too short' });
  }
  expect(bad).toEqual([]);
});

test('every schema is an object schema whose required fields actually exist', () => {
  // A `required` entry with no matching property is a phantom parameter: the model is told to send
  // something the tool never defined, and the failure surfaces as an unexplained refusal.
  const bad: Finding[] = [];
  for (const t of tools) {
    if (!t.schema || typeof t.schema !== 'object') { bad.push({ tool: t.name, detail: 'no schema' }); continue; }
    if (t.schema.type !== 'object') bad.push({ tool: t.name, detail: `schema.type is ${JSON.stringify(t.schema.type)}` });
    const props = t.schema.properties ?? {};
    for (const req of t.schema.required ?? []) {
      if (!(req in props)) bad.push({ tool: t.name, detail: `required "${req}" is not a property` });
    }
    for (const [key, spec] of Object.entries<any>(props)) {
      if (!spec || typeof spec !== 'object') { bad.push({ tool: t.name, detail: `${key}: not an object` }); continue; }
      if (!spec.type && !spec.enum && !spec.oneOf && !spec.anyOf) bad.push({ tool: t.name, detail: `${key}: no type or enum` });
    }
  }
  expect(bad).toEqual([]);
});

test('a multi-action tool always enumerates its actions', () => {
  // An `action` discriminator without an enum leaves the model guessing the verb set, which is the
  // single most expensive thing to get wrong: every call fails and nothing says why.
  const bad: Finding[] = [];
  for (const t of tools) {
    const action = t.schema?.properties?.action;
    if (action && !action.enum) bad.push({ tool: t.name, detail: 'action has no enum' });
  }
  expect(bad).toEqual([]);
});

test('undescribed parameters may shrink, never grow', () => {
  const missing = tools.flatMap((t) =>
    Object.entries<any>(t.schema?.properties ?? {})
      .filter(([, spec]) => spec && typeof spec === 'object' && !spec.description)
      .map(([key]) => `${t.name}.${key}`));
  // The Desktop registry adds one undocumented project parameter and nine OutputTool parameters
  // to the existing engine budget of 30. Lower the cap as these descriptions are written.
  expect(missing.length).toBeLessThanOrEqual(40);
});
