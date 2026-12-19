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

// Jest reports skipped suites as e.g. "1 skipped, 0 of 1 total". A
// suite can fail before collecting a single test (setup or syntax error).
function jestCounts(line: string) {
  const parts = line.split(', ');
  const total = /^(?:(\d+) of )?(\d+) total$/.exec(parts.pop() ?? '');
  if (!total || !Number.isSafeInteger(Number(total[2]))) return undefined;
  const counts = new Map<string, number>();
  let sum = 0;
  for (const part of parts) {
    const match = /^(\d+) (passed|failed|skipped|todo)$/.exec(part);
    if (!match || counts.has(match[2])) return undefined;
    counts.set(match[2], Number(match[1]));
    sum += Number(match[1]);
  }
  if (sum !== Number(total[2])) return undefined;
  const passes = counts.get('passed') ?? 0;
  const failures = counts.get('failed') ?? 0;
  if (total[1] !== undefined && passes + failures !== Number(total[1])) return undefined;
  return { passes, failures };
}

// Parse complete terminal records only. Combine suites so a trailing green
// suite cannot hide an earlier failure. Skips never contribute a pass.
export function testTotals(output: string) {
  const node = nodeTotals(output);
  let found = !!node, passes = node?.passes ?? 0, failures = node?.failures ?? 0;
  const jest = /^Test Suites:[ \t]+([^\r\n]+)\r?\nTests:[ \t]+([^\r\n]+)\r?\nSnapshots:[ \t]+[^\r\n]+\r?\nTime:[ \t]+[\d.]+[ \t]*s\b/gm;
  for (const match of output.matchAll(jest)) {
    const suites = jestCounts(match[1]);
    const tests = jestCounts(match[2]);
    if (!suites || !tests) continue;
    found = true;
    passes += tests.passes;
    failures += tests.failures || suites.failures;
  }
  for (const match of output.matchAll(/^-{10,}\r?\nRan (\d+) tests? in [\d.]+s\r?\n\r?\n(OK|FAILED|NO TESTS RAN)(?: \(([^)\r\n]+)\))?\r?$/gm)) {
    const total = Number(match[1]);
    const stats = (match[3] ?? '').split(', ');
    let skipped = 0, failed = 0;
    for (const field of stats) {
      const count = /^(.+)=(\d+)$/.exec(field);
      if (!count) continue;
      if (['skipped', 'expected failures'].includes(count[1])) skipped += Number(count[2]);
      if (['errors', 'failures', 'unexpected successes'].includes(count[1])) failed += Number(count[2]);
    }
    if (match[2] === 'FAILED' && !failed) failed = 1;
    failures += failed;
    passes += Math.max(0, total - skipped - failed);
    found = true;
  }
  for (const match of output.matchAll(/^(?:=+ )?(no tests ran|\d+ [a-z]+(?:, \d+ [a-z]+)*) in \d+\.\d+s(?: \([\d:]+\))?(?: =+)?\r?$/gm)) {
    if (match[1] !== 'no tests ran') {
      const fields = match[1].split(', ');
      if (!fields.every(field => /^\d+ (?:passed|failed|errors?|skipped|deselected|xfailed|xpassed|warnings?|rerun)$/.test(field))) continue;
      if (fields.every(field => / warnings?$/.test(field))) continue;
      for (const field of fields) {
        if (field.endsWith(' passed')) passes += parseInt(field, 10);
        if (/ (?:failed|errors?)$/.test(field)) failures += parseInt(field, 10);
      }
    }
    found = true;
  }
  for (const match of output.matchAll(/^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; \d+ ignored; \d+ measured; \d+ filtered out; finished in [\d.]+s\r?$/gm)) {
    passes += Number(match[2]);
    failures += Math.max(Number(match[3]), match[1] === 'FAILED' ? 1 : 0);
    found = true;
  }
  return found && Number.isSafeInteger(passes) && Number.isSafeInteger(failures) ? { passes, failures } : undefined;
}

/** A complete runner summary can contradict a zero exit. No summary is
 * distinct from an explicit report with no executed tests. */
export function testReportProblem(result: string): 'failed' | 'empty' | 'missing' | 'changed' | undefined {
  const counts = testTotals(commandOutput(result));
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
 * loses the middle of a long test transcript. These are diagnostics only. */
export function testFailureDetails(stdout: string) {
  const totals = testTotals(stdout);
  if (!totals?.failures) return undefined;
  const failures: string[] = [];
  for (const match of stdout.matchAll(/^(?:[ \t]*not ok \d+\b|test at |(?:FAIL|ERROR): |(?:FAILED|ERROR) \S+::|---- .+ stdout ----)[^\n]*/gm)) {
    const block = stdout.slice(match.index, match.index + 768).trimStart();
    failures.push(block.split(/\n[ \t]*(?:\.\.\.|# Subtest:|test at |={10,}|-{10,}\r?\nRan )/, 1)[0].trimEnd());
    if (failures.length === 3) break;
  }
  return { ...totals, ...(failures.length && { diagnostics: failures }) };
}
