import * as fs from 'fs';

let cached: string | null | undefined;

// The desktop package relocates this resolved path to a hashed asset. Give
// Emscripten that same path instead of letting it guess from the JS filename.
function runtimePath(): string | null {
  if (cached !== undefined) return cached;
  try {
    const asset = require.resolve('web-tree-sitter/tree-sitter.wasm');
    cached = fs.existsSync(asset) ? asset : null;
  } catch { cached = null; }
  return cached;
}

export function treeSitterOptions() {
  const asset = runtimePath();
  if (!asset) throw new Error('Tree-sitter runtime unavailable');
  return { locateFile: (name: string, prefix: string) => name === 'tree-sitter.wasm' ? asset : prefix + name };
}

/**
 * Whether the web-tree-sitter WASM runtime is actually loadable in THIS process.
 *
 * In the bun-compiled standalone binary, require.resolve still returns the build machine's
 * absolute node_modules path baked in at compile time — a path that doesn't exist where the
 * binary runs. Calling Parser.init() there makes Emscripten abort with an unhandled rejection
 * ("Aborted(... ENOENT ... web-tree-sitter/tree-sitter.wasm)") that escapes every try/catch.
 * So every Parser.init() call site must consult this first and fall back (regex analysis /
 * no graph indexing) when the wasm file isn't really on disk.
 */
export function treeSitterRuntimeAvailable(): boolean {
  return runtimePath() !== null;
}
