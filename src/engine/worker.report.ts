import { engineEvents } from './events';

export const PROVIDER_INTERRUPTED = 'The provider interrupted the sub-agent before it returned a report.';

// A persona can return normally after yielding a terminal warning. Only the
// worker-local turn event distinguishes that from a completed report.
export async function workerReport(run: () => Promise<string>): Promise<string> {
  let failure: string | undefined;
  const failed = (event: { kind: string }) => { failure = event.kind; };
  engineEvents.on('turn_failure', failed);
  try {
    const report = await run();
    if (failure === 'provider') throw new Error(PROVIDER_INTERRUPTED);
    if (failure || !report.trim()) throw new Error('Sub-agent stopped without returning a report.');
    return report;
  } finally {
    engineEvents.off('turn_failure', failed);
  }
}
