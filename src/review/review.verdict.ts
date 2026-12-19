/**
 * Whether a set of changes has been verified — one definition, for the engine and the window.
 *
 * The engine's review lifecycle (`deriveReviewState` in review.model.ts) and the window's end-of-run summary
 * (`app/src/renderer/src/run.summary.model.ts`, UI fix list item 41) must never disagree about whether the work is
 * checked, so both call these. This file imports nothing: `src/protocol/protocol.ts` re-exports it, and a door may
 * only pass along a module with no imports of its own (app/src/__tests__/module.boundaries.test.ts).
 */

// Successful writes to prose/media are real task changes, but a compiler or test suite cannot
// verify them. Keep them in the review change list while excluding them from the epistemic
// build/test ledger so a story.txt edit never ends with "run a build/test to confirm".
const NON_BUILD_ARTIFACTS = new Set([
  '.txt', '.md', '.rtf', '.doc', '.docx', '.odt', '.pdf',
  '.csv', '.tsv',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico',
  '.mp3', '.wav', '.m4a', '.mp4', '.mov', '.webm',
]);

/** `path.extname` without `path`: the last dot of the last segment, and a leading dot names the file (`.env`). */
function extname(file: string): string {
  const base = file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot);
}

export function requiresBuildVerification(file?: string): boolean {
  if (!file) return false;
  const ext = extname(file).toLowerCase();
  // Extensionless artifacts remain conservative: they may be scripts, Dockerfiles, Makefiles, etc.
  return ext === '' || !NON_BUILD_ARTIFACTS.has(ext);
}

export interface VerdictChange { file: string; lastAt: number; generation?: number }
export interface VerdictRun { command?: string; commandHash?: string; reportedPasses?: number; ok: boolean; at: number; generation?: number; repoWide?: boolean; coveredFiles?: string[]; stale?: boolean; revisionUnknown?: boolean; workspaceRevision?: string }
export type VerificationState = 'unverified' | 'verification_failed' | 'verified';

function norm(file: string): string { return String(file || '').replace(/\\/g, '/').replace(/^\.\//, ''); }

export function describesCurrentChanges(changes: VerdictChange[], run: VerdictRun): boolean {
  return typeof run.ok === 'boolean' && Number.isFinite(run.at) && !run.stale && !run.revisionUnknown
    && run.workspaceRevision !== null && changes.every(change => change.generation !== undefined
    ? run.generation !== undefined && run.generation >= change.generation
    : run.at > change.lastAt);
}

/** Legacy records require a strict timestamp order. Current records use observed mutation generations. */
export function freshTestReport(changes: VerdictChange[], runs: VerdictRun[]): number | undefined {
  const report = currentEvidence(changes, runs).at(-1);
  return report?.ok && describesCurrentChanges(changes, report) ? report.reportedPasses : undefined;
}

/** Every change a build or test can verify is covered by a green run since `changedAt`. */
export function verificationCovers(changes: VerdictChange[], runs: VerdictRun[]): boolean {
  const required = changes.filter(change => requiresBuildVerification(change.file)).map(change => norm(change.file));
  if (required.length === 0) return true;
  const greens = runs.filter(v => v.reportedPasses === undefined && v.ok && describesCurrentChanges(changes, v));
  if (greens.some(v => v.repoWide)) return true;
  const covered = new Set(greens.flatMap(v => v.coveredFiles || []).map(norm));
  const paths = new Set(required);
  const matched = new Set<string>();
  for (const candidate of covered) {
    if (!candidate) continue;
    if (paths.has(candidate)) matched.add(candidate);
    else {
      // Only old, pre-generation records used display basenames. Current
      // claims must match their canonical project paths.
      if (changes.some(change=>change.generation!==undefined)) continue;
      const possible = [...paths].filter(file => candidate.endsWith(`/${file}`) || file.endsWith(`/${candidate}`));
      if (possible.length === 1) matched.add(possible[0]);
    }
  }
  return matched.size === paths.size;
}

// Only a retry of the same command replaces its result. An unrelated green
// command cannot resolve a failure. Wrapper reports do not supply coverage.
export function currentEvidence<T extends VerdictRun>(changes: VerdictChange[], runs: T[]): T[] {
  const latest = new Map<string, T>();
  const unconfirmed = new Map<string, number>();
  for (const run of runs) {
    if (!Number.isFinite(run.at)) continue;
    const key = run.commandHash ? 'hash:' + run.commandHash : 'text:' + (run.command?.trim() ?? '');
    if (!describesCurrentChanges(changes, run)) {
      // A later attempt with unknown inputs cannot refresh a previous
      // success or clear a known failure. Results can arrive out of order.
      if (run.revisionUnknown || run.workspaceRevision === null)
        unconfirmed.set(key, Math.max(unconfirmed.get(key) ?? -Infinity, run.at));
      continue;
    }
    if ((latest.get(key)?.at ?? -Infinity) > run.at) continue;
    latest.delete(key);
    latest.set(key, run);
  }
  return [...latest.entries()]
    .filter(([key, run]) => !run.ok || (unconfirmed.get(key) ?? -Infinity) < run.at)
    .map(([, run]) => run)
    .sort((a, b) => a.at - b.at);
}

export function currentChecks<T extends VerdictRun>(changes: VerdictChange[], runs: T[]): T[] {
  // A successful wrapper retry resolves its own failure without granting coverage.
  return currentEvidence(changes, runs).filter(run=>run.reportedPasses===undefined);
}

export function verificationState(changes: VerdictChange[], runs: VerdictRun[]): VerificationState {
  const current = currentChecks(changes, runs);
  if (!current.length) return 'unverified';
  if (current.some(run => !run.ok)) return 'verification_failed';
  return verificationCovers(changes, current) ? 'verified' : 'unverified';
}
