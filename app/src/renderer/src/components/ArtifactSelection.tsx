import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive } from 'lucide-react';
import { Button } from './ui/button';

export interface EditorArtifactSelection {
  content: string;
  language?: string;
  title: string;
  x: number;
  top: number;
  bottom: number;
  preferBelow: boolean;
}

interface Pick extends EditorArtifactSelection {
  source: 'editor' | 'text';
  key: string;
}

function textSelection(): EditorArtifactSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const element = (node: Node) => node instanceof Element ? node : node.parentElement;
  const start = element(range.startContainer);
  const end = element(range.endContainer);
  const scope = start?.closest('[data-artifact-text]');
  if (!scope || end?.closest('[data-artifact-text]') !== scope || start?.closest('button') || end?.closest('button')) return null;
  const content = selection.toString();
  const backward = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
  const focus = range.cloneRange();
  focus.collapse(backward);
  const rects = range.getClientRects();
  const tip = focus.getClientRects()[0] ?? rects[backward ? 0 : rects.length - 1];
  if (!tip) return null;
  const { top, bottom } = range.getBoundingClientRect();
  const code = start?.closest<HTMLElement>('pre[data-artifact-code]');
  const language = code && end?.closest('pre[data-artifact-code]') === code
    ? code.dataset.artifactCode || 'text' : undefined;
  return { content, language, title: language ? 'Code selection' : 'Text selection',
    x: backward ? tip.left : tip.right, top, bottom, preferBelow: !backward };
}

export function ArtifactSelection(): React.ReactElement | null {
  const [pick, setPick] = useState<Pick | null>(null);
  const [status, setStatus] = useState<{ key: string; error?: string } | null>(null);
  const action = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let selecting = false;
    let textChanged = false;
    let editorPick: EditorArtifactSelection | null = null;
    const update = (source: Pick['source'], next: EditorArtifactSelection | null) => {
      const valid = next?.content.trim() && new TextEncoder().encode(next.content).byteLength <= 192 * 1024;
      setPick(previous => {
        if (!next || !valid) return previous?.source === source ? null : previous;
        if (previous?.source === source && previous.content === next.content
          && previous.x === next.x && previous.top === next.top && previous.bottom === next.bottom
          && previous.preferBelow === next.preferBelow) return previous;
        return { ...next, source, key: crypto.randomUUID() };
      });
    };
    const selected = () => {
      if (selecting) textChanged = true;
      else update('text', textSelection());
    };
    const editor = (event: Event) => {
      const detail = (event as CustomEvent<EditorArtifactSelection | null>).detail;
      if (selecting) editorPick = detail;
      else update('editor', detail);
    };
    const clear = () => setPick(null);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-artifact-action]')) return;
      selecting = true;
      textChanged = false;
      editorPick = null;
      clear();
    };
    const release = () => {
      if (!selecting) return;
      selecting = false;
      if (editorPick) update('editor', editorPick);
      else if (textChanged) update('text', textSelection());
    };
    const cancel = () => { selecting = false; clear(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') clear(); };
    document.addEventListener('selectionchange', selected);
    window.addEventListener('bimax:editor-artifact-selection', editor);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('scroll', clear, true);
    window.addEventListener('resize', clear);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('selectionchange', selected);
      window.removeEventListener('bimax:editor-artifact-selection', editor);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('scroll', clear, true);
      window.removeEventListener('resize', clear);
      window.removeEventListener('keydown', key);
    };
  }, []);

  useLayoutEffect(() => {
    if (!pick || !action.current) return;
    const { width, height } = action.current.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    const bottomLimit = window.innerHeight - height - margin;
    const above = pick.top - height - gap;
    const below = pick.bottom + gap;
    const fitsAbove = above >= margin;
    const fitsBelow = below <= bottomLimit;
    const useBelow = fitsAbove === fitsBelow ? pick.preferBelow : fitsBelow;
    const top = Math.max(margin, Math.min(useBelow ? below : above, bottomLimit));
    const left = Math.max(margin, Math.min(pick.x - width / 2, window.innerWidth - width - margin));
    Object.assign(action.current.style, { left: `${left}px`, top: `${top}px` });
  }, [pick, status]);

  if (!pick) return null;
  const saving = status?.key === pick.key && !status.error;
  const error = status?.key === pick.key ? status.error : undefined;
  const save = () => {
    setStatus({ key: pick.key });
    window.dispatchEvent(new CustomEvent('bimax:keep-output', { detail: {
      ...pick, selection: true,
      complete: (failure?: string) => {
        if (failure) setStatus({ key: pick.key, error: failure });
        else {
          setPick(current => current?.key === pick.key ? null : current);
          window.getSelection()?.removeAllRanges();
        }
      },
    } }));
  };
  return createPortal(<div ref={action} data-artifact-action="" className="artifact-selection-action">
    <Button variant="default" size="sm" onPointerDown={event => event.preventDefault()} disabled={saving} onClick={save}>
      <Archive size={12} aria-hidden /> {saving ? 'Saving…' : error ? 'Retry artifact save' : 'Save as artifact'}
    </Button>
    {error && <span role="alert" className="sr-only">{error}</span>}
  </div>, document.body);
}
