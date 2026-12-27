import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  briefing, budgetNote, MAX_CONTINUATIONS, MAX_STALLED_REVIEWS, newProjectChecks, nightBranch, nightBudget, nightContinue, nightDeadline, nightNext, nightWords, reconcileCliReview, reviewMilestone, spentBy, worktreeCommand,
} from '../main/night.shift';

/** Backlog FL5: "Work on this migration tonight, at most $12, a reviewable branch by morning." */

const at = (h: number, m = 0): number => new Date(2026, 8, 22, h, m).getTime();

test('ongoing reviews retain the spending, closing, error and no-progress stops', () => {
  const base = { now: 1, until: 7_200_001, spent: 0.5, budget: 3, continuations: 2,
    verified: true, keepImproving: true, outcome: 'completed' };
  expect(nightNext(base)).toBe('continue');
  expect(nightNext({ ...base, keepImproving: false })).toBe('finished');
  expect(nightNext({ ...base, now: base.until - 600_000 })).toBe('finished');
  expect(nightNext({ ...base, now: base.until })).toBe('morning');
  expect(nightNext({ ...base, stalled: MAX_STALLED_REVIEWS })).toBe('finished');
  expect(nightNext({ ...base, verified: false, stalled: 3 })).toBe('stalled');
  expect(nightNext({ ...base, verified: false, reviewable: true, stalled: 3 })).toBe('continue');
  expect(nightNext({ ...base, verified: false, reviewable: true, stalled: MAX_STALLED_REVIEWS })).toBe('stalled');
  expect(nightNext({ ...base, verified: false, keepImproving: false, reviewable: true, stalled: 3 })).toBe('stalled');
  expect(reviewMilestone(0, false)).not.toContain('passed verification');
  expect(new Set(Array.from({ length: MAX_STALLED_REVIEWS }, (_, i) => reviewMilestone(i, false))).size).toBe(MAX_STALLED_REVIEWS);
  expect(nightNext({ ...base, outcome: 'failed' })).toBe('failed');
  expect(nightNext({ ...base, spent: 3 })).toBe('budget');
});

test('offline verification guidance matches the project and respects requested checks', () => {
  expect(newProjectChecks('Make a JavaScript app', [])).toContain('Run node --test.');
  expect(newProjectChecks('Make an app', ['app/index.html'])).toContain('node:test');
  expect(newProjectChecks('Make an app', [])).toBe('');
  for (const goal of ['Run make check.', 'Use Jest', 'Skip tests', 'without Node']) {
    expect(newProjectChecks(goal, ['index.html'])).toBe('');
  }
  for (const file of ['bin/package.json', 'test.py', 'go.mod', 'app.tsx']) {
    expect(newProjectChecks('Make an app', ['main.js', file])).toBe('');
  }
});

test('only a simple built-in test script keeps the fixed check after scaffolding', () => {
  const files = ['package.json', 'src/cli.js', 'test/cli.test.js'];
  const manifest = (test: string, more = {}) => JSON.stringify({ scripts: { test, ...more } });
  const direct = manifest('node --test');
  expect(newProjectChecks('Make a Node.js tool', files, direct)).toContain('Run node --test.');
  expect(newProjectChecks('Skip tests', files, direct)).toBe('');
  expect(newProjectChecks('Run npm test', files, direct)).toBe('');
  expect(newProjectChecks('Make a tool', files.concat('lib.ts'), direct)).toBe('');
  for (const invalid of [undefined, '{', '{}', manifest('node --test && echo ok'), manifest('node --test', { pretest: 'make' }),
    manifest('node --test', { posttest: 'echo' }), manifest('jest')]) {
    expect(newProjectChecks('Make a tool', files, invalid)).toBe('');
  }
});

test('the branch is unique even for two shifts started in the same minute', () => {
  const now = new Date(2026, 8, 22, 23, 5);
  expect(nightBranch(now, 'first')).toBe('bimax/night-2026-09-22-2305-first');
  expect(nightBranch(now, 'second')).not.toBe(nightBranch(now, 'first'));
});

test('the morning time is the next one, at most 16 hours away', () => {
  expect(nightDeadline('07:00', at(23))).toBe(new Date(2026, 8, 23, 7, 0).getTime());
  expect(nightDeadline('23:30', at(23))).toBe(at(23, 30));
  expect(nightDeadline('22:00', at(23))).toBeNull(); // 23 hours away
  expect(nightDeadline('7am', at(23))).toBeNull();
  expect(nightDeadline('25:00', at(23))).toBeNull();
});

