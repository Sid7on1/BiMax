import { isReplayActive } from './replay.scope';
import { AsyncLocalStorage } from 'async_hooks';
import { GovernorVetoError } from './errors';

// Shared by every worker in one user run. CAS reservations bound parallel fan-out before the wire.
// Slots: consumed/reserved tokens, consumed/reserved micro-USD, micro-USD ceiling.
const current = new AsyncLocalStorage<SharedArrayBuffer>();
let inherited: SharedArrayBuffer | undefined;
let workerDeadline: number | undefined;
export function inheritRunBudget(buffer?: SharedArrayBuffer, deadline?: number): void {
  inherited = buffer;
  workerDeadline = deadline;
}

// Use the same counters as admission, including sibling reservations. This
// forecast only brings reporting forward. It never authorizes a request.
export function reportDue(estimateUsd: number, elapsedMs: number): boolean {
  if (isReplayActive()) return false;
  // A worker can have a watchdog even without a shared spend ledger.
  // Reserve a final round plus the time needed for another slow request.
  if (workerDeadline && workerDeadline - Date.now() <= Math.max(90_000, elapsedMs * 2)) return true;
  const buffer = activeRunBudget();
  if (!buffer) return false;
  if (!(estimateUsd > 0)) return false;
  const counters = new BigInt64Array(buffer);
  const limit = Number(Atomics.load(counters, 2));
  const remaining = limit - Number(Atomics.load(counters, 1));
  // A worker must leave room for the parent to synthesize its findings too.
  const headroom = workerDeadline ? 3 : 2;
  return remaining <= headroom * estimateUsd * 1_000_000;
}
export function activeRunBudget(): SharedArrayBuffer | undefined { return isReplayActive() ? undefined : current.getStore() ?? inherited; }
function positive(value: string | undefined, fallback: number, ceiling: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= ceiling ? n : fallback;
}
// Only a locally created default budget may use an estimated settlement.
// Explicit ceilings, inherited worker budgets and replay never opt in.
const defaultBudgets = new WeakSet<SharedArrayBuffer>();
export function mayEstimateRunInput(): boolean {
  const buffer = activeRunBudget();
  return !!buffer && defaultBudgets.has(buffer);
}
export function createRunBudget(env: NodeJS.ProcessEnv = process.env): SharedArrayBuffer {
  const buffer = new SharedArrayBuffer(3 * BigInt64Array.BYTES_PER_ELEMENT);
  const counters = new BigInt64Array(buffer);
  counters[2] = BigInt(Math.ceil(positive(env.BIMAX_RUN_MAX_USD, 5, Number.MAX_SAFE_INTEGER / 1_000_000) * 1_000_000));
  if (!env.BIMAX_RUN_MAX_USD) defaultBudgets.add(buffer);
  return buffer;
}
export function inRunBudget<T>(buffer: SharedArrayBuffer, action: () => T): T { return current.run(buffer, action); }
function amount(n: number): bigint {
  if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) throw new GovernorVetoError('Invalid run-budget amount.');
  return BigInt(Math.ceil(n));
}
export function reserveRun(tokens: number, usd: number): { settle(tokens?: number, usd?: number): void } {
  const buffer = activeRunBudget();
  if (!buffer) return { settle() {} };
  const counters = new BigInt64Array(buffer);
  const reservedTokens = amount(tokens), reservedUsd = amount(usd * 1_000_000);
  // Tokens are metered, never a cumulative stop condition. Spending stays
  // atomic across the parent and all workers, including concurrent requests.
  for (;;) {
    const old = Atomics.load(counters, 1);
    if (old + reservedUsd > Atomics.load(counters, 2)) throw new GovernorVetoError('Run spend ceiling reached.');
    if (Atomics.compareExchange(counters, 1, old, old + reservedUsd) === old) break;
  }
  Atomics.add(counters, 0, reservedTokens);
  let settled = false;
  return { settle(actualTokens = tokens, actualUsd = usd) {
    if (settled) return;
    const actualT = amount(actualTokens), actualU = amount(actualUsd * 1_000_000);
    settled = true;
    Atomics.add(counters, 0, actualT - reservedTokens);
    Atomics.add(counters, 1, actualU - reservedUsd);
  } };
}
