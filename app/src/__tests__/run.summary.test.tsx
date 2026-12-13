import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { reviewAtRevision } from '../renderer/src/useReviewRevision';
import { runSummary } from '../renderer/src/run.summary.model';
import { GitPanel } from '../renderer/src/components/GitPanel';
import { RunSummaryRow, finishTracker } from '../renderer/src/components/Transcript';
import type { TranscriptItem } from '../renderer/src/engine.state';
import type { ReviewSnapshot } from '../renderer/src/protocol';

/**
 * UI fix list items 24 and 41: a step that finishes while you watch settles once, and a run that changed files ends
 * on one line saying what changed and whether it was checked.
 */

const T0 = Date.parse('2026-10-01T10:00:00Z');
const user = (id: string, at: number): TranscriptItem => ({ kind: 'msg', msg: { id, role: 'user', content: 'do it', timestamp: new Date(at).toISOString() } as never });
const reply = (id: string, at: number): TranscriptItem => ({ kind: 'msg', msg: { id, role: 'assistant', content: 'done', timestamp: new Date(at).toISOString() } as never });

function review(over: Partial<ReviewSnapshot> = {}): ReviewSnapshot {
  return {
    sessionId: 's', state: 'unverified', nextAction: '', approvals: [], changes: [], verifications: [], checkpoints: [],
    lastCheckpoint: null, todos: [], interrupted: false, updatedAt: T0, ...over,
  };
}
const change = (file: string, lastAt: number, edits = 1) => ({ file, tools: ['Edit'], edits, lastAt });
const check = (command: string, ok: boolean, at: number, coveredFiles: string[] = [], repoWide = true) => ({ command, ok, settled: 1, coveredFiles, repoWide, at });

const run = [user('u1', T0), reply('a1', T0 + 9000)];

