// Evidence sizes in characters. Provider token limits are enforced separately.
// Keep the original default allowances regardless of legacy profile settings.
export const evidenceLimits = Object.freeze({
  recall: 1_800, preview: 16_000, worker: 4_000, chunk: 24_000, recent: 2,
  reportFile: 32_000, reportTotal: 64_000,
});
