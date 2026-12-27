import { ThreadManager } from '../main/thread.manager';
import { shiftEnvironment } from '../main/thread.environment';
import { PROTOCOL_VERSION } from '../renderer/src/protocol';

function pending(keepImproving = false, reviewCli = false) {
  const root = '/fixture/long-run';
  const engine = { openProject: jest.fn(), sendFromRenderer: jest.fn(), dispose: jest.fn() };
  const interrupt = jest.fn();
  const saveNow = jest.fn();
  const manager = new ThreadManager({ engine: () => engine, changed() {}, selected() {}, message() {},
    approval() { throw new Error('Unexpected prompt'); }, save() {}, saveNow, shiftInterrupted: interrupt });
  const id = manager.create(root);
  const shift = { repo: '/fixture/project', worktree: root, branch: 'bimax/night-fixture', base: 'a'.repeat(40),
    goal: 'Fix parser. Run npm test.', budgetUsd: 5, startedAt: Date.now(), until: Date.now() + 24 * 3600_000,
    continuations: 1, inputId: 'turn2', state: 'running' as const, keepImproving, reviewCli };
  manager.send(id, { t: 'controls', autonomy: 'turbo' });
  expect(manager.recordNightShift(id, shift)).toBe(true);
  manager.submitNightShift(id, 'Continue the task.', 'Long run · turn 2', shift.inputId, true);
  const ready = () => manager.receive(id, { t: 'ready', protocol: PROTOCOL_VERSION });
  return { manager, id, engine, shift, ready, interrupt, saveNow };
}

test('a queued long run expires during sleep without ever dispatching', async () => {
  const { shift, ready, interrupt, engine, id } = pending();
  const now = jest.spyOn(Date, 'now').mockReturnValue(shift.until + 1);
  try { ready(); await Promise.resolve(); } finally { now.mockRestore(); }
  expect(engine.sendFromRenderer).not.toHaveBeenCalled();
  expect(interrupt).toHaveBeenCalledWith(id, shift.inputId, 'morning');
});

test('dropping the queued turn cancels its long run', async () => {
  const { manager, id, shift, interrupt, engine } = pending();
  expect(manager.cancelQueued(id)).toBe(1);
  await Promise.resolve();
  expect(interrupt).toHaveBeenCalledWith(id, shift.inputId, 'stopped');
  expect(engine.sendFromRenderer).not.toHaveBeenCalled();
});

test('only the runner can enqueue work or set permissions, even with the current input ID', () => {
  const { manager, id, shift, ready, engine } = pending();
  expect(() => manager.steer(id, 'Unrelated', '', true, shift.inputId)).toThrow(/Stop the long run/);
  expect(() => manager.submit(id, 'Unrelated', '', true, shift.inputId)).toThrow(/Stop the long run/);
  expect(() => manager.setModel(id, 'other')).toThrow(/Stop the long run/);
  expect(manager.continueRecordedRun(id, shift.inputId)).toBe(false);
  ready();
  expect(engine.sendFromRenderer.mock.calls).toEqual([[{ t: 'input', text: 'Continue the task.', displayText: shift.goal, inputId: shift.inputId }]]);
  expect(shiftEnvironment(true, shift)).toMatchObject({ BIMAX_UNATTENDED: '1', BIMAX_SHIFT_UNTIL: String(shift.until), BIMAX_SHIFT_BUDGET_USD: '5' });
  expect(shiftEnvironment(true)).toEqual({ BIMAX_AUTO_CONTINUE_OUTCOME: '0', BIMAX_AUTO_RESUME_AGENTS: '0', BIMAX_WAKES: '0' });
  expect(shiftEnvironment(false)).toEqual({});
});

test('a failed dispatch save interrupts even with the job scheduler disabled', async () => {
  const { saveNow, ready, engine, interrupt, id, shift } = pending();
  saveNow.mockImplementation(() => { throw new Error('Disk full'); });
  ready();
  await Promise.resolve();
  expect(engine.sendFromRenderer).not.toHaveBeenCalled();
  expect(interrupt).toHaveBeenCalledWith(id, shift.inputId, 'failed');
});

test('an incomplete check can be revisited, but a later provider error is terminal', () => {
  const { manager, ready, id } = pending();
  ready();
  manager.receive(id, { t: 'event', name: 'turn_failure', args: [{ kind: 'incomplete', revisit: true }] });
  expect(manager.nightShiftNeedsChecks(id)).toBe(true);
  manager.receive(id, { t: 'event', name: 'turn_failure', args: [{ kind: 'provider' }] });
  expect(manager.nightShiftNeedsChecks(id)).toBe(false);
});

test('only an ongoing review can reconsider a round limit and fatal errors remain terminal', () => {
  for (const enabled of [true, false]) {
    const { manager, ready, id } = pending(enabled);
    ready();
    manager.receive(id, { t: 'event', name: 'turn_failure', args: [{ kind: 'round_limit' }] });
    expect(manager.nightShiftNeedsChecks(id)).toBe(enabled);
    manager.receive(id, { t: 'event', name: 'turn_failure', args: [{ kind: 'error' }] });
    manager.receive(id, { t: 'event', name: 'turn_failure', args: [{ kind: 'loop_limit' }] });
    expect(manager.nightShiftNeedsChecks(id)).toBe(false);
  }
});

test('independent observations must match the active run, input and verified revision', () => {
  const { manager, id, shift, ready } = pending(true, true);
  ready();
  expect(shiftEnvironment(true, shift).BIMAX_SHIFT_CLI_REVIEW).toBe('1');
  for (const disabled of [{ keepImproving: false }, { reviewCli: false }])
    expect(shiftEnvironment(true, { ...shift, ...disabled }).BIMAX_SHIFT_CLI_REVIEW).toBeUndefined();
  const revision = 'b'.repeat(64);
  const cliReview = { revision, checked: ['launch'], failed: ['launch'] };
  const failed = { kind: 'incomplete', revisit: true, inputId: shift.inputId, cliReview };
  for (const override of [{ inputId: 'other' }, { cliReview: { ...cliReview, failed: ['untrusted'] } }])
    manager.receive(id, { t: 'event', name: 'turn_failure', args: [{ ...failed, ...override }] });
  expect(manager.nightShiftCliFailure(id)).toBeUndefined();
  const proof = { inputId: shift.inputId, revision, commands: ['node --test'], covered: [], repoWide: true };
  for (const invalid of [cliReview, { ...cliReview, revision: 'a'.repeat(64), failed: [] }])
    manager.receive(id, { t: 'event', name: 'night_shift_verified', args: [{ ...proof, cliReview: invalid }] });
  expect(manager.nightShiftProof(id)).toBeUndefined();
  manager.receive(id, { t: 'event', name: 'turn_failure', args: [failed] });
  expect(manager.nightShiftCliFailure(id)).toEqual(cliReview);
  expect(manager.nightShiftNeedsChecks(id)).toBe(true);
});
