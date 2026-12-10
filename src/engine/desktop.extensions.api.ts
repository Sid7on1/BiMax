/** MCP and Skills operations for the Desktop main process. The window uses IPC types from api.ts. */
export { loadMcpServers } from '../mcp/config';
export { publicMcpFetch } from '../mcp/public.transport';
export { extensionIdentity, readExtensionSecret, vaultFile, writeExtensionSecret } from '../mcp/secret.store';
export type { ExtensionVault, McpSecrets } from '../mcp/secret.store';
export { MCP_SETTINGS_QUERY, draftMcpSpec, importedMcpSpecs, mcpSettingsRevision, validMcpName } from '../mcp/settings.contract';
export { parseSkillFile, SkillService } from '../skills/skill.service';
