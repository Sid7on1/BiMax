import React, { useState } from 'react';
import { REFLEX_OPTIONS, type ChoiceRequest } from '../../../shared/reflex.choices';

export function ReflexChoices(): React.ReactElement {
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState('');
  const [consent, setConsent] = useState(false);
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  async function submit(req: ChoiceRequest) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await window.bimax.reflexChoices(req);
      if (result.error) { setMessage(result.error); return; }
      setCount(result.count);
      if (req.action !== 'count') {
        setMessage(req.action === 'clear' ? 'Saved examples cleared.' : 'Example saved on this Mac.');
        setQuery(''); setChoice(''); setConsent(false); setClear(false);
      }
    } catch { setMessage('Local choices unavailable.'); }
    finally { setBusy(false); }
  }
  return <details className="settings-disclosure" onToggle={e => {
    if (e.currentTarget.open && count === null) void submit({ action: 'count' });
  }}>
    <summary>Reflex Lab · Tool choices</summary>
    <div className="flex flex-col gap-3 p-4 text-xs text-ink">
      <p>Contribute a single request and the tool you would use first. Only examples you save here are collected. Leave out personal or project details.</p>
      <label>Example request
        <input className="mt-1 block w-full rounded-lg border border-line bg-well p-2" autoComplete="off" maxLength={180}
          value={query} disabled={busy} placeholder="Describe one task" onChange={e => { setQuery(e.target.value); setConsent(false); }} />
      </label>
      <label>First choice
        <select className="mt-1 block w-full rounded-lg border border-line bg-well p-2" value={choice} disabled={busy}
          onChange={e => { setChoice(e.target.value); setConsent(false); }}>
          <option value="">Choose one</option>
          {REFLEX_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <label><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)} /> Use this example for local Reflex training on this Mac.</label>
      <p className="text-dim">Stored in ~/.bimax-reflex/choices-v1.json. The same request updates its previous choice. No tool runs. Clearing examples does not change previously trained weights.</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="rounded-lg border border-line px-3 py-2 disabled:opacity-50"
          disabled={!consent || !choice || query.trim().length < 4 || busy}
          onClick={() => void submit({ action: 'save', query, choice, consent: true })}>Save example</button>
        <span>{count === null ? '—' : count} saved</span>
        {!!count && <button type="button" disabled={busy} onClick={() => clear ? void submit({ action: 'clear', confirmed: true }) : setClear(true)}>
          {clear ? 'Confirm clearing all examples' : 'Clear examples'}</button>}
        {clear && <button type="button" disabled={busy} onClick={() => setClear(false)}>Cancel</button>}
      </div>
      <span role="status">{message}</span>
    </div>
  </details>;
}
