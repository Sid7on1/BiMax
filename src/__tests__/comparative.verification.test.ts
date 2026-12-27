import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { FailedVerificationCache } from '../core/failed.verification';
import { hashFileText } from '../memory/file-state-cache';
import { engineEvents } from '../engine/events';
import { requestedVerificationCommands, trackTurnEvidence } from '../protocol/turn.evidence';
import { offlineProjectCheck, traceExecutedChecks, traceShellChecks } from '../tools/shell.checks';

describe('bounded CommonJS verification', () => {
  let cwd: string;
  const save = (file: string, text: string) => writeFileSync(path.join(cwd, file), text);
  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-imports-')));
    mkdirSync(path.join(cwd, 'lib'));
    save('package.json', JSON.stringify({ scripts: { test: 'node --test unit.cjs' } }));
    save('unit.cjs', "const check = require('./'); check();");
    save('index.js', "module.exports = require('./lib/impl');");
    save('lib/impl.js', "require('node:stream'); require('string_decoder');");
  });
  afterEach(() => rmSync(cwd, {recursive:true, force:true}));

  async function failed() {
    const cache = new FailedVerificationCache();
    const attempt = (await cache.inspect('npm test', cwd))!;
    expect(await attempt.beforeLaunch()).toBeUndefined();
    attempt.record(1, '');
    return cache;
  }

  test('built-in event listeners keep discovered stream tests traceable across source repairs', async () => {
    save('reader.test.js', "const { once } = require('node:events'); const read = require('./index');");
    const cache = new FailedVerificationCache();
    const attempt = (await cache.inspect('node --test', cwd))!;
    expect(await attempt.beforeLaunch()).toBeUndefined();
    expect(attempt.observedInputs?.()?.has(path.join(cwd, 'lib/impl.js'))).toBe(true);
    attempt.record(1, '');
    const text = "const { EventEmitter } = require('events'); module.exports = () => new EventEmitter();";
    save('lib/impl.js', text);
    cache.noteEdits([{ path: path.join(cwd, 'lib/impl.js'), hash: hashFileText(text) }]);
    const retry = (await cache.inspect('node --test', cwd))!;
    expect(retry.refusal).toBeUndefined();
    expect(await retry.beforeLaunch()).toBeUndefined();
    retry.record(1, '');
    // A different import can still introduce outside inputs.
    const opaque = "module.exports = require('node:fs');";
    save('lib/impl.js', opaque);
    cache.noteEdits([{ path: path.join(cwd, 'lib/impl.js'), hash: hashFileText(opaque) }]);
    expect((await cache.inspect('node --test', cwd))!.refusal?.message).toContain('inputs changed');
  });

  test('binds a package main and extensionless transitive reads to a verified edit', async () => {
    save('package.json', JSON.stringify({main:'index.js', scripts:{test:'node --test unit.cjs'}}));
    const cache = await failed();
    const text = 'module.exports = () => 1;';
    save('lib/impl.js', text);
    cache.noteEdits([{path:path.join(cwd, 'lib/impl.js'),hash:hashFileText(text)}]);
    const retry = (await cache.inspect('npm test',cwd))!;
    expect(retry.refusal).toBeUndefined();
    expect(await retry.beforeLaunch()).toBeUndefined();
    expect(retry.observedInputs?.()?.size).toBe(4);
  });

  test('tracks a fixed working-directory import through an edit and rechecks it at dispatch', async () => {
    save('unit.cjs', "require('./lib/runner');");
    save('lib/runner.js', "require(process.cwd() + '/lib/impl');");
    const cache = await failed();
    const text = 'module.exports = 42;';
    save('lib/impl.js', text);
    cache.noteEdits([{ path: path.join(cwd, 'lib/impl.js'), hash: hashFileText(text) }]);
    const retry = (await cache.inspect('npm test', cwd))!;
    expect(retry.refusal).toBeUndefined();
    expect(await retry.beforeLaunch()).toBeUndefined();
    expect(retry.observedInputs?.()?.get(path.join(cwd, 'lib/impl.js'))?.hash).toBe(hashFileText(text));
    const next = (await cache.inspect('npm test', cwd))!;
    expect(next.refusal).toBeUndefined();
    save('lib/impl.js', 'module.exports = null;');
    expect(await next.beforeLaunch()).toBeDefined();
  });

  test('rechecks shadowing and external edits between approval and dispatch', async () => {
    const cache = await failed();
    const attempt = (await cache.inspect('npm test',cwd))!;
    expect(attempt.refusal).toBeUndefined();
    save('lib/impl','module.exports = 0');
    expect(await attempt.beforeLaunch()).toBeDefined();
    rmSync(path.join(cwd,'lib/impl'));
    save('lib/impl.js', 'module.exports = 2');
    expect((await cache.inspect('npm test',cwd))?.refusal).toBeDefined();
  });

  test.each(['node:crypto','crypto'])('tracks builtins and fixed environment reads, including drift at launch (%s)', async builtin => {
    save('lib/impl.js', `require('${builtin}'); typeof process === 'object' && process.env && process.env.LOG_CHANNEL;`);
    const cache = new FailedVerificationCache();
    const inspect = async () => (await cache.inspect('npm test',cwd))!;
    const first = await inspect();
    expect(await first.beforeLaunch(undefined,{LOG_CHANNEL:'a'})).toBeUndefined();
    first.record(1, '');
    const changed = await inspect();
    expect(changed.refusal).toBeUndefined();
    expect(await changed.beforeLaunch(undefined,{LOG_CHANNEL:'b'})).toBeDefined();
    const retry = await inspect();
    expect(await retry.beforeLaunch(undefined,{LOG_CHANNEL:'a'})).toBeUndefined();
    expect(retry.observedInputs?.()?.size).toBe(4);
  });

  test.each(['process.env[key]', 'process.env.LOG_CHANNEL = "changed"', 'const snapshot = process.env', 'require("node:fs")', "require(process.argv[1])", "import './lib/impl'", "require('../outside')",
    "require(process.cwd() + '/' + name)", "require(process.cwd() + '/../outside')",
    "require(process.cwd() + '/link')", "require(process.cwd() + 'index.js')",
    "const process = other; require(process.cwd() + '/lib/impl')",
    "process.chdir('lib'); require(process.cwd() + '/lib/impl')",
    "require('./link')"])('opaque or escaping dependencies stay blocked: %s', async code => {
    symlinkSync('index.js', path.join(cwd,'link.js'));
    save('index.js',code);
    expect((await (await failed()).inspect('npm test',cwd))?.refusal).toBeDefined();
  });
});

