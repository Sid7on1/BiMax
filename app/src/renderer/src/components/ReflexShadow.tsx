import React, { useEffect, useState } from 'react';
import type { ShadowReply, FeedbackRequest } from '../../../shared/reflex.shadow';

export function ReflexShadow(): React.ReactElement | null {
  const [enabled, setEnabled] = useState(false);
  const [query, setQuery] = useState('');
  const [trial, setTrial] = useState<ShadowReply>();
  const [choice, setChoice] = useState('');
  const [message, setMessage] = useState('');
  const [count, setCount] = useState(0);
  const [consent, setConsent] = useState(false);
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const generation = React.useRef(0);
  function reset() {
    generation.current++;
    setTrial(undefined); setChoice(''); setQuery(''); setConsent(false); setClear(false); setMessage(''); setBusy(false);
    void window.bimax.reflexShadow({ action: 'discard' }).catch(() => {});
  }
  useEffect(() => {
    let live = true;
    if (!window.bimax?.reflexShadow) return;
    void window.bimax.reflexShadow({ action: 'status' }).then(r => {
      if (live) { setEnabled(r.enabled); setCount(r.count ?? 0); }
    }).catch(() => {});
    window.addEventListener('blur', reset);
    return () => {
      live = false; generation.current++;
      window.removeEventListener('blur', reset);
      void window.bimax.reflexShadow({ action: 'discard' }).catch(() => {});
    };
  }, []);
  if (!enabled) return null;
  async function submit(request: FeedbackRequest) {
    if (busy) return;
    const seq = ++generation.current;
    setBusy(true); setMessage('');
    try {
      const result = await window.bimax.reflexShadow(request);
      if (seq !== generation.current) return;
      if (result.message || !result.enabled) { setMessage(result.message ?? 'Observer off.'); return; }
      if (result.count !== undefined) setCount(result.count);
      if (result.id) setTrial(result);
      else {
        reset();
        setMessage(request.action === 'clear' ? 'Saved examples cleared.' : 'Saved locally · ' + result.outcome);
      }
    } catch { if (seq === generation.current) setMessage('Observer unavailable.'); }
    finally { if (seq === generation.current) setBusy(false); }
  }
  const field = 'w-full rounded-md border border-line bg-well p-2 text-xs text-ink';
  return <details className="reflex-shadow shrink-0 overflow-auto border-t border-line p-3 text-xs text-ink"
    style={{maxHeight:'52%'}} onToggle={e=>{ if (!e.currentTarget.open) reset(); }}>
    <summary className="cursor-pointer font-medium">Reflex · Shadow mode</summary>
    <div className="mt-2 flex flex-col gap-2">
      <p className="text-dim">Check the visible Settings navigation on this Mac. Nothing is clicked. Leave out private details.</p>
      <input aria-label="Navigation request" placeholder="Describe one task" className={field} autoComplete="off"
        maxLength={140} disabled={busy || !!trial} value={query} onChange={e=>setQuery(e.target.value)} />
      {!trial && <button type="button" className={field} disabled={busy || query.trim().length<4}
        onClick={()=>void submit({action:'observe',query})}>Check visible controls</button>}
      {trial?.id && <>
        <label>Which control did you mean?
          <select className={field} aria-label="Intended control" value={choice} disabled={busy}
            onChange={e=>{setChoice(e.target.value);setConsent(false);}}>
            <option value="">Choose independently</option>
            {trial.labels?.map((label,i)=><option value={i} key={label}>{label}</option>)}
            <option value="none">No matching control</option>
            <option value="ambiguous">Ask for clarification</option>
          </select>
        </label>
        <label><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)} /> Save this request, labels, choice and result for local training.</label>
        <button type="button" className={field} disabled={busy || !choice || !consent}
          onClick={()=>void submit({action:'save', id:trial.id!, target:choice==='none'||choice==='ambiguous'?choice:Number(choice),consent:true})}>Save choice</button>
        <button type="button" onClick={reset} disabled={busy}>Discard</button>
      </>}
      <p role="status">{message}</p>
      <small>{count} saved locally</small>
      {!!count && <button type="button" disabled={busy} onClick={()=>clear ? void submit({action:'clear',confirmed:true}) : setClear(true)}>
        {clear ? 'Confirm clear saved choices' : 'Clear saved choices'}
      </button>}
    </div>
  </details>;
}
