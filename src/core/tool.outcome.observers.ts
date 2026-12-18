import { engineEvents } from '../engine/events';
import { globalTelemetry } from '../telemetry/telemetry';
import { getFailureMemory } from './failure.memory';
import { mindSingletonRoot, getSelfModel, domainOf, pathOf, labelOutcome, currentModelKey } from '../mind/self.model';
import { getEventLedger } from '../mind/event.ledger';
import { markToolTaint } from '../mind/taint';
import { getHabitMiner } from '../mind/habit.compiler';
import { testReportProblem } from '../utils/test.report';
import { NODE_SCRIPT_COMMAND, observeClaim, observeCommandOutcome, reportedNodeTests } from '../mind/outcome.sensor';
import { isReplayActive } from '../mind/episode.recorder';
import { requiresBuildVerification } from '../review/verification.scope';
import { changesFiles, getCompletionChecks } from '../outcome/completion.check';
import type { TypedOutcome } from '../tools/outcome';
import { reviewGeneration } from '../review/review.generation';
import { checkpointVerificationCommand } from './run.verification';

/** The mutating tools whose success opens a correctness claim and a Review entry. */
import { writesFile } from '../tools/edit.capabilities';
export { FILE_WRITERS as CLAIMING_TOOLS } from '../tools/edit.capabilities';

/** A span the observers can annotate — the tracer's execute_tool span. */
type ToolSpanLike = Parameters<typeof observeClaim>[0];

export interface ToolOutcome {
  call: { id: string; name: string; args: string };
  result: string;
  isError: boolean;
  typed?: TypedOutcome;
  durationMs: number;
  span: ToolSpanLike;
  cwd: string;
  /** The call ran in the background (`BashTool` with `background: true`): its exit code is not its outcome yet. */
  background: boolean;
  onCheck?: (passed: boolean) => void;
}

/**
 * Everything that learns from one tool call's result, in one place (split out of AgentLoop.execute(), flaw list C14):
 * completion checks, telemetry, the failure memory, and the mind layer — taint, the event ledger, the self-model, the
 * habit miner, and correctness claims opened by edits and resolved by builds and tests.
 *
 * Each observer is best-effort: none of them may break tool execution. Returns the result the model should see, which
 * differs from the tool's own only when the failure memory has exhausted this action's retry budget and says so.
 */
