import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RequestMsg } from '../protocol';
import { DiffView } from '../markdown';
import { approvalShortcut } from '../approval.keys';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Button } from './ui/button';

// Only the governor's single-choice grants. A diff, plan, or user question keeps its own presentation.
export function isActionPermission(req: RequestMsg): boolean {
  const options = req.options;
  return req.kind === 'prompt' && !req.isAsk && !req.isMulti && !req.masked
    && options[0] === 'Allow' && options.at(-1) === 'Deny'
    && (options.length === 2 || (options.length === 3 && options[1] === 'Allow for this task'));
}

export function quickApproval(req: RequestMsg): boolean {
  return isActionPermission(req) || (req.kind === 'diff' && !req.isMulti && !req.isAsk && !req.masked
    && req.options.length === 2 && req.options[0] === 'Approve' && req.options[1] === 'Reject');
}

export function ApprovalPrompt({ req, onReply, onDetails }: {
  req: RequestMsg;
  onReply: (id: number, value: string) => void;
  onDetails: () => void;
}): React.ReactElement {
  const [collapsed, setCollapsed] = useState(false);
  const popup = useRef<HTMLElement>(null);
  const pending = useRef<HTMLButtonElement>(null);
  const followFocus = useRef(false);
  const dismiss = (): void => {
    followFocus.current = true;
    setCollapsed(true);
  };
  useLayoutEffect(() => {
    if (followFocus.current) {
      (collapsed ? pending : popup).current?.focus({ preventScroll: true });
      followFocus.current = false;
    }
    if (collapsed) return undefined;
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    };
    const outside = (event: PointerEvent): void => {
      if (popup.current && !popup.current.contains(event.target as Node)) setCollapsed(true);
    };
    window.addEventListener('keydown', escape, true);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', escape, true);
      document.removeEventListener('pointerdown', outside);
    };
  }, [collapsed]);
  if (collapsed) return <button ref={pending} type="button" className="approval-pending mb-2 cursor-pointer rounded-full border border-amber/40 bg-raise px-3 py-1 text-xs text-amber hover:bg-hover"
    onClick={() => { followFocus.current = true; setCollapsed(false); }}>Approval pending</button>;

  return <section ref={popup} tabIndex={-1} aria-label="Approval required" className="approval-prompt mb-2 rounded-xl border border-amber/35 bg-raise p-3 text-sm shadow-lg">
    <div className="flex items-start gap-3">
      <h2 className="min-w-0 flex-1 font-medium whitespace-pre-wrap [overflow-wrap:anywhere]">{req.question}</h2>
      <button type="button" aria-label="Dismiss approval" className="size-6 shrink-0 cursor-pointer rounded-md text-dim hover:bg-hover hover:text-ink" onClick={dismiss}>×</button>
    </div>
    {req.body && <pre className="mt-2 max-h-24 overflow-auto rounded-lg bg-well p-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{req.body}</pre>}
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button variant="accent" onClick={() => onReply(req.id, req.options[0])}>Approve</Button>
      <Button onClick={() => onReply(req.id, req.options[req.options.length - 1])}>Deny</Button>
      <button type="button" className="ml-auto min-h-6 cursor-pointer rounded-md px-1 text-xs text-dim hover:text-ink"
        onClick={() => { setCollapsed(true); onDetails(); }}>View details</button>
    </div>
  </section>;
}

/**
 * The GlobalPrompter round-trip: a governor veto, diff approval, or free-form ask. A locked
 * Radix dialog (focus-trapped, no Esc/overlay dismissal) — the engine is blocked awaiting the
 * reply, so the modal must be answered, not dismissed.
 */
export function RequestModal({
  req, onReply, inline = false,
}: {
  req: RequestMsg;
  onReply: (id: number, value: string) => void;
  inline?: boolean;
}): React.ReactElement {
  const [text, setText] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!inline) return undefined;
    const section = sectionRef.current;
    const focus = (): void => {
      section?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: 'nearest' });
    };
    focus();
    // A docked pane can still be hidden until its first layout. Retry only
    // if focus hasn't already moved to an interactive control.
    const frame = requestAnimationFrame(() => { if (document.activeElement === document.body) focus(); });
    return () => cancelAnimationFrame(frame);
  }, [inline, req.id]);

  useEffect(() => {
    setText('');
    setChecked(new Set());
    inputRef.current?.focus();
  }, [req.id]);

  // ⌘↩ takes the highlighted first choice and Esc the deny choice — only on prompts that have one.
  useEffect(() => {
    if (inline) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      const pick = approvalShortcut(e, req);
      if (pick) { e.preventDefault(); e.stopPropagation(); onReply(req.id, pick); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [inline, req, onReply]);

  const permission = isActionPermission(req);
  const freeForm = req.kind === 'input' || (req.isAsk && req.options.length === 0);

  const choices = (
    <>
        {req.kind === 'diff' && req.body ? <DiffView diff={req.body} /> : null}
        {req.kind !== 'diff' && req.body ? (
          <pre className="mb-3.5 max-h-[40vh] overflow-auto rounded-lg border border-line bg-well px-3 py-2.5 font-mono text-xs leading-normal whitespace-pre-wrap [overflow-wrap:anywhere]">{req.body}</pre>
        ) : null}

        {freeForm ? (
          <form
            className="flex gap-2"
            onSubmit={(e) => { e.preventDefault(); onReply(req.id, text); }}
          >
            <input
              ref={inputRef}
              type={req.masked ? 'password' : 'text'}
              value={text}
              placeholder={req.masked ? '••••••••' : 'Type your answer…'}
              onChange={(e) => setText(e.target.value)}
              className="flex-1 rounded-lg border border-line bg-bg px-3 py-2 outline-none placeholder:text-faint focus:border-ember/55"
            />
            <Button type="submit" variant="accent">Send</Button>
          </form>
        ) : req.isMulti ? (
          <>
            <div className="mb-3 flex flex-col gap-1">
              {req.options.map((o) => (
                <label key={o} className="flex cursor-pointer items-center gap-2 px-0.5 py-1 accent-ember">
                  <input
                    type="checkbox"
                    checked={checked.has(o)}
                    onChange={(e) => {
                      const next = new Set(checked);
                      if (e.target.checked) next.add(o);
                      else next.delete(o);
                      setChecked(next);
                    }}
                  />
                  {o}
                </label>
              ))}
            </div>
            <Button variant="accent" onClick={() => onReply(req.id, [...checked].join(', '))}>
              Confirm
            </Button>
          </>
        ) : (
          <div className={permission ? 'flex flex-wrap gap-2' : 'flex flex-col gap-2'}>
            {req.options.map((o, i) => (
              <Button
                key={o + i}
                variant="outline"
                className={`h-auto justify-start whitespace-normal text-left ${i === 0 ? 'border-ember/60' : ''}`}
                onClick={() => onReply(req.id, o)}
              >
                {permission && o === 'Allow' ? 'Allow once' : o}
              </Button>
            ))}
          </div>
        )}
    </>
  );
  const heading = 'mb-3 leading-normal font-semibold whitespace-pre-wrap [overflow-wrap:anywhere]';
  return inline
    ? <section tabIndex={-1} ref={sectionRef} aria-label="Approval required" className="mb-3 min-w-0 rounded-xl border border-amber/35 bg-raise p-3">
      <h2 className={heading}>{req.question}</h2>
      {choices}
    </section>
    : <Dialog open>
      <DialogContent locked aria-describedby={undefined}>
        <DialogTitle className={heading}>{req.question}</DialogTitle>
        {choices}
      </DialogContent>
    </Dialog>;
}
