import { randomUUID } from 'node:crypto';
import { stateDir } from '../utils/state.dir';
import { Logger } from '../utils';
import { SafetyPolicy, configuredSpend } from './policy.engine';
import { GovernorVetoError } from '../core/errors';
import { engineEvents } from '../engine/events';
import * as fsSync from 'fs';
import * as path from 'path';
import { SpendLedger, resolveSpendContext, type SpendCaps } from './spend.ledger';

export interface ProviderSpendReservation {
  dispatch(): void;
  finish(actual?: number, uncertain?: boolean): void;
}

function checkShiftDeadline(): void {
  const until = process.env.BIMAX_SHIFT_UNTIL;
  if (until !== undefined && !(Number(until) > Date.now())) throw new GovernorVetoError('The long run deadline has passed.');
}

export class BudgetVeto {
  private readonly scope: string | null;
  private readonly providerSpend: SpendLedger;
  private readonly pending: { estimate: number; reservation: ProviderSpendReservation }[] = [];
  // When the governor is bypassed (/governor off), the budget stops vetoing — it still TRACKS spend
  // so the running total stays accurate, but it never blocks a call. The adapter holds this instance
  // directly (container.setBudgetVeto), so without this flag disabling the governor left the daily
  // cap silently killing every LLM response ("Budget limit exceeded" with no output). The Governor
  // keeps this in sync with its mode.
  public enabled: boolean = true;
  /** Fraction of the daily cap at which the user is warned that a long run is about to be stopped. */
  private static readonly WARN_AT = 0.8;
  /** The day the approaching-cap warning was last shown, so it appears once rather than per call. */
  private warnedOn: string | null = null;

  constructor() {
    const { path: sharedPath, scope } = resolveSpendContext();
    this.scope = scope;
    const dir = path.join(stateDir('.breakglass'), 'credits');
    this.providerSpend = new SpendLedger(sharedPath || path.join(dir, 'provider-spend.json'));
    // Earlier standalone versions settled direct charges separately. The
    // shared desktop ledger already includes those charges.
    if (!sharedPath) {
      const legacy = path.join(dir, 'spend.json');
      if (fsSync.existsSync(legacy)) {
        try {
          const entry = JSON.parse(fsSync.readFileSync(legacy, 'utf8'));
          if (Number.isFinite(entry.spend) && entry.spend > 0) this.providerSpend.importLegacy(entry.date, entry.spend);
        } catch (error) { this.allowUnrecordedSpend(error); }
      }
    }
  }

  private warnedStorage = false;
  private allowUnrecordedSpend(error: unknown): void {
    if (error instanceof GovernorVetoError) throw error;
    const caps = this.caps();
    const code = (error as NodeJS.ErrnoException)?.code;
    if (!process.env.BIMAX_THREAD_ROOT || caps.daily !== 0 || caps.perScope || caps.shiftUsd !== undefined ||
        !['ENOSPC', 'EDQUOT', 'EROFS'].includes(code ?? '')) {
      throw new GovernorVetoError('The spend ledger is unavailable. Check free disk space and retry.');
    }
    if (!this.warnedStorage) {
      this.warnedStorage = true;
      engineEvents.emit('message', { id: randomUUID(), role: 'system', level: 'warn',
        content: 'Bimax could not save spending data. Check disk space. The total may be incomplete.', timestamp: new Date() });
    }
  }

