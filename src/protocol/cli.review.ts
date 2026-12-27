// Only fixed observations cross the worker boundary. Child output, help
// text, sample contents and command arguments are never instructions.
export const cliProblems = {
  launch: 'The Node command could not start from its declared package entry.',
  zipDecode: 'The CLI reported a decompression error for a valid DEFLATE ZIP, absent with identical uncompressed entries. Test an independently produced ZIP through the public command and inspect the decoder.',
  missingOutput: 'A command reported success without producing its advertised output file.',
  missingInput: 'The command reported success for a missing required input.',
  lostOutput: 'A missing input changed or removed a previously successful output file.',
  outsideParent: 'A relative path read a synthetic file outside the selected folder.',
  outsideLink: 'A linked item read a synthetic file outside the selected folder.',
  missingFolder: 'Listing a missing folder reported success despite a documented missing-folder exit code.',
  incomplete: 'The independent command check could not finish on the tested revision.',
} as const;

export type CliProblem = keyof typeof cliProblems;
export interface CliReview {
  revision: string;
  checked: CliProblem[];
  failed: CliProblem[];
}

export function validCliProblems(items: unknown): items is CliProblem[] {
  return Array.isArray(items) && items.length <= Object.keys(cliProblems).length &&
    new Set(items).size === items.length && items.every(key => typeof key === 'string' && Object.hasOwn(cliProblems, key));
}

export function validCliReview(raw: unknown): raw is CliReview {
  const r = raw as CliReview | null;
  return !!r && Object.keys(r).length === 3 && typeof r.revision === 'string' && /^[a-f0-9]{64}$/.test(r.revision) &&
    validCliProblems(r.checked) && validCliProblems(r.failed) && r.failed.every(key => r.checked.includes(key)) &&
    (r.checked.includes('incomplete') ? r.checked.length === 1 && r.failed.length === 1
      : r.checked[0] === 'launch' && (!r.failed.includes('launch') || r.checked.length === 1));
}

export function cliReviewSummary(review: CliReview, pending?: CliProblem[]): string {
  const skipped = validCliProblems(pending) ? pending.filter(key => !review.checked.includes(key)) : [];
  if (review.failed.length || skipped.length)
    return ['Independent CLI review needs attention.', ...review.failed.map(key => cliProblems[key]),
      ...(skipped.length ? ['Earlier failures still need a fresh check.', ...skipped.map(key => cliProblems[key])] : [])].join(' ');
  if (review.checked.length === 1) return 'The command launched. Input handling and results were not independently checked.';
  const scope = ['command launch'];
  if (review.checked.includes('zipDecode')) scope.push('stored and DEFLATE ZIP comparison');
  if (review.checked.includes('lostOutput')) scope.push('output preservation after missing input');
  if (review.checked.includes('outsideParent')) scope.push('folder boundaries');
  if (review.checked.includes('missingFolder')) scope.push('missing folder handling');
  return 'Independent CLI checks passed for ' + scope.join(', ') + '.';
}
