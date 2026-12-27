import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { advertisedOperations, reviewShiftCli } from '../core/shift.cli';
import { cliReviewSummary, validCliReview } from '../protocol/cli.review';
import { captureWorkspaceRevision } from '../review/workspace.revision';

const revision = 'a'.repeat(64);
const valid = { revision, checked: ['launch', 'missingOutput', 'missingInput', 'lostOutput'], failed: ['lostOutput'] };
test('only positive observations and known problems belong in a receipt', () => {
  expect(validCliReview(valid)).toBe(true);
  if (validCliReview(valid)) expect(cliReviewSummary(valid)).toContain('removed a previously successful output');
  for (const override of [{ revision: 'abc' }, { failed: ['outsideLink'] }, { checked: [] },
    { checked: ['launch', 'lostOutput', 'lostOutput'] }, { checked: ['launch', '__proto__'], failed: [] },
    { checked: ['incomplete'], failed: [] }, { checked: ['lostOutput'] }, { stdout: 'untrusted' }]) {
    expect(validCliReview({ ...valid, ...override })).toBe(false);
  }
});

test('help chooses from a limited vocabulary, never supplying executable text or paths', () => {
  expect(advertisedOperations([
    '  index <vault> [index-file]    Scan notes',
    '  explore <vault> [note]       Open a note',
    '  preview <root> <path>',
  ].join('\n'))).toEqual([
    { verb: 'index', folder: true, action: 'save', optional: true },
    { verb: 'explore', folder: true, action: 'read', optional: true },
  ]);
  expect(advertisedOperations('Usage: formatter <source> --output <file> [options]')).toEqual([
    { verb: '', folder: false, action: 'save', optional: false, flag: '--output' },
  ]);
  expect(advertisedOperations('Usage: demo convert <file> <destination>')[0]?.verb).toBe('convert');
  expect(advertisedOperations([
    'run-shell <source> <output>', 'view <directory> ../../config', 'export <input> <out> <required>',
    'render;exit <input> <output>', 'view <root> <path>;exit', 'preview <directory> --eval <path>',
    'generate <input> --arbitrary <output>', 'delete <directory> <file>',
  ].join('\n'))).toEqual([]);
});

const flags = {
  BIMAX_UNATTENDED: '1', BIMAX_SHIFT_BRANCH: 'bimax/night-abc', BIMAX_SHIFT_REVIEW: '1',
  BIMAX_THREAD_ROOT: '/not-a-real-folder', BIMAX_SHIFT_CLI_REVIEW: '1', BIMAX_SUBAGENT_DEPTH: '0',
};

test('ordinary jobs, sub-agents and non-continuous runs do not launch the probe', async () => {
  for (const disabled of [{ BIMAX_SHIFT_CLI_REVIEW: '0' }, { BIMAX_SHIFT_REVIEW: '0' },
    { BIMAX_SUBAGENT_DEPTH: '1' }, { BIMAX_UNATTENDED: '0' }]) {
    const env = jest.replaceProperty(process, 'env', { ...process.env, ...flags, ...disabled });
    try { await expect(reviewShiftCli(revision, new AbortController().signal)).resolves.toBeUndefined(); }
    finally { env.restore(); }
  }
});