  reserveProviderSpend(id: string, estimated: number, model: string): ProviderSpendReservation {
    checkShiftDeadline();
    if (!Number.isFinite(estimated) || estimated < 0) throw new GovernorVetoError('Invalid provider spend estimate.');
    try {
      const verdict = this.providerSpend.reserve(id, estimated, this.enabled || process.env.BIMAX_SHIFT_BUDGET_USD !== undefined ? this.caps() : { daily: 0 }, this.scope, model);
      if (!verdict.ok) {
        if (process.env.BIMAX_SHIFT_BUDGET_USD !== undefined) engineEvents.emit('night_shift_budget', { cap: verdict.which });
        throw new GovernorVetoError(verdict.reason);
      }
    } catch (error) {
      this.allowUnrecordedSpend(error);
      return { dispatch() {}, finish() {} };
    }
    return {
      dispatch: () => {
        checkShiftDeadline();
        try {
          if (!this.providerSpend.dispatch(id)) throw new GovernorVetoError('The spend reservation expired before dispatch.');
          this.warnedStorage = false;
        } catch (error) { this.allowUnrecordedSpend(error); }
      },
      finish: (actual, uncertain) => {
        try {
          const confirmed = this.providerSpend.finish(id, actual, uncertain);
          if (actual !== undefined) {
            this.warnIfApproachingCap(confirmed);
          }
        }
        catch { Logger.error('[Governor] Could not settle the provider request. Its reservation remains in the spend ledger.'); }
      },
    };
  }

  /** The ceilings in force: the machine's daily cap, and this Thread's share of it when set. */
  private caps(): SpendCaps {
    const daily = SafetyPolicy.maxDailySpendUsd;
    // Each task's share: Settings (N6) first, then the desktop's per-Thread setting. 0 means no share.
    const configured = configuredSpend('spendTaskShareUsd');
    const share = configured !== undefined ? configured : parseFloat(process.env.BIMAX_SPEND_SCOPE_CAP || '');
    const shiftUsd = process.env.BIMAX_SHIFT_BUDGET_USD;
    return { daily, perScope: Number.isFinite(share) && share > 0 ? share : undefined,
      ...(shiftUsd !== undefined && { shiftUsd: Number(shiftUsd) }) };
  }

  // Legacy callers identify a pending reservation by estimate. Provider
  // requests retain their unique request IDs throughout settlement.
  private take(estimate: number): ProviderSpendReservation | undefined {
    const index = this.pending.findIndex(item => item.estimate === estimate);
    return index < 0 ? undefined : this.pending.splice(index, 1)[0].reservation;
  }

  async recordSpend(actual: number, estimate = 0, model: string | null = null): Promise<void> {
    const reservation = this.take(estimate);
    if (reservation) reservation.finish(actual);
    else this.warnIfApproachingCap(this.providerSpend.recordSettled(actual, this.scope, model).total);
  }

  private warnIfApproachingCap(spent: number): void {
    if (!this.enabled) return;
    const date = new Date().toISOString().slice(0, 10);
    const cap = SafetyPolicy.maxDailySpendUsd;
    if (!(cap > 0) || this.warnedOn === date) return;
    if (spent < cap * BudgetVeto.WARN_AT) return;
    this.warnedOn = date;
    const remaining = Math.max(0, cap - spent);
    try {
      engineEvents.emit('status',
        `Daily budget ${Math.round((spent / cap) * 100)}% used `
        + `($${spent.toFixed(2)} of $${cap.toFixed(2)}, $${remaining.toFixed(2)} left). `
        + `Raise it with MAX_DAILY_SPEND or disable the cap with /governor off before starting long work.`);
    } catch { /* the warning is an observer — never let it break a turn */ }
  }

  async checkVeto(estimate: number): Promise<void> {
    const reservation = this.reserveProviderSpend(randomUUID(), estimate, 'direct');
    reservation.dispatch();
    this.pending.push({ estimate, reservation });
  }

  async releaseReservation(estimate: number): Promise<void> {
    this.take(estimate)?.finish(0);
  }

  async executeWithBudget<T>(estimate: number, action: () => Promise<{ actualCostUsd: number, result: T }>): Promise<T> {
    const reservation = this.reserveProviderSpend(randomUUID(), estimate, 'direct');
    try {
      reservation.dispatch();
      const { actualCostUsd, result } = await action();
      reservation.finish(actualCostUsd);
      return result;
    } catch (error) {
      reservation.finish(undefined, true);
      throw error;
    }
  }
}