export function observeToolOutcome(o: ToolOutcome): string {
  if (isReplayActive()) return o.result;
  const { call, isError, typed, durationMs, span, cwd } = o;
  const args = call.args || '{}';
  let result = o.result;
  // Safety marking precedes every optional observer; a telemetry/store failure cannot waive it.
  markToolTaint(call.name, args, result);

  const removedPath = !isError && call.name === 'DeleteTool' ? typed?.removedPath : undefined;
  // Completion checks (F3): a call that changed files makes this a task that needs a check, and makes a check that
  // passed before it stale.
  if (!isError && changesFiles(call.name, args, result)) {
    for (const file of typed?.editedFiles?.map(edit => edit.path) ?? [pathOf(args)])
      getCompletionChecks()?.noteChange(file || undefined, removedPath);
  }
  globalTelemetry.recordToolCall(call.name, durationMs);

  // ONE label for every observer below — see labelOutcome in mind/self.model.ts for why a low-confidence outcome
  // defers to the classifier instead of overruling it.
  const outcomeLabel = labelOutcome(typed, result, isError);

  // Generalized failure memory: consecutive identical failures of the SAME action exhaust a per-operation-class retry
  // budget, and the model is told to change strategy instead of looping. BrowserTool is excluded — its runtime has a
  // page-state-aware loop detector that sees URL/element state this layer can't.
  if (call.name !== 'BrowserTool') try {
    const verdict = getFailureMemory().report(
      { tool: call.name, args },
      {
        ok: outcomeLabel !== 'err',
        errorClass: typed?.errorClass,
        exitCode: typed?.exitCode,
        resultSample: isError ? result.slice(0, 500) : undefined,
      },
    );
    if (verdict.exhausted && verdict.note) result = `${result}\n\n⟳ ${verdict.note}`;
  } catch { /* failure memory is an observer — never breaks execution */ }

  // Mind layer: the self-model (learned failure rates → routing hints) and the habit miner (recurring tool sequences →
  // compiled habits). During a replay these stand down entirely: re-observing recorded experience as fresh evidence
  // would double-count every outcome the system already learned from.
  if (!isReplayActive()) try {
    // Typed outcome (v2 Phase 0): prefer the tool's own declaration — ground truth. The regex classifier is the
    // explicit low-confidence fallback for unswept/MCP tools. 'blocked' (policy said no) joins 'rejected' as
    // preference/policy data, never a failure-rate sample.
    const outcome: 'ok' | 'err' | 'rejected' = outcomeLabel;
    const domain = domainOf(call.name, args);
    let bashCmd: string | undefined;
    if (call.name === 'BashTool') {
      try { bashCmd = String(JSON.parse(args).command || '') || undefined; } catch { /* unparseable */ }
    }
    // Prefix the declared error class so weak-spot samples carry the label.
    const errSample = outcome === 'err'
      ? (typed?.errorClass ? `[${typed.errorClass}] ${result}` : result).slice(0, 200)
      : undefined;
    // Event ledger (v2 D1): every tool outcome lands in the append-only log with its typed label AND everything a
    // view rebuild needs (model key, bash cmd, touched file, error sample) — the raw material learned state is
    // refolded from.
    getEventLedger().append('tool_outcome', {
      tool: call.name, domain,
      status: typed?.status ?? outcome,
      errorClass: typed?.errorClass,
      exitCode: typed?.exitCode,
      confidence: typed ? 'high' : 'low',
      model: currentModelKey(),
      cmd: bashCmd,
      file: pathOf(args),
      errSample,
      durationMs, isError,
    });
    if (outcome !== 'rejected') {
      getSelfModel().record(call.name, domain, outcome === 'ok', errSample);
    }
    getHabitMiner().observe(call.name, domain, outcome === 'ok', bashCmd);
    // Epistemic ledger: a successful mutation opens a correctness claim (confidence grounded in the self-model, scoped
    // to the mutated FILE); a build/test/typecheck run is evidence that resolves only the claims it covers — red
    // output must name the claim's file, green repo-wide runs cover everything in the window.
    if (removedPath) {
      engineEvents.emit('review_change', { tool: call.name, file: removedPath, callId: call.id });
    } else if (outcome === 'ok' && writesFile(call.name, call.name === 'NotebookEditTool' || call.name === 'DocumentTool' ? JSON.parse(args) : {})) {
      const claimFiles = typed?.editedFiles?.map(edit => edit.path) ?? [pathOf(args)];
      for (const [index, claimFile] of claimFiles.entries()) {
        engineEvents.emit('review_change', { tool: call.name, file: claimFile, callId: call.id,
          moduleExports: index === 0 ? typed?.moduleExports : undefined });
        if (requiresBuildVerification(claimFile)) {
          const conf = getSelfModel().confidenceFor(call.name, domain);
          observeClaim(span, call.name, domain, conf, claimFile, cwd);
        }
      }
    } else if (call.name === 'BashTool' && bashCmd) {
      const generation = typed?.verificationGeneration;
      const workspaceRevision = typed?.workspaceRevision;
      if (workspaceRevision === null || generation !== undefined && generation !== reviewGeneration()) return result;
      // A wrapped check has its own exit, independent of any subsequent
      // filter. Do not award repository coverage from filtered output.
      if (typed?.shellChecks) {
        if (!o.background && workspaceRevision && cwd === (process.env.BIMAX_THREAD_ROOT || mindSingletonRoot())) {
          for (const { command, exitCode } of typed.shellChecks) {
            // A contradictory runner summary cannot be attributed to a
            // particular successful command in a combined transcript.
            const problem = exitCode === 0 && !typed.shellChecks.some(check => check.exitCode !== 0)
              ? typed.verificationProblem : undefined;
            engineEvents.emit('review_evidence', { command, ok: exitCode === 0 && !problem, problem, repoWide: false,
              generation, workspaceRevision, settled: 0, wrapped: command !== bashCmd });
          }
        }
        return result;
      }
      const evidenceOutput = typed?.verificationOutput ?? o.result;
      // A redundant prefix changes neither the script nor its working directory.
      // Match this receipt to a later direct rerun, without altering shell execution.
      const prefix = 'cd ' + cwd + ' && ';
      const script = /^\/[\w./-]+$/.test(cwd) && bashCmd.startsWith(prefix) ? bashCmd.slice(prefix.length) : bashCmd;
      const resolution = observeCommandOutcome(span, {
        command: bashCmd, result: evidenceOutput, exitCode: typed?.exitCode,
        background: o.background, checkedFiles: typed?.checkedFiles,
        cwd,
      });
      if (resolution) {
        if (typeof typed?.exitCode === 'number') getCompletionChecks()?.noteVerification(bashCmd, cwd, typed.exitCode, evidenceOutput);
        o.onCheck?.(resolution.ok);
        engineEvents.emit('review_evidence', { command: bashCmd, ...resolution, generation, workspaceRevision, executionGaps: typed?.executionGaps });
      } else if (!o.background && typed?.exitCode != null && Number.isInteger(typed.exitCode) &&
        typed.exitCode >= 0 && NODE_SCRIPT_COMMAND.test(script.trim())) {
        const problem = testReportProblem(evidenceOutput);
        // A failed standalone check can exit before its runner prints a
        // summary. Keep the failure available for correction in that case.
        if (problem || (typed.exitCode > 0 && checkpointVerificationCommand(script))) {
          getCompletionChecks()?.noteVerification(bashCmd, cwd, typed.exitCode, evidenceOutput);
          o.onCheck?.(false);
          engineEvents.emit('review_evidence', { command: script, ok: false, problem, generation, workspaceRevision });
          return result;
        }
        if (isError || typed.status !== 'ok' || typed.exitCode !== 0) return result;
        const report = reportedNodeTests(script, evidenceOutput, cwd);
        if (report) {
          getCompletionChecks()?.noteVerification(bashCmd, cwd, typed.exitCode, evidenceOutput);
          o.onCheck?.(report.passes > 0);
          engineEvents.emit('review_test_report', { command: script, ...report, generation, workspaceRevision, executionGaps: typed.executionGaps });
        } else if (checkpointVerificationCommand(script) && workspaceRevision && cwd === process.env.BIMAX_THREAD_ROOT) {
          // A standalone assertion script may never print a test count. Its
          // exit resolves this command only, without claiming project coverage.
          getCompletionChecks()?.noteVerification(bashCmd, cwd, typed.exitCode, evidenceOutput);
          o.onCheck?.(true);
          engineEvents.emit('review_evidence', { command: script, ok: true, repoWide: false, settled: 0,
            generation, workspaceRevision, executionGaps: typed.executionGaps });
        }
      }
    }
  } catch { /* observers are best-effort */ }
  return result;
}
