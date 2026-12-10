import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopMcpSettings } from '../mcp/desktop.settings';
import { McpManager } from '../mcp/manager';
import { draftMcpSpec, mcpSettingsRevision } from '../mcp/settings.contract';
import { SkillService } from '../skills/skill.service';
import { ToolRegistry } from '../tools/tool.registry';
import type { IGovernor } from '../core/interfaces';

const fixture = path.resolve(__dirname, '../../app/benchmarks/mini-projects/integration');
const governor = { approveTaskExecution: async () => {} } as unknown as IGovernor;
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'bimax-extensions-test-'));
  cpSync(fixture, root, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('a saved skill toggle governs the next engine turn without changing the skill file', () => {
  const settings = new SkillService();
  const worker = new SkillService();
  const skillFile = path.join(root, '.bimax/skills/catalog-check/SKILL.md');
  const original = readFileSync(skillFile);
  worker.refresh(root);
  expect(worker.renderBody('catalog-check')).toContain('CATALOG CHECK COMPLETE');
  settings.setEnabled(root, 'project', 'catalog-check', false);
  worker.refresh(root);
  expect(worker.get('catalog-check')).toBeUndefined();
  expect(worker.listForPrompt()).not.toContain('catalog-check');
  expect(settings.catalog(root).find(skill => skill.folder === 'catalog-check')?.enabled).toBe(false);
  settings.setEnabled(root, 'project', 'catalog-check', true);
  worker.refresh(root);
  expect(worker.get('catalog-check')).toBeDefined();
  expect(readFileSync(skillFile)).toEqual(original);
  writeFileSync(skillFile, Buffer.concat([original, Buffer.from('\nUpdated instructions.') ]));
  worker.refresh(root);
  expect(worker.renderBody('catalog-check')).toContain('Updated instructions.');
});

test('imports the previewed document without replacing an existing skill', () => {
  const service = new SkillService();
  const source = path.join(root, 'SKILL.md');
  writeFileSync(source, '---\nname: example\ndescription: Example workflow\nallowed-tools: Read Bash(git:*,git status)\n---\n\nCheck the sample.');
  const draft = service.readImport(source);
  expect(draft.tools).toEqual(['Read', 'Bash(git:*,git status)']);
  service.importDocument(root, 'project', draft);
  expect(service.catalog(root).find(skill => skill.name === 'example')?.body).toBe('Check the sample.');
  expect(() => service.importDocument(root, 'project', draft)).toThrow('already exists');
});

test('tests a real fixture server before publishing tools, then revokes and removes it', async () => {
  const registry = new ToolRegistry();
  const manager = new McpManager();
  const page = new DesktopMcpSettings(root, registry, governor, manager);
  const name = 'catalog-fixture';
  const tool = 'mcp__catalog-fixture__inventory_summary';
  const draft = { name, transport: 'stdio' as const, target: process.execPath, args: [path.join(root, 'server.mjs')] };
  const configured = () => page.view().servers.find(server => server.name === name && server.scope === 'project');
  try {
    await page.apply({ action: 'add', draft });
    expect(configured()?.state).toBe('disabled');
    await expect(page.apply({ action: 'connect', name })).rejects.toThrow('review its tools');
    await expect(page.apply({ action: 'probe', name, revision: 'stale' })).rejects.toThrow('changed');
    expect(manager.list()).toEqual([]);
    const revision = mcpSettingsRevision(draftMcpSpec(draft));
    await page.apply({ action: 'probe', name, revision });
    expect(configured()?.preview?.tools).toEqual([tool]);
    expect(Object.keys(configured()!.preview!)).toEqual(['tools']);
    expect(JSON.stringify(page.view())).not.toContain(root);
    expect(JSON.stringify(page.view())).not.toContain(process.execPath);
    expect(registry.getTool(tool)).toBeUndefined();
    expect(manager.list()).toEqual([]);
    await page.apply({ action: 'connect', name });
    expect(configured()).toMatchObject({ state: 'connected', tools: [tool] });
    const result = await manager.get(name)?.client.callTool({ name: 'inventory_summary', arguments: {} });
    expect(JSON.parse(result.content[0].text)).toEqual({ total: 3, status: 'available' });
    await page.apply({ action: 'disable', name });
    expect(registry.getTool(tool)).toBeUndefined();
    expect(configured()?.state).toBe('disabled');
    await page.apply({ action: 'remove', name });
    expect(configured()).toBeUndefined();
    expect(existsSync(path.join(root, 'server.mjs'))).toBe(true);
  } finally { await manager.disconnect(name, registry); }
});

test('the settings inventory omits saved endpoint credentials and private paths', () => {
  writeFileSync(path.join(root, '.bimax/mcp.json'), JSON.stringify({ servers: [{
    name: 'remote', type: 'http', url: 'https://example.invalid/private-tenant?token=fixture-query-value',
    headers: { Authorization: 'Bearer fixture-header-value' }, disabled: true,
  }] }));
  const page = new DesktopMcpSettings(root, new ToolRegistry(), governor, new McpManager());
  expect(page.view()).toEqual({ servers: [expect.objectContaining({ name: 'remote', transport: 'http' })] });
  expect(JSON.stringify(page.view())).not.toMatch(/example\.invalid|private-tenant|fixture-(query|header)-value/);
});

test('keeps a malformed project configuration byte-identical after a settings action', async () => {
  const pathname = path.join(root, '.bimax/mcp.json');
  const original = '{broken project settings';
  writeFileSync(pathname, original);
  const page = new DesktopMcpSettings(root, new ToolRegistry(), governor, new McpManager());
  await expect(page.apply({ action: 'add', draft: { name: 'safe', transport: 'stdio', target: process.execPath, args: [] } }))
    .rejects.toThrow('Repair the project MCP configuration');
  expect(readFileSync(pathname, 'utf8')).toBe(original);
});
