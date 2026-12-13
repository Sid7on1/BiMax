import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { observeClaim, observeCommandOutcome, claimPath, commandOutput, reportedNodeTests } from '../outcome.sensor';
import { EpistemicLedger, __setEpistemicLedger } from '../epistemic.ledger';
import { EventLedger, __setEventLedger } from '../event.ledger';
import * as selfModel from '../self.model';
import { Span, AttrValue, toOtlpJson } from '../../telemetry/trace';
import { createBashTool } from '../../tools/implementations/bash.tool';
import { engineEvents } from '../../engine/events';
import * as session from '../../engine/session';
import * as sessionRecorder from '../../engine/session.recorder';
import { ReviewManager } from '../../review/review.manager';
import { observeToolOutcome } from '../../core/tool.outcome.observers';
import { freshTestReport, verificationState } from '../../review/review.verdict';
import type { TypedOutcome } from '../../tools/outcome';

function capture(id: string) {
  const attributes: Record<string, AttrValue> = {};
  const span: Span = { context: { traceId: 'live-test', spanId: id },
    setAttribute: (k, v) => { attributes[k] = v; },
    setAttributes: values => { Object.assign(attributes, values); }, end: () => {} };
  return { span, attributes };
}

describe('reachable command outcome sensor', () => {
  let root: string, ledger: EpistemicLedger, events: EventLedger;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-sensor-'));
    jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
    ledger = new EpistemicLedger(root); events = new EventLedger(root);
    __setEpistemicLedger(ledger); __setEventLedger(events);
  });
  afterEach(() => {
    ledger.saveNow(); __setEpistemicLedger(null); __setEventLedger(null);
    jest.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true });
  });
  it('uses measured execution scope even for a passing project test', () => {
    ledger.openClaim('ts', 0.8, 'src/a.ts');
    ledger.openClaim('ts', 0.8, 'src/b.ts');
    const result = observeCommandOutcome(capture('measured').span, {
      command: 'npm test', result: 'passed', exitCode: 0, background: false, cwd: root, checkedFiles: ['src/a.ts'],
    });
    expect(result).toMatchObject({ settled: 1, repoWide: false, checkedFiles: ['src/a.ts'] });
    expect(ledger.stats().open).toBe(1);
  });
  it('decodes Bash JSON output, persists an exact-file refutation and records the transition', () => {
    observeClaim(capture('edit').span, 'WriteFileTool', 'ts', 0.8, 'src/a.ts', root);
    const check = capture('check');
    const result = observeCommandOutcome(check.span, { command: 'npx tsc src/a.ts',
      result: JSON.stringify({ stdout: '', stderr: '\nsrc/a.ts(1,1): error TS2322: wrong type\n' }),
      exitCode: 2, background: false, cwd: root });
    expect(result?.settled).toBe(1);
    expect(check.attributes['bimax.evidence.files']).toEqual(['src/a.ts']);
    expect(new EpistemicLedger(root).stats()).toMatchObject({ open: 0, resolved: 1 });
    expect(events.byType('evidence')[0].payload).toMatchObject({
      spanId: 'check', before: { open: 1, resolved: 0 }, after: { open: 0, resolved: 1 },
    });
  });
  it('red output naming no files retains the claim even when the command names it', () => {
    observeClaim(capture('edit').span, 'WriteFileTool', 'ts', 0.8, 'src/a.ts', root);
    const check = capture('check');
    const result = observeCommandOutcome(check.span, { command: 'npx tsc src/a.ts',
      result: JSON.stringify({ stderr: 'compiler unavailable' }), exitCode: 1, background: false, cwd: root });
    expect(result?.settled).toBe(0);
    expect(check.attributes['bimax.evidence.files']).toEqual([]);
    expect(new EpistemicLedger(root).stats()).toMatchObject({ open: 1, resolved: 0 });
  });
  it.each([{ background: true, exitCode: 0 }, { background: false, exitCode: undefined },
    { background: false, exitCode: NaN }, { background: false, exitCode: -1 }])('does not score incomplete execution %j', args => {
    const check = capture('check');
    expect(observeCommandOutcome(check.span, { command: 'npm test', result: 'src/a.ts: error', cwd: root, ...args })).toBeNull();
    expect(check.attributes).toEqual({}); expect(events.count()).toBe(0);
  });
  it('does not upgrade a green mention into scoped trace verification', () => {
    const check = capture('check');
    observeCommandOutcome(check.span, { command: 'npm test', result: 'src/a.ts', exitCode: 0, background: false, cwd: root });
    expect(check.attributes['bimax.evidence.output_files']).toEqual(['src/a.ts']);
    expect(check.attributes['bimax.evidence.files']).toEqual([]);
  });
  it.each(['fail', 'cancelled', 'skipped', 'todo'])('does not certify a zero-exit report with only %s tests', field => {
    const stdout = '# tests 1\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 3'
      .replace(field + ' 0', field + ' 1');
    const check = capture('check');
    const result = observeCommandOutcome(check.span, {
      command: 'npm test', result: JSON.stringify({ stdout }), exitCode: 0, background: false, cwd: root,
    });
    expect(result).toMatchObject({ ok: false, problem: ['fail', 'cancelled'].includes(field) ? 'failed' : 'empty' });
    expect(check.attributes['bimax.evidence.exit_code']).toBe(0);
  });
  it('a successful wrapper retry clears its own failure without granting file coverage', () => {
    const changes = [{ file: 'source.cjs', lastAt: 1 }];
    const command = 'node wrapper.cjs';
    const failed = { command, at: 2, ok: false };
    const passed = { command, at: 3, ok: true, reportedPasses: 3 };
    expect(verificationState(changes, [failed, { ...passed, command: 'node other.cjs' }])).toBe('verification_failed');
    expect(verificationState(changes, [failed, passed])).toBe('unverified');
  });
  it('keeps a nested test failure until the same command reports a passing rerun', async () => {
    const { trackTurnEvidence } = await import('../../protocol/turn.evidence');
    const evidence = trackTurnEvidence(Date.now(), ['source.cjs']);
    const command = 'node wrapper.cjs';
    const run = (fail: number, background: boolean) => {
      const stdout = `# tests 1\n# suites 0\n# pass ${1 - fail}\n# fail ${fail}\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1`;
      const result = JSON.stringify({ stdout });
      const typed = { status: fail ? 'error' : 'ok', exitCode: fail } as TypedOutcome;
      observeToolOutcome({ call: { id: 'wrap', name: 'BashTool', args: JSON.stringify({
        command: fail ? 'cd ' + root + ' && ' + command : command,
      }) }, result, typed, isError: !!fail, span: capture('wrap').span, durationMs: 1, cwd: root, background });
    };
    try {
      run(1, true);
      expect(evidence.report()?.incomplete).toBe(false);
      run(1, false);
      engineEvents.emit('review_evidence', { command: 'npm run typecheck', ok: true });
      expect(evidence.report()).toMatchObject({ incomplete: true, text: expect.stringContaining(command) });
      run(0, false);
      expect(evidence.report()?.incomplete).toBe(false);
    } finally { evidence.dispose(); }
  });
  it.each([false, true])('preserves the real Node wrapper receipt with runner coverage enabled: %s', async coverage => {
    fs.writeFileSync(path.join(root, 'source.cjs'), 'exports.add = (a, b) => a + b;');
    fs.writeFileSync(path.join(root, 'unexecuted.cjs'), 'exports.add = (a, b) => a - b;');
    fs.writeFileSync(path.join(root, 'probe.test.cjs'), "require('node:test')('real test', () => require('node:assert').equal(require('./source.cjs').add(2, 2), 4));");
    const args = coverage
      ? ['--test', '--experimental-test-coverage', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=lcov', '--test-reporter-destination=stdout', '--test-coverage-exclude=*.test.cjs', 'probe.test.cjs']
      : ['--test', 'probe.test.cjs'];
    fs.writeFileSync(path.join(root, 'run-jest.cjs'), `require('node:child_process').execFileSync(process.execPath, ${JSON.stringify(args)}, { stdio: 'inherit' });`);
    // Use the actual session layout. A delayed review save at the project
    // root would itself change the workspace while the wrapper was running.
    jest.spyOn(session, 'sessionDir').mockReturnValue(path.join(root, '.breakglass', 'sessions'));
    jest.spyOn(sessionRecorder, 'getSessionRecorder').mockReturnValue({ currentId: () => 'wrapper' } as ReturnType<typeof sessionRecorder.getSessionRecorder>);
    const review = new ReviewManager();
    review.syncSession();
    review.onChange({ tool: 'EditFileTool', file: 'source.cjs' });
    ledger.openClaim('js', 0.8, 'source.cjs');
    const onReport = (report: Parameters<ReviewManager['onReportedTests']>[0]) => review.onReportedTests(report);
    const flush = () => review.saveNow();
    engineEvents.once('verification_started', flush);
    engineEvents.on('review_test_report', onReport);
    try {
      let typed: TypedOutcome | undefined;
      const command = 'node run-jest.cjs';
      const result = await createBashTool({ approveTaskExecution: async () => undefined } as any)
        .execute({ command }, { cwd: root, reportOutcome: (report: TypedOutcome) => { typed = report; } });
      expect(typed?.exitCode).toBe(0);
      expect(typed?.workspaceRevision).toEqual(expect.any(String));
      const outcome = { call: { id: 'wrap', name: 'BashTool', args: JSON.stringify({ command }) },
        result: String(result), typed, isError: false, span: capture('wrap').span, durationMs: 1, cwd: root, background: false };
      observeToolOutcome(outcome);
      const snapshot = review.snapshot();
      expect(snapshot.verifications).toEqual([expect.objectContaining({ command, ok: true, reportedPasses: 1, repoWide: false, coveredFiles: [], settled: 0 })]);
      expect(snapshot.verifications[0].reportedCoverageFiles).toEqual(coverage ? ['source.cjs'] : undefined);
      expect(freshTestReport(snapshot.changes, snapshot.verifications)).toBe(1);
      expect(snapshot.state).toBe('unverified');
      expect(snapshot.nextAction).toMatch(/reported passing tests/);
      expect(ledger.stats().open).toBe(1);
      const restored = new ReviewManager();
      restored.syncSession();
      try {
        expect(restored.snapshot().verifications).toEqual(snapshot.verifications);
      } finally {
        restored.shutdown();
      }
      observeToolOutcome({ ...outcome, typed: { ...typed!, exitCode: 1 } });
      observeToolOutcome({ ...outcome, background: true });
      expect(review.snapshot().verifications).toHaveLength(1);
      expect(reportedNodeTests(command, JSON.stringify({ stdout: '# tests 0\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1' }), root)).toBeUndefined();
      expect(reportedNodeTests(command, String(result), root + '-other')).toBeUndefined();
    } finally {
      engineEvents.off('verification_started', flush);
      engineEvents.off('review_test_report', onReport);
      review.shutdown();
    }
  });

  it('discards escaping, missing, zero-hit, and unfinished report records', () => {
    const file = path.join(root, 'real file.cjs');
    fs.writeFileSync(file, 'module.exports = 1');
    fs.symlinkSync(__filename, path.join(root, 'escape.cjs'));
    const summary = '# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1';
    const stdout = `${summary}\nSF:escape.cjs\nLH:1\nend_of_record\nSF:missing.cjs\nLH:1\nend_of_record\nSF:real file.cjs\nLH:0\nend_of_record\nSF:real file.cjs\nLH:1`;
    expect(reportedNodeTests('node verify.cjs', JSON.stringify({ stdout }), root)).toEqual({ passes: 1 });
    expect(reportedNodeTests('node verify.cjs', JSON.stringify({ stdout: `${stdout}\nend_of_record` }), root))
      .toEqual({ passes: 1, reportedCoverageFiles: ['real file.cjs'] });
    expect(reportedNodeTests('node verify.cjs', JSON.stringify({ stdout: `${stdout}\n...[truncated]` }), root)).toBeUndefined();
    expect(reportedNodeTests('node verify.cjs', JSON.stringify({ stdout: `${summary.replace('# fail 0', '# fail 1')}\n${stdout}` }), root)).toBeUndefined();
  });

  it('retains late complete LCOV records across the foreground shell output budget', () => {
    fs.writeFileSync(path.join(root, 'late.cjs'), 'module.exports = 1');
    const summary = '# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1';
    const record = 'SF:late.cjs\nLH:1\nend_of_record';
    const stdout = [summary, 'coverage detail\n'.repeat(2100), record].join('\n');
    expect(reportedNodeTests('node verify.cjs', JSON.stringify({ stdout }), root))
      .toEqual({ passes: 1, reportedCoverageFiles: ['late.cjs'] });
    const overBudget = [summary, 'coverage detail\n'.repeat(3500), record].join('\n');
    expect(reportedNodeTests('node verify.cjs', JSON.stringify({ stdout: overBudget }), root)).toEqual({ passes: 1 });
  });

  it('normalizes exact project-relative paths, excludes outside paths and preserves OTLP arrays', () => {
    expect(claimPath(path.join(root, 'src/a.ts'), root, root)).toBe('src/a.ts');
    expect(claimPath('../a.ts', root, root)).toBeUndefined();
    expect(commandOutput('{"stdout":"a\\nb","stderr":"c"}')).toBe('a\nb\nc');
    const encoded = JSON.stringify(toOtlpJson([{ traceId: 't', spanId: 's', name: 'test',
      startTimeUnixNano: '0', endTimeUnixNano: '1', status: 'ok', attributes: { files: ['src/a.ts'] } }]));
    expect(JSON.parse(encoded).resourceSpans[0].scopeSpans[0].spans[0].attributes[0].value)
      .toEqual({ arrayValue: { values: [{ stringValue: 'src/a.ts' }] } });
  });
});