test('a separate diagnostic cannot turn a failed producer green or allow automatic execution', async () => {
  const command = 'node --test does-not-exist.cjs; echo "diagnostic"; node /dev/null.js';
  const trace = traceShellChecks(command)!;
  expect(offlineProjectCheck(command)).toBe(false);
  expect(trace.commands).toEqual(['node --test does-not-exist.cjs']);
  const child = spawn('/bin/sh', ['-c', trace.script], {stdio:['ignore','ignore','ignore','pipe']});
  trace.attach(child);
  await once(child,'close');
  trace.collect();
  expect(trace.receipts).toEqual([{command:trace.commands[0],exitCode:1}]);
});

test('explicit timing, masked checks and unsupported totals stay distinct', () => {
  const request = 'Run npm test before and after the change. Explain any limitations.';
  expect(requestedVerificationCommands(request)).toEqual(['npm test']);
  const evidence = trackTurnEvidence(Date.now(), ['src.js'], 'npm test');
  try {
    engineEvents.emit('review_evidence',{command:'npm test',ok:true,wrapped:true});
    expect(evidence.report()?.incomplete).toBe(true);
    expect(evidence.report()?.text).toContain('inside a shell command');
    expect(evidence.verificationContinuation()).toContain('npm test');
    engineEvents.emit('review_evidence',{command:'npm test',ok:true,passes:2});
    expect(evidence.report()?.incomplete).toBe(false);
    const text = evidence.qualifyCounts('Fixed the parser. 2 tests passed. All 51 assertions passed. 80 tests passed.');
    expect(text).toContain('Fixed the parser. 2 tests passed.');
    expect(text).not.toMatch(/51|80/);
    expect(evidence.qualifyCounts('`20 assertions passed`')).toBe('`20 assertions passed`');
    const probe = evidence.qualifyCounts('I also ran 30 ad-hoc assertions against the API. All passed. Tests remain unchanged.');
    expect(probe).not.toMatch(/30|all passed/i);
    expect(probe).toContain('against the API');
    expect(probe).toContain('Tests remain unchanged.');
    expect(evidence.qualifyCounts('We executed 19 manual tests.')).not.toContain('19');
    expect(evidence.qualifyCounts('Run 5 tests tomorrow. I ran 2 tests.')).toBe('Run 5 tests tomorrow. I ran 2 tests.');
    expect(evidence.qualifyCounts('I ran 3 assertions. One failed.')).toContain('One failed.');
  } finally { evidence.dispose(); }
});