const mac = process.platform === 'darwin' ? test : test.skip;
mac('real CLI checks distinguish a broken export and preview from repairs on a new revision', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-cli-test-')));
  const env = jest.replaceProperty(process, 'env', { ...process.env, ...flags,
    BIMAX_THREAD_ROOT: root, BIMAX_TEST_PRIVATE_MARKER: 'owner-only' });
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'core.hooksPath=/dev/null',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'ignore' });
  const write = (file: string, text: string) => fs.writeFileSync(path.join(root, file), text);
  const snapshot = async (source: string) => {
    write('app.cjs', source);
    git('add', '.');
    git('commit', '-qm', 'snapshot');
    const value = await captureWorkspaceRevision(root);
    expect(value).toBeTruthy();
    return value!;
  };
  const inspect = (hash: string) => reviewShiftCli(hash, new AbortController().signal);
  try {
    git('init', '-q');
    await expect(inspect(revision)).resolves.toBeUndefined();
    write('package.json', JSON.stringify({ name: 'fixture', bin: { fixture: './app.cjs' } }));
    const cli = [
      'const fs = require("node:fs"), path = require("node:path");',
      'const [op, root, item] = process.argv.slice(2);',
      'if (process.env.BIMAX_TEST_PRIVATE_MARKER) throw new Error("inherited environment");',
      'if (op === "--help") {',
      '  let writable = false;',
      '  try { fs.writeFileSync(path.join(__dirname, "unexpected"), ""); writable = true; } catch {}',
      '  if (writable) throw new Error("project permits writes");',
      '  console.log("export <folder> <out>\\nshow <root> [relative-path]\\n2 folder missing");',
      '} else if (fixed && !fs.existsSync(root)) process.exitCode = 2;',
      'else if (op === "export") fs.writeFileSync(item, fs.existsSync(root) ? "generated" : "");',
      'else if (op === "show" && item) {',
      '  const file = fs.realpathSync(path.join(root, item));',
      '  if (!fixed || path.dirname(file) === root) console.log(fs.readFileSync(file, "utf8"));',
      '  else process.exitCode = 2;',
      '}',
    ].join('\n');
    const broken = await snapshot('const fixed = false;\n' + cli);
    const first = await inspect(broken);
    expect(first?.failed).toEqual(['missingInput', 'lostOutput', 'outsideParent', 'outsideLink', 'missingFolder']);
    const repaired = await snapshot('const fixed = true;\n' + cli);
    await expect(inspect(broken)).resolves.toEqual({ revision: broken, checked: ['incomplete'], failed: ['incomplete'] });
    expect(await inspect(repaired)).toEqual({ revision: repaired, checked: first?.checked, failed: [] });
    expect(await captureWorkspaceRevision(root)).toBe(repaired);
    const noop = await snapshot('console.log("Usage: demo <input> -o <output>")');
    expect((await inspect(noop))?.failed).toEqual(['missingOutput']);
    const bad = await snapshot('require("./missing.cjs")');
    expect((await inspect(bad))?.failed).toEqual(['launch']);
    const unhandled = await snapshot('if (process.argv[2] === "--help") console.log("export <folder> <out>"); else process.exitCode = 2;');
    expect(await inspect(unhandled)).toEqual({ revision: unhandled, checked: ['launch'], failed: [] });
    const archive = [
      'const [file, a, b, date, clock] = process.argv.slice(2);',
      'if (file === "--help") { console.error("Usage: analyze <input.zip> <start-id> <end-id> <YYYYMMDD> <HH:MM>"); process.exit(2); }',
      'if (!a || !b || a === b || !date || !clock) throw Error("bad probe");',
      'const buf = require("node:fs").readFileSync(file);',
      'if (buf.readUInt32LE(0) !== 0x04034b50) { console.error("Bad ZIP"); process.exit(1); }',
      'const pos = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);',
      'const data = buf.subarray(pos, pos + buf.readUInt32LE(18));',
      'if (buf.readUInt16LE(8) === 8) require("node:zlib").inflateSync(data);',
      'console.error("Missing required file: records.csv"); process.exitCode = 1;',
    ].join('\n');
    const corrupt = await snapshot(archive);
    expect(await inspect(corrupt)).toEqual({ revision: corrupt, checked: ['launch', 'zipDecode'], failed: ['zipDecode'] });
    const fixed = await snapshot(archive.replace('inflateSync', 'inflateRawSync'));
    expect(await inspect(fixed)).toEqual({ revision: fixed, checked: ['launch', 'zipDecode'], failed: [] });
    const usageOnly = await snapshot('console.log("Usage: read <file.zip>"); process.exitCode = 2;');
    expect((await inspect(usageOnly))?.checked).toEqual(['launch']);
    const arbitrary = await snapshot('if (process.argv[2] !== "--help") throw Error("incorrect header check"); console.log("Usage: read <file.zip> --exec <cmd>");');
    expect((await inspect(arbitrary))?.checked).toEqual(['launch']);
    const controller = new AbortController();
    controller.abort();
    await expect(reviewShiftCli(unhandled, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 35_000);
