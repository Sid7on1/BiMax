import { engineEvents } from './events';

export const PROVIDER_INTERRUPTED = 'The provider interrupted the sub-agent before it returned a report.';

// A serialized call is not a worker verdict. Reject control frames, not
// ordinary discussion of tools or fenced examples in an actual answer.
export const SOURCE_HANDOFF = 'Partial source evidence only. Independent assessment unfinished.\n';
export const MISSING_REPORT = 'Sub-agent stopped without returning a report.';
function isToolFrame(text: string): boolean {
  if (/\]<\][\w.-]{1,48}\[>\[\s*<tool_call>/i.test(text) ||
      /^\s*<tool_call>[\s\S]*<\/tool_call>\s*$/i.test(text)) return true;
  if (!text.trimStart().startsWith('{')) return false;
  try {
    const value = JSON.parse(text);
    const call = value?.function ?? value;
    return typeof call?.name === 'string' && call.arguments != null &&
      !Object.keys(call).some(key => !['name','arguments','id','type'].includes(key));
  } catch { return false; }
}

// A persona can return normally after yielding a terminal warning. Only the
// worker-local turn event distinguishes that from a completed report.
export async function workerReport(run: () => Promise<string>): Promise<string> {
  let failure: string | undefined;
  const failed = (event: { kind: string }) => { failure = event.kind; };
  engineEvents.on('turn_failure', failed);
  try {
    const report = await run();
    if (failure === 'provider') throw new Error(PROVIDER_INTERRUPTED);
    if (failure || !report.trim() || (!report.startsWith(SOURCE_HANDOFF) && isToolFrame(report))) throw new Error(MISSING_REPORT);
    return report;
  } finally {
    engineEvents.off('turn_failure', failed);
  }
}
