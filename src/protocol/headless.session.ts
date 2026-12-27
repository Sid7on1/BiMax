import { desktopJobs } from '../engine/job.client';
import { stripToolTail } from '../core/response.sanitizer';
import { checkRunOwner, desktopCheckpoint } from './headless.recovery';
import { saveSolution } from '../mind/solution.receipt';
import { engineEvents, MessageEntry } from '../engine/events';
import { taskGrants } from '../governor/task.grants';
import { GlobalPrompter } from '../engine/prompter';
import { AgentPersona } from '../engine/personas/base.persona';
import { routeQuery } from '../engine/agentRouter';
import { expandAtMentions, expandFileAtMentions } from '../engine/atMention';
import { globalCommandRegistry } from '../engine/commands/registry';
import { decideTier, Tier, isConversational, isInlineCodeRequest, isActionStatusQuestion, isReviewCapabilityQuestion } from '../engine/model.router';
import { getEpistemicLedger } from '../mind/epistemic.ledger';
import {
  recordTurn, beginTurnTimeline, markRouted, markAssembled, markFirstVisibleToken, endTurnTimeline,
} from '../telemetry/perf';
import { IGraphStore } from '../graph/models';
import { getSessionRecorder } from '../engine/session.recorder';
import { clearSteer, drainSteerInputs, pushSteer } from '../core/steering';
import { attachedPictures, MAX_PICTURE_BYTES, MAX_TURN_PICTURES } from '../core/multimodal';
import * as path from 'path';
import { randomUUID } from 'node:crypto';
import { GovernorVetoError } from '../core/errors';
import { withTokenPhase, withTokenRun } from '../core/token.usage';
import type { AgentLoopOptions } from '../core/agent.loop';
import { cancelPendingEvaluation, scheduleIdleEvaluation } from '../mind/harness.background';
import { activeRunBudget, createRunBudget, inRunBudget } from '../core/run.budget';
import type { AssistantSegmentKind, AssistantStreamPosition, ControlsMsg, TurnToolScope } from './protocol';
import { readRunCheckpoint, reconcileRun, recordedEdits, RunRecorder, type VerificationRetry, type RunStep } from '../core/run.checkpoint';
import { repairStageLines } from '../core/run.stages';
import { discoverRepairStages, hasRepairInventory } from '../core/repair.plan';
import { captureWorkspaceRevision } from '../review/workspace.revision';
import { latestHumanRequest } from '../context/history';
import { retrySavedVerification } from '../core/agent.tool.round';
import { redactForLedger } from '../core/execution.ledger';
import { isOngoingReview, shiftVerificationCommands } from '../core/shift.tools';
import { reviewShiftCli } from '../core/shift.cli';
import { cliReviewSummary, type CliReview } from './cli.review';
import { requestedVerificationCommands, trackTurnEvidence } from './turn.evidence';
import { providerAccessMessage } from './provider.access';
import { getAgentMode } from '../engine/agentMode';
import { applyAgentMode } from '../engine/applyMode';
import { setDiffApprovalEnabled } from '../engine/diffApproval';
import { getOutcomeManager } from '../outcome/outcome.manager';

interface TurnOptions { autonomous?: boolean; toolScope?: TurnToolScope; displayText?: string; inputId?: string; run?: RunRecorder; recoveredFiles?: string[]; restored?: RunStep[]; retry?: VerificationRetry; projectCheckpoint?: string }

/**
 * Confidence-in-margin (turn-end form): from the epistemic-ledger delta across a turn, decide what
 * to say about its verification posture. `verified` = claims confirmed by a build/test run that named
 * the touched files; `opened` = new claims (edits) still unchecked. Returns null when the turn
 * changed nothing that the ledger tracks — it speaks only to confirm verified work or nudge an
 * unverified change. Pure, so it's unit-testable without driving a whole turn.
 */
export function ledgerTurnSummary(
  before: { correct: number; resolved: number; open: number } | null,
  after: { correct: number; resolved: number; open: number },
): { text: string; level: 'success' | 'info' } | null {
  if (!before) return null;
  const verified = after.correct - before.correct;
  const refuted = after.resolved - before.resolved - verified;
  if (refuted > 0) return { text: `◇ ledger · ${refuted} claim${refuted === 1 ? '' : 's'} refuted this turn`, level: 'info' };
  const opened = after.open - before.open;
  if (verified > 0) {
    return { text: `◇ ledger · verified ${verified} change${verified > 1 ? 's' : ''} this turn`, level: 'success' };
  }
  if (opened > 0) {
    return { text: `◇ ledger · ${opened} change${opened > 1 ? 's' : ''} unverified`, level: 'info' };
  }
  return null;
}

/**
 * Menu labels are DATA, not presentation. Commands historically wrote terminal decoration into the
 * label itself — "[ Start Indexing ]", "[ Cancel ]" — which the desktop app renders verbatim into a
 * button, so a GUI card looked like a TUI prompt. Strip the wrapper once at the protocol boundary:
 * a front-end that wants brackets can add them, one that doesn't cannot remove them. (The TUI draws
 * its own "❯ " cursor and colour, and the brackets were eating 4 of its 24-char label budget.)
 */
function undecorate(opt: any): any {
  if (!opt || typeof opt.label !== 'string') return opt;
  const label = opt.label.trim().replace(/^\[\s*(.*?)\s*\]$/, '$1').trim();
  return label === opt.label ? opt : { ...opt, label };
}

export interface HeadlessDeps {
  context?: import('../core/session.context').SessionContext;
  personas: Record<string, AgentPersona>;
  options: any;           // the same `options` bag FullScreen receives (governor, llmAdapter, toolRegistry, …)
  graphStore: IGraphStore;
  codebaseIndexer?: any;
  saveConfig?: (updates: Record<string, any>) => Promise<any>;
}

/**
 * Drives a BiMax session with no UI — the headless counterpart to FullScreen's handleSubmit.
 * Same engine entrypoints (agent router → persona.execute, globalCommandRegistry.execute,
 * @-mention expansion), but every UI effect is replaced by a `engineEvents` emit the ProtocolHost
 * forwards over the wire. Deliberately leaner than handleSubmit: it omits Ink-only concerns
 * (autocomplete, paste chips, tier-routing UI, vision) — those belong to the front-end.
 */
export class HeadlessSession {
  private busy = false;
  private activeRun?: RunRecorder;
  private turnFinished: Promise<void> = Promise.resolve();
  private finishTurn: (() => void) | null = null;
  private clearing: Promise<void> | null = null;
  // Aborts the in-flight turn when the front-end sends an interrupt. Non-null only while a turn runs.
  private turnAbort: AbortController | null = null;
  // Manual model-tier pin (the /tier command / Ctrl+T). null = automatic routing. Mirrors the
  // pinnedTierRef FullScreen keeps for the Ink path, so headless honors /tier identically.
  private pinnedTier: Tier | null = null;
  // Active interactive menus, keyed by the id sent to the front-end. Holds the option list + the
  // onSelect callback (which can't cross the wire), so a menuSelect reply can run the real handler —
  // e.g. picking a model id in /model applies it instead of dispatching the bare id as a chat turn.
  private menus = new Map<string, { options: any[]; onSelect?: (opt: any) => void }>();
  private menuSeq = 0;

