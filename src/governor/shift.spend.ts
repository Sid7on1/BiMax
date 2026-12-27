// A shift has a new Thread ID and lasts at most seven days, inside the ledger's
// 30-day history. The same arithmetic drives admission and the desktop briefing.
interface Day {
  date: string;
  scopes?: Record<string, number>;
  uncertainScopes?: Record<string, number>;
}
interface Ledger extends Day {
  history?: Day[];
  uncertain?: { scopes?: Record<string, number> };
  reservations?: Record<string, { scope: string | null; usd: number }>;
}

export function shiftSpend(ledger: Ledger, scope: string, since = '') {
  const dollars = (value: number | undefined) => {
    if (value === undefined) return 0;
    if (!Number.isFinite(value) || value < 0) throw new Error('Invalid shift spend.');
    return value;
  };
  let confirmed = dollars(ledger.scopes?.[scope]);
  let held = dollars(ledger.uncertain?.scopes?.[scope]);
  for (const day of ledger.history ?? []) {
    if (day.date < since) continue;
    confirmed += dollars(day.scopes?.[scope]);
    held += dollars(day.uncertainScopes?.[scope]);
  }
  for (const request of Object.values(ledger.reservations ?? {})) {
    if (request.scope === scope) held += dollars(request.usd);
  }
  return { confirmed, held, total: confirmed + held };
}
