/** BashTool transports stdout/stderr as JSON. Decode before extracting diagnostic paths. */
export function commandOutput(result: string): string {
  try {
    const value = JSON.parse(result);
    if (value && (typeof value.stdout === 'string' || typeof value.stderr === 'string')) {
      return [value.stdout, value.stderr].filter(v => typeof v === 'string').join('\n');
    }
  } catch { /* ordinary textual output */ }
  return result;
}

export function nodeTotals(stdout: string) {
  let passes = 0, failures = 0, found = false;
  for (const summary of stdout.matchAll(/^([ℹ#]) tests (\d+)\r?\n\1 suites \d+\r?\n\1 pass (\d+)\r?\n\1 fail (\d+)\r?\n\1 cancelled (\d+)\r?\n\1 skipped (\d+)\r?\n\1 todo (\d+)\r?\n\1 duration_ms [\d.]+\r?$/gm)) {
    const [total, passed, failed, cancelled, skipped, todo] = summary.slice(2).map(Number);
    if (![total, passed, failed, cancelled, skipped, todo].every(Number.isSafeInteger)) return undefined;
    found = true;
    if (passed + skipped + todo + failed + cancelled !== total) return undefined;
    failures += failed + cancelled;
    passes += passed;
  }
  return found ? { passes, failures } : undefined;
}

/** A complete runner summary can contradict a zero exit. No summary is
 * distinct from an explicit report with no executed tests. */
export function testReportProblem(result: string): 'failed' | 'empty' | 'missing' | 'changed' | undefined {
  const counts = nodeTotals(commandOutput(result));
  if (counts?.failures) return 'failed';
  if (counts && !counts.passes) return 'empty';
  // Only the outer Bash transport carries comparison metadata. Never
  // interpret a JSON line printed by the command as an engine decision.
  try {
    const value = JSON.parse(result);
    if (typeof value?.stdout === 'string') {
      if (value.missingTestCases === true) return 'missing';
      if (value.changedCheckEntries === true) return 'changed';
    }
  } catch { /* Plain runner output. */ }
  return undefined;
}

/** Keep failure sites near the exit status even when the tool transcript
 * loses the middle of a long TAP stream. These are diagnostics only. */
export function testFailureDetails(stdout: string) {
  const totals = nodeTotals(stdout);
  if (!totals?.failures) return undefined;
  const failures: string[] = [];
  for (const match of stdout.matchAll(/^[ \t]*not ok \d+\b[^\n]*/gm)) {
    const block = stdout.slice(match.index, match.index + 768).trimStart();
    failures.push(block.split(/\n[ \t]*(?:\.\.\.|# Subtest:)/, 1)[0].trimEnd());
    if (failures.length === 3) break;
  }
  return { ...totals, ...(failures.length && { diagnostics: failures }) };
}