  private readonly events: typeof engineEvents;
  private stopped = false;
  private readonly notifyCheckpointSaved = (id: string): void => { this.events.emit('run_checkpoint_changed', id); };

  constructor(private deps: HeadlessDeps) {
    this.events = deps.context?.events ?? engineEvents;
    this.events.on('set_tier', this.onTier);
    const signal = deps.context?.signal;
    if (signal?.aborted) this.shutdown();
    else signal?.addEventListener('abort', this.onAbort, { once: true });
  }

  private readonly onAbort = () => { void this.shutdown(); };

  private readonly onTier = (t: 'auto' | 'lite' | 'heavy') => {
    // /tier auto|lite|heavy emits set_tier; apply the pin and reflect it in the footer, exactly as
    // FullScreen.handleSetTier does for Ink. (set_tier is also forwarded to the front-end verbatim.)
    this.pinnedTier = t === 'auto' ? null : t;
    this.events.emit('model_tier', { tier: this.pinnedTier ?? 'lite', pinned: this.pinnedTier });
    this.events.emit('status', this.pinnedTier === null
      ? 'Routing → auto (lite decides, escalates as needed)'
      : `Routing pinned → ${this.pinnedTier} model`);
  };

  /** Whether a turn is executing right now — the heartbeat's `activeTurn` signal. */
  get isBusy(): boolean {
    return this.busy;
  }

  /** Apply one composer selection before a following input can reach the governor. */
  applyControls({ mode, autonomy, tier }: Omit<ControlsMsg, 't'>): void {
    const governor = this.deps.options.governor;
    if (mode || autonomy) {
      let nextMode = mode ?? getAgentMode();
      if (autonomy && autonomy !== 'plan') {
        if (!mode && (nextMode === 'explore' || nextMode === 'sketch')) nextMode = 'general';
        if (governor) governor.mode = autonomy === 'full' ? 'bypass'
          : (autonomy === 'auto' || autonomy === 'turbo') && process.env.BIMAX_THREAD_ROOT ? autonomy : 'interactive';
        if (autonomy === 'ask' && process.env.BIMAX_THREAD_ROOT) taskGrants.clear();
        // Thread writes already pause on their scoped approval card.
        setDiffApprovalEnabled(autonomy === 'ask' && !process.env.BIMAX_THREAD_ROOT);
      }
      applyAgentMode(nextMode, governor);
      if (autonomy === 'plan' && governor) governor.mode = 'plan';
      this.events.emit('config_changed');
    }
    if (tier) this.events.emit('set_tier', tier);
  }

  /** A submitted line: a slash command or a user turn. */
  async dispatch(text: string, toolScope?: TurnToolScope, displayText?: string, inputId?: string): Promise<void> {
    if (this.stopped) return;
    const query = (text || '').trim();
    if (!query) return;
    if (toolScope) {
      // A scoped task is never interpreted as an app command, a greeting or persona-switch syntax.
      await this.runTurn(query, { toolScope, displayText, inputId });
      return;
    }
    if (/^\/clear\s+force(?:\s|$)/i.test(query)) {
      if (!this.clearing) {
        this.interrupt();
        this.clearing = this.turnFinished.then(() => this.runCommand(query));
      }
      try { await this.clearing; } finally { this.clearing = null; }
      return;
    }
    if (this.clearing) await this.clearing;
    if (this.stopped) return;
    if (query.startsWith('/bimax-resume-run ')) {
      await this.continueRun(query.slice('/bimax-resume-run '.length), displayText ?? '');
      return;
    }
    if (query.startsWith('/')) { await this.runCommand(query); return; }
    const checkpointFile = desktopCheckpoint();
    const projectCheckpoint = inputId && this.deps.options.governor?.mode !== 'plan' ? checkpointFile : undefined;
    if (!projectCheckpoint || !inputId) {
      await this.runTurn(query, { displayText, inputId });
      return;
    }
    if (this.busy) return;
    const instruction = displayText ?? query;
    const commands = shiftVerificationCommands(requestedVerificationCommands(instruction), query);
    let owner;
    try {
      if (desktopJobs?.binding) owner = checkRunOwner(projectCheckpoint, process.cwd(), inputId, instruction, desktopJobs.binding);
    } catch (error) {
      this.events.emit('turn_failure', { kind: 'error' });
      this.events.emit('message', this.msg('system', (error as Error).message, 'error'));
      this.events.emit('spinner_state', 'idle', 'Ready');
      return;
    }
    const run = new RunRecorder(projectCheckpoint, {
      ...(owner && { owner }),
      version: 1, id: inputId, root: process.cwd(), title: redactForLedger(instruction).slice(0, 120),
      status: 'running', repair: false, verify: !!commands.length, verificationCommand: commands[0],
      ...(commands.length > 1 && { verificationCommands: commands }), steps: [],
    }, false, undefined, this.notifyCheckpointSaved, true);
    await run.within(() => this.runTurn(query, { displayText, inputId, run, projectCheckpoint }));
  }

  private async continueRun(id: string, original: string): Promise<void> {
    try {
      const file = desktopCheckpoint();
      if (this.busy || !file || !original) throw new Error('The original instruction could not be restored.');
      const checkpoint = readRunCheckpoint(file, process.cwd());
      if (!checkpoint || checkpoint.id !== id || !['interrupted', 'failed', 'running'].includes(checkpoint.status))
        throw new Error('The saved checkpoint cannot safely dispatch more work.');
      if (desktopJobs?.binding) checkRunOwner(file, process.cwd(), id, original, desktopJobs.binding, checkpoint);
      if (checkpoint.planApproval === 'approved' && !checkpoint.planRevision)
        throw new Error('The saved plan has no approved workspace revision. Review a fresh plan before resuming.');
      const beforeRecovery = JSON.stringify(checkpoint);
      const commands = requestedVerificationCommands(original);
      if (checkpoint.verificationCommands && JSON.stringify(commands) !== JSON.stringify(checkpoint.verificationCommands))
        throw new Error('The requested checks no longer match the saved task.');
      if (!checkpoint.stages && !checkpoint.verificationCommand) {
        checkpoint.verificationCommand = commands[0];
        if (commands.length > 1) checkpoint.verificationCommands = commands;
      }
      checkpoint.verify ||= !!checkpoint.verificationCommand;
      const recovery = await reconcileRun(checkpoint);
      if (!recovery.resumable) throw new Error('The saved checkpoint cannot safely dispatch more work.');
      if (this.busy || JSON.stringify(readRunCheckpoint(file, process.cwd())) !== beforeRecovery) throw new Error('The active run changed.');
      const files = [...new Set(checkpoint.steps.flatMap(recordedEdits).map(edit => edit.path))];
      const summary = checkpoint.stages ? recovery.note
        : checkpoint.verificationCommands ? [files.length && 'Saved edits match the files on disk. Do not repeat them.', recovery.note].filter(Boolean).join(' ')
        : files.length ? `Saved edits match the files on disk: ${files.join(', ')}. Do not repeat those edits. No current verification was confirmed. ${checkpoint.verificationCommand ? 'The requested check is pending.' : 'Continue any unfinished work from the request.'}`
        : 'No completed edits were recorded. Continue the original request.';
      const run = new RunRecorder(file, { ...checkpoint, status: 'running' }, true, recovery.retry, this.notifyCheckpointSaved);
      const plan = checkpoint.planApproval === 'approved' && checkpoint.stages ? `\n\nApproved repair plan\n${repairStageLines(checkpoint.stages)}` : '';
      await run.within(() => this.runTurn(`Continue the interrupted run. ${summary}${plan}\n\nThe original request follows.\n\n${original}`,
        { displayText: original, run, recoveredFiles: files, restored: recovery.restored, retry: recovery.retry }));
    } catch (error) {
      this.events.emit('turn_failure', { kind: 'error' });
      this.events.emit('message', this.msg('system', (error as Error).message, 'error'));
      this.events.emit('spinner_state', 'idle', 'Ready');
    }
  }

