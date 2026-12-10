import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { engineEvents } from '../engine/events';
import type { IGovernor } from '../core/interfaces';
import { ToolRegistry } from '../tools/tool.registry';
import { connectAndRegister } from './client';
import { loadHostCapabilityServers, loadMcpServers, type McpServerSpec } from './config';
import { globalMcpManager, type McpManager } from './manager';
import { extensionIdentity, readExtensionSecret, vaultFile, workerVault, writeExtensionSecret } from './secret.store';
import { redactSecrets } from '../security/secret.scan';
import { McpSignInRequired } from './oauth';
import {
  draftMcpSpec, mcpSettingsRevision, validMcpName, type McpSettingsRequest, type McpSettingsView,
} from './settings.contract';

function configDirectory(root: string): string {
  const canonical = fs.realpathSync(root);
  if (canonical === fs.realpathSync(os.homedir())) throw new Error('Open a project to manage servers.');
  const folder = path.join(canonical, '.bimax');
  try {
    if (!fs.lstatSync(folder).isDirectory()) throw new Error('The project .bimax folder must be a regular directory.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return folder;
}

function readProjectConfig(root: string): { specs: McpServerSpec[]; extra: Record<string, unknown> } {
  const file = path.join(configDirectory(root), 'mcp.json');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 512 * 1024) throw new Error('The MCP configuration must be a regular file up to 512 KB.');
    const document = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { servers, mcpServers, ...extra } = document;
    const entries = servers ?? mcpServers;
    const count = entries && typeof entries === 'object' ? Object.keys(entries).length : -1;
    const specs = loadMcpServers(root);
    if (count !== specs.length || new Set(specs.map(spec => spec.name)).size !== count) {
      throw new Error('Repair the project MCP configuration before editing it.');
    }
    return { specs, extra };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { specs: [], extra: {} };
    if (error instanceof SyntaxError) throw new Error('Repair the project MCP configuration before editing it.', { cause: error });
    throw error;
  }
}

