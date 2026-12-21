import { useLayoutEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from './components/ui/motion';
import { sidebarTiming } from './sidebar.motion';

type Pane = 'sidebar' | 'inspector';
interface LayoutHandle {
  getLayout(): Record<string, number>;
  setLayout(layout: Record<string, number>): unknown;
}

const opposite: Record<Pane, Pane> = { sidebar: 'inspector', inspector: 'sidebar' };

export function panelTrackWidth(group: HTMLElement): number {
  const separators = [...group.children]
    .filter(child => child.hasAttribute('data-separator'))
    .reduce((sum, child) => sum + child.getBoundingClientRect().width, 0);
  return group.getBoundingClientRect().width - separators;
}

function panelOf(group: HTMLElement, pane: Pane): HTMLElement | null {
  return group.querySelector<HTMLElement>(`[data-panel][id="${pane}"]`);
}

export function layoutWidth(group: HTMLElement, handle: LayoutHandle | null, pane: Pane): number | null {
  let layout: Record<string, number> | undefined;
  // A just-mounted pane can be painted before its group has registered the panel's layout.
  try { layout = handle?.getLayout(); } catch { return null; }
  if (!layout || layout[pane] === undefined) return null;
  return layout[pane] * panelTrackWidth(group) / 100;
}

function release(group: HTMLElement, pane: Pane): void {
  group.removeAttribute(`data-flight-${pane}`);
  group.style.removeProperty(`--flight-${pane}`);
  group.style.removeProperty(`--flight-start-${pane}`);
  group.style.removeProperty(`--hold-${opposite[pane]}`);
}

/**
 * Move the real pane's layout edge. Its contents stay at the open width and are clipped by
 * that edge, so a separate glass surface or observer cannot retarget the slide mid-frame.
 */
export function slidePane(
  group: HTMLElement, handle: LayoutHandle | null, pane: Pane, open: boolean, defaultWidth: number,
  reducedMotion: boolean, onClosed: () => void,
): () => void {
  const panel = panelOf(group, pane);
  if (!panel) return () => {};
  const content = panel.querySelector<HTMLElement>('.docked-pane');
  if (content) content.inert = !open;
  const flag = `data-flight-${pane}`;
  const widthProperty = `--flight-${pane}`;
  const contentProperty = `--flight-start-${pane}`;
  const other = opposite[pane];
  const reversing = group.hasAttribute(flag);
  const from = open && !reversing ? 0 : panel.getBoundingClientRect().width;
  const previousContentWidth = reversing ? parseFloat(group.style.getPropertyValue(contentProperty)) : from;
  const contentWidth = previousContentWidth || defaultWidth;
  const otherPanel = panelOf(group, other);
  if (reducedMotion && open) {
    release(group, pane);
    return () => {};
  }

  group.style.setProperty(contentProperty, `${contentWidth}px`);
  if (otherPanel) group.style.setProperty(`--hold-${other}`, `${otherPanel.getBoundingClientRect().width}px`);
  group.style.setProperty(widthProperty, `${reducedMotion ? 0 : from}px`);
  group.setAttribute(flag, '');
  if (reducedMotion) {
    onClosed();
    return () => {};
  }

  const timing = open ? sidebarTiming.open : sidebarTiming.close;
  let firstFrame: number | undefined;
  let target = 0;
  let frame = requestAnimationFrame(function step(now) {
    if (firstFrame === undefined) {
      firstFrame = now;
      if (open) {
        target = layoutWidth(group, handle, pane) ?? defaultWidth;
        group.style.setProperty(contentProperty, `${target}px`);
        const otherWidth = layoutWidth(group, handle, other);
        if (otherWidth !== null) group.style.setProperty(`--hold-${other}`, `${otherWidth}px`);
      }
    }

    const progress = Math.min(1, (now - firstFrame) / timing.durationMs);
    const width = from + (target - from) * timing.ease(progress);
    group.style.setProperty(widthProperty, `${Math.max(0, width)}px`);
    if (progress < 1) {
      frame = requestAnimationFrame(step);
      return;
    }
    // Let the browser paint the exact endpoint before handing sizing back to
    // the layout. A skipped frame must not unmount a still-visible pane.
    frame = requestAnimationFrame(() => {
      if (!open) {
        onClosed();
        return;
      }
      if (group.hasAttribute(`data-flight-${other}`)) group.style.setProperty(`--hold-${pane}`, `${target}px`);
      release(group, pane);
    });
  });
  return () => cancelAnimationFrame(frame);
}

export function useDockedPane(
  groupRef: RefObject<HTMLDivElement | null>, layoutRef: RefObject<LayoutHandle | null>,
  pane: Pane, open: boolean, present: boolean, defaultWidth: number, setMounted: (mounted: boolean) => void,
): void {
  const nextDefault = useRef(defaultWidth);
  nextDefault.current = defaultWidth;
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    if (!present) {
      release(group, pane);
      return;
    }
    return slidePane(group, layoutRef.current, pane, open, nextDefault.current, prefersReducedMotion(), () => setMounted(false));
  }, [groupRef, layoutRef, pane, open, present, setMounted]);
}
