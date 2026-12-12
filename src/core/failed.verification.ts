import { checkpointVerificationCommand, normalizeVerificationCommand } from './run.verification';
import { lintInputs, verificationInputs, verificationInputTarget, type VerificationInputs } from './verification.inputs';

interface Failure {
  inputs?: VerificationInputs;
  editGeneration: number;
  retries: number;
  exitCode: number;
  output: string;
}

interface CheckRefusal {
  exitCode: number;
  message: string;
}

export interface VerificationAttempt {
  refusal?: CheckRefusal;
  beforeLaunch(): Promise<CheckRefusal | undefined>;
  record(exitCode: number | undefined, output: string): void;
}

const UNKNOWN_INPUTS = 'Bimax could not confirm the check inputs. Review the inputs and request a fresh check.';
const CHANGED_INPUTS = 'Check inputs changed since the failure. Review the changes and request a fresh check.';
const RETRY_USED = 'This check already used its retry on the same inputs. Review the failure, or ask for a fresh check.';

export class FailedVerificationCache {
  private readonly failures = new Map<string, Failure>();
  private readonly ownEdits = new Map<string, { hash: string; generation: number }>();
  private editGeneration = 0;

  noteEdits(edits: readonly { path: string; hash: string }[]) {
    for (const edit of edits) this.ownEdits.set(edit.path, { hash: edit.hash, generation: ++this.editGeneration });
  }

  async inspect(command: string, cwd: string, signal?: AbortSignal): Promise<VerificationAttempt | undefined> {
    if (!checkpointVerificationCommand(normalizeVerificationCommand(command))) return undefined;
    const target = verificationInputTarget(command);
    const key = JSON.stringify([cwd, target.key]);
    const capture = () => target.entry || target.key === 'npm test' || target.key === 'npm run test'
      ? verificationInputs(cwd, target.entry, signal)
      : target.key === 'npm run lint' ? lintInputs(cwd, signal) : Promise.resolve(undefined);
    const compare = (previous: Failure, current: VerificationInputs | undefined) => {
      const refuse = (message: string) => ({ exitCode: previous.exitCode, message: message + '\nPrevious check output:\n' + previous.output });
      if (!previous.inputs) return { refusal: refuse(UNKNOWN_INPUTS), fresh: false };
      if (!current) return { refusal: refuse(CHANGED_INPUTS), fresh: false };
      if (previous.inputs.size !== current.size) return { refusal: refuse(CHANGED_INPUTS), fresh: false };
      let fresh = false;
      for (const [file, after] of current) {
        const before = previous.inputs.get(file);
        if (!before || before.mode !== after.mode) return { refusal: refuse(CHANGED_INPUTS), fresh: false };
        if (before.hash === after.hash) continue;
        if (!target.entry && file.endsWith('/package.json')) return { refusal: refuse(CHANGED_INPUTS), fresh: false };
        const edit = this.ownEdits.get(file);
        if (edit?.hash !== after.hash || edit.generation <= previous.editGeneration)
          return { refusal: refuse(CHANGED_INPUTS), fresh: false };
        fresh = true;
      }
      return { refusal: !fresh && previous.retries > 0 ? refuse(RETRY_USED) : undefined, fresh };
    };
    const previous = this.failures.get(key);
    const observed = previous && await capture();
    const preflight = previous && compare(previous, observed);
    let launched = false;
    let inputs: VerificationInputs | undefined;
    let retries = 0;
    let editGeneration = this.editGeneration;
    return {
      refusal: preflight?.refusal,
      beforeLaunch: async () => {
        inputs = await capture();
        signal?.throwIfAborted();
        if (previous) {
          const { refusal, fresh } = compare(previous, inputs);
          if (refusal) return refusal;
          if (!observed || !inputs || observed.size !== inputs.size || [...observed].some(([file, before]) => {
            const after = inputs?.get(file);
            return before.hash !== after?.hash || before.mode !== after.mode;
          })) return { exitCode: previous.exitCode, message: CHANGED_INPUTS };
          if (!fresh) retries = ++previous.retries;
        }
        editGeneration = this.editGeneration;
        launched = true;
        return undefined;
      },
      record: (exitCode, output) => {
        if (!launched || exitCode === undefined) return;
        if (exitCode > 0) this.failures.set(key, { inputs, editGeneration, retries, exitCode, output: output.slice(-2048) });
        else if (exitCode === 0) this.failures.delete(key);
      },
    };
  }
}
