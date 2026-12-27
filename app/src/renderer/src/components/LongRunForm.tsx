import React, { useState } from 'react';
import { GitBranch, Timer } from 'lucide-react';
import { MAX_SHIFT_USD, nightDeadline, shiftTime } from '../../../shared/shift.time';
import { Button } from './ui/button';

export function LongRunForm({ root, initialGoal, owner, cap = 0, onPendingChange, onClose }: {
  root: string;
  initialGoal: string;
  owner?: string;
  cap?: number;
  onPendingChange?: (pending: boolean) => void;
  onClose: () => void;
}): React.ReactElement {
  const [goal, setGoal] = useState(initialGoal);
  const [budget, setBudget] = useState(String(cap >= 1 ? Math.min(5, cap) : 5));
  const [duration, setDuration] = useState('8h');
  const [clock, setClock] = useState('07:00');
  const [keepImproving, setKeepImproving] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const until = duration === 'clock' ? clock : duration;
  const deadline = nightDeadline(until, Date.now());
  const dollars = Number(budget);
  const validBudget = dollars >= 1 && dollars <= MAX_SHIFT_USD && Number(dollars.toFixed(2)) === dollars;
  const valid = !!deadline && !!goal.trim() && goal.length <= 4000 && validBudget;
  async function start() {
    if (pending || !valid) return;
    setPending(true);
    onPendingChange?.(true);
    setError('');
    try {
      const result = await window.bimax.threads.nightStart(goal.trim(), dollars, until, owner, keepImproving);
      if (result.ok) onClose();
      else setError(result.error || 'Could not start this run.');
    } catch { setError('Could not start this run. Check the project and try again.'); }
    finally { setPending(false); onPendingChange?.(false); }
  }

  return (
    <form className="long-run" onSubmit={event => { event.preventDefault(); void start(); }}>
      <label>Goal
        <textarea autoFocus required maxLength={4000} rows={4} value={goal} disabled={pending}
          placeholder="Describe the result you want and how to check it." onChange={e => setGoal(e.target.value)} />
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex-1">Time limit
          <select value={duration} onChange={e => setDuration(e.target.value)} disabled={pending}>
            {[1, 2, 3, 4, 8, 12, 24, 48, 72, 120, 168].map(hours =>
              <option key={hours} value={hours + 'h'}>{hours < 24 ? hours + (hours === 1 ? ' hour' : ' hours') : hours / 24 + (hours === 24 ? ' day' : ' days')}</option>)}
            <option value="clock">Until a time…</option>
          </select>
        </label>
        {duration === 'clock' && <label>Local time<input type="time" value={clock} disabled={pending} onChange={e => setClock(e.target.value)} /></label>}
        <label className="w-32">Total budget ($)
          <input type="number" required min="1" max={MAX_SHIFT_USD} step="0.01" value={budget} disabled={pending}
            aria-invalid={!validBudget} onChange={e => setBudget(e.target.value)} />
        </label>
      </div>
      <label className="review-duration">
        <input type="checkbox" checked={keepImproving} disabled={pending} onChange={e => setKeepImproving(e.target.checked)} />
        Keep reviewing and improving after the first verified result
      </label>
      {!validBudget && <p role="alert">Enter $1 to ${MAX_SHIFT_USD} with up to two decimal places.</p>}
      <p className="flex items-center gap-2" aria-live="polite"><Timer size={14} aria-hidden />{deadline ? 'Ends by ' + shiftTime(deadline) : 'Choose a time in the next 16 hours.'}</p>
      <div className="long-run-details">
        <strong title={root}><GitBranch size={14} aria-hidden />{root.split('/').pop()} · Separate Git branch</strong>
        <p>Starts from the last commit. Checks run offline. Review before merging.</p>
        <p>{keepImproving ? 'Reviews stop at the limits or if progress stalls. Bimax may test new Node commands with disposable files.' : 'Stops on verification, budget limit or stalled progress.'} Quitting Bimax pauses the run.</p>
      </div>
      {validBudget && cap > 0 && dollars > cap && <p>The Mac’s daily limit of ${cap} may stop this run early.</p>}
      {goal.length > 4000 && <p role="alert">Shorten the goal to 4,000 characters.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button type="submit" size="sm" variant="accent" disabled={!valid || pending}>{pending ? 'Starting…' : 'Start long run'}</Button>
      </div>
    </form>
  );
}
