// Bimax Task Guard — the S28-A product surface: one object that a task's operations flow through.
//
// It owns the ledger, mints the TaskIntent, derives an OperationIntent per tool call, runs the
// deterministic floors in `boundary.ts`, and records the receipt afterwards. Everything it produces
// is an admissible evidence record, so the Trust Center timeline and the diagnostic export read the
// same objects the decision was made from.
//
// Two behaviours that look like details but are the product:
//
//   - The guard blocks only Bimax-owned operations. S28-A's exit says a finding must "block only the
//     Bimax-owned operation" — it does not stop the machine, kill processes, or touch anything the
//     user owns. `review` returns a verdict; refusing is the caller declining to proceed.
//   - When effects were read statically rather than measured, the observation records a `declared`
//     provenance. That basis propagates into every Decision and Verification, so a declaration can
//     refuse an operation but can never certify an end state. It is deliberately NOT modelled as a
//     completeness gap: nothing was dropped, and calling it one made every ordinary shell command
//     raise a finding.

import * as os from 'os';
import {
  ActionReceipt, Approval, DeclaredEffects, Decision, Disposition, EvidenceRecord, Finding,
  Identity, Observation, OperationIntent, Sensitivity, Subsystem, TaskBoundary, TaskIntent,
  ApprovalMode, COMPLETE,
  concludeSatisfied, dispositionRank, emptyBoundary, gap, noEffects, redactFacts,
} from './schema';
import { EvidenceLedger, record } from './ledger';
import { RULE_VERSION, combinedBasis, evaluate } from './boundary';
import { MappedOperation, mapToolCall } from './operation.map';
import { classifyPath, normalizePath } from './path.class';

export interface GuardVerdict {
  decision: Decision;
  operation: OperationIntent;
  /** True when the caller must not proceed without an approval it does not have. */
  refuse: boolean;
  /** One line suitable for showing the model and the user. Empty when nothing was found. */
  summary: string;
}

export interface ReceiptResult {
  receipt: ActionReceipt;
  /** Null when the receipt matched the proposal exactly and there was nothing new to decide. */
  decision: Decision | null;
  operation: OperationIntent;
  refuse: boolean;
  summary: string;
}

/** Effects are the same when they touch the same things — order is not information here. */
function sameEffects(a: DeclaredEffects, b: DeclaredEffects): boolean {
  const set = (values: string[]) => [...new Set(values)].sort().join('\u0000');
  return set(a.reads) === set(b.reads)
    && set(a.writes) === set(b.writes)
    && set(a.deletes) === set(b.deletes)
    && set(a.hosts) === set(b.hosts)
    && set(a.processes) === set(b.processes)
    && a.installsDependencies === b.installsDependencies
    && a.readOnly === b.readOnly;
}

export interface TaskGuardOptions {
  /** Where the task is allowed to work. Defaults to a read-only view of the project root. */
  boundary?: Partial<Omit<TaskBoundary, 'allowSecuritySettings'>>;
  approvalMode?: ApprovalMode;
  home?: string;
  ledger?: EvidenceLedger;
  now?: () => number;
}

/** Dispositions the caller must not proceed through without an Approval record. */
const REFUSING = new Set<Disposition>(['require-approval', 'isolate', 'block', 'repair']);

export class TaskGuard {
  readonly ledger: EvidenceLedger;
  readonly task: TaskIntent;
  private readonly home: string;
  private readonly now: () => number;
  private readonly knownHosts = new Set<string>();
  private readonly findingsByOperation = new Map<string, Finding[]>();
  /** Operation-prefix → the authority its signed manifest declares. See registerCapabilityAuthority. */
  private readonly capabilityAuthority = new Map<string, DeclaredEffects>();
  /** Operation id for the tool call currently in flight, so children can name their parent. */
  private readonly operationScope = new AsyncLocalStorage<string>();
  withOperation<T>(id: string, action: () => T): T { return this.operationScope.run(id, action); }
  private currentOperationId: string | null = null;

  constructor(summary: string, projectRoot: string | null, options: TaskGuardOptions = {}) {
    this.ledger = options.ledger ?? new EvidenceLedger();
    this.home = options.home ?? os.homedir();
    this.now = options.now ?? Date.now;
    const root = projectRoot ? normalizePath(projectRoot) : null;
    this.task = this.ledger.append(record.taskIntent({
      summary,
      projectRoot: root,
      boundary: emptyBoundary({
        readRoots: root ? [root] : [],
        writeRoots: root ? [root] : [],
        ...options.boundary,
      }),
      approvalMode: options.approvalMode ?? 'interactive',
    }, this.now()));
  }

