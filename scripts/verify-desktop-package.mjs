#!/usr/bin/env node

// Desktop package gate. This reads the PACKAGED bundle — the .app that would be handed to a user —
// never the source tree. That distinction is the whole point: unit tests pass against source while
// a packaged app ships broken (v1.1.0 shipped a sidecar stub that exit 1'd and every gate stayed
// green, because none of them ran the staged artifact).
//
// Rewritten 2026-09-06 for the code-only product. It previously required a nested XPC Computer Use
// service, a CU bridge, a desktop helper, a live-target preview and a Mac capability provider —
// five binaries that electron-builder.yml has not packaged since the 2026-09-02 reset. The gate was
// therefore failing on `missing service:` before it could check anything that still ships.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const asar = require('../app/node_modules/@electron/asar');
const bundleArgument = process.argv[2];
const requestedArchitecture = process.argv[3] || process.arch;
const expectedArchitecture = requestedArchitecture === 'x64' ? 'x86_64' : requestedArchitecture;
const expectedVersion = process.argv[4];

function fail(message) {
  console.error(`desktop package gate: FAIL: ${message}`);
  process.exit(1);
}

if (!bundleArgument || !['arm64', 'x86_64'].includes(expectedArchitecture))
  fail('usage: node scripts/verify-desktop-package.mjs /path/to/Bimax.app [arm64|x64] [version]');
const bundle = path.resolve(bundleArgument);
if (!bundle.endsWith('.app') || !existsSync(bundle)) fail(`not an app bundle: ${bundle}`);

const contents = path.join(bundle, 'Contents');
const plist = key => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', path.join(contents, 'Info.plist')], { encoding: 'utf8' }).trim();
const localNetworkPurpose = plist('NSLocalNetworkUsageDescription');
if (!localNetworkPurpose.includes('phone') || !localNetworkPurpose.includes('enable')) fail('missing explicit phone/local-network usage description');
if (expectedVersion && plist('CFBundleShortVersionString') !== expectedVersion) fail(`app version does not match ${expectedVersion}`);
const files = {
  appExecutable: path.join(contents, 'MacOS', 'Bimax'),
  engine: path.join(contents, 'Resources', 'engine', 'index.js'),
  asar: path.join(contents, 'Resources', 'app.asar'),
  projectFiles: path.join(contents, 'Resources', 'project-files', 'bimax-project-files'),
  voice: path.join(contents, 'Resources', 'voice', 'bimax-voice'),
  intents: path.join(contents, 'Extensions', 'BimaxIntents.appex', 'Contents', 'MacOS', 'BimaxIntents'),
};

for (const [name, file] of Object.entries(files)) {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) fail(`missing ${name}: ${file}`);
}

// Inspect the file contents. An architecture in the enclosing directory name proves nothing.
for (const name of ['appExecutable', 'projectFiles', 'voice', 'intents']) {
  const file = files[name];
  if ((statSync(file).mode & 0o111) === 0) fail(`${name} is not executable: ${file}`);
  const description = execFileSync('file', ['-b', file], { encoding: 'utf8' }).trim();
  if (!description.includes('Mach-O') || !new RegExp(`\\b${expectedArchitecture}\\b`).test(description)) {
    fail(`${name} is not ${expectedArchitecture}: ${description}`);
  }
}

// The engine is JAVASCRIPT now, not a per-chip Mach-O binary — Electron's own Node runs it as a
// worker thread, so there is no architecture to check and one artifact serves arm64 and x64. An
// arch assertion here would fail every build for the wrong reason. What matters instead is that the
// bundle is real and complete: a non-trivial module plus the tree-sitter .wasm assets it loads at
// runtime, which are emitted beside it and are exactly the kind of thing a bundler silently drops.
const engineBytes = statSync(files.engine).size;
if (engineBytes < 1_000_000) fail(`engine bundle looks truncated: ${engineBytes} bytes at ${files.engine}`);
const engineDir = path.dirname(files.engine);
for (const name of ['package.json', 'typescript.cjs', 'project.service.worker.js', 'transport.sdk.cjs',
  'docx.writer.js', 'pdf.writer.js', 'pptx.writer.js', 'xlsx.writer.js']) {
  const target = path.join(engineDir, name);
  const info = statSync(target, { throwIfNoEntry: false });
  if (!info?.isFile() || !info.size) fail('missing engine module ' + name);
}
const wasm = readdirSync(engineDir).filter((f) => f.endsWith('.wasm'));
if (!wasm.length) fail(`engine bundle ships no .wasm assets; tree-sitter will not load: ${engineDir}`);

// The complete Computer Use runtime is retired, including every formerly optional driver.
for (const forbidden of [
  path.join(contents, 'XPCServices'),
  path.join(contents, 'Resources', 'cu-runtime'),
  path.join(contents, 'Resources', 'arc-runtime'),
  path.join(contents, 'MacOS', 'bimax-cu-bridge'),
  path.join(contents, 'MacOS', 'bimax-cu-service'),
  path.join(contents, 'MacOS', 'bimax-desktop-helper'),
  path.join(contents, 'MacOS', 'bimax-live-pip'),
  path.join(contents, 'MacOS', 'bimax-mac-capability'),
]) {
  if (existsSync(forbidden)) fail(`code-only build packaged a Computer Use component: ${forbidden}`);
}

