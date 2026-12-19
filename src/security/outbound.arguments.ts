import { looksLikeSecret } from './secret.scan';

// Screen model-supplied payloads before history, permissions or dispatch.
// Transport credentials are attached separately and never passed here.
export const PRIVATE_ARGUMENTS = '{"withheld":"credential"}';
export const PRIVATE_REFUSAL =
  'This action was blocked before execution because its arguments may contain a credential. Remove it or use the configured connection.';

export function outboundTool(name: string): boolean {
  return name.startsWith('mcp__') || ['WebFetchTool', 'WebSearchTool', 'McpManageTool', 'BashTool'].includes(name);
}

const sensitiveField =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|(?:x[-_])?api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key)$/i;
const inline =
  /(?:\bBearer\s+|\b(?:password|passwd|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|authorization)\s*[:=]\s*["']?)(?!\$)[^\s"'&,;]{6,}/i;

export function privateArguments(name: string, args: unknown): boolean {
  if (!outboundTool(name)) return false;
  const known = Object.keys(process.env)
    .filter((k) => /(?:^|_)(?:API_?KEYS?|ACCESS_TOKEN|AUTH_TOKEN|CLIENT_SECRET)$/i.test(k))
    .flatMap((k) => (process.env[k] || '').split(','))
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
  let remaining = 512 * 1024;
  function text(raw: string): boolean {
    remaining -= raw.length;
    if (remaining < 0) return true;
    let value = raw;
    for (let pass = 0; pass < 3; pass++) {
      // Embedded URL credentials also appear inside command arguments.
      if (/\b(?:https?|wss?|ftps?):\/\/[^\s/?#@:]*:[^\s/?#@]+@/i.test(value)) return true;
      if (looksLikeSecret(value) || inline.test(value) || known.some((key) => value.includes(key))) return true;
      if (!/%[a-f\d]{2}/i.test(value)) break;
      value = value.replace(/%([a-f\d]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
    return false;
  }
  function inspect(value: unknown, depth: number): boolean {
    if (depth > 32 || --remaining < 0) return true;
    if (typeof value === 'string') return text(value);
    if (!value || typeof value !== 'object') return false;
    for (const [key, item] of Object.entries(value)) {
      if (
        text(key) ||
        (sensitiveField.test(key) && item != null && (typeof item !== 'string' || !!item.trim())) ||
        inspect(item, depth + 1)
      )
        return true;
    }
    return false;
  }
  if (typeof args === 'string') {
    if (args === PRIVATE_ARGUMENTS || args.length > remaining) return true;
    try {
      args = JSON.parse(args);
    } catch {
      return text(String(args));
    }
  }
  try {
    return inspect(args, 0);
  } catch {
    return true;
  }
}