describe('evidence project identity', () => {
  it('never turns a sibling or subfolder suite into whole-project proof', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-evidence-root-'));
    const ledger = new EpistemicLedger(root), events = new EventLedger(root);
    const mock = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
    __setEpistemicLedger(ledger); __setEventLedger(events);
    try {
      ledger.openClaim('ts', 0.8, 'src/auth.ts');
      const args = { command: 'npm test', result: 'pass', exitCode: 0, background: false };
      expect(observeCommandOutcome(capture('sibling').span, { ...args, cwd: root + '-other' })).toBeNull();
      expect(observeCommandOutcome(capture('subfolder').span, { ...args, cwd: path.join(root, 'unrelated') }))
        .toMatchObject({ settled: 0, repoWide: false });
      expect(ledger.stats().open).toBe(1);
      expect(observeCommandOutcome(capture('root').span, { ...args, cwd: root }))
        .toMatchObject({ settled: 1, repoWide: true });
    } finally { ledger.saveNow(); __setEpistemicLedger(null); __setEventLedger(null); mock.mockRestore(); fs.rmSync(root, { recursive: true, force: true }); }
  });
});


it('scoped green tests need execution attestation; no-tests flags cannot verify a named source', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-scope-proof-'));
  const ledger = new EpistemicLedger(root), events = new EventLedger(root);
  const mock = jest.spyOn(selfModel, 'mindSingletonRoot').mockReturnValue(root);
  __setEpistemicLedger(ledger); __setEventLedger(events);
  try {
    ledger.openClaim('ts', 0.8, 'src/auth.ts');
    const args = { command: 'npx jest --passWithNoTests src/auth.ts', exitCode: 0, background: false, cwd: root };
    expect(observeCommandOutcome(capture('skipped').span, { ...args, result: 'PASS src/auth.ts' }))
      .toMatchObject({ settled: 0, coveredFiles: [], repoWide: false });
    expect(ledger.stats().open).toBe(1);
    expect(observeCommandOutcome(capture('executed').span, { ...args, result: 'SF:src/auth.ts\nLH:3\nend_of_record' }))
      .toMatchObject({ settled: 1, coveredFiles: ['src/auth.ts'], repoWide: false });
  } finally { ledger.saveNow(); __setEpistemicLedger(null); __setEventLedger(null); mock.mockRestore(); fs.rmSync(root, { recursive: true, force: true }); }
});