  /**
   * Words for the running turn (backlog F7), taken by the agent loop at its next step. With no turn running — or for
   * a slash command — they are an ordinary input.
   */
  steer(text: string, displayText?: string, inputId?: string): void {
    const trimmed = (text || '').trim();
    if (this.stopped || !trimmed) return;
    if (!this.busy || trimmed.startsWith('/')) { void this.dispatch(trimmed, undefined, displayText, inputId); return; }
    pushSteer(trimmed, inputId, displayText);
    this.events.emit('steer_queued', { text: trimmed });
    this.events.emit('status', 'Your message reaches the running task at its next step.');
  }

  /** Engine-owned continuation turn. It uses the coordinator without fabricating user chat. */
  async dispatchAutonomous(text: string): Promise<'completed' | 'busy' | 'failed' | 'interrupted'> {
    const query = (text || '').trim();
    if (!query || query.startsWith('/')) return 'failed';
    if (this.clearing) return 'busy';
    return this.runTurn(query, { autonomous: true });
  }

  /**
   * Cancel the in-flight turn (the front-end's Ctrl-C / Esc). Cooperative: the agent loop stops at
   * its next safe boundary, then the `finally` in runTurn emits the idle spinner. A no-op when idle.
   */
  /** Record the stop before the host detaches. The normal turn cleanup may
   * still recover a check result or confirm that an approval never ran. */
  shutdown(): Promise<void> {
    if (this.stopped) return this.turnFinished;
    this.stopped = true;
    cancelPendingEvaluation();
    this.events.off('set_tier', this.onTier);
    this.deps.context?.signal.removeEventListener('abort', this.onAbort);
    this.menus.clear();
    const finished = this.turnFinished;
    if (this.busy) {
      try { this.activeRun?.markInterrupted(); }
      catch { /* The recorder blocks further effects on a failed save. */ }
      this.interrupt();
    }
    return finished;
  }

  interrupt(): void {
    if (!this.busy || !this.turnAbort || this.turnAbort.signal.aborted) return;
    clearSteer();
    this.turnAbort.abort();
    this.events.emit('status', 'Interrupting…');
  }

  private runTurn(query: string, opts: TurnOptions = {}): Promise<'completed' | 'busy' | 'failed' | 'interrupted'> {
    if (this.stopped) return Promise.resolve('interrupted');
    const id = opts.run?.id ?? opts.inputId ?? randomUUID();
    const execute = () => inRunBudget(activeRunBudget() ?? createRunBudget(), () => this.executeTurn(query, opts));
    return withTokenRun(id, () => opts.run ? withTokenPhase(opts.recoveredFiles ? 'resume' : 'repair', execute) : execute());
  }