  /** Hosts the task has already reached. Novelty is per-task, never per-device (S28-04). */
  noteHost(host: string): void { this.knownHosts.add(host.toLowerCase()); }

  /**
   * Bind a capability's signed manifest to the operations it will perform, so exceeding it is the
   * deterministic `MANIFEST_EXCEEDED` finding (S29-05) rather than a policy opinion.
   *
   * The key is an operation prefix — `mcp:files/` covers every tool that server exposes — because a
   * manifest bounds a *capability*, not a call. Registering nothing leaves a capability unbounded,
   * and unbounded is visible in the Trust Center rather than treated as harmless.
   */
  registerCapabilityAuthority(operationPrefix: string, authority: DeclaredEffects): void {
    this.capabilityAuthority.set(operationPrefix, authority);
  }

  /** The manifest bounding an operation, or null when nothing does. Longest prefix wins. */
  authorityFor(operation: string): DeclaredEffects | null {
    let best: { prefix: string; authority: DeclaredEffects } | null = null;
    for (const [prefix, authority] of this.capabilityAuthority) {
      if (!operation.startsWith(prefix)) continue;
      if (!best || prefix.length > best.prefix.length) best = { prefix, authority };
    }
    return best?.authority ?? null;
  }

  /**
   * Evaluate a proposed tool call. Records the OperationIntent, an Observation describing what is
   * known about it, and the Decision. The caller decides what to do with `refuse`.
   */
  review(toolName: string, args: Record<string, unknown>, cwd: string): GuardVerdict {
    const mapped = mapToolCall(toolName, args, cwd);
    return this.reviewMapped(mapped, 'proposed');
  }

  /**
   * Evaluate an operation that is not a model tool call — a capability install, an environment
   * inventory, a Desktop Mac action forwarded over the protocol.
   *
   * The roadmap requires "Bimax-owned engine, MCP, package, browser, Computer Use and environment
   * operations" to emit causal receipts, and most of those never pass through the tool factory. This
   * is their entry point, and it produces exactly the same records, so the timeline does not care
   * which subsystem an operation came from.
   */
  reviewSubsystem(
    subsystem: Subsystem,
    operation: string,
    effects: DeclaredEffects,
    options: { actor?: Identity; staticReading?: string | null; taint?: string[] } = {},
  ): GuardVerdict {
    return this.reviewMapped({
      subsystem,
      operation,
      effects,
      staticReading: options.staticReading ?? null,
    }, 'proposed', options.actor, options.taint);
  }

  /**
   * Record what an operation actually did and, when the receipt says something new, re-run the
   * floors against it. This is where a declared read-only tool that mutated, or an install that
   * reached an undeclared host, is caught — the proposal stage cannot see either.
   *
   * A receipt identical to the proposal produces no second Decision. Re-deciding on unchanged
   * evidence would double every finding in the timeline and make one event look like two.
   */
  observe(
    operationId: string,
    executor: string,
    outcome: ActionReceipt['outcome'],
    observedEffects: DeclaredEffects,
    reason: string,
  ): ReceiptResult | null {
    const operation = this.ledger.get(operationId);
    if (!operation || operation.kind !== 'OperationIntent') return null;
    const before = this.observationsFor(operation.id);
    const changed = !sameEffects(operation.declared, observedEffects);
    const after = changed ? this.appendObservations(operation, observedEffects, null) : before;
    const receipt = this.ledger.append(record.actionReceipt({
      operationIntentId: operation.id,
      approvalId: null,
      executor,
      outcome,
      observed: observedEffects,
      before: before.map(o => o.id),
      // An `applied` receipt must cite an after state, and when nothing changed the proposal's own
      // observations are that state — they describe exactly what the operation went on to do.
      after: outcome === 'applied' ? after.map(o => o.id) : [],
      reason,
    }, this.now()));
    for (const host of observedEffects.hosts) this.noteHost(host);
    const decision = changed ? this.decide(operation, 'observed', observedEffects, after) : null;
    return {
      receipt,
      decision,
      operation,
      refuse: decision ? REFUSING.has(decision.disposition) : false,
      summary: decision ? summarize(decision) : '',
    };
  }

  /**
   * Record that the user or policy approved an operation. Nothing in this file consumes an Approval
   * to weaken a Layer A floor — §2.3 forbids that — it is recorded so the timeline shows who said
   * yes, to exactly what, and until when.
   */
  approve(operationId: string, decisionId: string | null, grantedBy: Approval['grantedBy'], scope: DeclaredEffects, ttlMs: number | null = null): Approval {
    const at = this.now();
    return this.ledger.append(record.approval({
      operationIntentId: operationId,
      decisionId,
      grantedBy,
      scope,
      expiresAt: ttlMs === null ? null : at + ttlMs,
    }, at));
  }

