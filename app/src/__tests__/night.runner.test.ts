import { execFileSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Night shift's runner (FL5), moved out of main/index.ts into night.runner.ts (flaw list C13). Until the move it could
 * only run inside the app; here it runs against a real git repository with a stand-in for the Bimax Threads.
 */

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-night-runner-')));
const awake = { started: 0, stopped: 0 };
jest.mock('electron', () => ({
  app: { getPath: () => require('path').join(tmp, 'userData') },
  Notification: { isSupported: () => false },
  powerSaveBlocker: { start: () => { awake.started++; return 7; }, stop: () => { awake.stopped++; } },
}));

import { captureWorkspaceRevision } from '../../../src/engine/desktop.state.api';
import { afterNightTurn, expireNightShifts, resumeNightShift, isNightShift, nightShiftBudget, setNightRunnerHost, startNightShift } from '../main/night.runner';
import type { NightShiftRecord, ThreadSummary } from '../shared/threads';

const repo = path.join(tmp, 'repo');
const created: string[] = [];
const notes: Array<[string, string]> = [];
const submitted: Array<[string, string]> = [];
let answer = '';
const shifts = new Map<string, NightShiftRecord>();
let outcome: ThreadSummary['outcome'];
let revision: string | null = null;
const stopped = new Set<string>();
beforeEach(() => { revision = null; outcome = 'completed'; answer = ''; });

beforeAll(() => {
  fs.mkdirSync(path.join(tmp, 'userData', 'night'), { recursive: true });
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
  git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 'T');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', '.'); git('commit', '-qm', 'first');
  setNightRunnerHost({
    threads: () => ({
      create: (root: string) => { created.push(root); return `night-${created.length}`; },
      rename: () => undefined,
      get: (id: string) => ({ summary: { status: 'idle', outcome, lastInputId: shifts.get(id)?.inputId }, state: { items: [{ kind: 'msg', msg: { role: 'assistant', content: answer } }] } }),
      recordNightShift: (id: string, record: NightShiftRecord) => { shifts.set(id, record); return true; },
      summary: (id: string) => ({ status: stopped.has(id) ? 'stopped' : 'idle', root: shifts.get(id)?.worktree,
        nightShift: shifts.get(id), lastInputId: shifts.get(id)?.inputId, outcome }),
      nightShiftNeedsChecks: () => false,
      nightShiftProof: (id: string) => revision ? { revision, commands: ['node --test'], repoWide: true, covered: [], inputId: shifts.get(id)?.inputId } : undefined,
      stop: (id: string) => stopped.add(id),
      submitNightShift: (id: string, words: string) => { stopped.delete(id); submitted.push([id, words]); },
      addNote: (id: string, text: string) => { notes.push([id, text]); },
    }) as never,
    quickModel: () => undefined,
    showQuickThread: () => undefined,
    openThread: () => undefined,
  });
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const inTwoHours = (): string => {
  const when = new Date(Date.now() + 2 * 60 * 60 * 1000);
  return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
};

test('bad input is refused before anything is made', async () => {
  await expect(startNightShift(repo, 'tidy', 0, inTwoHours())).resolves.toEqual({ ok: false, error: 'Give a budget between $1 and $100.' });
  await expect(startNightShift(repo, 'tidy', 3, 'soon')).resolves.toEqual({ ok: false, error: 'Choose 1–168 hours or a clock time within 16 hours.' });
  await expect(startNightShift(repo, '  ', 3, inTwoHours())).resolves.toEqual({ ok: false, error: 'Say what the shift should work on.' });
  const plain = path.join(tmp, 'not-a-repo');
  fs.mkdirSync(plain);
  await expect(startNightShift(plain, 'tidy', 3, inTwoHours())).resolves.toEqual(expect.objectContaining({ ok: false }));
  expect(created).toEqual([]);
});

test('a shift works in its own checkout on its own branch, keeps the Mac awake, and writes a briefing when done', async () => {
  const result = await startNightShift(repo, 'Tidy the README', 3, inTwoHours());
  expect(result.ok).toBe(true);
  const id = `night-${created.length}`;
  const worktree = created.at(-1)!;
  expect(path.dirname(worktree)).toBe(path.join(tmp, 'userData', 'night'));
  expect(execFileSync('git', ['-C', worktree, 'branch', '--show-current']).toString().trim()).toMatch(/^bimax\/night-/);
  expect(isNightShift(id)).toBe(true);
  expect(nightShiftBudget(id)).toBe(3);
  expect(awake.started).toBe(1);
  expect(submitted.at(-1)![0]).toBe(id);

  fs.writeFileSync(path.join(worktree, 'a.txt'), 'tidied\n');
  execFileSync('git', ['-C', worktree, 'commit', '-qam', 'milestone: tidy']);
  outcome = 'completed';
  revision = await captureWorkspaceRevision(worktree);
  expect(revision).toBeTruthy();
  await afterNightTurn(id);
  expect(isNightShift(id)).toBe(false);
  expect(awake.stopped).toBe(1);
  const briefings = fs.readdirSync(path.join(tmp, 'userData', 'night')).filter((f) => f.endsWith('-briefing.md'));
  expect(briefings).toHaveLength(1);
  expect(notes.at(-1)![0]).toBe(id);
  expect(notes.at(-1)![1]).toContain('Finished on its own');
  expect(shifts.get(id)?.state).toBe('finished');
  expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('a\n'); // the working copy was never touched
});

test('failed assistant output cannot finish a shift', async () => {
  await expect(startNightShift(repo, 'Check the catalog', 3, inTwoHours())).resolves.toMatchObject({ ok: true });
  const id = `night-${created.length}`;
  outcome = 'failed';
  answer = 'The command failed. NIGHT SHIFT DONE';
  await afterNightTurn(id);
  expect(shifts.get(id)?.state).toBe('failed');
  expect(notes.at(-1)![1]).toContain('Stopped by an error');
  expect(notes.at(-1)![1]).not.toContain('Finished on its own');
});

test('opt-in reviews use one checkout and keep earlier proof separate from later work', async () => {
  expect((await startNightShift(repo, 'Make a useful app', 4, '3h', undefined, true)).ok).toBe(true);
  const id = `night-${created.length}`;
  const first = shifts.get(id)!;
  const tree = first.worktree;
  fs.writeFileSync(path.join(tree, 'a.txt'), 'a change\n');
  execFileSync('git', ['-C', tree, 'commit', '-qam', 'milestone: first']);
  revision = await captureWorkspaceRevision(tree);
  await afterNightTurn(id);
  const second = shifts.get(id)!;
  expect(second).toMatchObject({ state: 'running', continuations: 1, keepImproving: true, reviewPasses: 1,
    worktree: tree, until: first.until, budgetUsd: 4, lastVerified: { revision, inputId: first.inputId } });
  expect(second.inputId).not.toBe(first.inputId);
  expect(second.verification).toBeUndefined();
  expect(submitted.at(-1)![1]).toMatch(/independently review/i);
  fs.writeFileSync(path.join(tree, 'draft.txt'), 'uncommitted work');
  await afterNightTurn(id);
  expect(shifts.get(id)).toMatchObject({ stalled: 0, reviewPasses: 1 });
  // A passing command on a dirty checkout must send the worker to reconciliation first.
  const priorProof = revision;
  fs.writeFileSync(path.join(tree, 'debug-case.mjs'), 'console.log(1)');
  revision = await captureWorkspaceRevision(tree);
  await afterNightTurn(id);
  expect(submitted.at(-1)![1]).toContain('untracked diagnostics');
  expect(submitted.at(-1)![1]).not.toMatch(/Independently review/i);
  expect(shifts.get(id)?.reviewPasses).toBe(1);
  revision = priorProof;
  fs.writeFileSync(path.join(tree, 'draft.txt'), 'changed during the last turn');
  const finalRevision = await captureWorkspaceRevision(tree);
  expect(finalRevision).not.toEqual(shifts.get(id)?.lastRevision);
  await expireNightShifts(first.until + 1000);
  expect(shifts.get(id)).toMatchObject({ state: 'morning', lastRevision: finalRevision, lastVerified: { revision } });
  expect(shifts.get(id)?.verification).toBeUndefined();
  expect(notes.at(-1)![1]).toContain('Earlier verified milestone');
});

test('an unverified web project gets a runnable check and a different review on the next turn', async () => {
  expect((await startNightShift(repo, 'Build an app', 4, '3h', undefined, true)).ok).toBe(true);
  const id = `night-${created.length}`;
  const first = shifts.get(id)!;
  expect(submitted.at(-1)![1]).not.toContain('Run node --test.');
  fs.writeFileSync(path.join(first.worktree, 'index.html'), '<!doctype html>');
  execFileSync('git', ['-C', first.worktree, 'add', 'index.html']);
  execFileSync('git', ['-C', first.worktree, 'commit', '-qm', 'milestone: app']);
  await afterNightTurn(id);
  const attempt = submitted.at(-1)![1];
  expect(attempt).toContain('Run node --test.');
  expect(attempt).toContain('Verification is still open');
  await afterNightTurn(id);
  expect(submitted.at(-1)![1]).toContain('correctness at boundaries');
  expect(shifts.get(id)?.lastVerified).toBeUndefined();
  await expireNightShifts(first.until + 1000);
});

test('subsequent reviews retain the Node check only while the committed test script matches', async () => {
  expect((await startNightShift(repo, 'Make a Node.js CLI', 4, '3h', undefined, true)).ok).toBe(true);
  const id = `night-${created.length}`;
  const { worktree, until } = shifts.get(id)!;
  fs.writeFileSync(path.join(worktree, 'cli.test.js'), 'require("node:test")');
  const manifest = path.join(worktree, 'package.json');
  fs.writeFileSync(manifest, JSON.stringify({scripts:{test:'node --test'}}));
  execFileSync('git', ['-C', worktree, 'add', 'cli.test.js', 'package.json']);
  execFileSync('git', ['-C', worktree, 'commit', '-qm', 'milestone: scaffold']);
  await afterNightTurn(id);
  expect(submitted.at(-1)![1]).toContain('Run node --test.');
  fs.writeFileSync(manifest, JSON.stringify({scripts:{test:'echo unsafe'}}));
  await afterNightTurn(id);
  expect(submitted.at(-1)![1]).not.toContain('Run node --test.');
  expect(submitted.at(-1)![1]).not.toContain('echo unsafe');
  await expireNightShifts(until + 1000);
});

test('a week-long run ignores empty commits, coalesces duplicate callbacks and stops on stalled work', async () => {
  const count = submitted.length;
  await expect(startNightShift(repo, 'Fix the parser', 9, '168h')).resolves.toMatchObject({ ok: true });
  const id = `night-${created.length}`;
  const tree = created.at(-1)!;
  for (let step = 0; step < 3; step++) {
    execFileSync('git', ['-C', tree, 'commit', '--allow-empty', '-qm', 'milestone: no change']);
    revision = await captureWorkspaceRevision(tree);
    await Promise.all([afterNightTurn(id), afterNightTurn(id)]);
  }
  expect(shifts.get(id)).toMatchObject({ state: 'stalled', continuations: 2, stalled: 3 });
  expect(submitted.length - count).toBe(3);
  expect(submitted.at(-1)?.[1]).toContain('Fix the parser');
  expect(notes.at(-1)?.[1]).toContain('without a new milestone');
  expect(stopped.has(id)).toBe(true);
});

test('a receipt from before a commit or before a dirty edit cannot finish a shift', async () => {
  await startNightShift(repo, 'Revise the module', 9, '48h');
  const id = `night-${created.length}`;
  const tree = created.at(-1)!;
  fs.writeFileSync(path.join(tree, 'a.txt'), 'changed\n');
  revision = await captureWorkspaceRevision(tree);
  execFileSync('git', ['-C', tree, 'commit', '-qam', 'milestone: revised']);
  await afterNightTurn(id);
  expect(shifts.get(id)).toMatchObject({ state: 'running', stalled: 0 });
  fs.writeFileSync(path.join(tree, 'draft.txt'), 'not committed');
  revision = await captureWorkspaceRevision(tree);
  await afterNightTurn(id);
  expect(shifts.get(id)?.state).toBe('running');
  outcome = 'interrupted';
  await afterNightTurn(id);
  expect(shifts.get(id)?.state).toBe('stopped');
  expect(notes.at(-1)?.[1]).toContain('draft.txt');
  expect(notes.at(-1)?.[1]).not.toContain('Verified on this revision');
});

test('resume requires the same checkout, original deadline and budget, and issues a new input only once', async () => {
  await startNightShift(repo, 'Migrate', 9, '72h');
  const id = `night-${created.length}`;
  const prior = shifts.get(id)!;
  outcome = 'interrupted';
  await afterNightTurn(id);
  const pause = { ...prior, state: 'paused' as const };
  shifts.set(id, { ...pause, until: Date.now() - 1000 });
  expect((await resumeNightShift(id)).ok).toBe(false);
  shifts.set(id, { ...pause, branch: 'bimax/night-wrong' });
  expect((await resumeNightShift(id)).ok).toBe(false);
  shifts.set(id, pause);
  const ledger = path.join(tmp, 'userData', 'spend-ledger.json');
  const write = (usd: number) => fs.writeFileSync(ledger, JSON.stringify({ version: 1, date: '2026-12-24', scopes: { [id]: usd } }));
  write(9);
  expect((await resumeNightShift(id)).ok).toBe(false);
  write(3.25);
  const attempts = await Promise.all([resumeNightShift(id), resumeNightShift(id)]);
  expect(attempts.filter(a => a.ok)).toHaveLength(1);
  expect(shifts.get(id)).toMatchObject({ until: prior.until, budgetUsd: 9, state: 'running', continuations: 1 });
  expect(shifts.get(id)?.inputId).not.toBe(prior.inputId);
  expect(submitted.at(-1)?.[1]).toContain('$5.75');
  await afterNightTurn(id);
  expect(stopped.has(id)).toBe(true);
  fs.unlinkSync(ledger);
});

test('a malformed ledger stops further work without reporting zero spend', async () => {
  await startNightShift(repo, 'Migrate', 2, '24h');
  const id = `night-${created.length}`;
  const ledger = path.join(tmp, 'userData', 'spend-ledger.json');
  fs.writeFileSync(ledger, '{');
  await afterNightTurn(id);
  expect(shifts.get(id)?.state).toBe('failed');
  expect(notes.at(-1)?.[1]).toContain('spend unknown');
  fs.unlinkSync(ledger);
});

test('waking after the wall-clock deadline stops the worker and releases the sleep assertion', async () => {
  await startNightShift(repo, 'Update fixtures', 5, '168h');
  const id = `night-${created.length}`;
  const deadline = shifts.get(id)!.until;
  const before = awake.stopped;
  await expireNightShifts(deadline - 1);
  expect(isNightShift(id)).toBe(true);
  const cwd = shifts.get(id)!.worktree;
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'new fixtures\n');
  execFileSync('git', ['commit', '-qam', 'milestone: refresh fixtures'], { cwd });
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  await expireNightShifts(deadline);
  await expireNightShifts(deadline + 1);
  expect(isNightShift(id)).toBe(false);
  expect(shifts.get(id)?.state).toBe('morning');
  expect(shifts.get(id)?.head).toBe(commit);
  expect(shifts.get(id)?.verification).toBeUndefined();
  expect(notes.at(-1)?.[1]).toContain(commit);
  expect(stopped.has(id)).toBe(true);
  expect(awake.stopped).toBe(before + 1);
});

test('seven daily milestones retain one deadline and spend history through the final verified commit', async () => {
  const started = Date.parse('2026-12-24T00:00:00Z');
  const clock = jest.spyOn(Date, 'now').mockReturnValue(started);
  const ledger = path.join(tmp, 'userData', 'spend-ledger.json');
  try {
    expect((await startNightShift(repo, 'Migrate the catalog', 8, '168h')).ok).toBe(true);
    const id = `night-${created.length}`;
    const worktree = created.at(-1)!;
    const history: { date: string; scopes: Record<string, number>; total: number }[] = [];
    const inputs = new Set<string>();
    for (let day = 0; day < 7; day++) {
      const now = started + (day * 24 + 23) * 3600_000;
      clock.mockReturnValue(now);
      const current = { date: new Date(now).toISOString().slice(0, 10), scopes: { [id]: 1 }, total: 1 };
      fs.writeFileSync(ledger, JSON.stringify({ version: 1, ...current, history }));
      history.push(current);
      inputs.add(shifts.get(id)!.inputId);
      fs.writeFileSync(path.join(worktree, 'a.txt'), 'day ' + day);
      execFileSync('git', ['-C', worktree, 'commit', '-qam', 'milestone: ' + day]);
      if (day === 6) revision = await captureWorkspaceRevision(worktree);
      await afterNightTurn(id);
      expect(shifts.get(id)).toMatchObject({ state: day === 6 ? 'finished' : 'running',
        spentUsd: day + 1, until: started + 168 * 3600_000, stalled: 0 });
    }
    expect(inputs.size).toBe(7);
    expect(notes.at(-1)![1]).toContain('7 commits');
    expect(notes.at(-1)![1]).toContain('$7.00 of $8');
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('a\n');
  } finally {
    clock.mockRestore();
    fs.rmSync(ledger, { force: true });
  }
});