  private async executeTurn(query: string, opts: TurnOptions): Promise<'completed' | 'busy' | 'failed' | 'interrupted'> {
    if (this.busy) {
      if (!opts.autonomous) this.events.emit('status', 'Busy — finish the current turn before sending another.');
      return 'busy';
    }
    cancelPendingEvaluation();
    this.busy = true;
    this.activeRun = opts.run;
    this.turnFinished = new Promise(resolve => { this.finishTurn = resolve; });
    this.turnAbort = new AbortController();
    const turnSignal = this.turnAbort.signal;
    const turnStart = Date.now();
    // A fresh user instruction legitimizes repetition — failure-memory counters reset so the
    // system never blocks something the human explicitly re-asked for.
    if (!opts.autonomous) { try { require('../core/failure.memory').getFailureMemory().newUserTurn(); } catch { /* observer */ } }
    let firstTokenMs = 0; // set on the first streamed token (perf: time-to-first-token)
    const commands = opts.run?.requiredChecks ?? requestedVerificationCommands(opts.displayText ?? query);
    const requestedCheck = commands[0];
    const canReplyDirectly = !requestedCheck && (!opts.run || !!opts.projectCheckpoint) && !opts.toolScope && !opts.autonomous;
    const inlineCode = canReplyDirectly && isInlineCodeRequest(query);
    const actionStatus = canReplyDirectly && isActionStatusQuestion(query);
    const reviewCapability = canReplyDirectly && this.pinnedTier !== 'heavy' &&
      isReviewCapabilityQuestion(query, this.deps.personas.bimax.messages);
    const conversational = canReplyDirectly && (inlineCode || actionStatus || reviewCapability ||
      this.pinnedTier !== 'heavy' && isConversational(query));
    const useQuickReplyModel = conversational && !inlineCode && !actionStatus;
    const model = this.deps.options.llmAdapter?.userModel || this.deps.options.llmAdapter?.defaultModel;
    beginTurnTimeline(useQuickReplyModel ? 'lite' : 'full', model);
    // Desktop has a per-run summary based on actual checks. A session-wide delta can contradict it.
    const beforeLedger = opts.projectCheckpoint || opts.recoveredFiles ? null : (() => { try { return getEpistemicLedger().turnCounts(); } catch { return null; } })();
    if (!opts.autonomous && !opts.recoveredFiles) {
      const message = this.msg('user', opts.displayText ?? query);
      if (opts.inputId) message.id = `input-${opts.inputId}`;
      this.events.emit('message', message);
    }
    // Show activity IMMEDIATELY — @-mention expansion below can take a moment, during which the
    // front-end would otherwise sit silent after the user's message. (Routing itself is local now.)
    this.events.emit('spinner_state', 'thinking', 'Thinking…');

    const active = (conversational || opts.projectCheckpoint || opts.autonomous || opts.toolScope)
      ? this.deps.personas.bimax
      : (this.deps.personas[routeQuery(query)] || this.deps.personas.bimax);
    const before = active.messages.length;
    let totalChars = 0;
    let streamed = '';
    const turnId = opts.inputId || randomUUID();
    let sequence = 0;
    const position = (): AssistantStreamPosition => ({
      turnId, itemId: `assistant-${turnId}-${sequence}`, sequence, offset: streamed.length,
      timestamp: new Date().toISOString(),
    });
    const onToken = (token: string) => {
      if (!token || turnSignal.aborted || this.turnAbort?.signal !== turnSignal) return;
      // Publish the settled edit answer once the receipts are reconciled.
      if (enforceEvidence && evidence.editExpectedOrObserved) {
        totalChars += token.length;
        streamed += token;
        return;
      }
      if (firstTokenMs === 0) { firstTokenMs = Date.now() - turnStart; markFirstVisibleToken(); }
      const at = position();
      totalChars += token.length;
      streamed += token;
      this.events.emit('stream_token', token, at);
    };
    const settleText = (kind: AssistantSegmentKind, text?: string): void => {
      if (text && firstTokenMs === 0) { firstTokenMs = Date.now() - turnStart; markFirstVisibleToken(); }
      const at = position();
      if (text) this.events.emit('message', {
        ...this.msg('assistant', text), id: at.itemId, turnId, sequence, segment: kind,
      } satisfies MessageEntry);
      else if (streamed) this.events.emit('stream_discard', at);
      streamed = '';
      sequence++;
    };
    const onTextBoundary: NonNullable<AgentLoopOptions['onTextBoundary']> = (boundary, text) => {
      if (turnSignal.aborted || this.turnAbort?.signal !== turnSignal) return;
      if (boundary === 'commentary') settleText('commentary', this.cleanTurnText(text ?? ''));
      else settleText('commentary', '');
    };

    let result: 'completed' | 'failed' | 'interrupted' = 'failed';
    const night = { finishRequested: false };
    let cliReview: CliReview | undefined;
    const onNightFinish = () => { night.finishRequested = true; };
    if (process.env.BIMAX_UNATTENDED === '1') this.events.on('night_shift_finish_requested', onNightFinish);
    let pendingCheck: string | undefined;
    const evidence = trackTurnEvidence(Date.now(), opts.recoveredFiles, commands, opts.restored?.map(step => ({
      command: step.label, ok: true, workspaceRevision: step.workspaceRevision ?? undefined, passes: step.passedTests, executionGaps: step.executionGaps,
    })), opts.run?.id, this.events);
    const enforceEvidence = !conversational && !opts.autonomous && !opts.toolScope && this.deps.options.governor?.mode !== 'plan';
    const onCheck = (event: { command: string; ok: boolean; passes?: number; backgroundRunId?: string; wrapped?: boolean }) => {
      // A background job cannot certify a different foreground checkpoint step.
      if (!event.backgroundRunId && !event.wrapped) opts.run?.verification(event.command, event.ok, event.passes);
    };
    const onReport = (event: { command: string; passes: number; reportedCoverageFiles?: string[] }) =>
      opts.run?.verification(event.command, true, event.passes, event.reportedCoverageFiles);
    if (opts.run) {
      this.events.on('review_evidence', onCheck);
      this.events.on('review_test_report', onReport);
    }
    try {
      if (opts.retry) {
        const { toolRegistry: tools, llmAdapter: llm } = this.deps.options;
        this.events.emit('spinner_state', 'thinking', 'Retrying verification…');
        const check = await retrySavedVerification({ tools, llm, messages: active.messages }, opts.retry,
          this.turnAbort.signal, getSessionRecorder()?.currentId() || undefined);
        if (check.isError && !opts.run?.verificationInterrupted && !this.turnAbort.signal.aborted)
          this.events.emit('message', this.msg('system', 'The saved check could not finish. See the verification tool result for details.', 'error'));
      } else if (conversational) {
        this.events.emit('model_tier', { tier: useQuickReplyModel ? 'lite' : 'heavy', pinned: this.pinnedTier });
        markRouted();
        markAssembled();
        try {
          await active.converse(query, onToken, { useLite: useQuickReplyModel, inlineCode, actionStatus, reviewCapability, signal: this.turnAbort.signal });
        } catch (error) {
          if (reviewCapability || streamed.trim() || !useQuickReplyModel || this.turnAbort.signal.aborted || error instanceof GovernorVetoError
            || process.env.BIMAX_DESKTOP_ONE_MODEL === '1') throw error;
          onTextBoundary('discard'); // the full harness re-runs the turn cleanly
          // forceHeavy: the lite lane just failed, and the router would send this same trivial query
          // straight back to the same lite model. Retrying the thing that just broke is not a
          // fallback — escalate to the work model so the retry can actually succeed.
          await this.runFullHarness(active, query, !!opts.autonomous, onToken, true, undefined, undefined, undefined, { onTextBoundary });
        }
      } else {
        let requestedRepair: readonly string[] | undefined;
        const canPlanRepair = process.env.BIMAX_UNATTENDED !== '1' && commands.length <= 1 && !!opts.projectCheckpoint && await hasRepairInventory(process.cwd(), this.turnAbort.signal);
        const requestProjectRepair = canPlanRepair ? (files: readonly string[]) => { requestedRepair = files; } : undefined;
        const finishVerifiedRepair = enforceEvidence ? async () => {
          if (!opts.run?.approvedCompactRepair) return undefined;
          if (evidence.failed || evidence.hasSteering) return undefined;
          const receipt = await opts.run.confirmedCompactRepairReceipt();
          return !evidence.failed && !evidence.hasSteering ? receipt : undefined;
        } : undefined;
        const verificationSignal = this.turnAbort.signal;
        const verify = enforceEvidence && (requestedCheck || opts.projectCheckpoint) ? async () => {
          if (opts.run?.repairBlocker) return undefined;
          const continuation = evidence.verificationContinuation();
          // The loop discards the visible draft before running more tools.
          // Save only a complete answer awaiting a requested check, never
          // intermediate narration, a failed repair or a cancelled stream.
          if (continuation && streamed && evidence.needsExplanation && !verificationSignal.aborted) {
            const revision = await captureWorkspaceRevision(process.cwd(), verificationSignal);
            if (revision) evidence.saveExplanation(this.cleanTurnText(streamed), revision);
          }
          return continuation;
        } : undefined;
        if (opts.recoveredFiles && opts.displayText) {
          const last = latestHumanRequest(active.messages);
          if ((last?.humanText ?? last?.content) !== opts.displayText)
            active.messages.push({ role: 'user', origin: 'human', humanText: opts.displayText, content: opts.displayText });
        }
        await this.runFullHarness(active, query, !!opts.autonomous || !!opts.recoveredFiles, onToken, !!opts.projectCheckpoint, opts.toolScope,
          verify, finishVerifiedRepair, {
            askForCompletionCheck: !!opts.autonomous && !requestedCheck,
            hasOpenFailure: enforceEvidence ? evidence.hasOpenFailure : undefined,
            verificationSnapshot: enforceEvidence ? evidence.verificationSnapshot : undefined,
            onTextBoundary,
            requestProjectRepair,
          }, opts.displayText ?? query);
        if (requestedRepair && opts.run && opts.projectCheckpoint && !this.turnAbort.signal.aborted && !evidence.hasSteering) {
          const signal = this.turnAbort.signal;
          const instruction = opts.displayText ?? query;
          const run = opts.run;
          if (!run.requestRepairPlan()) {
            this.events.emit('message', this.msg('system', 'Work is already recorded in this turn. Start a separate turn to review a new repair plan.', 'info'));
            result = 'interrupted';
            return result;
          }
          this.events.emit('spinner_state', 'thinking', 'Preparing a repair plan…');
          const revision = await captureWorkspaceRevision(process.cwd(), signal);
          const stages = revision && await withTokenPhase('planning', () =>
            discoverRepairStages(this.deps.options.llmAdapter, process.cwd(), instruction, signal, requestedRepair, requestedCheck));
          if (!stages || (requestedCheck && !stages.some(stage => stage.command === requestedCheck)) || evidence.hasSteering || signal.aborted) {
            this.events.emit('turn_failure', { kind: 'incomplete' });
            const detail = 'Bimax could not confirm a repair plan for this request. This repair made no changes.';
            if (!signal.aborted) active.messages.push({ role: 'assistant', content: detail });
            this.events.emit('message', this.msg('system', detail, 'warn'));
            result = 'interrupted';
            return result;
          }
          const requireReviewedRevision = async () => {
            if (await captureWorkspaceRevision(process.cwd(), signal) === revision) return true;
            this.events.emit('turn_failure', { kind: 'incomplete' });
            this.events.emit('message', this.msg('system', 'The workspace changed during plan review. Review a fresh plan before executing.', 'warn'));
            return false;
          };
          if (!await requireReviewedRevision()) { result = 'interrupted'; return result; }
          const plan = repairStageLines(stages);
          const selection = await GlobalPrompter.ask('Review repair plan', ['Approve plan', 'Cancel'], {
            body: `${plan}\n\nWorkspace revision ${revision.slice(0, 12)}. Edits and commands still follow the usual approval rules.`,
          });
          if (selection !== 'Approve plan' || signal.aborted || evidence.hasSteering) {
            this.events.emit('turn_failure', { kind: 'incomplete' });
            this.events.emit('message', this.msg('system', 'Repair cancelled before any edits or checks.', 'info'));
            result = 'interrupted';
            return result;
          }
          if (!await requireReviewedRevision()) { result = 'interrupted'; return result; }
          run.confirmPlanDecision(stages, revision);
          const approved = `${query}\n\nFollow the approved repair plan in order.\n\n${plan}`;
          await run.within(() => withTokenPhase('repair', () =>
            this.runFullHarness(active, approved, true, onToken, true, undefined, verify, finishVerifiedRepair, { onTextBoundary })));
        }
      }

      if (opts.run?.verificationInterrupted) {
        this.events.emit('turn_failure', { kind: 'incomplete' });
        this.events.emit('message', this.msg('system', opts.run.staged
          ? 'A staged verification stopped before finishing. Open Tool calls to inspect its last recorded effect.'
          : 'The verification process stopped before finishing. Choose Resume to retry the saved check.', 'warn'));
        result = 'interrupted';
        return result;
      }
      // Prefer the streamed text; fall back to the message-slice only if nothing streamed.
      const last = active.messages.length > before ? active.messages.at(-1) : undefined;
      const fallback = sequence === 0 ? this.collectTurnText(active, before)
        : last?.role === 'assistant' && !last.tool_calls?.length && typeof last.content === 'string'
          ? this.cleanTurnText(last.content) : '';
      const finalText = this.cleanTurnText(streamed) || (turnSignal.aborted ? '' : fallback);
      const staged = opts.run?.staged && !this.turnAbort.signal.aborted ? await opts.run.stagedResult() : undefined;
      const stoppedEdit = !staged && !this.turnAbort.signal.aborted && evidence.loopStopped && evidence.hasRecordedChanges;
      const report = staged ? { text: staged.note, incomplete: !staged.complete, pendingCheck: undefined }
        : stoppedEdit || (enforceEvidence && !this.turnAbort.signal.aborted && evidence.canReport) ? evidence.report() : undefined;
      pendingCheck = report?.pendingCheck;
      const explanation = report && !report.incomplete && !staged ? evidence.verifiedExplanation : undefined;
      const originalText = explanation && !finalText.includes(explanation)
        ? !finalText || explanation.includes(finalText) ? explanation
          : explanation + '\n\n**Verification update**\n\n' + finalText
        : finalText;
      const reconcileEdit = enforceEvidence && !staged && !stoppedEdit && !this.turnAbort.signal.aborted &&
        evidence.canReport && evidence.editExpectedOrObserved;
      const conclusion = reconcileEdit ? evidence.editConclusion(originalText, report?.text) : originalText;
      const observedText = report && !staged ? evidence.qualifyCounts(conclusion) : conclusion;
      // When the check missed code, keep the actual edits and command result
      // together with the limitation, independently of the assistant's claims.
      // An incidental check can fail during read-only analysis. Keep the
      // streamed answer alongside the receipt and retain the failed status.
      // A successful requested check verifies the work. Its receipt should
      // accompany the final explanation, never replace it.
      const includeReceipt = requestedCheck || report?.incomplete || report?.coverageNote || report?.commandNote;
      const content = stoppedEdit
        ? ['**Partial result.** Tool execution stopped before the task finished.', report?.text,
          report?.incomplete ? undefined : observedText].filter(Boolean).join('\n\n')
        : staged || (report?.incomplete && (requestedCheck || evidence.hasRecordedChanges)) || !observedText
        ? report?.text ?? observedText
        : includeReceipt && report?.text && !observedText.includes(report.text)
          ? observedText + '\n\n' + report.text : observedText;
      // Independent checks can veto a finish. They never supply missing
      // project evidence, change the suite's exit code or rescue a failure.
      // A model can get stuck after a passing check without requesting
      // completion. Give its next turn the findings in that case too.
      const candidate = process.env.BIMAX_SHIFT_CLI_REVIEW === '1' && isOngoingReview() &&
        opts.inputId && enforceEvidence && !turnSignal.aborted &&
        !report?.incomplete && !opts.run?.behaviorWarning && !opts.run?.repairBlocker && evidence.independentReviewRevision();
      if (candidate) {
        opts.run?.validateOwner();
        cliReview = await reviewShiftCli(candidate, turnSignal);
        if (cliReview) opts.run?.recordCliReview(cliReview);
      }
      const cliWarning = cliReview?.failed.length ? cliReviewSummary(cliReview) : undefined;
      const warning = [opts.run?.repairBlocker,opts.run?.behaviorWarning,cliWarning].filter(Boolean).join('\n');
      const published = warning ? [warning, report?.text].filter(Boolean).join('\n\n') : content;
      // The next turn must see the same conclusion as the transcript. Never
      // rewrite a tool call or an earlier turn when no final draft was saved.
      if (reconcileEdit && last?.role === 'assistant' && !last.tool_calls?.length &&
          typeof last.content === 'string' && published && published !== last.content) {
        active.messages[active.messages.length - 1] = { ...last, content: published, reasoning_content: undefined };
      }
      settleText(this.turnAbort.signal.aborted || evidence.providerInterrupted ? 'interrupted' : 'response', published);
      const access = process.env.BIMAX_DESKTOP_ONE_MODEL === '1' ? evidence.providerAccess : undefined;
      if (access && !this.turnAbort.signal.aborted) {
        this.events.emit('message', { ...this.msg('system', providerAccessMessage(access), 'error'),
          uiComponent: 'provider-access' });
      }
      // A turn that ends with NOTHING is the worst failure mode there is: the UI returns to Ready and
      // the user cannot tell whether the agent ignored them, crashed, or is still working. Every path
      // that produces no text and no error must still say something actionable.
      else if (!content && !cliWarning && !evidence.loopStopped && !this.turnAbort.signal.aborted) {
        this.events.emit('message', this.msg('system',
          '⚠ The model returned an empty response. Retry or choose a supported chat model in Settings → Models.', 'error'));
      }
      this.events.emit('cost_update', totalChars);
      // Whatever partial work streamed before the interrupt is kept; tell the user it stopped early.
      if (this.turnAbort.signal.aborted) this.events.emit('message', this.msg('system', '⏹ Turn interrupted.'));
      // A delivered analysis can include a failed diagnostic. Keep its
      // receipt and never let it override edits, requested checks or gates.
      const analysisDelivered = !!observedText.trim() && !staged && !requestedCheck && evidence.diagnosticOnly;
      const missingEdit = reconcileEdit && (evidence.noEditRecorded || (evidence.rejectedEdit && conclusion !== originalText));
      const incomplete = !content || missingEdit || (report?.incomplete && !analysisDelivered) || !!warning;
      if (incomplete && (!evidence.failed || cliWarning) && !this.turnAbort.signal.aborted) {
        // A missing or failing check can be addressed in the next milestone.
        // Provider, storage, safety and execution failures remain terminal.
        const revisit = process.env.BIMAX_UNATTENDED === '1' && !!report?.incomplete && !!content && !warning && !missingEdit;
        this.events.emit('turn_failure', { kind: 'incomplete', ...(revisit && { revisit: true }),
          ...(cliWarning && { revisit: true, inputId: opts.inputId, cliReview }) });
      }
      result = this.turnAbort.signal.aborted || evidence.limited || (evidence.providerInterrupted && !!finalText) ? 'interrupted'
        : evidence.failed || incomplete ? 'failed' : 'completed';
    } catch (e: any) {
      const partialReply = !!streamed.trim();
      if (streamed) settleText('interrupted', this.cleanTurnText(streamed));
      const detail = String(e?.message ?? e).replace(/^GOVERNOR_VETO:\s*/, '');
      if (this.turnAbort.signal.aborted || e?.name === 'AbortError' || /^Request cancel(?:l)?ed[.!]?$/i.test(detail)) {
        result = 'interrupted';
        this.events.emit('message', this.msg('system', 'Turn interrupted.'));
      } else if (partialReply && conversational) {
        result = 'interrupted';
        this.events.emit('message', this.msg('system', 'Reply interrupted. The partial response was kept.', 'warn'));
      } else {
        // A governor veto (budget cap, denied permission, plan mode) otherwise looked like a silent
        // "no response" — only a dim log line. Surface it as a visible system message with the fix.
        if (e?.name === 'GovernorVetoError' || /budget|veto|plan mode/i.test(detail)) {
          this.events.emit('message', this.msg('system', `⚠ ${detail}`, 'error'));
        } else if (/No API keys configured/i.test(detail)) {
          // First-run / dismissed onboarding: a keyless turn must say so in the transcript, not die
          // into the hidden log view. Name the exact next step.
          const strictKimiK3 = /kimi-k3/i.test(String(process.env.BIMAX_DESKTOP_STRICT_MODEL || ''));
          this.events.emit('message', this.msg('system', strictKimiK3
            ? '⚠ Kimi K3 needs an NVIDIA provider key. Open Bimax Settings → Models → Providers and add or select NVIDIA.'
            : '⚠ No API key configured. Open Bimax Settings → Models → Providers and add a key for the selected provider.', 'error'));
        } else if (/rejected the API key|unauthorized/i.test(detail)) {
          // Auth-dead pool (expired key): the adapter fails fast now; make the failure actionable.
          this.events.emit('message', this.msg('system', `⚠ ${detail}`, 'error'));
        } else if (/is not served by provider|model.{0,20}(not found|not available|does not exist)/i.test(detail)) {
          // A stale model pin. The adapter already writes the actionable form of this ("run /model to
          // pick an id <provider> serves"), but it only reached the hidden log view, so the turn looked
          // like an unexplained silence. This is THE failure the user actually hits after a provider
          // rotates its catalog — it belongs in the transcript.
          this.events.emit('message', this.msg('system', `⚠ ${detail}`, 'error'));
          // Startup healing trusts /models, which can list an id the provider then 404s. THIS is the
          // moment we learn the truth, so re-heal now that the adapter has marked the id unservable.
          // The turn is not replayed: it may already have run tools, and re-running those to recover
          // from a model error is not a trade the user agreed to. Repair, then say it's safe to retry.
          void this.healAfterModelFailure();
        } else {
          // Anything else still ends the turn with no reply. Surface a short form rather than leaving
          // the transcript blank; the full text stays in the log line emitted below.
          this.events.emit('message', this.msg('system', `⚠ Turn failed: ${detail}`, 'error'));
        }
        this.events.emit('log', { id: Date.now(), level: 'error', text: `Agent error: ${detail}`, timestamp: new Date() });
      }
    } finally {
      this.events.off('night_shift_finish_requested', onNightFinish);
      if (night.finishRequested && result === 'completed' && !this.turnAbort.signal.aborted && !evidence.failed) {
        const outcome = getOutcomeManager().snapshot();
        const receipt = evidence.shiftReceipt();
        if (outcome?.phase === 'verified' && outcome.canComplete && receipt && opts.inputId &&
            (!cliReview || (!cliReview.failed.length && cliReview.revision === receipt.revision)))
          this.events.emit('night_shift_verified', { ...receipt, inputId: opts.inputId, ...(cliReview && { cliReview }) });
      }
      if (streamed) settleText('interrupted', this.cleanTurnText(streamed));
      evidence.dispose();
      if (opts.run) {
        this.events.off('review_evidence', onCheck);
        this.events.off('review_test_report', onReport);
        try {
          if (enforceEvidence && requestedCheck && result !== 'completed')
            pendingCheck = evidence.report()?.pendingCheck;
          opts.run.settle(this.turnAbort.signal.aborted ? 'interrupted'
            : opts.run.behaviorWarning || cliReview?.failed.length ? 'needs-review' : result, pendingCheck);
          // Opportunistic memory only. A failed cache write cannot affect settlement.
          const completed = opts.run.completedSolution;
          if (completed) void saveSolution(completed).catch(() => {});
        }
        catch {
          this.events.emit('turn_failure', { kind: 'error' });
          this.events.emit('message', this.msg('system', 'The final checkpoint could not be saved. Check available storage and inspect the recorded work before continuing.', 'error'));
        }
      }
      this.activeRun = undefined;
      this.busy = false;
      this.turnAbort = null;
      recordTurn({ firstTokenMs, totalMs: Date.now() - turnStart, streamedChars: totalChars });
      endTurnTimeline(); // close the phase timeline (persists the secret-free record for /perf)
      this.events.emit('thinking_clear');
      // Confidence-in-margin (turn-end form): report whether this turn's edits were checked. The
      // ledger delta tells us how many claims opened (edits) vs confirmed (a successful check named the
      // touched files) during the turn. Silent when the turn changed nothing — it only speaks to
      // confirm verified work or nudge that a change went unchecked.
      if (beforeLedger) {
        try {
          const sum = ledgerTurnSummary(beforeLedger, getEpistemicLedger().turnCounts());
          if (sum) this.events.emit('message', this.msg('system', sum.text, sum.level));
        } catch { /* ledger best-effort */ }
      }
      // Steering the turn never took — it arrived after the loop's last step, or the turn never ran the loop — goes back
      // to the front-end, which queues it as the next message, before idle settles this turn (F7).
      const unused = drainSteerInputs();
      if (unused.length) this.events.emit('steer_unused', {
        texts: unused.map(input => input.text),
        ...(unused.some(input => input.inputId) ? { inputIds: unused.map(input => input.inputId ?? null) } : {}),
      });
      this.events.emit('spinner_state', 'idle', 'Ready');
      this.finishTurn?.();
      this.finishTurn = null;
      if (!this.stopped && !opts.autonomous && !this.clearing) scheduleIdleEvaluation();
    }
    return result;
  }