function saveProjectConfig(root: string, specs: McpServerSpec[], extra: Record<string, unknown>): void {
  const directory = configDirectory(root);
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const verified = configDirectory(root);
  const staging = fs.mkdtempSync(path.join(verified, '.mcp-settings-'));
  try {
    const file = path.join(staging, 'mcp.json');
    fs.writeFileSync(file, JSON.stringify({ ...extra, servers: specs }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(file, path.join(verified, 'mcp.json'));
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

export class DesktopMcpSettings {
  private previews = new Map<string, { tools: string[]; revision: string }>();
  private signIn = new Set<string>();
  private busy = false;

  constructor(private root: string, private registry: ToolRegistry, private governor: IGovernor,
    private manager: McpManager = globalMcpManager) {}

  private previous(name: string) {
    const vault = workerVault();
    return vault && { vault, file: vaultFile(vault, 'previous-server', extensionIdentity(this.root, name, 'registry')) };
  }

  view(): McpSettingsView {
    const { specs } = readProjectConfig(this.root);
    const projectNames = new Set(specs.map(spec => spec.name));
    const health = new Map([...this.manager.health(os.homedir()), ...this.manager.health(this.root)].map(item => [item.name, item]));
    const servers = [...specs.map(spec => ({ spec, scope: 'project' as const })),
      ...loadMcpServers(os.homedir()).map(spec => ({ spec, scope: 'home' as const }))];
    return { servers: servers.map(({ spec, scope }) => {
      const shadowed = scope === 'home' && projectNames.has(spec.name);
      const connection = shadowed ? undefined : this.manager.get(spec.name);
      const status = shadowed ? undefined : health.get(spec.name);
      const candidate = scope === 'project' ? this.previews.get(spec.name) : undefined;
      const previous = scope === 'project' && spec.registry ? this.previous(spec.name) : undefined;
      const preview = candidate?.revision === mcpSettingsRevision(spec) ? candidate : undefined;
      return {
        name: spec.name, scope, transport: spec.url ? (spec.type === 'sse' ? 'sse' : 'http') : 'stdio',
        state: shadowed ? 'shadowed' : status?.state ?? 'disconnected',
        tools: [...connection?.toolNames ?? []], preview: preview && { tools: [...preview.tools] },
        changed: Boolean(connection?.unapprovedToolNames?.length), canRollback: Boolean(previous && fs.existsSync(previous.file)),
        needsSignIn: this.signIn.has(spec.name),
        registry: spec.registry && typeof spec.registry.id === 'string' ? {
          id: spec.registry.id.slice(0, 64), name: redactSecrets(String(spec.registry.name).slice(0, 160)),
          version: redactSecrets(String(spec.registry.version).slice(0, 100)),
          publisher: redactSecrets(String(spec.registry.publisher).slice(0, 100)),
          description: redactSecrets(String(spec.registry.description).slice(0, 512)),
        } : undefined,
      };
    }) };
  }

  async apply(request: McpSettingsRequest): Promise<McpSettingsView> {
    if (request.action === 'list') return this.view();
    if (request.action !== 'add' && request.action !== 'import' && !validMcpName(request.name)) throw new Error('Choose a valid server.');
    if (request.action === 'revoke') {
      const current = readProjectConfig(this.root).specs.find(spec => spec.name === request.name);
      if (!current || current.disabled) await this.manager.disconnect(request.name, this.registry);
      return this.view();
    }
    if (this.busy) throw new Error('Wait for the current server action to finish.');
    this.busy = true;
    try {
      const { specs, extra } = readProjectConfig(this.root);
      if (request.action === 'add' || request.action === 'import') {
        const added = request.action === 'add' ? [draftMcpSpec(request.draft)] : request.specs;
        const replacement = request.action === 'import' ? request.replace : undefined;
        const old = replacement ? specs.find(item => item.name === replacement) : undefined;
        if (replacement && (!old?.registry || added.length !== 1 || added[0].name !== replacement
          || added[0].registry?.id !== old.registry.id)) throw new Error('The installed version changed. Refresh and try again.');
        if (added.some(spec => !validMcpName(spec.name) || [...specs, ...loadMcpServers(os.homedir()), ...loadHostCapabilityServers()]
          .some(item => item.name === spec.name && item !== old))) {
          throw new Error('A server with that name is already configured.');
        }
        if (old) {
          await this.manager.disconnect(old.name, this.registry);
          const previous = this.previous(old.name);
          if (previous) writeExtensionSecret(previous.vault, previous.file, old);
        }
        saveProjectConfig(this.root, [...specs.filter(item => item !== old), ...added.map(spec => ({
          ...spec, disabled: true, approvedTools: [], forceScrubEnv: true,
        }))], extra);
        if (old) this.previews.delete(old.name);
        return this.view();
      }
      const { name } = request;
      const spec = specs.find(item => item.name === name);
      if (!spec || loadHostCapabilityServers().some(item => item.name === name)) throw new Error('This project server is unavailable.');
      const revision = mcpSettingsRevision(spec);
      if (request.action === 'probe' || request.action === 'login') {
        if (request.action === 'probe' && request.revision !== revision) throw new Error('The server changed. Preview it again.');
        if (request.action === 'login' && !spec.url) throw new Error('Only remote servers use browser sign-in.');
        this.previews.delete(name);
        const preview = await connectAndRegister({ ...spec, approvedTools: undefined, forceScrubEnv: true }, new ToolRegistry(), this.governor,
          undefined, undefined, { root: this.root, localReview: request.action === 'probe',
            interactiveSignIn: request.action === 'login', propagateAuth: true }).catch(error => {
          if (error instanceof McpSignInRequired) this.signIn.add(name);
          throw error;
        });
        if (!preview) throw new Error('The server could not be reached. Check its command, arguments or endpoint.');
        this.signIn.delete(name);
        try { this.previews.set(name, { revision, tools: [...preview.toolNames] }); }
        finally { await preview.dispose?.(); }
      } else if (request.action === 'connect') {
        const preview = this.previews.get(name);
        if (!preview || preview.revision !== revision) throw new Error('Test the server and review its tools first.');
        const next = { ...spec, approvedTools: preview.tools, forceScrubEnv: true, disabled: false };
        const connection = await this.manager.connectSpec(next, this.registry, this.governor, { root: this.root, localReview: true });
        if (!connection) throw new Error('The server could not be connected.');
        try {
          const latest = readProjectConfig(this.root);
          const previous = latest.specs.find(item => item.name === name);
          if (!previous || JSON.stringify(previous) !== JSON.stringify(spec)) throw new Error('The server changed while connecting.');
          saveProjectConfig(this.root, latest.specs.map(item => item.name === name ? next : item), latest.extra);
          const vault = workerVault();
          if (vault && next.command) writeExtensionSecret(vault, vaultFile(vault, 'local-approval',
            extensionIdentity(this.root, name, next.command)), mcpSettingsRevision(next));
        } catch (error) {
          await this.manager.disconnect(name, this.registry);
          throw error;
        }
        this.previews.delete(name);
        this.signIn.delete(name);
      } else if (request.action === 'rollback') {
        const previous = this.previous(name);
        const prior = previous && readExtensionSecret<McpServerSpec>(previous.vault, previous.file);
        if (!spec.registry || !prior || prior.name !== name || prior.registry?.id !== spec.registry.id) throw new Error('No saved version is available.');
        await this.manager.disconnect(name, this.registry);
        saveProjectConfig(this.root, specs.map(item => item.name === name ? { ...prior, approvedTools: [], disabled: true } : item), extra);
        this.previews.delete(name);
        if (previous) fs.rmSync(previous.file, { force: true });
      } else if (request.action === 'disable' || request.action === 'remove' || request.action === 'disconnect') {
        const next = request.action === 'remove' ? specs.filter(item => item.name !== name)
          : specs.map(item => item.name === name ? { ...item, disabled: true } : item);
        saveProjectConfig(this.root, next, extra);
        await this.manager.disconnect(name, this.registry);
        this.previews.delete(name);
        const vault = workerVault();
        if (vault) {
          const identity = extensionIdentity(this.root, name, spec.url ?? spec.command ?? '');
          fs.rmSync(vaultFile(vault, 'local-approval', identity), { force: true });
          if (request.action === 'remove') fs.rmSync(vaultFile(vault, 'credentials', identity), { force: true });
        }
        const previous = request.action === 'remove' ? this.previous(name) : undefined;
        if (previous) fs.rmSync(previous.file, { force: true });
      }
      engineEvents.emit('mcp_changed');
      return this.view();
    } finally { this.busy = false; }
  }
}
