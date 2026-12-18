import { MAX_COMMAND_OUTPUT_CHARS } from '../utils/command.output';
import * as path from 'path';
import { realpathSync, statSync } from 'node:fs';
import { Span } from '../telemetry/trace';
import { getEpistemicLedger, isEvidenceCommand, isRepoWideEvidenceCommand, outputFilePaths, coverageExecutedPaths, executionCoverage, commandPathTokens } from './epistemic.ledger';
import { getEventLedger } from './event.ledger';
import { mindSingletonRoot } from './self.model';

import { commandOutput, nodeTotals, testTotals, testReportProblem } from '../utils/test.report';
export { commandOutput } from '../utils/test.report';

export const NODE_SCRIPT_COMMAND = /^node [\w./-]+\.(?:cjs|mjs|js)$/;

/** Canonical project-relative identity, not a basename or a suffix guess. */
export function claimPath(file: string | undefined, cwd: string, root = mindSingletonRoot()): string | undefined {
  if (!file) return undefined;
  const relative = path.relative(root, path.resolve(cwd, file)).split(path.sep).join('/');
  if (!relative || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) return undefined;
  return relative;
}

/** Read the nested runner's pass counts and reported LCOV scope from successful wrapper stdout. */
export function reportedNodeTests(command: string, result: string, cwd: string, projectRoot = mindSingletonRoot()): { passes: number; reportedCoverageFiles?: string[] } | undefined {
  if (!NODE_SCRIPT_COMMAND.test(command.trim()) ||
      !claimPath(path.join(cwd, '.scope'), cwd, projectRoot)) return undefined;
  let stdout: unknown;
  try { stdout = JSON.parse(result).stdout; } catch { return undefined; }
  if (typeof stdout !== 'string') return undefined;
  if (stdout.includes('\n...[truncated]')) return undefined;
  const counts = nodeTotals(stdout);
  if (!counts || counts.failures) return undefined;
  const { passes } = counts;
  if (!Number.isSafeInteger(passes) || passes < 1) return undefined;
  const files = coverageExecutedPaths(stdout, MAX_COMMAND_OUTPUT_CHARS);
  if (files.length === 0) return { passes };
  try {
    const root = realpathSync(projectRoot);
    const canonicalCwd = realpathSync(cwd);
    if (!claimPath(path.join(canonicalCwd, '.scope'), root, root)) return { passes };
    const scoped = new Set<string>();
    for (const file of files) {
      // eslint-disable-next-line no-control-regex -- Runner paths with control characters cannot be evidence.
      if (file.length > 500 || /[\x00-\x1f\x7f]/.test(file)) continue;
      try {
        const absolute = realpathSync(path.resolve(canonicalCwd, file));
        const relative = claimPath(absolute, root, root);
        if (relative && statSync(absolute).isFile()) scoped.add(relative);
      } catch { /* an unavailable path provides no coverage */ }
    }
    if (scoped.size > 0) return { passes, reportedCoverageFiles: [...scoped].sort() };
  } catch { /* preserve the pass count if the project is unavailable */ }
  return { passes };
}

export function observeClaim(span: Span, tool: string, domain: string, confidence: number, file: string | undefined, cwd: string): void {
  const canonical = claimPath(file, cwd);
  const ledger = getEpistemicLedger();
  const before = ledger.stats();
  const claimId = ledger.openClaim(domain, confidence, canonical ?? file);
  ledger.saveNow();
  span.setAttribute('bimax.claim.id', claimId);
  span.setAttribute('bimax.claim.confidence', confidence);
  if (canonical) span.setAttribute('bimax.claim.file', canonical);
  getEventLedger().append('claim', {
    ...span.context, claimId, tool, domain, file: canonical ?? file, confidence, before, after: ledger.stats(),
  });
}

/**
 * Reachable from AgentLoop's completed-tool observer, never from replay. Admission
 * needs a completed foreground command and a numeric exit code. Background launch,
 * timeout, refusal and status/command-name guesses cannot become verification.
 */
export function observeCommandOutcome(span: Span, args: {
  command: string; result: string; exitCode?: number; background: boolean; cwd: string; checkedFiles?: string[];
}) {
  // A script named after a test runner still belongs to the wrapper report path.
  if (NODE_SCRIPT_COMMAND.test(args.command.trim())) return null;
  if (!isEvidenceCommand(args.command) || args.background || !Number.isInteger(args.exitCode) || args.exitCode! < 0) return null;
  const root = mindSingletonRoot();
  // A check launched elsewhere cannot verify this project's files. A subfolder
  // check can settle only canonical paths within its explicit scope.
  if (!claimPath(path.join(args.cwd, '.scope'), root, root)) return null;
  const output = commandOutput(args.result);
  const files = [...new Set(outputFilePaths(output).map(f => claimPath(f, args.cwd)).filter((f): f is string => !!f))];
  const problem = testReportProblem(args.result);
  const ok = args.exitCode === 0 && !problem;
  span.setAttributes({
    'bimax.evidence.exit_code': args.exitCode!,
    'bimax.evidence.ok': ok,
    'bimax.evidence.output_files': files,
    // A path mentioned by successful output is not necessarily checked. Only RED
    // diagnostics implement exact-file attribution today. Green scope stays absent.
    'bimax.evidence.files': ok ? [] : files,
  });
  const ledger = getEpistemicLedger();
  const before = ledger.stats();
  // Explicit runner coverage takes precedence over the implied scope of the command.
  const coverage = ok ? args.checkedFiles ?? executionCoverage(output, MAX_COMMAND_OUTPUT_CHARS) : undefined;
  const wholeProject = coverage === undefined && path.resolve(args.cwd) === path.resolve(root) && isRepoWideEvidenceCommand(args.command);
  // For a scoped green runner, path arguments and success text express intent only.
  // Accept executed LCOV paths, or the exact inputs of a simple successful tsc check.
  const directCompiler = /^(?:npx )?tsc(?:\s+(?:--noEmit|[A-Za-z0-9_./-]+\.tsx?))+$/.test(args.command.trim());
  const checked = ok ? coverage ?? (directCompiler ? commandPathTokens(args.command) : []) : outputFilePaths(output);
  const exactFiles = [...new Set(checked.map(f => claimPath(f, args.cwd, root)).filter((f): f is string => !!f))];
  const resolution = ledger.resolveDetailed(ok, { command: args.command, output,
    ...(!wholeProject ? { exactFiles } : {}) });
  ledger.saveNow();
  span.setAttribute('bimax.evidence.settled', resolution.settled);
  getEventLedger().append('evidence', {
    ...span.context, command: args.command, exitCode: args.exitCode, ok,
    outputFiles: files, ...resolution, before, after: ledger.stats(),
  });
  // Claim settlement happens only once. Review still needs the scope actually
  // observed on each retry, including when there are no open claims left.
  const passes = ok ? testTotals(output)?.passes : undefined;
  return { ...resolution, ok, ...(passes && { passes }), ...(problem && { problem }), ...(ok && !wholeProject && { checkedFiles: exactFiles }) };
}