  /**
   * The full agent harness: model-tier routing, @-mention expansion, then the agent loop with tools,
   * memory, graph, outcome, and the self-critic/adversarial passes. Extracted so runTurn can pick
   * between this and the lightweight `converse` lane. Streams tokens through `onToken` (which also
   * feeds the perf timeline and the wire) and marks the routing/assembly phase boundaries.
   */
  /**
   * Re-run model healing after a live call proved a configured model unservable, and tell the user
   * what changed. Startup healing can only ask the provider what it CLAIMS to serve; a real 404 is
   * the only proof that a listed id is a lie. Best-effort and never throws — this runs while the
   * turn is already failing, and a failure to self-repair must not replace the original error.
   */
  private async healAfterModelFailure(): Promise<void> {
    try {
      const adapter: any = this.deps.options.llmAdapter;
      if (typeof adapter?.healModels !== 'function') return;
      const healed = await adapter.healModels() as Array<{ slot: string; from: string; to: string }>;
      if (!healed.length) return;
      // Session-scoped, like the boot healer: recover the turn without rewriting the model the
      // user chose. See the note in headless.entry.ts — persisting this is what made an explicit
      // pick silently revert to the top-ranked candidate on every later launch.
      const lines = healed.map(h => `  • ${h.slot}: "${h.from}" → ${h.to ? `"${h.to}"` : 'the Work model'}`);
      this.events.emit('message', this.msg('system',
        `Switched to a model your provider actually serves — send that again:\n${lines.join('\n')}`, 'info'));
      this.events.emit('config_changed');
    } catch { /* self-repair is best-effort */ }
  }

