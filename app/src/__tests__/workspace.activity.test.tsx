import type {} from '../renderer/src/global';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkspaceActivity } from '../renderer/src/components/WorkspaceActivity';
import { workspaceResumeTarget, workspaceRuns } from '../renderer/src/workspace.activity';
import { checkpointReceiptState, runAvailability, recoveredReview } from '../main/run.availability';
import type { ThreadSummary } from '../shared/threads';
import { emptyFacts, toSnapshot, type RunCheckpoint } from '../../../src/engine/desktop.state.api';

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

test('a recovered failed command after a recorded edit keeps its revision without inventing an interrupted approval', () => {
  const previous = toSnapshot({ ...emptyFacts('session'), changes: [
    { file: 'src/main.ts', tools: ['EditFileTool'], edits: 1, generation: 4, lastAt: 100 },
  ] });
  const command = { id: 'check', kind: 'command' as const, tool: 'BashTool', label: 'npm test',
    state: 'finished' as const, exitCode: 1, workspaceRevision: 'original', verificationGeneration: 4 };
  const checkpoint: RunCheckpoint = { version: 1, id: 'saved', title: 'Tests', root: '/project', repair: false,
    verify: true, status: 'interrupted', steps: [command] };
  expect(recoveredReview('session', checkpoint, previous)).toMatchObject({
    interrupted: false, state: 'verification_failed',
    verifications: [{ ok: false, command: 'npm test', workspaceRevision: 'original', generation: 4 }],
  });
  previous.changes[0].generation = 5;
  expect(recoveredReview('session', checkpoint, previous)?.state).toBe('unverified');
});

test('recovery only adopts the matching saved result and closes real pending approvals without granting them', () => {
  const previous = toSnapshot({ ...emptyFacts('session'), approvals: [
    { id: 1, kind: 'permission', question: 'Run the check?', requestedAt: 1 },
  ] });
  const checkpoint: RunCheckpoint = { version: 1, id: 'saved', title: 'Tests', root: '/project', repair: false,
    verify: true, status: 'interrupted', verification: { step: 'other', command: 'npm test', passes: 3 },
    steps: [{ id: 'check', kind: 'command', tool: 'BashTool', label: 'npm test', state: 'finished', exitCode: 0 }] };
  expect(recoveredReview('session', checkpoint, previous)).toBeUndefined();
  checkpoint.verification!.step = 'check';
  checkpoint.steps.push({ id: 'read', kind: 'read', tool: 'ReadFileTool', label: 'index.ts', state: 'finished' });
  expect(recoveredReview('session', checkpoint, previous)).toMatchObject({
    interrupted: true, approvals: [{ resolution: { approved: false, interrupted: true } }],
    verifications: [{ reportedPasses: 3 }],
  });
  expect(previous.approvals[0].resolution).toBeUndefined();
});

test('current, externally changed and unavailable workspace receipts stay distinct', async () => {
  const checkpoint: RunCheckpoint = { version: 1, id: 'saved', title: 'Tests', root: '/project', repair: false,
    verify: true, status: 'completed', verification: { step: 'check', command: 'npm test' },
    steps: [{ id: 'check', kind: 'command', tool: 'BashTool', label: 'npm test', state: 'finished', exitCode: 0,
      workspaceRevision: 'checked' }] };
  expect(await checkpointReceiptState(checkpoint, async () => 'checked')).toBe('current');
  expect(await checkpointReceiptState(checkpoint, async () => 'edited')).toBe('changed');
  expect(await checkpointReceiptState(checkpoint, async () => null)).toBe('unknown');
  checkpoint.steps[0].exitCode = 1;
  expect(await checkpointReceiptState(checkpoint, async () => 'checked')).toBe('unknown');
});
