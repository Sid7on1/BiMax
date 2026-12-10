import React, { useEffect, useState } from 'react';
import type { TokenUsageView } from '../../../shared/token.usage';
import type { TokenRow, TokenTotal } from '../../../../../src/engine/api';

const activityNames: Record<string, string> = {
  conversation: 'Chat and tool rounds', support: 'Supporting model calls', worker: 'Delegated workers',
  embeddings: 'Memory embeddings', rerank: 'Search reranking',
};
const number = new Intl.NumberFormat();
const fmt = (value: number) => number.format(value);
const total = ({ input, output, estimated, pending }: TokenTotal) => input + output + estimated + pending;

function Breakdown({ title, rows, label }: { title: string; rows: TokenRow[]; label: (row: TokenRow) => string }) {
  if (!rows.length) return null;
  return <details className="settings-disclosure">
    <summary>{title}</summary>
    <div className="settings-usage-table p-3">
    <table className="w-full table-fixed text-xs" aria-label={title}>
      <thead className="text-dim"><tr>
        <th scope="col" className="w-1/2 pb-2 text-left font-normal">Name</th>
        <th scope="col" className="pb-2 text-right font-normal">Reported</th>
        <th scope="col" className="pb-2 text-right font-normal">Estimated</th>
        <th scope="col" className="pb-2 text-right font-normal">Reserved</th>
      </tr></thead>
      <tbody>{rows.map(row => <tr key={JSON.stringify([row.provider, row.key])} className="border-t border-line">
        <td className="py-2 pr-3 break-words text-ink">{label(row)}</td>
        <td className="text-right tabular-nums text-ink">{fmt(row.input + row.output)}</td>
        <td className="text-right tabular-nums text-dim">{fmt(row.estimated)}</td>
        <td className="text-right tabular-nums text-dim">{fmt(row.pending)}</td>
      </tr>)}</tbody>
    </table>
    </div>
  </details>;
}

export function TokenUsageSettings() {
  const [view, setView] = useState<TokenUsageView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState<{ daily: string; perRun: string }>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    let reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      const next = await window.bimax.tokenUsage.get().catch(() => null);
      reading = false;
      if (active) { setView(next); setLoaded(true); }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  if (!view) return <p className="settings-message" role="status">{loaded ? 'Token usage is currently unavailable.' : 'Loading token usage…'}</p>;
  const { dashboard, chatNames } = view;
  const totals = dashboard.total;
  const input = draft ?? { daily: String(dashboard.limits.daily), perRun: String(dashboard.limits.perRun) };

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    const ok = await window.bimax.tokenUsage.setLimits({ daily: Number(input.daily), perRun: Number(input.perRun) }).catch(() => false);
    if (ok) {
      const updated = await window.bimax.tokenUsage.get().catch(() => null);
      if (updated) { setView(updated); setDraft(undefined); }
    }
    setSaving(false);
    setMessage(ok ? 'Limits saved.' : 'Could not save the limits.');
  }

  return <div className="settings-stack">
    <section className="settings-panel p-4" aria-label="Today’s token usage">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">Today on this Mac</h3>
        <span className="text-xs text-dim">{dashboard.day} UTC</span>
      </div>
      <p className="mt-2 break-words text-2xl font-semibold tracking-tight text-ink tabular-nums">
        {fmt(total(totals))}{dashboard.limits.daily > 0 && <span className="text-sm font-normal text-dim"> / {fmt(dashboard.limits.daily)}</span>} tokens
      </p>
      {dashboard.limits.daily > 0 && <meter aria-label="Daily token allowance used" className="settings-usage-meter"
        min={0} max={dashboard.limits.daily} value={Math.min(total(totals), dashboard.limits.daily)} />}
      <dl className="settings-usage-counters mt-3 border-t border-line pt-3">
        {([['Input', totals.input], ['Output', totals.output], ['Estimated', totals.estimated], ['Reserved', totals.pending]] as const)
          .map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{fmt(count)}</dd></div>)}
      </dl>
      {(totals.cached > 0 || totals.reasoning > 0) && <p className="mt-1 text-xs text-dim">
        Includes {fmt(totals.cached)} cached input and {fmt(totals.reasoning)} reasoning tokens.
      </p>}
    </section>
    <form className="settings-panel p-4" aria-label="Token limits" onSubmit={save}>
      <h3 className="text-sm font-semibold text-ink">Token limits</h3>
      <p className="mt-1 text-xs leading-relaxed text-dim">Limits include tokens reserved before each request. Use 0 for no custom limit.</p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        {([['daily', 'Daily tokens for this Mac'], ['perRun', 'Tokens per run']] as const).map(([key, label]) => (
          <label key={key} className="flex min-w-0 flex-col gap-1.5 text-xs text-ink">
            {label}
            <input type="number" min={0} max={Number.MAX_SAFE_INTEGER} step={1} required disabled={saving} value={input[key]}
              onChange={event => { setDraft({ ...input, [key]: event.target.value }); setMessage(''); }}
              className="settings-input w-full" />
          </label>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button type="submit" disabled={saving || !draft} className="rounded-lg bg-ember px-3 py-1.5 text-xs font-medium text-bg disabled:opacity-50">Save limits</button>
        <span role="status" className="text-xs text-dim">{message}</span>
      </div>
    </form>
    <Breakdown title="By activity" rows={dashboard.activities} label={row => activityNames[row.key] ?? row.key} />
    <Breakdown title="Top models today" rows={dashboard.models} label={row => `${row.key} · ${row.provider ?? 'configured'}`} />
    <Breakdown title="Top chats today" rows={dashboard.chats} label={row => chatNames[row.key] || 'Background or closed chat'} />
    <Breakdown title="Recent runs in this chat" rows={dashboard.runs} label={row => {
      const run = dashboard.runs.find(entry => entry.key === row.key);
      return run ? new Date(run.startedAt).toLocaleString() : row.key;
    }} />
  </div>;
}