test('a budget is $1–$100, and a bigger one than the daily cap is said out loud', () => {
  expect(nightBudget('12')).toBe(12);
  expect(nightBudget(2.456)).toBe(2.46);
  expect(nightBudget(0.5)).toBeNull();
  expect(nightBudget(101)).toBeNull();
  expect(nightBudget('lots')).toBeNull();
  expect(budgetNote(12, 5)).toContain('shared daily cap of $5');
  expect(budgetNote(4, 5)).toBeNull();
  expect(budgetNote(50, 0)).toBeNull(); // 0 means no daily cap
});

test('the task is told how to work unattended', () => {
  const words = nightWords('Migrate to Vitest.', 'bimax/night-x', 12, at(7));
  expect(words.startsWith('Migrate to Vitest.')).toBe(true);
  for (const part of ['unattended', 'bimax/night-x', 'at most $12', 'milestone', 'Never push', 'NIGHT-QUESTIONS.md', 'OutcomeTool']) expect(words).toContain(part);
});

test('after each turn: continue until done, the budget, an error, the morning, or a stop', () => {
  const base = { now: at(1), until: at(7), spent: 2, budget: 12, answer: 'Milestone 1 done.', outcome: 'completed', continuations: 0 };
  expect(nightNext(base)).toBe('continue');
  expect(nightNext({ ...base, verified: true })).toBe('finished');
  expect(nightNext({ ...base, verified: true, outcome: 'failed' })).toBe('failed');
  expect(nightNext({ ...base, spent: 12, outcome: 'failed' })).toBe('budget'); // the cap is why it failed
  expect(nightNext({ ...base, outcome: 'failed' })).toBe('failed');
  expect(nightNext({ ...base, outcome: 'failed', revisitChecks: true })).toBe('continue');
  expect(nightNext({ ...base, outcome: 'failed', revisitChecks: true, stalled: 3 })).toBe('stalled');
  expect(nightNext({ ...base, now: at(6, 56) })).toBe('morning');
  expect(nightNext({ ...base, now: at(6, 56), outcome: 'interrupted' })).toBe('stopped');
  expect(nightNext({ ...base, outcome: 'interrupted' })).toBe('stopped');
  expect(nightNext({ ...base, continuations: MAX_CONTINUATIONS })).toBe('limit');
  expect(nightContinue(90.4, 9.5)).toContain('About 90 minutes and $9.50 are left');
});

test('what a shift spent adds up its days since it started, across midnight UTC', () => {
  const ledger = { date: '2026-09-23', scopes: { t1: 1.5, other: 9 }, history: [
    { date: '2026-09-22', scopes: { t1: 2.25 } }, { date: '2026-09-21', scopes: { t1: 100 } },
  ] };
  expect(spentBy(ledger, 't1', '2026-09-22')).toBe(3.75);
  expect(spentBy(ledger, 'nobody', '2026-09-22')).toBe(0);
  expect(spentBy(null, 't1', '2026-09-22')).toBe(0);
});

test('the briefing says how it ended, what it did, and how to review or drop it', () => {
  const text = briefing({ goal: 'Migrate to Vitest.\nAll packages.', branch: 'bimax/night-x', repo: '/r', worktree: '/data/night/x', commits: ['abc123 milestone: core'], diffstat: ' 3 files changed', spentUsd: 3.2, budgetUsd: 12, check: 'passed', stoppedBy: 'morning', answer: 'Core done; cli left.', questions: '- Keep snapshots? Chose yes.' });
  expect(text).toContain('Unverified agent notes');
  expect(text).toContain('Bimax could not verify completion.');
  expect(text).toContain('# Night shift: Migrate to Vitest.');
  expect(text).toContain('Stopped at the deadline · 1 commit on `bimax/night-x` · the check passed · $3.20 of $12');
  expect(text).toContain('- abc123 milestone: core');
  expect(text).toContain('## Questions it recorded\n- Keep snapshots? Chose yes.');
  expect(text).toContain('git log --oneline HEAD..bimax/night-x');
  expect(text).toContain(`git worktree remove '/data/night/x' && git branch -D bimax/night-x`);
  expect(briefing({ goal: 'g', branch: 'b', repo: '/r', worktree: '/w', commits: [], diffstat: '', spentUsd: null, budgetUsd: 5, check: 'failed', stoppedBy: 'budget', answer: '', questions: '' }))
    .toContain('Stopped at its budget · 0 commits on `b` · the check FAILED · spend unknown');
});