  /**
   * Check a postcondition. The verdict is computed by `concludeSatisfied`, never assigned: a caller
   * cannot claim success on stale or partial evidence even by accident.
   */
  verify(
    actionReceiptId: string,
    postcondition: string,
    observedTruth: boolean,
    evidence: Observation[],
    freshnessBudgetMs = 5_000,
  ) {
    const freshness = evidence.length ? Math.max(...evidence.map(o => o.freshnessMs)) : Number.MAX_SAFE_INTEGER;
    const completeness = evidence.length
      ? evidence.reduce((worst, o) => (o.completeness.complete ? worst : o.completeness), COMPLETE)
      : gap('no observation was recorded for this postcondition');
    const basis = combinedBasis(evidence);
    // Two independent reasons a positive verdict can collapse to unknown, and both must hold for it
    // to stand: the evidence must be complete and fresh, and it must be a measurement.
    const satisfied = basis === 'observed'
      ? concludeSatisfied(observedTruth, freshness, freshnessBudgetMs, completeness)
      : observedTruth ? null : false;
    return this.ledger.append(record.verification({
      actionReceiptId,
      postcondition,
      satisfied,
      freshnessMs: Number.isFinite(freshness) ? freshness : freshnessBudgetMs + 1,
      freshnessBudgetMs,
      completeness,
      basis,
      evidence: evidence.map(o => ({ observationId: o.id, why: 'the postcondition measurement' })),
      reason: satisfied === null
        ? `the postcondition could not be established: ${basis !== 'observed'
          ? `this rests on ${basis} effects, which describe intent rather than an end state`
          : completeness.reason ?? 'the evidence was stale'}`
        : satisfied ? 'observed directly after the action, within the freshness budget'
          : 'the observed end state does not satisfy the postcondition',
    }, this.now()));
  }

  /** The task's evidence, oldest first — what the Trust Center timeline renders. */
  timeline(): EvidenceRecord[] { return this.ledger.all(); }

  /** Findings raised across the whole task, newest last. */
  findings(): Finding[] {
    return this.ledger.ofKind('Decision').flatMap(d => d.findings);
  }

  private reviewMapped(
    mapped: MappedOperation,
    stage: 'proposed' | 'observed',
    actor: Identity = { kind: 'agent', id: 'bimax.engine', provenance: 'observed' },
    taint: string[] = [],
  ): GuardVerdict {
    const operation = this.ledger.append(record.operationIntent({
      taskIntentId: this.task.id,
      parentOperationId: this.operationScope.getStore() ?? this.currentOperationId,
      subsystem: mapped.subsystem,
      operation: mapped.operation,
      actor,
      declared: mapped.effects,
      taint,
    }, this.now()));
    const observations = this.appendObservations(operation, mapped.effects, mapped.staticReading);
    const decision = this.decide(operation, stage, mapped.effects, observations);
    return {
      decision,
      operation,
      refuse: REFUSING.has(decision.disposition),
      summary: summarize(decision),
    };
  }

  private decide(
    operation: OperationIntent,
    stage: 'proposed' | 'observed',
    effects: DeclaredEffects,
    observations: Observation[],
  ): Decision {
    const priorFindings = this.ledger.causalPath(operation.id)
      .flatMap(op => (this.findingsByOperation.get(op.id) ?? [])
        .map(f => ({ ruleId: f.ruleId, operationIntentId: op.id })))
      .filter(entry => entry.operationIntentId !== operation.id);
    const decision = this.ledger.append(evaluate({
      task: this.task,
      operation,
      stage,
      effects,
      observations,
      priorFindings,
      knownHosts: [...this.knownHosts],
      manifest: this.authorityFor(operation.operation),
      home: this.home,
      now: this.now(),
    }));
    const existing = this.findingsByOperation.get(operation.id) ?? [];
    this.findingsByOperation.set(operation.id, [...existing, ...decision.findings]);
    return decision;
  }

