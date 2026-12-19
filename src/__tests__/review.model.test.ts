import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { compareModuleExports } from '../review/module.exports';
import {
  ReviewFacts, deriveReviewState, emptyFacts, readsAsApproved, toSnapshot,
} from '../review/review.model';
import { verificationState } from '../review/review.verdict';
import { ReviewManager } from '../review/review.manager';
import { ToolCallEntry } from '../engine/events';
import { requiresBuildVerification } from '../review/verification.scope';
import * as session from '../engine/session';
import * as recorder from '../engine/session.recorder';

test('failed Review writes keep the last saved record and expose an unsaved state until retry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-review-persistence-'));
  const file = path.join(dir, 'review-test.review.json');
  const sessionDir = jest.spyOn(session, 'sessionDir').mockReturnValue(dir);
  const current = jest.spyOn(recorder, 'getSessionRecorder')
    .mockReturnValue({ currentId: () => 'review-test' } as NonNullable<ReturnType<typeof recorder.getSessionRecorder>>);
  const first = new ReviewManager();
  const reopened = new ReviewManager();
  const unreadable = new ReviewManager();
  try {
    first.syncSession();
    first.onChange({ tool: 'EditFileTool', file: 'src/a.ts' });
    first.saveNow();
    const saved = fs.readFileSync(file, 'utf8');
    expect(first.snapshot().persistence).toBeUndefined();
    first.onChange({ tool: 'EditFileTool', file: 'src/b.ts' });
    expect(first.snapshot().persistence).toBe('pending');
    const failedWrite = jest.spyOn(require('fs'), 'renameSync').mockImplementationOnce(() => {
      throw new Error('simulated interrupted atomic rename');
    });
    try { first.saveNow(); } finally { failedWrite.mockRestore(); }
    expect(first.snapshot().persistence).toBe('unsaved');
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
    first.saveNow();
    expect(first.snapshot().persistence).toBeUndefined();
    reopened.syncSession();
    expect(reopened.snapshot().changes.map(change => change.file)).toEqual(['src/a.ts', 'src/b.ts']);
    reopened.shutdown();
    fs.writeFileSync(file, '{incomplete');
    unreadable.syncSession();
    expect(unreadable.snapshot().persistence).toBe('unreadable');
    unreadable.saveNow();
    expect(fs.readFileSync(file, 'utf8')).toBe('{incomplete');
  } finally {
    sessionDir.mockRestore();
    current.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function facts(): ReviewFacts {
  return emptyFacts('thread-1');
}

describe('review lifecycle derivation', () => {
  it('reopens a failed check beside an unrelated pass and clears it only on retry', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-review-reopen-'));
    const sessionDir = jest.spyOn(session, 'sessionDir').mockReturnValue(dir);
    const current = jest.spyOn(recorder, 'getSessionRecorder')
      .mockReturnValue({ currentId: () => 'review-test' } as NonNullable<ReturnType<typeof recorder.getSessionRecorder>>);
    const original = new ReviewManager();
    const reopened = new ReviewManager();
    try {
      original.syncSession();
      original.onChange({ tool: 'EditFileTool', file: 'checkout.ts' });
      original.onEvidence({ command: 'npm run lint', ok: false, settled: 0 });
      for (let i = 0; i < 55; i++) original.onEvidence({ command: 'npm test', ok: true, settled: 1, repoWide: true });
      original.shutdown();
      reopened.syncSession();
      expect(reopened.snapshot()).toMatchObject({
        state: 'verification_failed', nextAction: expect.stringContaining('npm run lint'),
      });
      reopened.onEvidence({ command: 'npm run lint', ok: true, settled: 0 });
      expect(reopened.snapshot().state).toBe('verified');
    } finally {
      reopened.shutdown();
      sessionDir.mockRestore();
      current.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not prescribe a build/test for prose artifacts', () => {
    expect(requiresBuildVerification('~/Desktop/story.txt')).toBe(false);
    expect(requiresBuildVerification('src/agent.ts')).toBe(true);

    const f = facts();
    f.changes.push({ file: '~/Desktop/story.txt', tools: ['WriteFileTool'], edits: 1, lastAt: 20 });
    expect(toSnapshot(f).nextAction).toBe('1 non-code file changed. No current build or test result.');
  });

  it('moves from idle to planning when the task has unfinished plan steps', () => {
    const f = facts();
    expect(deriveReviewState(f)).toBe('idle');
    f.todos = [{ content: 'Edit parser', status: 'pending' }];
    expect(deriveReviewState(f)).toBe('planning');
  });

  it('gives an unresolved approval precedence over every other state', () => {
    const f = facts();
    f.changes.push({ file: 'src/a.ts', tools: ['EditFileTool'], edits: 1, lastAt: 20 });
    f.approvals.push({ id: 7, kind: 'diff', question: 'Apply this diff?', requestedAt: 30 });
    expect(deriveReviewState(f, { applying: true })).toBe('awaiting_approval');
    expect(toSnapshot(f).nextAction).toContain('Apply this diff?');
  });

  it('treats verification as evidence only when it happened after the newest edit', () => {
    const f = facts();
    f.changes.push({ file: 'src/a.ts', tools: ['EditFileTool'], edits: 1, lastAt: 200 });
    f.verifications.push({ command: 'npm test', ok: true, settled: 1, coveredFiles: [], repoWide: true, at: 100 });
    expect(deriveReviewState(f)).toBe('unverified');

    f.verifications.push({ command: 'npm test', ok: false, settled: 1, coveredFiles: ['src/a.ts'], repoWide: false, at: 300 });
    expect(deriveReviewState(f)).toBe('verification_failed');

    f.verifications.push({ command: 'npm test', ok: true, settled: 1, coveredFiles: [], repoWide: true, at: 400 });
    expect(deriveReviewState(f)).toBe('verified');
  });

  it('does not let reported passes supersede a failed check or grant checkpoint eligibility', () => {
    const f = facts();
    f.changes.push({ file: 'src/a.ts', tools: ['EditFileTool'], edits: 1, lastAt: 200 });
    f.verifications.push({ command: 'npm test', ok: false, settled: 0, coveredFiles: [], repoWide: false, at: 300 });
    f.verifications.push({ command: 'node verify.cjs', ok: true, reportedPasses: 3, settled: 0, coveredFiles: ['src/a.ts'], repoWide: true, at: 400 });
    expect(deriveReviewState(f)).toBe('verification_failed');
    expect(toSnapshot(f).nextAction).toContain('npm test');
    f.verifications.shift();
    expect(deriveReviewState(f)).toBe('unverified');
    expect(toSnapshot(f).nextAction).toContain('reported passing tests');
    f.changes[0].lastAt = 500;
    expect(toSnapshot(f).nextAction).not.toContain('reported passing tests');
  });

  it('requires a successful checkpoint after the newest edit', () => {
    const f = facts();
    f.changes.push({ file: 'src/a.ts', tools: ['EditFileTool'], edits: 1, lastAt: 200 });
    f.verifications.push({ command: 'npm test', ok: true, settled: 1, coveredFiles: [], repoWide: true, at: 300 });
    f.checkpoints.push({ id: '', label: 'failed', ts: 350, auto: false, ok: false });
    expect(deriveReviewState(f)).toBe('verified');
    expect(toSnapshot(f).checkpoints.at(-1)?.ok).toBe(false);

    f.checkpoints.push({ id: 'abc123', label: 'verified task', ts: 400, auto: false, ok: true });
    expect(deriveReviewState(f)).toBe('checkpointed');

    f.changes[0].lastAt = 500;
    expect(deriveReviewState(f)).toBe('unverified');
  });

  it('does not call a multi-file change verified until green evidence covers every code file', () => {
    const f = facts();
    f.changes.push(
      { file: 'src/a.ts', tools: ['EditFileTool'], edits: 1, lastAt: 100 },
      { file: 'src/b.ts', tools: ['EditFileTool'], edits: 1, lastAt: 100 },
    );
    f.verifications.push({
      command: 'npx jest src/a.ts', ok: true, settled: 1,
      coveredFiles: ['src/a.ts'], repoWide: false, at: 200,
    });
    expect(deriveReviewState(f)).toBe('unverified');
    f.verifications.push({
      command: 'npx jest src/b.ts', ok: true, settled: 1,
      coveredFiles: ['src/b.ts'], repoWide: false, at: 300,
    });
    expect(deriveReviewState(f)).toBe('verified');
  });

  it('classifies consent conservatively and never treats rejection as approval', () => {
    expect(readsAsApproved('diff', 'Approve')).toBe(true);
    expect(readsAsApproved('permission', 'always allow')).toBe(true);
    expect(readsAsApproved('diff', 'Reject')).toBe(false);
    expect(readsAsApproved('permission', '')).toBe(false);
    expect(readsAsApproved('question', 'any answer')).toBe(true);
  });
});

describe('ReviewManager fact folding', () => {
  let manager: ReviewManager;

  beforeEach(() => {
    jest.useFakeTimers();
    manager = new ReviewManager();
  });

  afterEach(() => {
    manager.shutdown();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('records a rejected approval once and does not leave it pending', () => {
    manager.onRequestPending({ id: 1, kind: 'diff', question: 'Apply?' });
    expect(manager.snapshot().state).toBe('awaiting_approval');
    manager.onRequestResolved({ id: 1, value: 'Reject' });
    manager.onRequestResolved({ id: 1, value: 'Approve' }); // late duplicate: ignored
    const snapshot = manager.snapshot();
    expect(snapshot.state).toBe('idle');
    expect(snapshot.approvals[0].resolution).toMatchObject({ value: 'Reject', approved: false });
  });

  it('folds mutation liveness, attributed changes, failed verification, and retry', () => {
    const running: ToolCallEntry = {
      id: 'call-1', toolName: 'EditFileTool', input: 'src/a.ts', output: '', status: 'running',
      startTime: new Date(),
    };
    manager.onToolCall(running);
    expect(manager.snapshot().state).toBe('applying');
    manager.onToolResult({ ...running, status: 'success', endTime: new Date() });
    manager.onChange({ tool: 'EditFileTool', file: 'src/a.ts', callId: 'call-1' });
    expect(manager.snapshot().state).toBe('unverified');

    manager.onEvidence({ command: 'npm test', ok: false, settled: 1 });
    expect(manager.snapshot().state).toBe('verification_failed');
    manager.onEvidence({ command: 'npm test', ok: true, settled: 1 });
    expect(manager.snapshot().state).toBe('verified');
  });

  it('an unrelated check with the same long display prefix cannot clear a failure', () => {
    manager.onChange({ tool: 'EditFileTool', file: 'src/a.ts' });
    const prefix = 'npm test -- ' + 'package/'.repeat(26);
    const run = (suffix: string, ok: boolean) => manager.onEvidence({ command: prefix + suffix, ok, settled: 0, repoWide: true });
    run('one', false);
    run('two', true);
    expect(manager.snapshot().state).toBe('verification_failed');
    expect(manager.snapshot().verifications.every(v => v.command.length <= 200)).toBe(true);
    run('one', true);
    expect(manager.snapshot().state).toBe('verified');
  });

  it('retains an unresolved failure across the display and persistence limits and accepts a real retry', () => {
    manager.onChange({ tool: 'EditFileTool', file: 'src/a.ts' });
    manager.onEvidence({ command: 'npm run lint', ok: false, settled: 0 });
    for (let i = 1; i <= 60; i++) {
      manager.onEvidence({ command: 'npm test', ok: true, settled: 1 });
      if (i === 10 || i === 60) {
        const snapshot = manager.snapshot();
        expect(verificationState(snapshot.changes, snapshot.verifications)).toBe('verification_failed');
        expect(snapshot.verifications.length).toBeLessThanOrEqual(50);
      }
    }
    manager.onEvidence({ command: 'npm run lint', ok: true, settled: 1 });
    expect(manager.snapshot().state).toBe('verified');
  });

  it('keeps export changes alongside passing tests and clears an inverse edit', () => {
    const file = path.resolve('src/a.ts');
    const before = 'export const current = 1; // export const pretend = 0;';
    const after = 'const internal = 1; export { internal as replacement };';
    const change = compareModuleExports(file, before, after)!;
    manager.onChange({ tool: 'EditFileTool', file: 'src/a.ts', moduleExports: [change] });
    manager.onEvidence({ command: 'npm test', ok: true, settled: 1 });
    expect(manager.snapshot()).toMatchObject({
      state: 'verified',
      moduleExports: [{ file: 'src/a.ts', added: ['replacement'], removed: ['current'] }],
    });
    manager.onChange({ tool: 'EditFileTool', file: 'src/a.ts', moduleExports: [compareModuleExports(file, after, before)!] });
    expect(manager.snapshot().moduleExports).toBeUndefined();
  });

  it('surfaces failed checkpoint attempts without mistaking them for safety', () => {
    manager.onChange({ tool: 'WriteFileTool', file: 'src/b.ts' });
    manager.onEvidence({ command: 'npm run build', ok: true, settled: 1 });
    manager.onCheckpointFailed('verified task');
    const snapshot = manager.snapshot();
    expect(snapshot.state).toBe('verified');
    expect(snapshot.lastCheckpoint).toBeNull();
    expect(snapshot.checkpoints.at(-1)).toMatchObject({ label: 'verified task', ok: false });
  });
});

test('unsaved facts survive switching while in-flight edits stay with their original session', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-review-rotate-'));
  const location = jest.spyOn(session, 'sessionDir').mockReturnValue(dir);
  let id = 'one';
  const current = jest.spyOn(recorder, 'getSessionRecorder')
    .mockReturnValue({ currentId: () => id } as NonNullable<ReturnType<typeof recorder.getSessionRecorder>>);
  const manager = new ReviewManager();
  const failure = jest.spyOn(require('fs'), 'renameSync').mockImplementationOnce(() => { throw new Error('ENOSPC'); });
  try {
    manager.syncSession();
    manager.onChange({tool: 'EditFileTool', file: 'one.ts'});
    manager.onToolCall({id:'edit', toolName:'EditFileTool', status:'running'} as any);
    expect(manager.snapshot().state).toBe('applying');
    id = 'two';
    manager.syncSession();
    expect(manager.snapshot().state).not.toBe('applying');
    expect(manager.snapshot().changes).toHaveLength(0);
    id = 'one';
    manager.syncSession();
    expect(manager.snapshot().changes.map(row => row.file)).toEqual(['one.ts']);
    manager.saveNow();
    expect(manager.snapshot().persistence).toBeUndefined();
  } finally {
    failure.mockRestore();
    manager.shutdown();
    location.mockRestore();
    current.mockRestore();
    fs.rmSync(dir, {recursive:true,force:true});
  }
});
