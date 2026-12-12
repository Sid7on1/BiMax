import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runSummary } from '../renderer/src/run.summary.model';
import { ReviewPanel } from '../renderer/src/components/ReviewPanel';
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

  test('shows a wrapper pass report without calling the changed file verified', () => {
    const r = review({
      changes: [change('src/a.ts', T0 + 1000)],
      verifications: [{ ...check('node verify.cjs', true, T0 + 2000, [], false), reportedPasses: 3 }],
    });
    const summary = runSummary(run, r, false)!;
    expect(summary.verdict).toBe('unchecked');
    expect(summary.headline).toBe('Changed a.ts · passing tests reported');
    expect(summary.next).toContain('coverage evidence');
    const html = renderToStaticMarkup(<ReviewPanel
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
    const html = renderToStaticMarkup(<ReviewPanel project="/fixtures/project" status={{ branch: 'main', files: [], ahead: 0, behind: 0 }}
      review={r} refresh={() => {}} onCommand={() => {}} />);
    expect(html).toContain('3 passed · 2 reported files');
    expect(html).toContain('>src/a.ts</li>');
    expect(html).toContain('>src/nested/b.ts</li>');
    expect(runSummary(run, r, false)).toMatchObject({ verdict: 'unchecked', next: expect.stringContaining('files the wrapper reported executing') });
  });

  test('attributes a canonical edit to this checkout without including changes from a sibling checkout', () => {
    const project = '/fixtures/project';
    const file = (name: string) => ({ path: name, status: 'M', staged: false, insertions: 1, deletions: 1 });
    const html = renderToStaticMarkup(<ReviewPanel project={project}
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
    expect(s.next).toMatch(/fix/i);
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
    expect(s.headline).toBe('Changed README.md · no test needed for text or media');
  });

  test('a stopped run says so, whatever its checks said', () => {
    const s = runSummary(run, review({ interrupted: true, changes: [change('src/a.ts', T0 + 1000)], verifications: [check('npm test', true, T0 + 2000)] }), false)!;
    expect(s.verdict).toBe('stopped');
    expect(s.headline).toBe('Stopped · changed a.ts so far');
  });

  test('a decision waiting on the person keeps the work already done visible', () => {
    expect(runSummary(run, review({ state: 'awaiting_approval', changes: [change('src/a.ts', T0 + 1000)] }), false))
      .toMatchObject({ key: 'run-u1', verdict: 'in-progress' });
  });

  test('reports a README deletion during work and keeps the same summary after it settles', () => {
    const r = review({ changes: [{ ...change('README.md', T0 + 1000), tools: ['DeleteTool'] }] });
    expect(runSummary(run, r, true)).toMatchObject({ key: 'run-u1', headline: 'Deleted README.md · work in progress' });
    expect(runSummary(run, r, false)).toMatchObject({ key: 'run-u1', headline: 'Deleted README.md' });
    const panel = (pendingCheck?: string) => renderToStaticMarkup(<ReviewPanel
      project="/fixtures/project" status={null} review={r} pendingCheck={pendingCheck}
      refresh={() => {}} onCommand={() => {}}
    />);
    expect(panel()).toContain('No build or test needed');
    expect(panel('npm test')).toContain('Needs verification');
  });

  test('the line says it in words beside the icon, and opens Review', () => {
    const s = runSummary(run, review({ changes: [change('src/a.ts', T0 + 1000)], verifications: [check('npm test', false, T0 + 2000)] }), false)!;
    const html = renderToStaticMarkup(<RunSummaryRow summary={s} onReview={() => {}} />);
    expect(html).toContain('data-verdict="failed"');
    expect(html).toContain('Changed a.ts · npm test failed');
    expect(html).toContain('>Review</button>');
    expect(html).toContain('Needs a fix');
    expect(html).toContain('class="run-summary ');
    // Without a way to open Review, no dead button.
    expect(renderToStaticMarkup(<RunSummaryRow summary={s} />)).not.toContain('>Review</button>');
  });

  test('the app ends the conversation on it', () => {
    const app = fs.readFileSync(path.join(__dirname, '../renderer/src/App.tsx'), 'utf8');
    expect(app).toContain('const runEnd = useMemo(() => runSummary(state.items, freshReview, busy, state.history?.lastUser, pendingCheck)');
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
