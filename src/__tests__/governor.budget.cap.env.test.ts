/**
 * The daily spend cap must be read LAZILY.
 *
 * `maxDailySpendUsd: parseFloat(process.env.MAX_DAILY_SPEND || '5.00')` as an object initializer
 * runs when the module is first imported, and imports are hoisted — so it ran before
 * `loadGlobalEnv()` at index.ts:20 had read ~/.breakglass/.env. The variable was always undefined
 * at that moment, the cap was always $5.00, and the veto's own advice ("raise it via
 * MAX_DAILY_SPEND") could not be followed through the documented file.
 *
 * Measured 2026-08-18: MAX_DAILY_SPEND=1000000 written to .env, engine started AFTER the write,
 * governor still loaded "$5.07 / $5.00" and vetoed the turn.
 */
import { SafetyPolicy } from '../governor/policy.engine';
import { BudgetVeto } from '../governor/budget.veto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const original = process.env.MAX_DAILY_SPEND;
afterEach(() => {
  if (original === undefined) delete process.env.MAX_DAILY_SPEND;
  else process.env.MAX_DAILY_SPEND = original;
  // Clear any policy.json-style override left by a test.
  SafetyPolicy.maxDailySpendUsd = undefined as unknown as number;
});

describe('daily spend cap', () => {
  it('reflects an env var set AFTER this module was imported', () => {
    process.env.MAX_DAILY_SPEND = '1000000';
    expect(SafetyPolicy.maxDailySpendUsd).toBe(1_000_000);
  });

  it('falls back to $5.00 when unset', () => {
    delete process.env.MAX_DAILY_SPEND;
    expect(SafetyPolicy.maxDailySpendUsd).toBe(5.00);
  });

  it('falls back to $5.00 rather than NaN on unparseable input', () => {
    process.env.MAX_DAILY_SPEND = 'lots';
    expect(SafetyPolicy.maxDailySpendUsd).toBe(5.00);
  });

  it('still lets policy.json override the environment', () => {
    process.env.MAX_DAILY_SPEND = '1000000';
    SafetyPolicy.maxDailySpendUsd = 12.5;
    expect(SafetyPolicy.maxDailySpendUsd).toBe(12.5);
  });

  it('a raised cap no longer vetoes the spend that blocked the live run', () => {
    process.env.MAX_DAILY_SPEND = '1000000';
    expect(5.07 > SafetyPolicy.maxDailySpendUsd).toBe(false);
  });

  it('zero disables the daily ceiling while continuing to record actual spending', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bimax-budget-zero-'));
    const prevState = process.env.BIMAX_STATE_DIR;
    const prevLedger = process.env.BIMAX_SPEND_LEDGER_PATH;
    process.env.BIMAX_STATE_DIR = directory;
    delete process.env.BIMAX_SPEND_LEDGER_PATH;
    try {
      process.env.MAX_DAILY_SPEND = '0';
      const budget = new BudgetVeto();
      await budget.checkVeto(0.25);
      await budget.releaseReservation(0.25);
      await expect(budget.executeWithBudget(0.25, async () => ({ actualCostUsd: 0.2, result: 'ok' })))
        .resolves.toBe('ok');
      const recorded = JSON.parse(readFileSync(path.join(directory, '.breakglass', 'credits', 'provider-spend.json'), 'utf8'));
      expect(recorded.total).toBe(0.2);

      process.env.MAX_DAILY_SPEND = '0.3';
      await budget.checkVeto(0.05);
      await expect(budget.checkVeto(0.1)).rejects.toThrow('Daily budget');
      await expect(budget.executeWithBudget(0.1, async () => ({ actualCostUsd: 0.1, result: 'ok' })))
        .rejects.toThrow('Daily budget');
    } finally {
      if (prevState === undefined) delete process.env.BIMAX_STATE_DIR;
      else process.env.BIMAX_STATE_DIR = prevState;
      if (prevLedger === undefined) delete process.env.BIMAX_SPEND_LEDGER_PATH;
      else process.env.BIMAX_SPEND_LEDGER_PATH = prevLedger;
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

test('Mac threads opt in to spending limits and never waive an explicit cap on a full disk', async () => {
  const { SpendLedger } = await import('../governor/spend.ledger');
  const reserve = jest.spyOn(SpendLedger.prototype, 'reserve').mockImplementation(() => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  const saved = { ...process.env };
  try {
    process.env.BIMAX_THREAD_ROOT = process.cwd();
    delete process.env.MAX_DAILY_SPEND;
    delete process.env.BIMAX_SPEND_SCOPE_CAP;
    const budget = new BudgetVeto();
    expect(SafetyPolicy.maxDailySpendUsd).toBe(0);
    expect(() => budget.reserveProviderSpend('free', 0, 'fixture').dispatch()).not.toThrow();
    process.env.MAX_DAILY_SPEND = '500';
    expect(() => budget.reserveProviderSpend('capped', 0, 'fixture')).toThrow(/spend ledger/);
    delete process.env.MAX_DAILY_SPEND;
    process.env.BIMAX_SPEND_SCOPE_CAP = '10';
    expect(() => budget.reserveProviderSpend('task', 0, 'fixture')).toThrow(/spend ledger/);
  } finally {
    for (const key of ['BIMAX_THREAD_ROOT', 'MAX_DAILY_SPEND', 'BIMAX_SPEND_SCOPE_CAP']) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    reserve.mockRestore();
  }
});
