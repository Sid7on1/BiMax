// Read the NDJSON from run.mjs. Truncated runs must never qualify as successful.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rows = readFileSync(process.argv[2] ?? 0, 'utf8').trim().split('\n').map(line => JSON.parse(line));
const start = rows[0];
const end = rows.at(-1);
assert.equal(start.event, 'ready');
assert.equal(end.event, 'complete', 'Incomplete run');
assert(start.rateTrial ? end.rounds === 41 : end.elapsed >= start.seconds * 1000 && end.rounds >= 4);
const samples = rows.filter(r => r.event === 'sample');
const turns = rows.filter(r => r.event === 'turn');
assert.equal(samples.length, end.rounds + 1);
assert.equal(turns.length, 2 * end.rounds);
assert.equal(new Set(samples.map(s => s.pid)).size, 1, 'Host restarted during run');
const ids = new Set(turns.map(t => t.thread));
assert.equal(ids.size, 2);
for (const id of ids) assert.equal(turns.filter(t => t.thread === id).length, end.rounds);
const throttles = turns.filter(t => t.fault === 'throttle');
if (start.rateTrial || throttles.length) {
  assert.equal(end.rounds, 41);
  assert.equal(throttles.length, 1);
  assert.equal(throttles[0].requests, 3);
  assert(throttles[0].retryDelayMs >= 2000, 'Retry-After ignored');
  assert(turns.filter(t => !t.fault).every(t => t.requests === 2), 'Unexpected extra request');
}
const percentile = (numbers, p) => numbers.toSorted((a, b) => a - b)[Math.ceil(numbers.length * p) - 1];
const mib = bytes => +(bytes / 1048576).toFixed(2);

function measurements(last) {
  const window = samples.slice(0, last + 1);
  const sample = samples[last];
  const completed = turns.slice(0, last * 2).filter(t => t.fault !== 'interrupt');
  assert.equal(completed.length, sample.threads.reduce((sum, t) => sum + t.count, 0));
  const ordinary = completed.filter(t => !t.fault);
  const outages = completed.filter(t => t.fault === 'outage');
  assert(outages.every(t => t.requests >= 3));
  assert(completed.every(t => t.firstToken >= 0 && t.maxGap >= 0));
  return {
    elapsedSeconds: (sample.ms - samples[0].ms) / 1000,
    completed: completed.length,
    cancelled: last * 2 - completed.length,
    recovered503: outages.length,
    normalTurnMedianMs: percentile(ordinary.map(t => t.duration), 0.5),
    normalTurnsOver10s: ordinary.filter(t => t.duration > 10000).length,
    normalTurnP95Ms: percentile(ordinary.map(t => t.duration), 0.95),
    recoveryP95Ms: percentile(outages.map(t => t.duration), 0.95),
    firstFrameToTokenP95Ms: percentile(completed.map(t => t.firstToken), 0.95),
    perTurnMaxGapP95Ms: percentile(completed.map(t => t.maxGap), 0.95),
    peakSampledRssMiB: mib(Math.max(...window.map(s => s.rss))),
    currentRssMiB: mib(sample.rss),
    workerHeapMiB: sample.threads.map(t => t.heapMiB),
    peakSampledHeapMiB: sample.threads.map((_, i) => Math.max(...window.map(s => s.threads[i].heapMiB ?? 0))),
    diskGrowthMiB: mib(sample.disk - samples[0].disk),
  };
}

const milestones = [1800, 3600, 7200].map(s => samples.findIndex(t => t.ms - samples[0].ms >= s * 1000))
  .filter(i => i > 0 && i < end.rounds);
const final = measurements(end.rounds);
assert(final.cancelled > 0 && final.recovered503 > 0, 'Missing fault coverage');
if (throttles.length) final.retryDelayMs = throttles[0].retryDelayMs;
console.log(JSON.stringify({ bundle: start.bundle, checkpoints: milestones.map(measurements), final }, null, 2));