  private async runFullHarness(active: AgentPersona, query: string, autonomous: boolean, onToken: (t: string) => void, forceHeavy = false,
    toolScope?: TurnToolScope, verificationContinuation?: AgentLoopOptions['verificationContinuation'],
    finishVerifiedRepair?: (files: readonly string[]) => Promise<string | undefined>,
    repairOptions?: Pick<AgentLoopOptions, 'hasOpenFailure' | 'verificationSnapshot' | 'requestProjectRepair' | 'askForCompletionCheck' | 'onTextBoundary'>, humanText?: string): Promise<void> {
    // Routing is local and deterministic (no model call) — it resolves in ~0ms. Kicked off before
    // @-mention expansion purely so the decision is ready the moment expansion completes.
    const tierPromise = decideTier(this.deps.options.llmAdapter, query, this.pinnedTier)
      .catch(() => ({ tier: 'lite' as const, via: 'fallback' as const }));

    let agentQuery = query;
    try { agentQuery = (await expandFileAtMentions(agentQuery, process.cwd())).text; } catch { /* best-effort */ }
    try { agentQuery = (await expandAtMentions(agentQuery, this.deps.graphStore, process.cwd())).text; } catch { /* best-effort */ }

    let useLite = !forceHeavy;
    try {
      const decision = await tierPromise;
      const tier = forceHeavy ? 'heavy' as const : decision.tier;
      useLite = tier === 'lite';
      this.events.emit('model_tier', { tier, pinned: this.pinnedTier });
    } catch { /* routing is best-effort; fall back to lite (or heavy when forced) */ }
    markRouted();

    // Pictures the person attached (N5) go to the model as images; one that cannot be sent is named, never dropped silently.
    const pictures = attachedPictures(query);
    if (pictures.skipped.length) {
      this.events.emit('message', this.msg('system',
        `Not sent as a picture (missing, not an image, over ${MAX_PICTURE_BYTES / 1024 / 1024} MB, or more than ${MAX_TURN_PICTURES}): ${pictures.skipped.map((p) => path.basename(p)).join(', ')}`, 'warn'));
    }

    this.events.emit('spinner_state', 'thinking', 'Thinking…');
    markAssembled();
    await active.execute(agentQuery, onToken, {
      project: this.deps.context?.project.reader,
      toolNames: toolScope?.names,
      requireTool: toolScope?.required,
      verificationContinuation,
      finishVerifiedRepair,
      askForCompletionCheck: autonomous,
      ...repairOptions,
      images: pictures.paths,
      maxIterations: this.deps.options.maxToolIterations,
      planMode: this.deps.options.governor?.mode === 'plan',
      useLite,
      internalTurn: autonomous,
      humanText: humanText ?? query,
      signal: this.turnAbort?.signal,
      sessionId: getSessionRecorder()?.currentId() || undefined,
    });
  }

