import type { CSSProperties } from 'react';
import { easingFunction } from './components/ui/motion';

const open = { durationMs: 200, curve: 'cubic-bezier(.24, .72, .3, 1)' };
const close = { durationMs: 180, curve: 'cubic-bezier(.4, 0, .65, .96)' };

export const sidebarTiming = {
  open: { durationMs: open.durationMs, ease: easingFunction(open.curve) },
  close: { durationMs: close.durationMs, ease: easingFunction(close.curve) },
};

export const sidebarTransitionStyle = {
  '--sidebar-open-duration': `${open.durationMs}ms`,
  '--sidebar-open-ease': open.curve,
  '--sidebar-close-duration': `${close.durationMs}ms`,
  '--sidebar-close-ease': close.curve,
} as CSSProperties;