describe('editing conclusions', () => {
  const suite = {command: 'npm test', ok: true, passes: 2, repoWide: true, coveredFiles: []};
  const success = 'Fixed the parser. All tests passed.';
  test('a separate green check cannot clear a failure, even across another edit', () => {
    const turn = trackTurnEvidence(Date.now(), ['src/parser.ts']);
    const lint = {command: 'npm run lint', ok: false};
    try {
      engineEvents.emit('review_evidence', lint);
      engineEvents.emit('review_evidence', suite);
      expect(turn.editConclusion(success, turn.report()!.text)).toBe(turn.report()!.text);
      engineEvents.emit('review_change', {file:'src/parser.ts'});
      engineEvents.emit('review_evidence', suite);
      expect(turn.editConclusion(success, turn.report()!.text)).toBe(turn.report()!.text);
      engineEvents.emit('review_evidence', {...lint, ok: true});
      expect(turn.editConclusion(success, turn.report()!.text)).toBe(success);
    } finally { turn.dispose(); }
  });

  test.each([
    { repoWide: false, checkedFiles: [] },
    { repoWide: false, checkedFiles: ['other/parser.ts'] },
    { repoWide: false, coveredFiles: ['other/parser.ts'] },
    { files: ['other/parser.ts'] },
    { repoWide: false },
  ])('a scoped check must cover the edit (%j)', scope => {
    const turn = trackTurnEvidence(Date.now(), ['src/parser.ts']);
    try {
      engineEvents.emit('review_evidence', {command:'npm test', ok:true, passes:2, ...scope});
      const receipt = turn.report()!.text;
      const result = turn.editConclusion('The parser trims whitespace. ' + success, receipt);
      expect(result).toContain('The parser trims whitespace.');
      expect(result).toContain(receipt);
      expect(result).not.toMatch(/fixed|all tests passed/i);
      const accurate = 'The parser trims whitespace. 2 tests passed. The integration path remains unverified.';
      expect(turn.editConclusion(accurate, receipt)).toBe(accurate);
    } finally { turn.dispose(); }
  });

  test('two current test runs can cover separate edits, but a compiler check cannot stand in for either', () => {
    const turn = trackTurnEvidence(Date.now(), ['src/parser.ts', 'src/input.ts']);
    try {
      engineEvents.emit('review_evidence', {command:'npm run parser', ok:true, passes:2, checkedFiles:['./src/parser.ts']});
      engineEvents.emit('review_evidence', {command:'tsc', ok:true, checkedFiles:['src/input.ts']});
      expect(turn.editConclusion(success, turn.report()!.text)).not.toContain('Fixed');
      engineEvents.emit('review_test_report', {command:'node input.js', passes:2, reportedCoverageFiles:['src/input.ts']});
      expect(turn.editConclusion(success, turn.report()!.text)).toBe(success);
    } finally { turn.dispose(); }
  });

  test('a gap in one run survives another successful command', () => {
    const turn = trackTurnEvidence(Date.now(), ['src/parser.ts']);
    try {
      engineEvents.emit('review_evidence', {...suite, command:'npm run unit', executionGaps:['src/parser.ts']});
      engineEvents.emit('review_evidence', suite);
      expect(turn.editConclusion(success, turn.report()!.text)).toBe(turn.report()!.text);
    } finally { turn.dispose(); }
  });

  test('older saved totals only imply full scope for a repository-wide command', () => {
    for (const command of ['node verify.js', 'node --test other.js', 'npm test']) {
      const turn = trackTurnEvidence(Date.now(), ['src/parser.ts'], [], [{command, ok:true, passes:2}]);
      try {
        const answer = turn.editConclusion(success, turn.report()!.text);
        if (command === 'npm test') expect(answer).toBe(success);
        else expect(answer).not.toContain('Fixed');
      } finally { turn.dispose(); }
    }
  });

  test('a missing requested check blocks broad success and preserves examples and explicit limitations', () => {
    const turn = trackTurnEvidence(Date.now(), ['src/parser.ts'], ['npm test', 'npm run lint']);
    try {
      engineEvents.emit('review_evidence', suite);
      const example = 'Use `fixed` to set the width. Not all checks passed.\n~~~text\nAll tests passed.\n~~~';
      const receipt = turn.report()!.text;
      expect(turn.editConclusion(example + '\n' + success, receipt)).toBe(example + '\n\n' + receipt);
      expect(turn.qualifyCounts('2 tests passed. All checks passed.')).not.toContain('All checks passed');
      expect(turn.qualifyCounts(example)).toBe(example);
    } finally { turn.dispose(); }
  });

  test('unsupported totals in test summaries are corrected without changing code or accurate results', () => {
    const turn = trackTurnEvidence(Date.now(), ['src/parser.ts']);
    try {
      engineEvents.emit('review_evidence', suite);
      const result = turn.qualifyCounts('Tests: 42 passed. 2 passed. **99 tests passed**.\n`88 passed`\n~~~\n77 passed\n~~~');
      expect(result).not.toMatch(/42|99/);
      expect(result).toContain('2 passed.');
      expect(result).toContain('`88 passed`\n~~~\n77 passed\n~~~');
    } finally { turn.dispose(); }
  });
});