describe('the end of a run (item 41)', () => {
  test('known changes stay visible while the run is still going', () => {
    const r = review({ changes: [change('src/a.ts', T0 + 1000)] });
    expect(runSummary(run, r, true)).toMatchObject({
      key: 'run-u1', verdict: 'in-progress', headline: 'Changed a.ts · work in progress',
    });
    expect(runSummary(run, r, false)?.key).toBe('run-u1');
    expect(runSummary([], r, false)).toBeNull();
    expect(runSummary(run, null, false)).toBeNull();
    expect(runSummary(run, review(), false)).toBeNull();
  });

  test('only this run: files edited before the person’s latest message are an earlier run’s', () => {
    const r = review({ changes: [change('src/old.ts', T0 - 60_000), change('src/a.ts', T0 + 1000)] });
    const summary = runSummary(run, r, false)!;
    expect(summary.files.map((f) => f.file)).toEqual(['src/a.ts']);
    expect(summary.key).toBe('run-u1');
  });

  test('a passing check remains visible while the requested verification is pending', () => {
    const r = review({ changes: [change('src/a.ts', T0 + 1000)], verifications: [check('npm test', true, T0 + 2000)] });
    expect(runSummary(run, r, false, undefined, 'node verify.cjs')).toMatchObject({
      verdict: 'unchecked',
      headline: 'Changed a.ts · requested check pending',
      checks: [{ command: 'npm test', ok: true }],
    });
  });

  test('a prompt before the visible page still anchors Review until a new prompt arrives', () => {
    const r = review({ changes: [change('src/old.ts', T0 - 1000), change('src/a.ts', T0 + 1000)] });
    const earlier = { id: 'u1', at: T0 };
    expect(runSummary(run.slice(1), r, false, earlier)).toEqual(runSummary(run, r, false));
    expect(runSummary([...run.slice(1), user('u2', T0 + 2000)], r, false, earlier)).toBeNull();
  });

  test('checked and green: the file by name and the command that passed', () => {
    const r = review({ changes: [change('src/retry.ts', T0 + 1000, 3)], verifications: [check('npm test', true, T0 + 2000)] });
    const s = runSummary(run, r, false)!;
    expect(s.verdict).toBe('verified');
    expect(s.headline).toBe('Changed retry.ts · npm test passed');
    expect(s.next).toBe('');
  });

  test('a long working directory cannot hide which command passed', () => {
    const command = 'cd /private/' + 'folder/'.repeat(10) + ' && npx eslint app.tsx';
    const r = review({ changes: [change('app.tsx', T0 + 1000)], verifications: [check(command, true, T0 + 2000)] });
    const summary = runSummary(run, r, false)!;
    expect(summary.headline).toContain('npx eslint app.tsx passed');
    expect(summary.checks[0].command).toBe(command);
  });

  test('keeps a passing type check distinct from runtime verification, including on interruption', () => {
    const r = review({ changes: [change('src/a.ts', T0 + 1000)], verifications: [check('tsc --noEmit', true, T0 + 2000)] });
    expect(runSummary(run, r, false)?.headline).toContain('tsc --noEmit passed');
    expect(runSummary(run, r, false)?.next).toContain('Static checks only');
    expect(runSummary(run, r, false, undefined, undefined, true)?.next).toContain('Runtime behavior remains unconfirmed');
    r.verifications.push(check('npm test', true, T0 + 3000));
    expect(runSummary(run, r, false)?.next).toBe('');
  });

  test('shows a wrapper pass report without calling the changed file verified', () => {
    const r = review({
      changes: [change('src/a.ts', T0 + 1000)],
      verifications: [{ ...check('node verify.cjs', true, T0 + 2000, [], false), reportedPasses: 3 }],
    });
    const summary = runSummary(run, r, false)!;
    expect(summary.verdict).toBe('unchecked');
    expect(summary.headline).toBe('Changed a.ts · 3 tests reported passing');
    expect(summary.next).toContain('which changed files it tested');
    expect(runSummary(run, r, false, undefined, undefined, true)?.next).toContain('3 tests reported passing');
    expect(runSummary(run, reviewAtRevision(r, null), false)?.headline).not.toContain('reported passing');
    const html = renderToStaticMarkup(<GitPanel
      project="/fixtures/project"
      status={{ branch: 'main', files: [], ahead: 0, behind: 0 }}
      review={r} refresh={() => {}} onCommand={() => {}}
    />);
    expect(html).toContain('Passing tests reported');
    expect(html).toContain('3 passed · coverage unknown');
  });

  test('renders the wrapper’s exact reported paths without promoting its report to verification', () => {
    const r = review({
      changes: [change('src/a.ts', T0 + 1000)],
      verifications: [{
        ...check('node verify.cjs', true, T0 + 2000, [], false),
        reportedPasses: 3,
        reportedCoverageFiles: ['src/a.ts', 'src/nested/b.ts'],
      }],
    });
    const html = renderToStaticMarkup(<GitPanel project="/fixtures/project" status={{ branch: 'main', files: [], ahead: 0, behind: 0 }}
      review={r} refresh={() => {}} onCommand={() => {}} />);
    expect(html).toContain('3 passed · 2 reported files');
    expect(html).toContain('>src/a.ts</li>');
    expect(html).toContain('>src/nested/b.ts</li>');
    expect(runSummary(run, r, false)).toMatchObject({ verdict: 'unchecked', next: expect.stringContaining('coverage of these edits is unconfirmed') });
  });

  test('attributes a canonical edit to this checkout without including changes from a sibling checkout', () => {
    const project = '/fixtures/project';
    const file = (name: string) => ({ path: name, status: 'M', staged: false, insertions: 1, deletions: 1 });
    const html = renderToStaticMarkup(<GitPanel project={project}
      status={{ branch: '', files: [file('src/a.ts'), file('README.md')], ahead: 0, behind: 0 }}
      review={review({ changes: [change(`${project}/src/a.ts`, T0), change(`${project}-other/README.md`, T0)] })}
      refresh={() => {}} onCommand={() => {}} isolated />);
    expect(html).toContain('Task changes · 1');
    expect(html).toContain('title="src/a.ts"');
    expect(html).toContain('Other workspace changes · 1');
    expect(html).not.toContain('title="README.md"');
    expect(html).not.toContain('Commit changes');
  });

  test('red: the newest check after the edits failed, and a fix is the next move', () => {
    const r = review({ changes: [change('src/a.ts', T0 + 1000), change('src/b.ts', T0 + 1500)], verifications: [check('npm test', false, T0 + 2000)] });
    const s = runSummary(run, r, false)!;
    expect(s.verdict).toBe('failed');
    expect(s.headline).toBe('Changed 2 files · npm test failed');
    expect(s.next).toMatch(/failure details/i);
  });

  test('reopening at the checked revision removes a failure from a different revision, including its advice', () => {
    const r = review({ state: 'verification_failed', nextAction: 'Check failed (npm run lint).',
      changes: [change('src/a.ts', T0 + 1)], verifications: [
        { ...check('npm run lint', false, T0 + 2), workspaceRevision: 'old' },
        { ...check('npm test', true, T0 + 3), workspaceRevision: 'now' },
      ] });
    const current = reviewAtRevision(r, 'now');
    expect(current.state).toBe('verified');
    expect(current.nextAction).not.toMatch(/failed|lint/i);
    expect(runSummary(run, current, false)?.verdict).toBe('verified');
    const older = reviewAtRevision({ ...r, state: 'verified', nextAction: 'Passing checks' }, 'old');
    expect(older.state).toBe('verification_failed');
    expect(older.nextAction).toContain('npm run lint');
  });

  test('an unreadable workspace cannot confirm an earlier pass or imply an external edit', () => {
    const saved = review({ state: 'verified', changes: [change('src/a.ts', T0 + 1)],
      verifications: [{ ...check('npm test', true, T0 + 2), workspaceRevision: 'original' }] });
    const summary = runSummary(run, reviewAtRevision(saved, null), false)!;
    expect(summary).toMatchObject({ verdict: 'unchecked', checks: [{ stale: true, revisionUnknown: true }] });
    expect(summary.headline).toContain('unconfirmed');
    expect(summary.next).not.toMatch(/out of date|changed/i);
    expect(runSummary(run, reviewAtRevision(saved, 'original'), false)?.verdict).toBe('verified');
    expect(saved.verifications[0].stale).toBeUndefined();
  });

  test('a stale result is different from no check, even on an interrupted run', () => {
    const r = reviewAtRevision(review({ state: 'verified', changes: [change('src/a.ts', T0 + 1)],
      verifications: [{ ...check('npm test', true, T0 + 2), workspaceRevision: 'old' }] }), 'now');
    expect(runSummary(run, r, false)).toMatchObject({ verdict: 'unchecked', headline: expect.stringMatching(/out of date/i) });
    expect(runSummary(run, r, false, undefined, undefined, true)?.next).toMatch(/out of date/i);
    expect(runSummary(run, r, false)?.checks[0]).toMatchObject({ stale: true });
  });

  test('a green retry after a red one is verified; an edit after green is not', () => {
    const retried = review({ changes: [change('src/a.ts', T0 + 1000)], verifications: [check('npm test', false, T0 + 2000), check('npm test', true, T0 + 3000)] });
    expect(runSummary(run, retried, false)!.verdict).toBe('verified');
    // A red check from before the latest edit says nothing about the edit: not checked, not failed.
    const redBefore = review({ changes: [change('src/a.ts', T0 + 4000)], verifications: [check('npm test', false, T0 + 3000)] });
    expect(runSummary(run, redBefore, false)!.verdict).toBe('unchecked');
    const editedAfter = review({ changes: [change('src/a.ts', T0 + 4000)], verifications: [check('npm test', true, T0 + 3000)] });
    expect(runSummary(run, editedAfter, false)!.verdict).toBe('unchecked');
    expect(runSummary(run, editedAfter, false)!.headline).toBe('Changed a.ts · not checked yet');
  });

  test('a check that covered only some of the code leaves the run unchecked', () => {
    const r = review({
      changes: [change('src/a.ts', T0 + 1000), change('src/b.ts', T0 + 1000)],
      verifications: [check('npx jest a', true, T0 + 2000, ['src/a.ts'], false)],
    });
    expect(runSummary(run, r, false)!.verdict).toBe('unchecked');
  });

  test('text and media need no test — no warning for a README', () => {
    const s = runSummary(run, review({ changes: [change('README.md', T0 + 1000)] }), false)!;
    expect(s.verdict).toBe('no-check-needed');
    expect(s.headline).toBe('Changed README.md · no check recorded');
  });

  test('a stopped run says so, whatever its checks said', () => {
    const s = runSummary(run, review({ changes: [change('src/a.ts', T0 + 1000)], verifications: [check('npm test', true, T0 + 2000)] }), false, undefined, undefined, true)!;
    expect(s.verdict).toBe('stopped');
    expect(s.headline).toBe('Stopped · changed a.ts so far');
  });

  test('a different passing command cannot clear a failure, even on reopening', () => {
    const r = review({ changes: [change('a.ts', T0 + 1)], verifications: [
      check('npm run lint', false, T0 + 2), check('npm test', true, T0 + 3),
    ] });
    expect(runSummary(run, r, false)?.headline).toBe('Changed a.ts · npm run lint failed');
    expect(runSummary(run, r, false, undefined, undefined, true)?.next).toContain('npm run lint failed');
    r.verifications.push(check('npm run lint', true, T0 + 4));
    expect(runSummary(run, r, false)?.verdict).toBe('verified');
  });

  test('a stopped run distinguishes a current result from history and pending work', () => {
    const r = review({ interrupted: true, changes: [change('a.ts', T0 + 2)], verifications: [
      check('npm test', true, T0 + 1), { ...check('npm run lint', true, T0 + 3), stale: true },
    ] });
    const summary = runSummary(run, r, false, undefined, 'npm test', true)!;
    expect(summary.next).toMatch(/No current check.*pending/);
    expect(summary.checks.map(c => c.stale)).toEqual([true, true]);
    r.verifications.push(check('npm test', true, T0 + 4));
    expect(runSummary(run, r, false, undefined, undefined, true)?.next).toContain('npm test passed');
    // An old interrupted approval doesn't mark a later run stopped.
    expect(runSummary(run, r, false)?.verdict).toBe('verified');
  });

  test('a check-only request can finish without a file edit', () => {
    const r = review({ verifications: [check('npm test', false, T0 + 3)] });
    expect(runSummary(run, r, false)?.headline).toBe('No recorded edits · npm test failed');
    expect(runSummary(run, review(), false, undefined, 'npm test', true)?.next).toContain('npm test is pending');
  });

  test('a decision waiting on the person keeps the work already done visible', () => {
    expect(runSummary(run, review({ state: 'awaiting_approval', changes: [change('src/a.ts', T0 + 1000)] }), false))
      .toMatchObject({ key: 'run-u1', verdict: 'in-progress' });
  });

  test('reports a README deletion during work and keeps the same summary after it settles', () => {
    const r = review({ changes: [{ ...change('README.md', T0 + 1000), tools: ['DeleteTool'] }] });
    expect(runSummary(run, r, true)).toMatchObject({ key: 'run-u1', headline: 'Deleted README.md · work in progress' });
    expect(runSummary(run, r, false)).toMatchObject({ key: 'run-u1', headline: 'Deleted README.md' });
    const panel = (pendingCheck?: string) => renderToStaticMarkup(<GitPanel
      project="/fixtures/project" status={null} review={r} pendingCheck={pendingCheck}
      refresh={() => {}} onCommand={() => {}}
    />);
    expect(panel()).toContain('No current build or test result');
    expect(panel('npm test')).toContain('Needs verification');
  });

  test('the line says it in words beside the icon, and opens Review', () => {
    const s = runSummary(run, review({ changes: [change('src/a.ts', T0 + 1000)], verifications: [check('npm test', false, T0 + 2000)] }), false)!;
    const html = renderToStaticMarkup(<RunSummaryRow summary={s} onReview={() => {}} />);
    expect(html).toContain('data-verdict="failed"');
    expect(html).toContain('Changed a.ts · npm test failed');
    expect(html).toContain('>Tool calls</button>');
    expect(html).toContain('Check the failure details');
    expect(html).toContain('class="run-summary ');
    // Without a way to open Review, no dead button.
    expect(renderToStaticMarkup(<RunSummaryRow summary={s} />)).not.toContain('>Tool calls</button>');
  });

  test('the app ends the conversation on it', () => {
    const app = fs.readFileSync(path.join(__dirname, '../renderer/src/App.tsx'), 'utf8');
    expect(app).toContain('const runEnd = useMemo(() => runSummary(state.items, freshReview, busy, state.history?.lastUser, pendingCheck, !!currentRunEvidence?.interrupted)');
    expect(app).toMatch(/summary=\{runEnd\}\s*onReview=\{\(\) => openInspector\('review'\)\}/);
  });
});

