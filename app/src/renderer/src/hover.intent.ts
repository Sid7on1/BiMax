/**
 * Give the pointer time to cross from the window edge, over the rail, and into the sidebar.
 * Entering an open surface cancels a pending close.
 */
export const HOVER_CLOSE_DELAY_MS = 120;

export interface HoverIntent {
  /** The pointer is on the trigger or the surface. Opens now, and cancels a pending close. */
  enter(): void;
  /** The pointer left. Closes after the delay unless something enters first. */
  leave(delayMs?: number): void;
  /** Close now — a click that pins, Escape, focus leaving. */
  close(): void;
  /** Stop any pending timer (unmount). */
  dispose(): void;
}

export function createHoverIntent(onChange: (open: boolean) => void, closeDelayMs = HOVER_CLOSE_DELAY_MS): HoverIntent {
  let open = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const set = (next: boolean): void => {
    if (open === next) return;
    open = next;
    onChange(next);
  };
  return {
    enter() { cancel(); set(true); },
    leave(delayMs = closeDelayMs) {
      cancel();
      timer = setTimeout(() => { timer = undefined; set(false); }, delayMs);
    },
    close() { cancel(); set(false); },
    dispose: cancel,
  };
}
