import { compareCheck, entryRevision, type CheckBaseline } from './check.comparison';
import { commandOutput, testReportProblem } from '../utils/test.report';
import { hashFileText } from '../memory/file-state-cache';
import { checkpointVerificationCommand, normalizeVerificationCommand } from './run.verification';
import { discoveredNodeInputs, lintInputs, verificationInputs, verificationInputTarget, type VerificationInputs } from './verification.inputs';

interface Failure {
  snapshot?: string;
  baseline?: CheckBaseline;
  inputs?: VerificationInputs;
  environment?: string;
  editGeneration: number;
  retries: number;
}

interface CheckRefusal {
  message: string;
}

export interface VerificationAttempt {
  refusal?: CheckRefusal;
  /** Files changed by this run, for measuring the scope of a Node check. */
  editedSources?(): ReadonlyMap<string, string> | undefined;
  /** A progress identity only. Never authorizes a retry or a receipt. */
  inputRevision?(): string | undefined;
  baseline?: CheckBaseline;
  observedInputs?(): VerificationInputs | undefined;
  failedInputs?: VerificationInputs;
  /** Set only at launch after proving every original test entry is intact. */
  extendedFrom?(): string | undefined;
  beforeLaunch(snapshot?: string, env?: NodeJS.ProcessEnv): Promise<CheckRefusal | undefined>;
  record(exitCode: number | undefined, output: string): void;
}

const UNKNOWN_INPUTS = 'Bimax could not confirm the check inputs. Review the inputs and request a fresh check.';
const CHANGED_INPUTS = 'Check inputs changed since the failure. Review the changes and request a fresh check.';
const RETRY_USED = 'This check already used its retry on the same inputs. Review the failure, or ask for a fresh check.';

export function refusedCheckRetry(message: string): boolean {
  return message === UNKNOWN_INPUTS || message === CHANGED_INPUTS || message === RETRY_USED;
}

export class FailedVerificationCache {
  private readonly failures = new Map<string, Failure>();
  // A passing repair releases the retry guard. Keep only its case
  // identities so a later change cannot silently drop that regression.
  private readonly repaired = new Map<string, CheckBaseline>();
  private readonly ownEdits = new Map<string, { hash: string; generation: number; created: boolean }>();
  private editGeneration = 0;

  noteEdits(edits: readonly { path: string; hash: string }[], created = false) {
    for (const edit of edits) this.ownEdits.set(edit.path, { hash: edit.hash, generation: ++this.editGeneration,
      created: created || this.ownEdits.get(edit.path)?.created === true });
  }

  hasEdit(file: string, hash: string) {
    return this.ownEdits.get(file)?.hash === hash;
  }

