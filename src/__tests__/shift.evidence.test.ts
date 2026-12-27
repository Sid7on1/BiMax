import { engineEvents } from '../engine/events';
import { trackTurnEvidence } from '../protocol/turn.evidence';

const testReceipt = { command: 'npm test', ok: true, workspaceRevision: 'a'.repeat(64), repoWide: true, passes: 4 };

test('a milestone expires a pre-commit receipt even without a file edit', () => {
  const before = engineEvents.listenerCount('night_shift_commit');
  const turn = trackTurnEvidence(Date.now(), [], ['npm test']);
  try {
    engineEvents.emit('review_evidence', testReceipt);
    expect(turn.shiftReceipt()?.revision).toBe(testReceipt.workspaceRevision);
    engineEvents.emit('night_shift_commit');
    expect(turn.shiftReceipt()).toBeUndefined();
    const after = 'b'.repeat(64);
    engineEvents.emit('review_evidence', { ...testReceipt, workspaceRevision: after });
    expect(turn.shiftReceipt()?.revision).toBe(after);
  } finally { turn.dispose(); }
  expect(engineEvents.listenerCount('night_shift_commit')).toBe(before);
});

test.each([
  { wrapped: true }, { executionGaps: ['missing.ts'] }, { backgroundRunId: 'job' }, { ok: false },
  { workspaceRevision: undefined }, { repoWide: false, checkedFiles: [] }, { problem: 'empty' },
])('a long run rejects unsupported verification %j', details => {
  const turn = trackTurnEvidence(Date.now(), [], [], [], 'job');
  try {
    engineEvents.emit('review_evidence', { ...testReceipt, ...details });
    expect(turn.shiftReceipt()).toBeUndefined();
  } finally { turn.dispose(); }
});

test('every requested check must cover the final revision in the foreground', () => {
  const turn = trackTurnEvidence(Date.now(), [], ['npm test', 'npm run typecheck']);
  const check = (command: string, revision: string) => engineEvents.emit('review_evidence', {
    ...testReceipt, command, workspaceRevision: revision,
  });
  try {
    check('npm test', 'old');
    check('npm run typecheck', 'new');
    expect(turn.shiftReceipt()).toBeUndefined();
    check('npm test', 'new');
    expect(turn.shiftReceipt()).toEqual({ commands: ['npm run typecheck', 'npm test'], revision: 'new', repoWide: true, covered: [] });
    engineEvents.emit('review_change', { file: 'foo.ts' });
    expect(turn.shiftReceipt()).toBeUndefined();
  } finally { turn.dispose(); }
});

test('recoverable incomplete answers allow diagnostics on a tested revision, never completion', () => {
  const turn = trackTurnEvidence(Date.now(), [], ['npm test']);
  try {
    engineEvents.emit('review_evidence', testReceipt);
    engineEvents.emit('turn_failure', { kind: 'incomplete', revisit: true });
    expect(turn.independentReviewRevision()).toBe(testReceipt.workspaceRevision);
    expect(turn.shiftReceipt()).toBeUndefined();
    engineEvents.emit('turn_failure', { kind: 'provider' });
    engineEvents.emit('turn_failure', { kind: 'incomplete', revisit: true });
    expect(turn.independentReviewRevision()).toBeUndefined();
    expect(turn.shiftReceipt()).toBeUndefined();
  } finally { turn.dispose(); }
});
