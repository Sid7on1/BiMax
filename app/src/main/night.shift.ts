import { NODE_SHIFT_CHECK, shiftSpend } from '../../../src/engine/api';
import { cliReviewSummary, validCliProblems, validCliReview, type CliProblem, type CliReview } from '../../../src/protocol/protocol';
import { MAX_SHIFT_USD, shiftTime } from '../shared/shift.time';
export { nightDeadline, MAX_SHIFT_HOURS as MAX_NIGHT_HOURS, MAX_SHIFT_USD as MAX_NIGHT_BUDGET } from '../shared/shift.time';

/** The branch has a readable start time and a distinct run identity. */
export function nightBranch(now: Date, runId: string): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `bimax/night-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}-${runId}`;
}

/** A budget in dollars between $1 and $100, or null. */
export function nightBudget(raw: unknown): number | null {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 1 && value <= MAX_SHIFT_USD ? Math.round(value * 100) / 100 : null;
}

/** What to tell the person before starting: the daily cap is Mac-wide and stops a bigger budget first. */
export function budgetNote(budget: number, dailyCap: number): string | null {
  return dailyCap > 0 && budget > dailyCap
    ? `The shared daily cap of $${dailyCap} may stop this run earlier.`
    : null;
}

/** The task's words: the goal, and how to work unattended. */
export function nightWords(goal: string, branch: string, budget: number, until: number, keepImproving = false): string {
  const morning = shiftTime(until);
  return `${goal}

[Night shift: you are working unattended until ${morning}, on the branch ${branch} in an isolated checkout, with at most $${budget} to spend. ${keepImproving
  ? 'Work in complete, independently tested milestones. Finish each verified milestone promptly so the next review can begin. Choose the implementation and priorities yourself. In an empty repository, start from scratch using available offline tools.'
  : 'Finish early when verified.'}
- Inspect the project and define the goal in OutcomeTool before editing. Specify measurable build_test criteria. Plan milestones with acceptance checks, then implement them.
- Use precise edits and supported offline checks. After each milestone, inspect the diff, test it and use GitTool commit with explicit relative paths and a "milestone:" message. Never push. Never change branches.
- Run a direct project-wide test or build again AFTER the last commit. Address failures and check edge cases. Review the full diff against the requested behavior. Never weaken tests or invent results.
- When you need a decision, choose the safer option, write the question and what you chose in NIGHT-QUESTIONS.md, commit it, and carry on with work that does not depend on it.
- When you finish or run out of time, end with a short briefing: what is done, what is not, and how to review it.
- Call OutcomeTool finish with finish_status verified only when the checks pass and the checkout is clean. Cite the exact checks, scope, remaining risks and how to review the branch.]`;
}

/** A shift's turn can end before its work does; it is continued at most this many times. */
export const MAX_CONTINUATIONS = 256;
export const MAX_STALLED_TURNS = 3;

