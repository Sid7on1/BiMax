// Elapsed durations are independent of local daylight-saving changes. A clock
// time keeps the existing overnight behavior.
export const MAX_SHIFT_HOURS = 7 * 24;
export const MAX_CLOCK_HOURS = 16;
export const MAX_SHIFT_USD = 100;

export function nightDeadline(text: string, now: number): number | null {
  const duration = /^([1-9]\d{0,2})h$/.exec(text.trim());
  if (duration) {
    const hours = Number(duration[1]);
    return hours <= MAX_SHIFT_HOURS ? now + hours * 3600_000 : null;
  }
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [hours, minutes] = [Number(match[1]), Number(match[2])];
  if (hours > 23 || minutes > 59) return null;
  const when = new Date(now);
  when.setHours(hours, minutes, 0, 0);
  if (when.getTime() <= now) when.setDate(when.getDate() + 1);
  return when.getTime() - now > MAX_CLOCK_HOURS * 3600_000 ? null : when.getTime();
}

export function shiftTime(at: number): string {
  return new Date(at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
