import { randomUUID } from 'node:crypto';
import { engineEvents } from '../engine/events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { GovernorVetoError } from './errors';
import { TokenLedger, type TokenActivity, type TokenCounts, type TokenPhase } from '../governor/token.ledger';

const runContext = new AsyncLocalStorage<string>();
const phaseContext = new AsyncLocalStorage<TokenPhase>();
let workerRun: string | undefined;
let ledger: TokenLedger | undefined;

export const activeTokenRun = (): string | undefined => runContext.getStore() ?? workerRun;
export const withTokenRun = <T>(id: string, action: () => T): T => runContext.run(id, action);
export const withTokenPhase = <T>(phase: TokenPhase, action: () => T): T => phaseContext.run(phase, action);
export function inheritTokenRun(id?: string): void { workerRun = id; }

export interface TokenReceipt {
  dispatch(): void;
  reject(): void;
  settle(usage?: TokenCounts): void;
  cancel(): void;
}

let warned = false;
function accountingFailure(error: unknown): void {
  if (error instanceof GovernorVetoError) throw error;
  const { code, errcode } = (error ?? {}) as { code?: string; errcode?: number };
  const primary = (errcode ?? 0) & 255;
  const full = primary === 13 || code === 'SQLITE_FULL' || code === 'ENOSPC';
  const busy = [5, 6].includes(primary) || code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED';
  const detail = full ? 'The disk is full. Free some space.' : busy
    ? 'The usage database is busy.' : 'Bimax could not access the usage database.';
  // Never infer an unlimited budget from a failed read, or bypass a policy/validation error.
  if (full || busy || primary === 8 || code === 'SQLITE_READONLY') {
    let limits;
    try { limits = ledger?.limits(); } catch { /* unknown limits must block dispatch */ }
    if (limits?.daily === 0 && limits.perRun === 0) {
      if (!warned) {
        warned = true;
        engineEvents.emit('message', { id: randomUUID(), role: 'system', level: 'warn',
          content: detail + ' Token usage may be incomplete until recording resumes.', timestamp: new Date() });
      }
      return;
    }
  }
  throw new GovernorVetoError(detail + ' Bimax stopped before sending the request because it could not enforce usage limits.');
}

export function reserveTokens(provider: string, model: string, activity: TokenActivity, input: number, output: number, requestId?: string): TokenReceipt | undefined {
  const file = process.env.BIMAX_TOKEN_LEDGER_PATH;
  if (!file) return undefined;
  try {
    const db = ledger ??= new TokenLedger(file);
    const id = db.reserve({ provider, model, activity: workerRun && (activity === 'conversation' || activity === 'support') ? 'worker' : activity,
      scope: process.env.BIMAX_SPEND_SCOPE ?? '', run: activeTokenRun() ?? '', phase: phaseContext.getStore(), estimate: { input, output }, requestId });
    let closed = false;
    if (!requestId) warned = false;
    const finish = (action: () => void) => {
      if (closed) return;
      closed = true;
      try { action(); }
      catch { process.stderr.write('Could not confirm a token reservation. It remains reserved in the usage ledger.\n'); }
    };
    return { dispatch: () => {
      if (!requestId) return;
      try {
        if (!db.dispatch(id)) throw new GovernorVetoError('The token reservation expired before dispatch.');
        warned = false;
      } catch (error) {
        finish(() => db.cancel(id));
        accountingFailure(error);
      }
    }, reject: () => finish(() => db.reject(id)), settle: usage => finish(() => db.settle(id, usage)), cancel: () => finish(() => db.cancel(id)) };
  } catch (error) {
    accountingFailure(error);
    return undefined;
  }
}

export function readTokenUsage(usage: any, inputOnly = false): TokenCounts | undefined {
  const input: unknown = usage?.prompt_tokens ?? usage?.input_tokens ?? (inputOnly ? usage?.total_tokens : undefined);
  const output: unknown = inputOnly ? 0 : usage?.completion_tokens ?? usage?.output_tokens;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!valid(input) || !valid(output)) return undefined;
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? usage?.cache_read_input_tokens ?? usage?.prompt_cache_hit_tokens;
  const reasoning = usage?.completion_tokens_details?.reasoning_tokens;
  return { input, output, ...(valid(cached) ? { cached } : {}), ...(valid(reasoning) ? { reasoning } : {}) };
}

/** Explicit provider rejection releases admission. Ambiguous disconnects and cancellations retain estimates. */
export const rejectedBeforeInference = (status?: number): boolean => [400, 401, 403, 404, 405, 410, 413, 422, 429].includes(status ?? 0);

type RetrievalResponse = { ok: boolean; status: number; payload: unknown };

export async function meterRetrieval(activity: 'embeddings' | 'rerank', provider: string, model: string, body: string,
  request: () => Promise<RetrievalResponse>): Promise<RetrievalResponse> {
  const receipt = reserveTokens(provider, model, activity, Buffer.byteLength(body, 'utf8') + 64, 0, randomUUID());
  receipt?.dispatch();
  try {
    const response = await request();
    if (!response.ok && rejectedBeforeInference(response.status)) receipt?.cancel();
    else receipt?.settle(readTokenUsage((response.payload as { usage?: unknown } | null)?.usage, true));
    return response;
  } finally { receipt?.settle(); }
}