  private async runCommand(query: string): Promise<void> {
    if (this.stopped) return;
    const context: any = {
      project: this.deps.context?.project.reader,
      cwd: process.cwd(),
      sessionId: getSessionRecorder()?.currentId() || undefined,
      options: this.deps.options,
      codebaseIndexer: this.deps.codebaseIndexer,
      graphStore: this.deps.graphStore,
      saveConfig: this.deps.saveConfig ?? (() => {}),
      addSystemMessage: (level: string, msg: string) =>
        this.events.emit('message', this.msg('system', msg, level)),
      // Menus / prompts are forwarded as messages carrying a uiComponent + payload; the front-end
      // renders them and replies via the protocol's menuSelect / reply channel.
      setActiveMenu: (menu: any) => this.emitMenu(menu),
      // Free-form prompts go through the request/reply channel (the old uiComponent-'prompt'
      // message was unrenderable out-of-process: its onResolve callback can't cross the wire, so
      // flows like /keys dead-ended with no visible prompt). isMasked rides along so secrets are
      // masked by contract. setActivePrompt(null) is the Ink "dismiss" — a no-op over the wire.
      setActivePrompt: (prompt: any) => {
        if (!prompt || !prompt.title) return;
        this.events.emit('input_prompt', prompt.title, (val: string) => prompt.onResolve?.(val), { masked: !!prompt.isMasked });
      },
      executeCommand: (cmd: string) => { void this.dispatch(cmd); },
      // Contract: receives LLM-ready Message[] (already through messageEntriesToLLM — raw UI
      // entries poisoned provider payloads). Returns false when refused so callers can stop.
      restoreMessages: (msgs: any[]): boolean => {
        // Refuse to swap the history array while a turn is running — the agent loop is mutating it,
        // and replacing it mid-flight corrupts the conversation. Same guard as runTurn().
        if (this.busy) { this.events.emit('status', 'Busy — finish the current turn before loading a session.'); return false; }
        const active = this.deps.personas.bimax;
        if (Array.isArray(msgs)) {
          for (const persona of new Set(Object.values(this.deps.personas))) {
            persona.messages = [];
            try { persona.resetContextSession?.(); } catch { /* best-effort */ }
          }
        }
        if (active && Array.isArray(msgs)) {
          active.messages = msgs.slice() as any;
          // Explicit session boundary (/clear, session load/resume): the session-scoped
          // ContextManager (calibration, warning latch, compaction epochs) resets WITH the history.
          try { (active as any).resetContextSession?.(); } catch { /* best-effort */ }
        }
        return true;
      },
      // Return the live conversation so /cost, /save, /sessions et al. work (was stubbed to [], which
      // made those commands silently show nothing).
      contextReport: (): string | null => {
        const active = this.deps.personas.bimax as { contextReport?: () => string } | undefined;
        return typeof active?.contextReport === 'function' ? active.contextReport() : null;
      },
      getMessages: () => {
        const active = this.deps.personas.bimax;
        return active && Array.isArray(active.messages) ? active.messages : [];
      },
    };

    try {
      const result = await globalCommandRegistry.execute(query, context);
      if (!result) return;
      if (result.type === 'message') this.events.emit('message', this.msg('system', result.content, result.level));
      else if (result.type === 'menu') this.emitMenu(result);
      else if (result.type === 'prompt') {
        // Free-form text prompt: bridge its onResolve callback through the request/reply channel.
        const r: any = result;
        this.events.emit('input_prompt', r.title, (val: string) => r.onResolve?.(val), { masked: !!r.isMasked });
      } else if (result.type === 'redirect') void this.dispatch(result.command);
      else if (result.type === 'dashboard') this.events.emit('message', this.uiMsg(result.uiComponent, result.payload));
    } catch (err: any) {
      if (!String(err?.message).includes('Unknown command')) {
        this.events.emit('message', this.msg('system', err?.message ?? String(err), 'error'));
      }
    }
  }

