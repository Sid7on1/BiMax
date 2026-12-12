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

export function reserveTokens(provider: string, model: string, activity: TokenActivity, input: number, output: number, requestId?: string): TokenReceipt | undefined {
  const file = process.env.BIMAX_TOKEN_LEDGER_PATH;
  if (!file) return undefined;
  try {
    const db = ledger ??= new TokenLedger(file);
    const id = db.reserve({ provider, model, activity: workerRun && (activity === 'conversation' || activity === 'support') ? 'worker' : activity,
      scope: process.env.BIMAX_SPEND_SCOPE ?? '', run: activeTokenRun() ?? '', phase: phaseContext.getStore(), estimate: { input, output }, requestId });
    let closed = false;
    const finish = (action: () => void) => {
      if (closed) return;
      closed = true;
      try { action(); }
      catch { process.stderr.write('Could not confirm a token reservation. It remains reserved in the usage ledger.\n'); }
    };
    return { dispatch: () => {
      if (requestId && !db.dispatch(id)) throw new GovernorVetoError('The token reservation expired before dispatch.');
    }, reject: () => finish(() => db.reject(id)), settle: usage => finish(() => db.settle(id, usage)), cancel: () => finish(() => db.cancel(id)) };
  } catch (error) {
    if (error instanceof GovernorVetoError) throw error;
    throw new GovernorVetoError('The token ledger is unavailable. Bimax stopped before calling the provider.');
  }
}

export function readTokenUsage(usage: any, inputOnly = false): TokenCounts | undefined {
  const input: unknown = usage?.prompt_tokens ?? usage?.input_tokens ?? (inputOnly ? usage?.total_tokens : undefined);
  const output: unknown = inputOnly ? 0 : usage?.completion_tokens ?? usage?.output_tokens;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!valid(input) || !valid(output)) return undefined;
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? usage?.cache_read_input_tokens;
  const reasoning = usage?.completion_tokens_details?.reasoning_tokens;
  return { input, output, ...(valid(cached) ? { cached } : {}), ...(valid(reasoning) ? { reasoning } : {}) };
}

/** Explicit provider rejection releases admission. Ambiguous disconnects and cancellations retain estimates. */
export const rejectedBeforeInference = (status?: number): boolean => [400, 401, 403, 404, 405, 410, 413, 422, 429].includes(status ?? 0);

type RetrievalResponse = { ok: boolean; status: number; payload: unknown };

export async function meterRetrieval(activity: 'embeddings' | 'rerank', provider: string, model: string, body: string,
  request: () => Promise<RetrievalResponse>): Promise<RetrievalResponse> {
  const receipt = reserveTokens(provider, model, activity, Buffer.byteLength(body, 'utf8') + 64, 0);
  try {
    const response = await request();
    if (!response.ok && rejectedBeforeInference(response.status)) receipt?.cancel();
    else receipt?.settle(readTokenUsage((response.payload as { usage?: unknown } | null)?.usage, true));
    return response;
  } finally { receipt?.settle(); }
}
