import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Gauge, KeyRound } from 'lucide-react';
import type { TokenUsageView } from '../../../shared/token.usage';
import { SeedPopover } from './ui/morph/MorphSurface';
import { useSeedRef } from './ui/morph/use-seed';

export const USAGE_BUTTON_ID = 'sidebar-usage';
const format = new Intl.NumberFormat();

export function UsagePopover({ onManageUsage, onManageProviders }: {
  onManageUsage: () => void;
  onManageProviders: () => void;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<TokenUsageView | null>();
  const seed = useSeedRef();
  const usageAction = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const moveFocus = useCallback(() => usageAction.current?.focus(), []);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setView(undefined);
    void window.bimax.tokenUsage.get()
      .then(value => { if (current) setView(value); })
      .catch(() => { if (current) setView(null); });
    return () => { current = false; };
  }, [open]);

  const dashboard = view?.dashboard;
  const used = dashboard ? dashboard.total.input + dashboard.total.output + dashboard.total.estimated : 0;
  const reserved = dashboard?.total.pending ?? 0;
  const cap = dashboard?.limits.daily ?? 0;
  const remaining = Math.max(0, cap - used - reserved);

  return <>
    <button type="button" id={USAGE_BUTTON_ID} ref={seed.ref} title="Usage & limits" aria-label="Usage & limits"
      aria-haspopup="dialog" aria-expanded={open} className="sidebar-rail-button sidebar-rail-settings no-drag"
      onClick={() => setOpen(value => !value)}>
      <Gauge size={17} aria-hidden />
    </button>
    <SeedPopover open={open} onClose={close} seed={seed} label="Usage on this Mac"
      width={288} launch="inPlace" fitHeight onSettled={moveFocus}>
      <div className="usage-popover">
        <header>
          <h2>Usage on this Mac</h2>
          {dashboard && <span>Today · UTC</span>}
        </header>
        {dashboard ? <>
          <p className="usage-popover-total"><strong>{format.format(used)}</strong> tokens used</p>
          <dl>
            <div><dt>Daily budget left</dt><dd>{cap ? format.format(remaining) : 'No daily cap'}</dd></div>
            {reserved > 0 && <div><dt>Reserved by active runs</dt><dd>{format.format(reserved)}</dd></div>}
          </dl>
          {cap > 0 && <meter min={0} max={cap} value={remaining} aria-label="Remaining local daily token budget" />}
        </> : <p role="status">{view === undefined ? 'Loading token usage…' : 'Token usage is unavailable.'}</p>}
        <footer>
          <button ref={usageAction} type="button" onClick={() => { close(); onManageUsage(); }}>
            <Gauge size={15} aria-hidden /> Manage usage <ArrowUpRight size={13} aria-hidden />
          </button>
          <button type="button" onClick={() => { close(); onManageProviders(); }}>
            <KeyRound size={15} aria-hidden /> Provider keys <ArrowUpRight size={13} aria-hidden />
          </button>
        </footer>
      </div>
    </SeedPopover>
  </>;
}
