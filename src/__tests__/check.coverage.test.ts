import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startCheckCoverage } from '../core/check.coverage';
import { hashFileText } from '../memory/file-state-cache';
import { trackTurnEvidence } from '../protocol/turn.evidence';
import { engineEvents } from '../engine/events';

describe('Isolated Node check scope', () => {
  const oldRoot = process.env.BIMAX_THREAD_ROOT;
  const oldMode = process.env.BIMAX_ISOLATED_PROJECT;
  let project: string, root: string;
  const edits = new Map<string, string>();
  beforeEach(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-check-scope-')));
    root = path.join(project, 'worktree');
    mkdirSync(root);
    mkdirSync(path.join(project, 'scratch'));
    process.env.BIMAX_ISOLATED_PROJECT = '1';
    process.env.BIMAX_THREAD_ROOT = root;
    edits.clear();
    for (const [name, source] of [
      ['used.mjs', 'export const value = 3;'],
      ['unused.mjs', 'export const other = 5;'],
      ['partial.mjs', 'export function branch(flag) {\n  if (flag) return 2;\n  return 0;\n}'],
    ]) {
      const file = path.join(root, name);
      writeFileSync(file, source);
      edits.set(file, hashFileText(source));
    }
  });
  afterEach(() => {
    if (oldRoot === undefined) delete process.env.BIMAX_THREAD_ROOT;
    else process.env.BIMAX_THREAD_ROOT = oldRoot;
    if (oldMode === undefined) delete process.env.BIMAX_ISOLATED_PROJECT;
    else process.env.BIMAX_ISOLATED_PROJECT = oldMode;
    rmSync(project, { recursive: true, force: true });
  });

  it('measures missed branches and unloaded files in the original run and cleans up', async () => {
    const coverage = (await startCheckCoverage(root, edits))!;
    try {
      writeFileSync(path.join(root, 'test.mjs'), [
        "import { value } from './used.mjs';",
        "import { branch } from './partial.mjs';",
        "import assert from 'node:assert/strict';",
        'assert.equal(branch(false) + value, 3);',
      ].join('\n'));
      execFileSync(process.execPath, ['--test', 'test.mjs'], {
        cwd: root, env: { ...process.env, NODE_V8_COVERAGE: coverage.dir },
      });
      expect(await coverage.read()).toEqual({ files: ['used.mjs'], gaps: [
        { file: 'unused.mjs', notObserved: true }, { file: 'partial.mjs', missedRangeStartLines: [2], excerpts: [{ line: 2, source: 'if (flag) return 2;' }] },
      ] });
      writeFileSync(path.join(root, 'used.mjs'), 'export const value = 8;');
      expect(await coverage.read()).toBeUndefined();
    } finally { await coverage.dispose(); }
    expect(existsSync(coverage.dir)).toBe(false);
  });

  it('reports a visible entry missing from a green capture and rejects stale sources', async () => {
    const file = path.join(root, 'skipped.mjs');
    const text = 'throw new Error("skipped");';
    writeFileSync(file, text);
    const coverage = (await startCheckCoverage(root, edits, new Map([[file, hashFileText(text)]])))!;
    try {
      execFileSync(process.execPath, ['used.mjs'], {cwd: root, env: {...process.env, NODE_V8_COVERAGE: coverage.dir}});
      expect((await coverage.read())?.gaps).toContainEqual({file: 'skipped.mjs', notObserved: true});
      writeFileSync(file, 'changed');
      expect(await coverage.read()).toBeUndefined();
    } finally { await coverage.dispose(); }
  });

  it('merges complementary branch execution across processes without crediting a never-called function', async () => {
    const file = path.join(root, 'partial.mjs');
    const source = 'export function branch(flag) {\n  if (flag) return 2;\n  return 0;\n}\nexport function never() { return 1; }';
    writeFileSync(file, source);
    const coverage = (await startCheckCoverage(root, new Map([[file, hashFileText(source)]])))!;
    try {
      for (const flag of [true, false]) {
        execFileSync(process.execPath, ['--input-type=module', '-e', `import { branch } from './partial.mjs'; branch(${flag});`], {
          cwd: root, env: { ...process.env, NODE_V8_COVERAGE: coverage.dir },
        });
      }
      expect((await coverage.read())?.gaps).toMatchObject([{ file: 'partial.mjs', missedRangeStartLines: [5] }]);
    } finally { await coverage.dispose(); }
  });

  it('identifies a skipped assertion in a green script without attributing coverage to its test file', async () => {
    const file = path.join(root, 'test.mjs');
    const text = [
      "import assert from 'node:assert/strict';",
      "import { value } from './used.mjs';",
      'assert.equal(value, 3);',
      'if (value > 10) {',
      '  assert.equal(value, 40);',
      '}',
    ].join('\n');
    writeFileSync(file, text);
    const coverage = (await startCheckCoverage(root, edits, new Map([[file, hashFileText(text)]])))!;
    try {
      execFileSync(process.execPath, ['test.mjs'], { cwd: root, env: { ...process.env, NODE_V8_COVERAGE: coverage.dir } });
      const measured = await coverage.read();
      expect(measured?.gaps).toContainEqual({ file: 'test.mjs', missedAssertionLines: [5] });
      expect(measured?.files).toEqual(['used.mjs']);
    } finally { await coverage.dispose(); }
  });

  it('never follows linked reports or enables coverage outside Isolated', async () => {
    const coverage = (await startCheckCoverage(root, edits))!;
    symlinkSync(path.join(root, 'used.mjs'), path.join(coverage.dir, 'coverage-1-2-3.json'));
    expect(await coverage.read()).toBeUndefined();
    await coverage.dispose();
    expect(existsSync(path.join(root, 'used.mjs'))).toBe(true);
    delete process.env.BIMAX_ISOLATED_PROJECT;
    expect(await startCheckCoverage(root, edits)).toBeUndefined();
  });

  it('keeps a green check green, describes its limits and replaces them on a new result', () => {
    const evidence = trackTurnEvidence(Date.now(), ['partial.mjs'], 'npm test');
    try {
      engineEvents.emit('review_evidence', { command: 'npm test', ok: true, executionGaps: ['partial.mjs'] });
      expect(evidence.report()).toMatchObject({ incomplete: false, text: expect.stringContaining('unexercised in `partial.mjs`') });
      expect(evidence.verificationContinuation()).toBeUndefined();
      expect(evidence.report()?.coverageNote).toContain('`npm test` left code unexercised in `partial.mjs`');
      engineEvents.emit('review_evidence', { command: 'npm test', ok: true, executionGaps: [] });
      expect(evidence.report()?.text).not.toContain('unexercised');
      expect(evidence.report()?.coverageNote).toBeUndefined();
    } finally { evidence.dispose(); }
  });
});

