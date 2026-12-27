import { hashFileText } from '../memory/file-state-cache';
import { testTotals } from '../utils/test.report';
import type { VerificationInputs } from './verification.inputs';

// Test names can contain user data. Only retain digests and multiplicities.
// A command is its own baseline, never a substitute for a different check.
export interface CheckBaseline {
  entries?: string;
  required: [string, number][];
  overflow?: true;
  runnerRequired?: true;
}

export function entryRevision(inputs?: VerificationInputs): string | undefined {
  if (!inputs) return undefined;
  const entries = [...inputs].filter(([, value]) => value.entry).map(([file, value]) => [file, value.hash]);
  return entries.length ? hashFileText(JSON.stringify(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))) : undefined;
}

// Accept a name only when the executed rows account for the entire report.
// Node spec repeats failures after the totals. Never count that recap twice.
function* caseRows(output: string) {
  let recap = false;
  for (const line of output.split(/\r?\n/)) {
    if (line === '✖ failing tests:') recap = true;
    if (/^[ℹ#] tests \d+$/.test(line)) recap = false;
    const tap = /^(not )?ok \d+ - (.+)$/.exec(line);
    if (tap) {
      if (!/\s+#\s*(?:SKIP|TODO)\b/i.test(tap[2])) yield { name: tap[2], failed: !!tap[1] };
      continue;
    }
    const spec = !recap && /^([✔✖]) (.+) \([\d.]+ms\)$/.exec(line);
    if (spec) yield { name: spec[2], failed: spec[1] === '✖' };
    const rust = /^test (.+) \.\.\. (ok|FAILED)$/.exec(line);
    if (rust) yield { name: 'rust:' + rust[1], failed: rust[2] === 'FAILED' };
    const unit = /^(\S+ \([^)]+\)) \.\.\. (ok|FAIL|ERROR)$/.exec(line);
    if (unit) yield { name: 'unittest:' + unit[1], failed: unit[2] !== 'ok' };
    const pytest = /^(\S+::.+?) (PASSED|FAILED|ERROR)(?: +\[ *\d+%\])?$/.exec(line.trimEnd());
    if (pytest) yield { name: 'pytest:' + pytest[1], failed: pytest[2] !== 'PASSED' };
  }
}

export function compareCheck(previous: CheckBaseline | undefined, entries: string | undefined, output: string, extendedFrom?: string) {
  const extended = !!entries && !!extendedFrom && previous?.entries === extendedFrom && entries !== extendedFrom;
  const counts = testTotals(output);
  const required = new Map(previous?.required);
  let overflow = previous?.overflow;
  const passing = new Map<string, number>();
  if (counts && (counts.failures || required.size)) {
    const seen = new Map<string, number>();
    const failed = new Set<string>();
    let passes = 0, failures = 0;
    for (const row of caseRows(output)) {
      const id = hashFileText(row.name);
      seen.set(id, (seen.get(id) ?? 0) + 1);
      if (row.failed) {
        failures++;
        failed.add(id);
      } else {
        passes++;
        passing.set(id, (passing.get(id) ?? 0) + 1);
      }
    }
    if (passes !== counts.passes || failures !== counts.failures || /^[#ℹ] suites [1-9]/m.test(output)) {
      passing.clear();
    } else for (const id of failed) {
      if (required.size >= 128 && !required.has(id)) { overflow = true; break; }
      required.set(id, Math.max(required.get(id) ?? 0, seen.get(id)!));
    }
  }
  // Quiet reporters may not emit individual names. Do not let a later
  // silent exit stand in for a suite known to have failed or run no tests.
  const runnerRequired = previous?.runnerRequired || !!counts && (!!counts.failures || !counts.passes);
  const baseline: CheckBaseline = { entries: previous && !extended ? previous.entries : entries, required: [...required], overflow,
    ...(runnerRequired && { runnerRequired: true }) };
  let unmatched = 0;
  for (const [id, total] of required) unmatched += Math.max(0, total - (passing.get(id) ?? 0));
  const comparison = previous ? {
    entryFiles: !entries || !previous.entries ? 'unknown' : entries === previous.entries ? 'unchanged' : extended ? 'extended' : 'changed',
    ...(required.size && { unmatched, ...(overflow && { truncated: true }) }),
  } : undefined;
  return { baseline, comparison, missing: !!(overflow || unmatched || (runnerRequired && !counts)), changed: comparison?.entryFiles === 'changed' };
}