  async inspect(command: string, cwd: string, signal?: AbortSignal): Promise<VerificationAttempt | undefined> {
    if (!checkpointVerificationCommand(normalizeVerificationCommand(command))) return undefined;
    const target = verificationInputTarget(command);
    const key = JSON.stringify([cwd, target.key]);
    const discover = target.key === 'node --test';
    const nodeCheck = discover || !!target.entries || target.key === 'npm test' || target.key === 'npm run test';
    const capture = () => discover ? discoveredNodeInputs(cwd, signal) : nodeCheck
      ? verificationInputs(cwd, target.entries, signal, target.packageDir)
      : target.key === 'npm run lint' ? lintInputs(cwd, signal) : Promise.resolve(undefined);
    const compare = (previous: Failure, current: VerificationInputs | undefined) => {
      // Nothing ran. Replaying diagnostics from a different revision makes
      // the model try to fix assertions that may already have been resolved.
      if (!previous.inputs) return { refusal: { message: UNKNOWN_INPUTS }, fresh: false };
      if (!current) return { refusal: { message: CHANGED_INPUTS }, fresh: false };
      // An unattended WriteFileTool can only create a new file. Allow a
      // strictly additive discovered test or imported source module, never
      // a missing, rewritten or external test entry. Recheck on launch.
      const extending = discover && current.size > previous.inputs.size &&
        previous.baseline?.entries && previous.baseline.entries === entryRevision(previous.inputs);
      if ((!extending && previous.inputs.size !== current.size) ||
          [...previous.inputs.keys()].some(file => !current.has(file)))
        return { refusal: { message: CHANGED_INPUTS }, fresh: false };
      let fresh = false;
      for (const [file, after] of current) {
        const before = previous.inputs.get(file);
        if (!before) {
          const edit = this.ownEdits.get(file);
          if (!extending || !/\.[cm]?js$/.test(file) || !edit?.created || edit.hash !== after.hash || edit.generation <= previous.editGeneration)
            return { refusal: { message: CHANGED_INPUTS }, fresh: false };
          fresh = true;
          continue;
        }
        if (before.mode !== after.mode || before.entry !== after.entry || (extending && before.entry && before.hash !== after.hash))
          return { refusal: { message: CHANGED_INPUTS }, fresh: false };
        if (before.hash === after.hash) continue;
        if (!target.entries && file.endsWith('/package.json')) return { refusal: { message: CHANGED_INPUTS }, fresh: false };
        const edit = this.ownEdits.get(file);
        if (edit?.hash !== after.hash || edit.generation <= previous.editGeneration)
          return { refusal: { message: CHANGED_INPUTS }, fresh: false };
        fresh = true;
      }
      return { refusal: !fresh && previous.retries > 0 ? { message: RETRY_USED } : undefined, fresh,
        extendedFrom: extending ? previous.baseline?.entries : undefined };
    };
    const previous = this.failures.get(key);
    const observed = previous && await capture();
    // An opaque runner can only retry against another verified disposable
    // snapshot. A revision is never treated as measured test coverage.
    const preflight = previous && !previous.snapshot ? compare(previous, observed) : undefined;
    let snapshot: string | undefined;
    let environment: string | undefined;
    let extendedFrom: string | undefined;
    let baseline = previous?.baseline;
    let launched = false;
    let inputs: VerificationInputs | undefined;
    let retries = 0;
    let editGeneration = this.editGeneration;
    return {
      get baseline() { return baseline; },
      failedInputs: previous?.inputs,
      extendedFrom: () => launched ? extendedFrom : undefined,
      refusal: preflight?.refusal,
      observedInputs: () => launched && nodeCheck ? inputs : undefined,
      inputRevision: () => launched && inputs
        ? hashFileText(JSON.stringify([...inputs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
        : undefined,
      editedSources: () => {
        // Runtime observation does not depend on knowing the full static
        // import graph. Retry authorization still requires that graph.
        if (!launched || !nodeCheck || !this.ownEdits.size) return undefined;
        return new Map([...this.ownEdits].map(([file, edit]) => [file, edit.hash]));
      },
      beforeLaunch: async (revision, env = process.env) => {
        inputs = await capture();
        signal?.throwIfAborted();
        // Bind only referenced names to the exact launch environment. Keep
        // the fingerprint in this turn, never copy values into the receipt.
        const names = inputs && [...new Set([...inputs.values()].flatMap(v => v.environment ?? []))].sort();
        if (names?.length) environment = hashFileText(JSON.stringify(names.map(name => [name, env[name]])));
        if (previous && previous.environment !== environment) return { message: CHANGED_INPUTS };
        if (!inputs && nodeCheck && revision) snapshot = revision;
        if (previous?.snapshot) {
          if (!snapshot || snapshot !== previous.snapshot) return { message: CHANGED_INPUTS };
          if (previous.retries > 0) return { message: RETRY_USED };
          retries = ++previous.retries;
        } else if (previous) {
          const comparison = compare(previous, inputs);
          const { refusal, fresh } = comparison;
          if (refusal) return refusal;
          if (!observed || !inputs || observed.size !== inputs.size || [...observed].some(([file, before]) => {
            const after = inputs?.get(file);
            return before.hash !== after?.hash || before.mode !== after.mode;
          })) return { message: CHANGED_INPUTS };
          if (!fresh) retries = ++previous.retries;
          if (comparison.extendedFrom !== entryRevision(inputs)) extendedFrom = comparison.extendedFrom;
        }
        const repaired = this.repaired.get(key);
        if (!previous && repaired?.entries && repaired.entries === entryRevision(inputs)) baseline = repaired;
        editGeneration = this.editGeneration;
        launched = true;
        return undefined;
      },
      record: (exitCode, output) => {
        if (!launched || exitCode === undefined) return;
        const evidence = compareCheck(baseline, entryRevision(inputs), commandOutput(output), extendedFrom);
        if (exitCode > 0 || (exitCode === 0 && (testReportProblem(output) || evidence.missing || evidence.changed))) {
          this.failures.set(key, { inputs, snapshot, environment, editGeneration, retries, baseline: evidence.baseline });
        } else if (exitCode === 0) {
          this.failures.delete(key);
          if (evidence.baseline.required.length && evidence.baseline.entries) this.repaired.set(key, evidence.baseline);
          else this.repaired.delete(key);
        }
      },
    };
  }
}