describe('a finish you watch settles once (item 24)', () => {
  test('a step seen running and then finishing settles; one that mounts finished never does', () => {
    const watched = finishTracker(true);
    expect(watched(true)).toBe(false);
    expect(watched(false)).toBe(true);
    expect(watched(false)).toBe(true); // stays settled, it does not re-fire
    const history = finishTracker(false);
    expect(history(false)).toBe(false);
    expect(history(false)).toBe(false);
  });

  test('both kinds of step row wear it, and Reduce Motion stills it', () => {
    const transcript = fs.readFileSync(path.join(__dirname, '../renderer/src/components/Transcript.tsx'), 'utf8');
    expect(transcript).toContain("const settled = useJustFinished(running);");
    expect(transcript).toContain("const settled = useJustFinished(visualStatus === 'running');");
    expect(transcript.match(/settled && 'status-settle'/g)).toHaveLength(2);
    const css = fs.readFileSync(path.join(__dirname, '../renderer/src/styles.css'), 'utf8');
    expect(css).toMatch(/\.status-settle \{ display: inline-flex; animation: status-settle 220ms/);
    expect(css).toContain(':root[data-reduce-motion] .status-settle { animation: none; }');
  });
});

test('unclassified command failures are visible without inferring verification or leaking arguments', () => {
  const r = review({ changes: [change('src/a.ts', T0 + 1000)] });
  const command = (exitCode: number, offset = 2000): TranscriptItem => ({ kind: 'tool', call: {
    id: 'c', toolName: 'BashTool', status: 'success', startTime: new Date(T0 + offset).toISOString(),
    input: 'private command', output: 'All tests passed!', exitCode,
  } });
  const items = [user('u', T0), command(1)];
  const summary = runSummary(items, r, false)!;
  expect(summary.verdict).toBe('unchecked');
  expect(summary.headline).toContain('exited with code 1');
  expect(summary.checks).toEqual([]);
  expect(summary.headline).not.toContain('private');
  expect(runSummary(items, r, false, undefined, undefined, true)?.next).toContain('exited with code 1');
  for (const history of [[command(1, 50)], [...items, command(0)], [...items, user('next', T0 + 500)]]) {
    expect(runSummary(history, r, false, { id: 'u', at: T0 })?.headline).not.toContain('exited');
  }
});
