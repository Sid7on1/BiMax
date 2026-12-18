import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewPanel } from '../renderer/src/components/ReviewPanel';
import { buildFinalReceipt } from '../renderer/src/final.receipt.model';
import { welcomePriority, workspaceRuns } from '../renderer/src/workspace.activity';
import { confirmedRule } from '../main/teach';
import type { ThreadSummary } from '../shared/threads';
import type { ReviewSnapshot, ReviewVerification } from '../renderer/src/protocol';

const run: ReviewVerification = {
  command: 'npm test',
  generation: 2,
  at: 3,
  ok: true,
  repoWide: false,
  coveredFiles: ['src/a.ts'],
  settled: 1,
  testPasses: 6,
};
function snapshot(...verifications: ReviewVerification[]): ReviewSnapshot {
  return {
    sessionId: 'test',
    state: 'verified',
    nextAction: '',
    approvals: [],
    changes: [{ file: 'src/a.ts', tools: ['EditFileTool'], lastAt: 2, generation: 2, edits: 1 }],
    verifications,
    checkpoints: [],
    lastCheckpoint: null,
    todos: [],
    updatedAt: 5,
    interrupted: false,
  };
}
test('a single successful but unrelated check cannot prove a change', () => {
  for (const patch of [{ coveredFiles: ['b.ts'] }, { reportedPasses: 8 }, { generation: 1 }, { revisionUnknown: true }])
    expect(buildFinalReceipt({ review: snapshot({ ...run, ...patch }) }).complete).toBe(false);
  expect(buildFinalReceipt({ review: snapshot({ ...run, at: 2, ok: false }, run) }).complete).toBe(true);
});
test('only fresh checks and latest attempts appear in expandable details', () => {
  const review = snapshot({ ...run, command: 'expired', stale: true }, { ...run, ok: false, at: 2 }, run);
  const markup = renderToStaticMarkup(<ReviewPanel review={review} items={[]} />);
  expect(markup).toContain('<details');
  expect(markup).toContain('6 tests reported passing');
  expect(markup).not.toMatch(/expired|failed|No tool calls yet/);
  expect(markup.match(/npm test/g)).toHaveLength(1);
});
test('Welcome prefers pending decisions then resumable work then review', () => {
  const threads = [
    { id: 'active', status: 'working' },
    { id: 'checked', check: 'passed', outcome: 'completed' },
    { id: 'failed', check: 'failed', outcome: 'failed' },
    { id: 'review', runAction: 'review' },
    { id: 'resume', runAction: 'resume' },
    { id: 'ask', status: 'needs-you' },
  ].map((t, i) => ({ origin: 'project', updatedAt: 10 - i, status: 'idle', ...t }) as ThreadSummary);
  for (const id of ['ask', 'resume', 'review', 'failed', 'active']) {
    expect(welcomePriority(workspaceRuns(threads))?.thread.id).toBe(id);
    threads.splice(
      threads.findIndex((t) => t.id === id),
      1,
    );
  }
  expect(welcomePriority(workspaceRuns(threads))).toBeUndefined();
});
test('saving a preview requires the matching offer, thread and folder', () => {
  const offer = { id: 'a', threadId: 't', root: '/one' };
  const choice = { id: 'a', rule: 'Keep the originals.' };
  expect(confirmedRule(offer, 't', '/one', choice)).toBe(choice.rule);
  expect(confirmedRule(offer, 't', '/two', choice)).toBeNull();
  expect(confirmedRule(offer, 'other', '/one', choice)).toBeNull();
  expect(confirmedRule({ ...offer, id: 'b' }, 't', '/one', choice)).toBeNull();
  for (const input of [true, choice.rule, { ...choice, rule: 'two\nlines' }, { ...choice, rule: 'x'.repeat(401) }])
    expect(confirmedRule(offer, 't', '/one', input)).toBeNull();
});
