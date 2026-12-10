import { createHash } from 'node:crypto';
import { isDisabledProductCapabilityName, parseMcpServers, type McpServerSpec } from './config';

export const MCP_SETTINGS_QUERY = '\u0000mcp-settings:';
export type McpDraft = { name: string; transport: 'stdio' | 'http'; target: string; args: string[]; networkAccess?: boolean };
export type McpSettingsRequest =
  | { action: 'list' }
  | { action: 'add'; draft: McpDraft }
  | { action: 'import'; specs: McpServerSpec[]; replace?: string }
  | { action: 'probe'; name: string; revision: string }
  | { action: 'connect' | 'login' | 'disconnect' | 'disable' | 'remove' | 'rollback' | 'revoke'; name: string };

export interface McpSettingsEntry {
  name: string;
  scope: 'project' | 'home';
  transport: 'stdio' | 'http' | 'sse';
  state: 'connected' | 'disabled' | 'connecting' | 'disconnected' | 'error' | 'shadowed';
  tools: string[];
  preview?: { tools: string[] };
  changed: boolean;
  registry?: McpServerSpec['registry'];
  canRollback?: boolean;
  needsSignIn?: boolean;
}
export interface McpSettingsView { servers: McpSettingsEntry[] }
export type McpSettingsResponse = { ok: true; value: McpSettingsView } | { ok: false; error: string; signIn?: string };

export function validMcpName(name: unknown): name is string {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name) && !isDisabledProductCapabilityName(name);
}

export function draftMcpSpec(draft: McpDraft): McpServerSpec {
  if (!draft || !validMcpName(draft.name)) throw new Error('Choose a valid server name.');
  if (typeof draft.target !== 'string' || !draft.target.trim() || draft.target.length > 2048 || /[\r\n\0]/.test(draft.target)) {
    throw new Error('Enter a local command or HTTPS endpoint.');
  }
  const target = draft.target.trim();
  const shared = { name: draft.name, disabled: true, forceScrubEnv: true, approvedTools: [] };
  if (draft.transport === 'stdio') {
    if (!Array.isArray(draft.args) || draft.args.length > 40 || draft.args.some(arg => typeof arg !== 'string' || arg.length > 2048 || /[\r\n\0]/.test(arg))) {
      throw new Error('Enter one argument per line, up to 40 arguments.');
    }
    return { ...shared, command: target, args: draft.args, type: 'stdio',
      ...(draft.networkAccess === true ? { networkAccess: true } : {}) };
  }
  if (draft.transport !== 'http') throw new Error('Choose a transport.');
  let url: URL;
  try { url = new URL(target); } catch { throw new Error('Enter a valid HTTPS endpoint.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTPS endpoint or local HTTP address with no credentials or query string.');
  }
  return { ...shared, url: url.href, type: 'http' };
}

export function mcpSettingsRevision(spec: McpServerSpec): string {
  return createHash('sha256').update(JSON.stringify([spec.name, spec.command, spec.args, spec.env, spec.url, spec.headers, spec.type, spec.registry,
    ...(spec.networkAccess === true ? [true] : [])])).digest('hex');
}

export function importedMcpSpecs(value: unknown): McpServerSpec[] {
  if (!value || typeof value !== 'object') throw new Error('Choose a valid MCP configuration.');
  const entries = (value as { servers?: unknown; mcpServers?: unknown }).servers ?? (value as { mcpServers?: unknown }).mcpServers;
  const count = entries && typeof entries === 'object' ? Object.keys(entries).length : 0;
  if (count < 1 || count > 32) throw new Error('Import 1 to 32 MCP servers at a time.');
  const specs = parseMcpServers(value);
  if (specs.length !== count || new Set(specs.map(spec => spec.name)).size !== count) throw new Error('Some server definitions are invalid.');
  const references = (values: Record<string, string> | undefined, header: boolean) => {
    if (!values) return undefined;
    if (typeof values !== 'object' || Array.isArray(values) || Object.entries(values).length > 32) throw new Error('Invalid credential names.');
    for (const [key, data] of Object.entries(values)) {
      if (!(header ? /^[\w-]{1,80}$/ : /^[A-Z_][A-Z_0-9]{0,79}$/i).test(key) || typeof data !== 'string'
        || !/^(?:Bearer )?\$\{(?:env:)?[A-Z_][A-Z_0-9]*\}$/i.test(data)) {
        throw new Error('Use environment references for imported credentials or enter them in Configure.');
      }
    }
    return values;
  };
  return specs.map(item => {
    if (item.url && item.command) throw new Error('Choose one transport for each server.');
    const spec = draftMcpSpec({ name: item.name, transport: item.url ? 'http' : 'stdio',
      target: item.url ?? item.command!, args: item.args ?? [] });
    return { ...spec, ...(item.url && item.type === 'sse' ? { type: 'sse' as const } : {}),
      headers: references(item.headers, true), env: references(item.env, false) };
  });
}
