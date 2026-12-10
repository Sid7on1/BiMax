import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [, , bundle, checkout] = process.argv;
const directory = path.dirname(bundle);
const assets = readdirSync(directory);
const wasm = (prefix) => {
  const matches = assets.filter(name => prefix.test(name));
  if (matches.length !== 1) throw new Error('Expected one packaged WebAssembly asset for ' + prefix);
  return matches[0];
};
const packagedAssets = new Map([
  ['node_modules/web-tree-sitter/tree-sitter.wasm', wasm(/^tree-sitter-[a-z0-9]+\.wasm$/i)],
  ['node_modules/tree-sitter-wasms/out/tree-sitter-bash.wasm', wasm(/^tree-sitter-bash-[a-z0-9]+\.wasm$/i)],
]);

// Bun embeds build-machine paths for __dirname, __filename and require.resolve().
// Resolve those references inside the packaged engine and point the parsers at the shipped assets.
const root = realpathSync(checkout);
const prefix = JSON.stringify(root + path.sep).slice(1, -1);
const escaped = prefix.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
const absoluteLiteral = new RegExp('"' + escaped + '((?:[^"\\\\]|\\\\.)*)"', 'g');
const source = readFileSync(bundle, 'utf8');
// Bun's source comments can also name dependency checkouts outside the project.
const relocated = source.replace(/^\/\/ (?:\.\.\/)+[^\r\n]+\r?\n/gm, '').replace(absoluteLiteral, (_literal, encoded) => {
  const relative = JSON.parse('"' + encoded + '"');
  return '__bimaxPackagedPath(' + JSON.stringify(packagedAssets.get(relative) ?? relative) + ')';
});
if (relocated.includes(prefix)) throw new Error('The engine still contains its build directory.');
if (relocated !== source) {
  const preamble = 'import { fileURLToPath as __bimaxAssetPath } from "node:url";\n'
    + 'const __bimaxPackagedPath = relative => __bimaxAssetPath(new URL(relative, import.meta.url));\n';
  writeFileSync(bundle, preamble + relocated);
}