// A fresh JS or static web project has no manifest or test script to discover.
// Suggest a supported runner without installing anything or executing shell text.
export function newProjectChecks(goal: string, files: readonly string[], manifest?: string): string {
  if (manifest && files.includes('package.json') && files.some(f => /\.test\.[cm]?js$/.test(f))) {
    try {
      const scripts = JSON.parse(manifest)?.scripts;
      if (scripts?.test === 'node --test' && !('pretest' in scripts) && !('posttest' in scripts))
        files = files.filter(file => file !== 'package.json');
    } catch { return ''; }
  }
  if (/\b(?:run|rerun|execute|verify|ensure)\s+(?:exactly\s+)?(?:`|make\b|node\s|npx\b|tsc\b)/i.test(goal) ||
      /\b(?:npm|pnpm|yarn|bun|deno|vitest|jest|playwright|pytest|unittest|cargo|go test)\b/i.test(goal) ||
      /\b(?:no|without|skip|avoid)\s+(?:automated\s+)?(?:tests?|testing|node)\b/i.test(goal) ||
      files.some(file => /(?:^|\/)(?:package\.json|pyproject\.toml|go\.mod|Cargo\.toml|[^/]+\.(?:py|ts|tsx|jsx))$/i.test(file))) return '';
  const script = files.some(file => /\.(?:[cm]?js|html?)$/i.test(file));
  if (!script && (files.length || !/\b(?:javascript|node(?:\.js)?)\b/i.test(goal))) return '';
  return NODE_SHIFT_CHECK;
}

// The goal, scope and permissions never change between reviews. Vary the
// question so a passing command alone is not the purpose of another turn.
const reviewAreas = [
  'the most important end-to-end user journey, from a clean start to a useful result',
  'correctness at boundaries, including cases just outside a permitted range where the only correct result is no match. Check the actual output against the input constraints',
  'clarity, accessibility and ease of use for someone new to the project',
  'recovery from invalid input, partial operations and ordinary errors',
  'performance and resource use with realistic large inputs',
  'privacy and preservation of existing data, including missing inputs, boundaries on folder access, linked files and error logs',
  'compatibility and repeatable setup using the documented instructions',
  'integration across modules, including discrepancies between the public entry point and what the tests exercise',
  'silent errors, misleading success messages and results left over from earlier failures',
  'format compatibility using an independently generated realistic input through the public entry point, including regional conventions and common compressed encodings where relevant',
  'repeated use, request ordering, interruption and predictable cleanup of local state',
  'whether the tests can distinguish a wrong result from a right one using an independently calculated example',
  'regressions, missing acceptance cases and the highest remaining risk in the complete diff',
];
export const MAX_STALLED_REVIEWS = reviewAreas.length;

export function reviewMilestone(index: number, passed = true): string {
  const state = passed ? 'The last milestone passed verification.' :
    'Verification is still open. Investigate a different risk while repairing the missing evidence. Preserve unfinished criteria.';
  return `${state} Independently review ${reviewAreas[index % reviewAreas.length]}. Choose a new scenario within the original goal. Trace the actual user path and calculate the expected result independently. Test the real implementation, fix concrete defects and retain useful regression coverage. Never use cosmetic churn or a repeated command as the entire review. ${passed ? 'Define the new review in OutcomeTool with measurable criteria.' : ''} If no defect is found, explain what you examined and what evidence supports it.`;
}

/** What the shift does after a turn ends: carry on with the next milestone, or stop and brief — and why. */
export function nightNext(input: { now: number; until: number; spent: number; budget: number; verified?: boolean; revisitChecks?: boolean; outcome?: string; continuations: number; stalled?: number; keepImproving?: boolean; reviewable?: boolean }): 'continue' | BriefingFacts['stoppedBy'] {
  // Before "failed": at its budget the engine refuses the next call, and that is why the turn failed.
  if (input.spent >= input.budget) return 'budget';
  if (input.outcome === 'failed' && !input.revisitChecks) return 'failed';
  if (input.now >= input.until) return 'morning';
  if (input.outcome === 'completed' && input.verified) {
    // Reserve a closing window. Unchanged verified passes exhaust the
    // review areas. An earlier pass never authorizes a different revision.
    return input.keepImproving && input.until - input.now > 12 * 60_000 &&
      (input.stalled ?? 0) < MAX_STALLED_REVIEWS && input.continuations < MAX_CONTINUATIONS ? 'continue' : 'finished';
  }
  if (input.outcome === 'interrupted') return 'stopped';
  if (input.now >= input.until - 5 * 60_000) return 'morning';
  if (input.outcome === 'time-limit') return 'limit';
  const limit = input.keepImproving && input.reviewable ? MAX_STALLED_REVIEWS : MAX_STALLED_TURNS;
  if ((input.stalled ?? 0) >= limit) return 'stalled';
  if (input.continuations >= MAX_CONTINUATIONS) return 'limit';
  return 'continue';
}

/** The words that continue a shift after a turn ended early. */
export function nightContinue(minutesLeft: number, dollarsLeft: number, goal = '', status = ''): string {
  return `[Night shift: carry on with the next milestone. About ${Math.max(1, Math.round(minutesLeft))} minutes and $${dollarsLeft.toFixed(2)} are left. ${status}
Original goal: ${goal}
Inspect the branch, current files and OutcomeTool status before acting. Preserve completed work. Inspect failing tests and their source. A new turn can run fresh offline checks. Never replace failing assertions just to pass. Fix the implementation or the test harness as appropriate. Use GitTool commit with explicit paths and a "milestone:" message. Never push. Run direct project-wide tests or a build again after the last commit, review the full diff, then call OutcomeTool finish with finish_status verified only if all criteria pass. Report remaining blockers honestly.]`;
}

/** What the shift spent: its scope's totals today and on earlier days since it started (a shift can cross midnight UTC). */
export function spentBy(ledger: unknown, scope: string, sinceDate: string): number {
  return ledger ? shiftSpend(ledger as Parameters<typeof shiftSpend>[0], scope, sinceDate).total : 0;
}

/** `git worktree add` for the shift: a new branch from the current HEAD, checked out in Bimax's app data. */
export function worktreeCommand(worktree: string, branch: string, base = 'HEAD'): string[] {
  return ['worktree', 'add', '-b', branch, worktree, base];
}

// A shorter help page, a removed entry point or an unrelated passing
// check cannot clear a demonstrated failure. Keep the observations on
// their actual revision and track any omitted checks separately.
export function reconcileCliReview(
  previous: { lastCliReview?: CliReview; pendingCliChecks?: CliProblem[] },
  observed: CliReview | undefined, revision?: string | null,
) {
  const prior = validCliReview(previous.lastCliReview) ? previous.lastCliReview : undefined;
  const fresh = validCliReview(observed) && observed.revision === revision ? observed : undefined;
  const pending = new Set(validCliProblems(previous.pendingCliChecks) ? previous.pendingCliChecks : []);
  for (const key of prior?.failed ?? []) pending.add(key);
  if (fresh) {
    if (fresh.checked.includes('launch')) pending.delete('incomplete');
    for (const key of fresh.checked) pending.delete(key);
    for (const key of fresh.failed) pending.add(key);
  }
  return { lastCliReview: fresh ?? prior, pendingCliChecks: pending.size ? [...pending] : undefined };
}

export interface BriefingFacts {
  cliReview?: CliReview;
  pendingCliChecks?: CliProblem[];
  revision?: string;
  goal: string;
  branch: string;
  repo: string;
  worktree: string;
  commits: string[];
  diffstat: string;
  spentUsd: number | null;
  budgetUsd: number;
  check?: string;
  pending?: string;
  commands?: string[];
  previousVerifiedHead?: string;
  head?: string;
  base?: string;
  heldUsd?: number;
  elapsedMs?: number;
  remainingMs?: number;
  turns?: number;
  stalled?: number;
  stoppedBy: 'stalled' | 'finished' | 'morning' | 'budget' | 'failed' | 'stopped' | 'limit';
  answer: string;
  questions: string;
}

/** The morning briefing, as Markdown: short enough to read over coffee, with the commands to review it. */
export function briefing(facts: BriefingFacts): string {
  const seconds = Math.max(0, Math.round((facts.elapsedMs ?? 0) / 1000));
  const elapsed = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  const morning = (facts.remainingMs ?? 0) > 0 ? 'Stopped in the five-minute closing window' : 'Stopped at the deadline';
  const ended = { stalled: `Stopped after ${facts.stalled ?? MAX_STALLED_TURNS} turns without a new milestone`, finished: 'Finished on its own', morning, budget: 'Stopped at its budget', failed: 'Stopped by an error', stopped: 'Stopped by you', limit: 'Stopped at its run limit' }[facts.stoppedBy];
  const check = facts.check === 'passed' ? 'the check passed' : facts.check === 'failed' ? 'the check FAILED' : facts.check === 'tests-edited' ? 'the check passed after test files changed — read those' : 'no check result';
  const spent = facts.spentUsd === null ? 'spend unknown' : `$${facts.spentUsd.toFixed(2)} of $${facts.budgetUsd}`;
  const lines = [
    `# Night shift: ${facts.goal.split('\n')[0]!.slice(0, 80)}`,
    '',
    `${ended} · ${facts.commits.length} commit${facts.commits.length === 1 ? '' : 's'} on \`${facts.branch}\` · ${check} · ${spent}`,
    '',
    ...(facts.turns ? [`Work ran for ${elapsed} across ${facts.turns} turn${facts.turns === 1 ? '' : 's'}.`, ''] : []),
    ...(facts.heldUsd ? [`An additional $${facts.heldUsd.toFixed(2)} is reserved or unconfirmed.`, ''] : []),
    ...(facts.head ? [`Last commit \`${facts.head}\``, ''] : []),
    ...(facts.commands?.length ? ['## Verified on this revision', ...facts.commands.map(c => `- \`${c}\``), ''] : []),
    '## Commits',
    ...(facts.commits.length ? facts.commits.map((c) => `- ${c}`) : ['- None: nothing was committed.']),
  ];
  if (validCliReview(facts.cliReview)) {
    const current = facts.cliReview.revision === facts.revision;
    lines.push('', current ? '## Independent command checks' : '## Earlier command checks',
      cliReviewSummary(facts.cliReview, facts.pendingCliChecks));
    if (!current) lines.push('These observations are from an earlier revision. The latest changes still need review.');
  }
  if (facts.diffstat.trim()) lines.push('', '## What changed', '```', facts.diffstat.trim(), '```');
  if (facts.previousVerifiedHead && facts.stoppedBy !== 'finished') {
    lines.push('', '## Earlier verified milestone', `The last verified commit was \`${facts.previousVerifiedHead}\`. Later work requires separate review.`);
  }
  if (facts.pending?.trim()) lines.push('', '## Uncommitted work', '```', facts.pending.trim(), '```');
  if (facts.questions.trim()) lines.push('', '## Questions it recorded', facts.questions.trim());
  if (facts.answer.trim()) {
    lines.push('', facts.stoppedBy === 'finished' ? '## Agent summary' : '## Unverified agent notes',
      ...(facts.stoppedBy !== 'finished' ? ['Bimax could not verify completion. The last message may describe work that did not finish.', ''] : []),
      facts.answer.trim());
  }
  const quote = (name: string) => "'" + name.replaceAll("'", "'\\''") + "'";
  lines.push('', '## Review it', '```', `cd ${quote(facts.repo)}`, `git log --oneline ${facts.base ?? 'HEAD'}..${facts.branch}`, `git diff ${facts.base ?? 'HEAD'}...${facts.branch}`,
    `# keep it: git merge ${facts.branch}    # drop it: git worktree remove ${quote(facts.worktree)} && git branch -D ${facts.branch}`, '```');
  return `${lines.join('\n')}\n`;
}
