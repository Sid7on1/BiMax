/** Maximum retained stdout or stderr from a foreground shell command. */
export const MAX_COMMAND_OUTPUT_CHARS = 50_000;

/** Keep the first diagnostics and the runner's final summary. Verification uses the original output. */
export function commandPreview(text: string): string {
  if (text.length <= MAX_COMMAND_OUTPUT_CHARS) return text;
  const marker = '\n...[truncated middle]...\n';
  const head = Math.floor(MAX_COMMAND_OUTPUT_CHARS * 0.6);
  const tail = MAX_COMMAND_OUTPUT_CHARS - head - marker.length;
  return text.slice(0, head) + marker + text.slice(-tail);
}
