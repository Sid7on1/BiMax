// Renderer-only jitter buffer. Integrating each packet over a one-second
// window is a moving average of the received character count. Bursts
// overlap, the backlog has a deadline, and no packet contents are retained.
const OPENING_MS = 850;
const WINDOW_MS = 1_000;
const LEAD_MS = 450;

export class StreamPlayout {
  private first = -Infinity;
  private total = 0;
  private pending: { start: number; end: number; size: number }[] = [];

  receive(length: number, now: number) {
    if (length < this.total) this.flush(0);
    if (length === this.total) return;
    if (!this.total) this.first = now;
    // Resume quickly after a long silence. Don't accumulate frames in a
    // background window, where requestAnimationFrame can be suspended.
    this.expire(now);
    const start = Math.max(this.first + OPENING_MS, now + LEAD_MS);
    const end = now + LEAD_MS + WINDOW_MS;
    const last = this.pending.at(-1);
    if (last && end - last.end < 12) last.size += length - this.total;
    else this.pending.push({ start, end, size: length - this.total });
    this.total = length;
  }

  private expire(now: number) {
    while (this.pending.length && this.pending[0].end <= now) this.pending.shift();
  }

  flush(length: number) {
    this.pending.length = 0;
    this.total = length;
  }

  visible(now: number) {
    this.expire(now);
    let remaining = 0;
    for (const part of this.pending) {
      remaining += part.size * Math.min(1, (part.end - now) / (part.end - part.start));
    }
    return this.total - Math.floor(remaining);
  }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function visibleStreamEnd(text: string, end: number): number {
  if (end <= 0) return 0;
  if (end >= text.length) return /[\uD800-\uDBFF]$/.test(text) ? text.length - 1 : text.length;
  // Fast path for prose. Snap to the end of a grapheme for joined scripts.
  if (text.charCodeAt(end) < 128 && text.charCodeAt(end - 1) < 128) return end;
  const part = graphemes.segment(text).containing(end - 1);
  return part ? part.index + part.segment.length : end;
}
