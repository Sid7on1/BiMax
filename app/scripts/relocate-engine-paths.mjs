import { copyFileSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const [, , directory, checkout] = process.argv;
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
// Static, package-relative bindings only. Fail the build on a changed bundler
// spelling instead of letting an unbundled dependency resolve at runtime.
const entries = new Map([
  ['require("./transport.sdk")', 'transport.sdk.cjs'],
  ...['pdf', 'docx', 'pptx', 'xlsx'].map(format => [
    'import("../../documents/' + format + '.writer")', format + '.writer.js',
  ]),
]);
for (const name of assets.filter(name => name.endsWith('.js') || name === 'transport.sdk.cjs')) {
  const bundle = path.join(directory, name);
  let source = readFileSync(bundle, 'utf8');
  if (name === 'index.js') {
    for (const [specifier, asset] of entries) {
      if (!source.includes(specifier) || !assets.includes(asset)) throw new Error('Missing packaged entry ' + asset);
      const call = specifier.slice(0, specifier.indexOf('('));
      source = source.replaceAll(specifier, call + '("./' + asset + '")');
    }
  }
  if (name === 'index.js' || name === 'project.service.worker.js') {
    const lazy = source.replace(/\b(__require|require)\("typescript"\)/g, '$1("./typescript.cjs")');
    if (lazy === source) throw new Error('Expected an external TypeScript compiler in ' + name);
    source = lazy;
  }
  const relocated = source.replace(/^\/\/ (?:\.\.\/)+[^\r\n]+\r?\n/gm, '').replace(absoluteLiteral, (_literal, encoded) => {
    const relative = JSON.parse('"' + encoded + '"');
    return '__bimaxPackagedPath(' + JSON.stringify(packagedAssets.get(relative) ?? relative) + ')';
  });
  if (relocated.includes(prefix)) throw new Error(name + ' still contains its build directory.');
  const preamble = name.endsWith('.cjs')
    ? 'const __bimaxPackagedPath = relative => require("node:path").join(__dirname, relative);\n'
    : 'import { fileURLToPath as __bimaxAssetPath } from "node:url";\n'
      + 'const __bimaxPackagedPath = relative => __bimaxAssetPath(new URL(relative, import.meta.url));\n';
  writeFileSync(bundle, (relocated !== source ? preamble : '') + relocated);
}

const compiler = path.join(root, 'node_modules', 'typescript');
copyFileSync(path.join(compiler, 'lib/typescript.js'), path.join(directory, 'typescript.cjs'));
for (const notice of ['LICENSE.txt', 'ThirdPartyNoticeText.txt']) {
  copyFileSync(path.join(compiler, notice), path.join(directory, 'typescript-' + notice));
}
