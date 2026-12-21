import { resolvePath } from './path.util';

// Some providers encode the entire array as one string. Decode at most
// once. Only a single plain path can be recovered without JSON quotes:
// splitting on commas or whitespace could silently select different files.
export function decodeReadPaths(value: unknown): string[] | undefined {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text.startsWith('[') || !text.endsWith(']')) return undefined;
    try { value = JSON.parse(text); }
    catch {
      const single = text.slice(1, -1);
      if (single.length > 1024 || !/^[\p{L}\p{N}_@./~+-]+$/u.test(single)) return undefined;
      value = [single];
    }
  }
  if (!Array.isArray(value) || !value.length ||
      value.some(p => typeof p !== 'string' || !p.trim() || /[\r\n\0]/.test(p))) return undefined;
  return value;
}

// Keep the first spelling in the tool receipt. Do not shorten an input
// that the reader must reject for length, even if it contains duplicates.
export function distinctReadPaths(files: string[], cwd: string): string[] {
  if (files.length > 12 || files.some(file => file.length > 1024)) return files;
  const seen = new Set<string>();
  return files.filter(file => {
    const key = resolvePath(file, cwd);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Compare complete requests within one parallel batch. Only apply the same
 * lexical resolution as the reader, without probing paths before approval. */
export function readRequestKey(args: Record<string, unknown>, cwd: string): string | undefined {
  const { paths, path, relatedPaths, startLine, endLine, ...rest } = args;
  if (Object.keys(rest).length || ('paths' in args && ('path' in args || 'relatedPaths' in args)) ||
      ('relatedPaths' in args && !Array.isArray(relatedPaths))) return undefined;
  const files = decodeReadPaths('paths' in args ? paths : [path, ...(Array.isArray(relatedPaths) ? relatedPaths : [])]);
  if (!files || files.length > 12 || files.some(file => file.length > 1024)) return undefined;
  for (const bound of [startLine, endLine]) {
    if (bound !== undefined && (typeof bound !== 'number' || !Number.isSafeInteger(bound) || bound < 1)) return undefined;
  }
  if (typeof startLine === 'number' && typeof endLine === 'number' && startLine > endLine) return undefined;
  const resolved = new Set(files.map(file => resolvePath(file, cwd)));
  if (!('paths' in args) && resolved.size !== files.length) return undefined;
  return JSON.stringify([[...resolved], startLine, endLine]);
}