test('a version prefix and a display filter still require approval and cannot mask the producer exit', async () => {
  const cmd = 'node --version && node --test does-not-exist.cjs 2>&1 | tail -30';
  const trace = traceShellChecks(cmd)!;
  expect(offlineProjectCheck(cmd)).toBe(false);
  const child = spawn('/bin/sh', ['-c',trace.script], {stdio:['ignore','ignore','ignore','pipe']});
  trace.attach(child);
  const [exit] = await once(child,'close');
  trace.collect();
  expect(exit).toBe(0);
  expect(trace.receipts).toEqual([{command:'node --test does-not-exist.cjs',exitCode:1}]);
});

test('printing the first pipeline status cannot hide a failed test or confer permission', async () => {
  const command = 'node --test does-not-exist.cjs 2>&1 | tail -60; echo "=== TEST EXIT: ${PIPESTATUS[0]} ==="';
  expect(offlineProjectCheck(command)).toBe(false);
  expect(traceShellChecks(command.replace('[0]', '[$(false)]'), true)).toBeUndefined();
  const trace = traceShellChecks(command, true)!;
  expect(trace.commands).toEqual(['node --test does-not-exist.cjs']);
  const child = spawn('/bin/sh', ['-c', trace.script], {stdio:['ignore','ignore','ignore','pipe']});
  trace.attach(child);
  await once(child, 'close');
  trace.collect();
  expect(child.exitCode).toBe(0);
  expect(trace.receipts).toEqual([{ command:trace.commands[0], exitCode:1 }]);
});