  /**
   * One Observation per touched path or host.
   *
   * `staticReading` sets the subject's provenance to `declared` rather than manufacturing a
   * completeness gap. Nothing was dropped — Terminal simply has no process sensor, which is the
   * declared boundary of tier S28-0, not a fault. Treating it as a gap made every ordinary shell
   * command raise an evidence-gap finding; the basis axis keeps the distinction without the noise,
   * and still stops a declaration from certifying an end state.
   */
  private appendObservations(
    operation: OperationIntent,
    effects: DeclaredEffects,
    staticReading: string | null,
  ): Observation[] {
    const completeness = COMPLETE;
    const out: Observation[] = [];
    const emit = (subjectId: string, kind: 'file' | 'endpoint' | 'executable', how: 'read' | 'wrote' | 'deleted' | 'connected-to') => {
      const sensitivity: Sensitivity = kind === 'file'
        ? sensitivityOfPath(subjectId, this.task.projectRoot, this.home)
        : 'project';
      out.push(this.ledger.append(record.observation({
        sensor: operation.subsystem === 'mcp' ? 'mcp.client'
          : operation.subsystem === 'browser' ? 'browser.runtime' : 'engine.tool',
        scope: 'task',
        sensitivity,
        retention: 'task',
        taskIntentId: this.task.id,
        operationIntentId: operation.id,
        subject: { kind, id: subjectId, provenance: staticReading ? 'declared' : 'observed' },
        relationship: { kind: how, object: operation.actor },
        facts: redactFacts({
          pathClass: kind === 'file'
            ? classifyPath(subjectId, { projectRoot: this.task.projectRoot, home: this.home })
            : null,
          operation: operation.operation,
          basisNote: staticReading,
        }),
        freshnessMs: 0,
        completeness,
      }, this.now())));
    };
    for (const p of effects.reads) emit(normalizePath(p), 'file', 'read');
    for (const p of effects.writes) emit(normalizePath(p), 'file', 'wrote');
    for (const p of effects.deletes) emit(normalizePath(p), 'file', 'deleted');
    for (const host of effects.hosts) emit(host, 'endpoint', 'connected-to');
    if (!out.length) {
      // An operation with no observable effect still needs one observation, or every finding about
      // it would be vacuous and the schema would reject it.
      out.push(this.ledger.append(record.observation({
        sensor: 'engine.tool',
        scope: 'task',
        sensitivity: 'project',
        retention: 'task',
        taskIntentId: this.task.id,
        operationIntentId: operation.id,
        subject: { kind: 'agent', id: operation.operation, provenance: staticReading ? 'declared' : 'observed' },
        relationship: null,
        facts: redactFacts({ subsystem: operation.subsystem }),
        freshnessMs: 0,
        completeness,
      }, this.now())));
    }
    return out;
  }

  private observationsFor(operationId: string): Observation[] {
    return this.ledger.ofKind('Observation').filter(o => o.operationIntentId === operationId);
  }

  /** Scope nested operations under the one currently running, so the causal path is real. */
  enter(operationId: string | null): () => void {
    const previous = this.currentOperationId;
    this.currentOperationId = operationId;
    return () => { this.currentOperationId = previous; };
  }
}

function sensitivityOfPath(pathValue: string, projectRoot: string | null, home: string): Sensitivity {
  const cls = classifyPath(pathValue, { projectRoot, home });
  return cls === 'credential' || cls === 'ssh-authorized' || cls === 'persistence'
    || cls === 'security-setting' || cls === 'user-data' || cls === 'external'
    ? 'sensitive' : 'project';
}

/** A single line naming the rule, the target and the disposition — never a bare score. */
export function summarize(decision: Decision): string {
  if (!decision.findings.length) return '';
  const worst = decision.findings.reduce((a, b) => (
    rankOfLayer(b.layer) > rankOfLayer(a.layer) ? b : a
  ));
  const gapNote = decision.factors.observationCompleteness.complete
    ? ''
    : ` (evidence incomplete: ${decision.factors.observationCompleteness.reason})`;
  return `${decision.disposition}: ${worst.what} [${worst.ruleId}]${gapNote}`;
}

const rankOfLayer = (layer: Finding['layer']): number => 'FEDCBA'.indexOf(layer);

// --- Session-scoped installation ----------------------------------------------------------------
// `buildTool` is constructed once per tool and cannot be handed a per-task object, so the active
// guard is installed on the module the same way `cliEvents` and `recordGuard` already are. Absent
// guard means absent feature: every code path degrades to exactly the behaviour it had before.

import { AsyncLocalStorage } from 'node:async_hooks';

const taskScope = new AsyncLocalStorage<TaskGuard>();
export function withTaskGuard<T>(guard: TaskGuard, run: () => T): T {
  return taskScope.run(guard, run);
}
let active: TaskGuard | null = null;

export function installTaskGuard(guard: TaskGuard | null): void { active = guard; }
export function activeTaskGuard(): TaskGuard | null { return taskScope.getStore() ?? active; }

export { noEffects, dispositionRank, RULE_VERSION };