test('runtime observations survive an opaque check without granting retry permission', async () => {
  const { FailedVerificationCache } = await import('../core/failed.verification');
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-opaque-')));
  try {
    const cache = new FailedVerificationCache();
    const file = path.join(cwd, 'edited.mjs');
    const source = 'export const value = 1;';
    writeFileSync(file, source);
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node "$ENTRY"' } }));
    cache.noteEdits([{ path: file, hash: hashFileText(source) }]);
    const first = (await cache.inspect('npm test', cwd))!;
    expect(first.editedSources?.()).toBeUndefined();
    await first.beforeLaunch();
    expect(first.editedSources?.()?.get(file)).toEqual(hashFileText(source));
    first.record(1, 'failed');
    expect((await cache.inspect('npm test', cwd))?.refusal).toBeDefined();
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('a swallowed TAP failure retains its assertion even if the middle is truncated', async () => {
  const { testFailureDetails, testReportProblem } = await import('../utils/test.report');
  const { commandPreview } = await import('../utils/command.output');
  const verbose = 'detail\n'.repeat(8000);
  const output = verbose + 'not ok 2 - rejects invalid values\n  ---\n  error: missing rejection\n  ...\n' + verbose +
    '# tests 2\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1';
  expect(commandPreview(output)).not.toContain('missing rejection');
  expect(testReportProblem(output)).toBe('failed');
  expect(testFailureDetails(output)).toMatchObject({ failures: 1, diagnostics: [expect.stringContaining('missing rejection')] });
  expect(testFailureDetails('not ok 2 - arbitrary text')).toBeUndefined();
});