// No retired Computer Use driver dependency may ship, inside or outside ASAR.
const unpacked = path.join(contents, 'Resources', 'app.asar.unpacked', 'node_modules');
const archivedPaths = asar.listPackage(files.asar);
if (archivedPaths.some(p => p.startsWith('/out/control/'))) fail('local control panel must not ship in the app');
if (archivedPaths.some(p => p.startsWith('/out/mobile-fixture/') || p === '/out/main/phone-pairing.fixture.cjs')) fail('phone test fixtures must not ship in the app');
for (const name of ['@trycua', '@ubjs']) {
  if (existsSync(path.join(unpacked, name)) || archivedPaths.some(p => p.includes(`/node_modules/${name}/`))) {
    fail(`retired Computer Use dependency is packaged: ${name}`);
  }
}

const packagedMain = asar.extractFile(files.asar, 'out/main/index.js').toString('utf8');
const packagedPreload = asar.extractFile(files.asar, 'out/preload/index.js').toString('utf8');

if (existsSync(path.join(contents, 'Resources', 'notch')) ||
    packagedMain.includes('Show Bimax in the Notch')) {
  fail("retired God's Land integration is packaged");
}

for (const marker of ['Let Tasks Look at Other Apps', 'Let Tasks Use Other Apps',
  'createLookService', 'createLookDriver', 'BimaxCuTool', 'computer:control', 'computer:targets',
  'computer:state', 'Computer Use…', 'reflex-control', 'openMacControl()']) {
  if (packagedMain.includes(marker) || packagedPreload.includes(marker)) {
    fail(`retired Computer Use integration is packaged: ${marker}`);
  }
}
const packagedEngine = readFileSync(files.engine, 'utf8');
// Review and the worker independently open the same saved repair plan. Verify both compiled
// readers can accept real route filenames before shipping a mixed-generation local update.
for (const [label, source] of [['main', packagedMain], ['engine', packagedEngine]]) {
  const predicate = /^function validRepairFile\(\w+\) \{\n[^\n]+\n\}/m.exec(source)?.[0];
  if (!predicate) fail(`packaged ${label} is missing the repair path validator`);
  const passed = runInNewContext(`${predicate}\nvalidRepairFile('apps/mobile/app/(tabs)/[id].tsx') && !validRepairFile('../[id].tsx')`,
    {}, { timeout: 100 });
  if (passed !== true) fail(`packaged ${label} rejects Expo routes or accepts traversal in a saved plan`);
  const progress = /^function stageProgress\([^\n]+\{\n[\s\S]*?^\}/m.exec(source)?.[0];
  if (!progress) fail(`packaged ${label} is missing staged repair progress`);
  const retry = runInNewContext(`${progress}
    const stages = [{file: 'app/chat/[id].tsx'}];
    const failed = {state:'failed', kind:'edit', tool:'EditFileTool', path:stages[0].file};
    const checkpoint = {planApproval:'approved', steps:[failed]};
    const rejectsUnknownEffect = stageProgress(checkpoint, stages) === undefined;
    failed.rejectedEditFingerprint = 'a'.repeat(64);
    rejectsUnknownEffect && stageProgress(checkpoint, stages)?.pending.has(stages[0].file)
  `, { stageFiles: stage => [stage.file] }, { timeout: 100 });
  if (retry !== true) fail(`packaged ${label} cannot distinguish a rejected edit from an unknown effect`);
}
for (const name of ['LookAtAppTool', 'PressInAppTool', 'TypeInAppTool', 'ScrollInAppTool']) {
  if (packagedEngine.includes(name)) fail(`retired Computer Use engine tool is packaged: ${name}`);
}

// A shipped build must resolve its engine from inside the bundle and must not obey an environment
// override — "cannot walk to ../src or silently compile whichever engine happens to be beside it"
// (05_TARGET_ARCHITECTURE.md). Read from the packaged asar, not from source.
if (!packagedMain.includes('refusing a development fallback')) {
  fail('packaged main process does not refuse a development engine fallback');
}
// Since record 64's M4 there is no override left to refuse: the engine runs only as a worker thread, and the separate
// engine process with its BIMAX_ENGINE_CMD / BIMAX_ENGINE_TRANSPORT switches is gone. Matched on code, not on names,
// because a comment that explains the removal may keep the names.
for (const [pattern, what] of [
  [/utilityProcess\s*\.\s*fork\s*\(/, 'still forks the engine as a separate process (utilityProcess)'],
  [/env\s*\.\s*BIMAX_ENGINE_CMD\b/, 'still reads BIMAX_ENGINE_CMD'],
  [/env\s*\.\s*BIMAX_ENGINE_TRANSPORT\b/, 'still reads BIMAX_ENGINE_TRANSPORT'],
]) {
  if (pattern.test(packagedMain)) fail(`packaged main process ${what}`);
}
// The bundler keeps the module prefix (`new node_worker_threads.Worker(`), so allow one.
if (!/new\s+(?:[\w$]+\.)*Worker\s*\(/.test(packagedMain)) {
  fail('packaged main process never starts a worker thread, so it cannot run the engine');
}

console.log(`desktop package gate: PASS ${bundle}`);
console.log(`desktop package gate: PASS ${expectedArchitecture} app and native helpers, with the bundled JavaScript engine`);
console.log('desktop package gate: PASS retired Computer Use payload and IPC are absent');
console.log('desktop package gate: PASS packaged run resolves the engine from the bundle, as a worker thread, with no override');
