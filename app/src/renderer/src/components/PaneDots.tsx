import React, { useLayoutEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from './ui/motion';

interface PanePage<Id extends string> {
  id: Id;
  label: string;
  attention?: boolean;
}

export function PaneDots<Id extends string>({ label, pages, current, onSelect, contentRef, onDragChange }: {
  label: string;
  pages: readonly PanePage<Id>[];
  current?: Id;
  onSelect: (id: Id) => void;
  contentRef: React.RefObject<HTMLDivElement>;
  onDragChange?: (dragging: boolean) => void;
}): React.ReactElement | null {
  const previous = useRef(current);
  const animation = useRef<Animation>();
  const drag = useRef<{ pointer: number; index: number; centers: number[] }>();
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    if (current === previous.current) return;
    const from = pages.findIndex(page => page.id === previous.current);
    const to = pages.findIndex(page => page.id === current);
    previous.current = current;
    animation.current?.cancel();
    if (from < 0 || to < 0 || prefersReducedMotion()) return;
    const offset = to > from ? 22 : -22;
    animation.current = contentRef.current?.animate(
      [{ transform: `translateX(${offset}px)`, opacity: 0.76 }, { transform: 'translateX(0)', opacity: 1 }],
      { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    );
  }, [contentRef, current, pages]);
  useLayoutEffect(() => () => animation.current?.cancel(), []);

  const follow = (event: React.PointerEvent<HTMLDivElement>): void => {
    const gesture = drag.current;
    if (gesture?.pointer !== event.pointerId) return;
    // Between centers, the nearer page wins. Past either end the edge page stays selected.
    const boundary = gesture.centers.findIndex((center, index, centers) =>
      index + 1 < centers.length && event.clientX < (center + centers[index + 1]) / 2);
    const next = boundary === -1 ? gesture.centers.length - 1 : boundary;
    if (next === gesture.index) return;
    const page = pages[next];
    if (!page) return;
    gesture.index = next;
    onSelect(page.id);
  };

  const finish = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = undefined;
    setDragging(false);
    onDragChange?.(false);
  };

  if (pages.length < 2) return null;
  return <div role="group" aria-label={label} className="pane-dots" data-dragging={dragging ? '' : undefined}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>('button[data-pane-page]');
      const index = pages.findIndex(page => page.id === button?.dataset.panePage);
      if (index < 0) return;
      const centers = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-pane-page]'), dot => {
        const rect = dot.getBoundingClientRect();
        return rect.left + rect.width / 2;
      });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, index, centers };
      setDragging(true);
      onDragChange?.(true);
      if (pages[index].id !== current) onSelect(pages[index].id);
    }}
    onPointerMove={follow}
    onPointerUp={event => { follow(event); finish(event); }}
    onPointerCancel={finish}
    onLostPointerCapture={finish}
  >
    {pages.map(page => <button type="button" key={page.id} aria-label={page.label}
      aria-description={page.attention ? 'Needs attention' : undefined}
      aria-pressed={page.id === current} data-attention={page.attention || undefined}
      data-pane-page={page.id}
      onClick={event => { if (event.detail === 0) onSelect(page.id); }}>
      <span className="pane-dot" aria-hidden />
      <span className="pane-dot-label" aria-hidden>{page.label}{page.attention ? ' · Needs attention' : ''}</span>
    </button>)}
  </div>;
}
