import { Worker, workerData } from 'node:worker_threads';
import { isAbsolute } from 'node:path';
import { inReplayScope, isReplayActive } from '../core/replay.scope';
import { getHarnessTuner } from './harness.tuner';

// One pending idle job per desktop engine. A new turn cancels the timer.
// Once launched the lab has its own JS heap, singletons and async context.
let pending: NodeJS.Timeout | undefined;
export function cancelPendingEvaluation(): void {
  clearTimeout(pending);
  pending = undefined;
}

export function scheduleIdleEvaluation(): void {
  const entry = process.env.BIMAX_ENGINE_MODULE;
  if (!workerData?.bimaxEnginePort || !entry || !isAbsolute(entry) || isReplayActive()) return;
  cancelPendingEvaluation();
  inReplayScope(() => {
    pending = setTimeout(() => {
      pending = undefined;
      const tuner = getHarnessTuner();
      if (!tuner.beginBackgroundEvaluation()) return;
      try {
        // Never inherit keys, live state handles, the checkpoint path or the
        // parent engine's protocol port. Only the offline recordings are needed.
        const worker = new Worker(entry, {
          workerData: { bimaxEngineRoot: tuner.root(), bimaxOfflineLab: true },
          env: process.env.BIMAX_STATE_DIR ? { BIMAX_STATE_DIR: process.env.BIMAX_STATE_DIR } : {},
          execArgv: [], stdout: true, stderr: true,
          resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 16 },
        });
        worker.on('error', () => { /* An offline failure must not fail a live turn. */ });
        worker.stdout.resume();
        worker.stderr.resume();
        const timeout = setTimeout(() => void worker.terminate(), 90_000);
        timeout.unref();
        worker.once('exit', () => {
          clearTimeout(timeout);
          tuner.endBackgroundEvaluation();
        });
        worker.unref();
      } catch { tuner.endBackgroundEvaluation(); }
    }, 1500);
    pending.unref();
  });
}
