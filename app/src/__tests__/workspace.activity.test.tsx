import type {} from '../renderer/src/global';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkspaceActivity } from '../renderer/src/components/WorkspaceActivity';
import { workspaceResumeTarget, workspaceRuns } from '../renderer/src/workspace.activity';
import { runAvailability } from '../main/run.availability';
import type { ThreadSummary } from '../shared/threads';
import type { RunCheckpoint } from '../../../src/engine/desktop.state.api';

const thread = (id: string, state: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id, title: id, root: `/projects/${id}`, updatedAt: 0, status: 'idle', peers: [], origin: 'project', ...state,
});

test('workspace gives a pending approval priority and distinguishes running, queued, and interrupted work', () => {
  const entries = workspaceRuns([
    thread('quick', { origin: 'quick', status: 'needs-you' }),
    thread('new'),
    thread('waiting', { queued: 1, waiting: 'memory' }),
    thread('running', { status: 'working', updatedAt: 6 }),
    thread('interrupted', { outcome: 'interrupted', lastInputId: 'run-1', updatedAt: 5, runAction: 'resume' }),
    thread('failed', { outcome: 'failed', updatedAt: 4, runAction: 'review' }),
    thread('approval', { status: 'needs-you', updatedAt: 1 }),
    thread('verified', { outcome: 'completed', check: 'passed' }),
  ]);
  expect(entries.map(({ thread: item, group, action }) => [item.id, group, action])).toEqual([
    ['approval', 'attention', 'approval'], ['running', 'active', 'open'], ['interrupted', 'attention', 'resume'],
    ['failed', 'attention', 'review'], ['waiting', 'active', 'open'], ['verified', 'recent', 'review'],
  ]);
  expect(entries.find(entry => entry.thread.id === 'waiting')?.status).toContain('Waiting for engine memory');
});

test('ordinary stopped, failed and interrupted conversations remain recent', () => {
  const entries = workspaceRuns([
    thread('hello', { title: 'hi', outcome: 'interrupted', lastInputId: 'chat-1' }),
    thread('auth-failure', { outcome: 'failed', lastInputId: 'chat-2' }),
    thread('stopped', { status: 'stopped', lastInputId: 'chat-3' }),
  ]);
  expect(entries.map(({ group, action }) => [group, action])).toEqual(Array(3).fill(['recent', 'open']));
});

test('an empty failed checkpoint cannot advertise Resume while an interrupted named check can', () => {
  const summary = thread('project', { status: 'stopped', lastInputId: 'run-1' });
  const empty: RunCheckpoint = { version: 1, id: 'run-1', title: 'Check the project', root: summary.root,
    status: 'failed', repair: false, verify: true, verificationCommand: 'npm test', steps: [] };
  expect(runAvailability(empty, summary, false, false).canResume).toBe(false);
  expect(runAvailability({ ...empty, status: 'interrupted' }, summary, false, false).canResume).toBe(true);
  expect(runAvailability({ ...empty, status: 'interrupted' }, summary, false, true).canResume).toBe(false);
});

test('a Resume click can dispatch only the recovery-eligible checkpoint for the displayed input', () => {
  const entry = thread('repair', { lastInputId: 'saved-run' });
  expect(workspaceResumeTarget(entry, { id: 'saved-run', canResume: true })).toBe('saved-run');
  expect(workspaceResumeTarget(entry, { id: 'new-run', canResume: true })).toBeUndefined();
  expect(workspaceResumeTarget(entry, { id: 'saved-run', canResume: false })).toBeUndefined();
  expect(workspaceResumeTarget(entry, null)).toBeUndefined();
});

test('workspace rows expose project-specific actions and group them in reading order', () => {
  const html = renderToStaticMarkup(<WorkspaceActivity list={{ activeId: null, shortcutAvailable: true, threads: [
    thread('checkout', { title: 'Inspect checkout', status: 'working' }),
    thread('billing', { title: 'Change rate', status: 'needs-you' }),
  ] }} onOpen={async () => undefined} />);
  expect(html.indexOf('Needs attention')).toBeLessThan(html.indexOf('In progress'));
  expect(html).toContain('aria-label="View approval for Change rate in billing"');
  expect(html).toContain('aria-label="Open chat for Inspect checkout in checkout"');
});