test('on a real repository: the shift’s checkout is separate, and its commits are on its own branch', () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-night-repo-')));
  const tree = path.join(fs.realpathSync(os.tmpdir()), `bimax-night-tree-${process.pid}`);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  try {
    git(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'mine');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'start');
    const base = git(repo, 'rev-parse', 'HEAD').trim();
    git(repo, ...worktreeCommand(tree, 'bimax/night-test'));
    fs.writeFileSync(path.join(tree, 'a.txt'), 'the shift changed this');
    git(tree, 'commit', '-qam', 'milestone: change a');
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('mine');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(git(tree, 'log', '--oneline', '--no-decorate', `${base}..HEAD`).trim()).toMatch(/^[0-9a-f]+ milestone: change a$/);
    expect(git(repo, 'branch', '--list', '--format=%(refname:short)', 'bimax/night-test').trim()).toBe('bimax/night-test'); // on the repository's branch list
  } finally {
    try { git(repo, 'worktree', 'remove', '--force', tree); } catch { /* already gone */ }
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(tree, { recursive: true, force: true });
  }
});

test('elapsed deadlines support a week, independent of local clock changes', () => {
  const now = at(11, 37);
  for (const hours of [1, 16, 24, 48, 72, 168])
    expect(nightDeadline(hours + 'h', now)).toBe(now + 3600_000 * hours);
  for (const bad of ['0h', '0.5h', '169h', '168', '24h later', '1e3h']) expect(nightDeadline(bad, now)).toBeNull();
  expect(nightBudget('2.00usd')).toBeNull();
  expect(nightNext({ now, until: now + 3600_000, spent: 0, budget: 5, continuations: 22 })).toBe('continue');
});

test('unresolved command failures survive omitted scenarios, restart and stale receipts', () => {
  const old = '1'.repeat(64);
  const revision = '2'.repeat(64);
  const initial = reconcileCliReview({}, { revision: old, checked: ['launch', 'lostOutput'], failed: ['lostOutput'] }, old);
  const missing = reconcileCliReview(initial, undefined, revision);
  expect(missing.pendingCliChecks).toEqual(['lostOutput']);
  expect(missing.lastCliReview?.revision).toBe(old);
  const partial = reconcileCliReview(JSON.parse(JSON.stringify(missing)), {
    revision, checked: ['launch', 'outsideLink'], failed: ['outsideLink'],
  }, revision);
  expect(partial.pendingCliChecks).toEqual(['lostOutput', 'outsideLink']);
  expect(reconcileCliReview(partial, { revision: old, checked: ['launch', 'lostOutput'], failed: [] }, revision)).toEqual(partial);
  const reduced = reconcileCliReview(partial, { revision, checked: ['launch', 'outsideLink'], failed: [] }, revision);
  expect(reduced.pendingCliChecks).toEqual(['lostOutput']);
  const text = briefing({ revision, cliReview: reduced.lastCliReview, pendingCliChecks: reduced.pendingCliChecks,
    goal: 'tool', repo: '/repo', branch: 'run', worktree: '/run', spentUsd: 0, budgetUsd: 1, commits: [],
    diffstat: '', stoppedBy: 'morning', answer: '', questions: '' });
  expect(text).toContain('Earlier failures still need a fresh check');
  expect(text).toContain('removed a previously successful output');
  expect(text).not.toContain('Independent CLI checks passed');
  const repaired = reconcileCliReview(reduced, { revision, checked: ['launch', 'lostOutput', 'outsideLink'], failed: [] }, revision);
  expect(repaired.pendingCliChecks).toBeUndefined();
});

test('the closing window and a launch-only check are not reported as deadline or behavior coverage', () => {
  const revision = '4'.repeat(64);
  const facts = { goal: 'Test', branch: 'b', repo: '/r', worktree: '/w', commits: [], diffstat: '',
    spentUsd: 0, budgetUsd: 5, stoppedBy: 'morning' as const, answer: '', questions: '', elapsedMs: 8_974_684,
    remainingMs: 289_587, turns: 42 };
  const text = briefing({ ...facts, revision, cliReview: { revision, checked: ['launch'], failed: [] } });
  expect(text).toContain('closing window');
  expect(text).not.toContain('Stopped at the deadline');
  expect(text).toContain('149 min 35 s across 42 turns');
  expect(text).toContain('Input handling and results were not independently checked');
});
