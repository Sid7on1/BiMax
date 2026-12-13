import { hashFileText } from '../memory/file-state-cache';
import { nodeTotals } from '../utils/test.report';
import type { VerificationInputs } from './verification.inputs';

// Test names can contain user data. Only retain digests and multiplicities.
// A command is its own baseline, never a substitute for a different check.
export interface CheckBaseline {
  entries?: string;
  required: [string, number][];
  overflow?: true;
}

export function entryRevision(inputs?: VerificationInputs): string | undefined {
  if (!inputs) return undefined;
  const entries = [...inputs].filter(([, value]) => value.entry).map(([file, value]) => [file, value.hash]);
  return entries.length ? hashFileText(JSON.stringify(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))) : undefined;
}

export function compareCheck(previous: CheckBaseline | undefined, entries: string | undefined, output: string) {
  const counts = nodeTotals(output);
  const required = new Map(previous?.required);
  let overflow = previous?.overflow;
  const passing = new Map<string, number>();
  if (counts && (counts.failures || required.size)) {
    // Restrict matching to complete flat Node TAP reports. A suite name
    // alone cannot identify a nested test. A skip or TODO is not a pass.
    const seen = new Map<string, number>();
    const failed = new Set<string>();
    let passes = 0, failures = 0;
    for (const row of output.matchAll(/^(not )?ok \d+ - (.+)$/gm)) {
      if (/\s+#\s*(?:SKIP|TODO)\b/i.test(row[2])) continue;
      const id = hashFileText(row[2]);
      seen.set(id, (seen.get(id) ?? 0) + 1);
      if (row[1]) {
        failures++;
        failed.add(id);
      } else {
        passes++;
        passing.set(id, (passing.get(id) ?? 0) + 1);
      }
    }
    if (passes !== counts.passes || failures !== counts.failures || /^# suites [1-9]/m.test(output)) {
      passing.clear();
    } else for (const id of failed) {
      if (required.size >= 128 && !required.has(id)) { overflow = true; break; }
      required.set(id, Math.max(required.get(id) ?? 0, seen.get(id)!));
    }
  }
  const baseline: CheckBaseline = { entries: previous ? previous.entries : entries, required: [...required], overflow };
  let unmatched = 0;
  for (const [id, total] of required) unmatched += Math.max(0, total - (passing.get(id) ?? 0));
  const comparison = previous ? {
    entryFiles: !entries || !previous.entries ? 'unknown' : entries === previous.entries ? 'unchanged' : 'changed',
    ...(required.size && { unmatched, ...(overflow && { truncated: true }) }),
  } : undefined;
  return { baseline, comparison, missing: !!(overflow || unmatched), changed: comparison?.entryFiles === 'changed' };
}
