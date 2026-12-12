import React, { useEffect, useRef, useState } from 'react';
import { Trigger as DialogTrigger } from '@radix-ui/react-dialog';
import type { HandoffPreview } from '../../../shared/isolated.handoff';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';

export function IsolatedHandoff({ threadId }: { threadId: string }): React.ReactElement | null {
  const api = window.bimax?.isolatedHandoff;
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<HandoffPreview>();
  const [pending, setPending] = useState<'preview' | 'apply'>();
  const [error, setError] = useState('');
  const [applied, setApplied] = useState<number>();
  const latest = useRef(0);
  const token = useRef<string>();
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => () => {
    latest.current++;
    if (token.current) void api?.discard(token.current).catch(() => undefined);
  }, [api]);

  if (!api) return null;

  async function load(): Promise<void> {
    const request = ++latest.current;
    setError('');
    setPreview(undefined);
    setApplied(undefined);
    setPending('preview');
    try {
      const result = await api!.preview(threadId);
      if (request !== latest.current) {
        if (result.ok) void api!.discard(result.value.id).catch(() => undefined);
        return;
      }
      if (result.ok) {
        token.current = result.value.id;
        setPreview(result.value);
      } else setError(result.error);
    } catch {
      if (request === latest.current) setError('Bimax could not open the handoff preview.');
    } finally {
      if (request === latest.current) setPending(undefined);
    }
  }

  function changeOpen(next: boolean): void {
    if (pending === 'apply') return;
    setOpen(next);
    if (next) { void load(); return; }
    latest.current++;
    if (token.current) void api!.discard(token.current).catch(() => undefined);
    token.current = undefined;
    setPending(undefined);
  }

  async function approve(): Promise<void> {
    if (!preview || pending) return;
    const request = latest.current;
    setPending('apply');
    setError('');
    const id = preview.id;
    token.current = undefined;
    try {
      const result = await api!.apply(id);
      if (request !== latest.current) return;
      if (result.ok) setApplied(result.value);
      else setError(result.error);
    } catch {
      if (request === latest.current) setError('Bimax could not confirm the handoff. Check the source checkout.');
    } finally {
      if (request === latest.current) {
        setPending(undefined);
        setPreview(undefined);
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild><Button variant="outline" size="sm">Review handoff</Button></DialogTrigger>
      <DialogContent locked={pending === 'apply'} className="flex flex-col gap-3 overflow-hidden"
        onOpenAutoFocus={event => { event.preventDefault(); cancel.current?.focus(); }}>
        <header>
          <DialogTitle className="text-base font-semibold">Review handoff</DialogTitle>
          <DialogDescription className="mt-1 text-xs text-dim">
            Apply the reviewed diff to the source working tree. Changes will be left unstaged.
          </DialogDescription>
        </header>
        {pending === 'preview' && <p role="status" className="text-xs text-dim">Checking both checkouts…</p>}
        {error && <p role="alert" className="text-xs text-rust">{error}</p>}
        {applied !== undefined && <p role="status" className="text-xs text-moss">
          Applied {applied} {applied === 1 ? 'file' : 'files'} to the source working tree.
        </p>}
        {preview && (
          <>
            <div className="min-w-0 text-xs">
              <p className="font-medium">{preview.branch}</p>
              <p className="break-all text-dim">{preview.source}</p>
            </div>
            <div tabIndex={0} aria-label="Diff preview" className="min-h-0 shrink overflow-y-auto rounded-lg border border-line bg-well focus-visible:outline-2 focus-visible:outline-ember">
              {preview.files.map(file => (
                <section key={file.path} className="border-b border-line last:border-0">
                  <h3 className="break-all bg-raise px-3 py-2 text-xs font-medium">{file.action} <code>{file.path}</code> {file.mode}</h3>
                  {file.diff ? <pre className="overflow-x-auto px-3 py-2 text-[11px] leading-relaxed">{file.diff.split('\n').map((line, index) => (
                    <span key={index} className={line.startsWith('+') ? 'text-moss' : line.startsWith('-') ? 'text-rust' : undefined}>{line}{'\n'}</span>
                  ))}</pre> : <p className="px-3 py-2 text-xs text-dim">{file.mode ? 'Executable permission changes' : 'Empty file'}</p>}
                </section>
              ))}
            </div>
          </>
        )}
        <footer className="flex shrink-0 flex-wrap justify-end gap-2">
          <Button ref={cancel} variant="ghost" size="sm" disabled={pending === 'apply'} onClick={() => changeOpen(false)}>
            {applied !== undefined ? 'Done' : 'Cancel'}
          </Button>
          {error && <Button size="sm" onClick={() => void load()}>Refresh diff</Button>}
          {preview && <Button variant="accent" size="sm" disabled={!!pending} onClick={() => void approve()}>
            {pending === 'apply' ? 'Applying…' : 'Approve and apply'}
          </Button>}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