  /**
   * Emit an interactive menu to the front-end, remembering its onSelect so a later menuSelect can run
   * the real handler. The id correlates the two. Options with full-command values still work for
   * menus that have no onSelect (selectMenu falls back to dispatching the value).
   */
  private emitMenu(menu: any): void {
    const id = `menu-${++this.menuSeq}`;
    this.menus.set(id, { options: menu.options || [], onSelect: menu.onSelect });
    // Cap the registry — only the most recent few menus can realistically be selected.
    if (this.menus.size > 16) {
      const oldest = this.menus.keys().next().value;
      if (oldest) this.menus.delete(oldest);
    }
    // The MessageEntry carries the SAME id as the registry key. A front-end that replies with the
    // message's id (the desktop app does; the TUI reads payload.id) then hits the real entry — with
    // two different ids, every `onSelect` menu fell through to `dispatch(value)` and options whose
    // value is not a command (a model id, a rule index, `__custom__`) silently did nothing.
    this.events.emit('message', {
      ...this.uiMsg('menu', {
        id,
        title: menu.title,
        subtitle: menu.subtitle,
        options: (menu.options || []).map(undecorate),
        initialIndex: menu.initialIndex,
      }),
      id,
    });
  }

  /** Run a menu option's onSelect (or dispatch its value as a command if the menu had none). */
  selectMenu(id: string, value: string): void {
    if (this.stopped) return;
    const entry = this.menus.get(id);
    if (entry?.onSelect) {
      const opt = entry.options.find((o: any) => o?.value === value) ?? { value, label: value };
      this.menus.delete(id);
      try { entry.onSelect(opt); } catch (e: any) {
        this.events.emit('message', this.msg('system', `Menu action failed: ${e?.message ?? e}`, 'error'));
      }
      return;
    }
    this.menus.delete(id);
    // No onSelect (or unknown menu): the value is a command/redirect — dispatch it as the user would.
    if (value) void this.dispatch(value);
  }

  /** Concatenate this turn's assistant text, stripping reasoning/tool-call scaffolding. */
  private collectTurnText(active: AgentPersona, before: number): string {
    const joined = active.messages
      .slice(before)
      .filter((m: any) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim())
      .map((m: any) => m.content.trim())
      .join('\n\n');
    return this.cleanTurnText(joined);
  }

  /** Strip reasoning / tool-call scaffolding from a chunk of assistant text. */
  private cleanTurnText(text: string): string {
    return stripToolTail(text || '')
      .replace(/<thinking>[\s\S]*?<\/thinking>/g, '')
      .replace(/<think>[\s\S]*?<\/think>/g, '')
      .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
      // A still-open <tool_call> is a streaming cutoff — strip it to the end, but ONLY when a JSON
      // payload actually follows. Otherwise a literal "<tool_call>" mentioned in prose would nuke
      // the rest of a real answer (the audit's display-eating bug).
      .replace(/<tool_call>\s*[[{][\s\S]*$/, '')
      .trim();
  }

  private msg(role: 'user' | 'assistant' | 'system', content: string, level?: string): MessageEntry {
    return { id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, role, level: level as any, content, timestamp: new Date() };
  }

  private uiMsg(uiComponent: string, payload: any): MessageEntry {
    return { id: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, role: 'system', uiComponent, payload, content: '', timestamp: new Date() };
  }
}