test.each([0, 1])('a background typecheck and lint chain preserves the lint exit %i', async lintExit => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bimax-check-chain-'));
  try {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({
      private: true, scripts: { typecheck: 'exit 0', lint: 'exit ' + lintExit },
    }));
    const cmd = 'echo "===== TYPECHECK =====" && npm run typecheck 2>&1 | tail -30 && echo "===== LINT =====" && npm run lint 2>&1 | tail -40';
    const trace = traceShellChecks(cmd, true)!;
    const child = spawn('/bin/sh', ['-c', trace.script], {
      cwd, env: { ...process.env, npm_config_offline: 'true', npm_config_update_notifier: 'false' },
      stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    });
    trace.attach(child);
    await once(child, 'close');
    trace.collect();
    expect(child.exitCode).toBe(0);
    expect(trace.receipts).toEqual([
      { command: 'npm run typecheck', exitCode: 0 },
      { command: 'npm run lint', exitCode: lintExit },
    ]);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('only an authorized offline macOS job substitutes a process deadline for timeout', () => {
  const command = 'timeout 2m npm test 2>&1 | tail -80';
  const trace = traceExecutedChecks(command, true, true)!;
  expect(traceExecutedChecks(command, true)?.script).toContain('timeout 2m');
  if (process.platform === 'darwin') {
    expect(trace.deadlineMs).toBe(120000);
    expect(trace.script).not.toContain('timeout 2m');
    expect(trace.script).toContain('npm test 2>&1');
  } else expect(trace.script).toContain('timeout 2m');
});

test('reporting keeps a separately attempted suite distinct from a failed pipeline until the revision changes', () => {
  const turn = trackTurnEvidence(Date.now());
  try {
    expect(turn.verificationSnapshot()).toBeUndefined();
    engineEvents.emit('review_evidence', {command:'npm run quality',ok:false,workspaceRevision:'a'});
    engineEvents.emit('review_evidence', {command:'npm test',ok:false,workspaceRevision:'a'});
    expect(JSON.parse(turn.verificationSnapshot()!).outcomes).toEqual([
      {command:'npm run quality',result:'failed'}, {command:'npm test',result:'failed'},
    ]);
    engineEvents.emit('review_evidence', {command:'npm test',ok:true,passes:4,workspaceRevision:'a'});
    expect(JSON.parse(turn.verificationSnapshot()!).outcomes).toHaveLength(2);
    expect(turn.verificationSnapshot()).toContain('"reportedPasses":4');
    engineEvents.emit('review_evidence', {command:'npm run lint',ok:true,workspaceRevision:'b'});
    expect(JSON.parse(turn.verificationSnapshot()!).outcomes).toEqual([{command:'npm run lint',result:'exited zero'}]);
  } finally { turn.dispose(); }
});

test('a resolved, refused or stale check cannot extend investigation', () => {
  const turn = trackTurnEvidence(Date.now());
  const command = 'node regression.cjs';
  try {
    const failed = {command, ok:false, workspaceRevision:'a'};
    engineEvents.emit('review_evidence', failed);
    expect(turn.hasOpenFailure()).toBe(true);
    engineEvents.emit('review_evidence', {...failed,ok:true});
    expect(turn.hasOpenFailure()).toBe(false);
    engineEvents.emit('review_evidence', failed);
    engineEvents.emit('verification_started',{command,workspaceRevision:'b'});
    expect(turn.hasOpenFailure()).toBe(false);
    engineEvents.emit('review_evidence', failed);
    engineEvents.emit('verification_retry_blocked',{command,reason:'changed'});
    expect(turn.hasOpenFailure()).toBe(false);
  } finally { turn.dispose(); }
});
