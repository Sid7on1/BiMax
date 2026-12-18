// Independent of provider reasoning options, tool availability and the hard
// input limit. Sizes here are characters of evidence, never model tokens.
export const CONTEXT_DEPTHS = ['instant', 'medium', 'high', 'xhigh'] as const;
export type ContextDepth = typeof CONTEXT_DEPTHS[number];

export function isContextDepth(value: unknown): value is ContextDepth {
  return CONTEXT_DEPTHS.some(depth => depth === value);
}

const policies = {
  instant: { recall: 1_800, preview: 16_000, group: 0, worker: 4_000, chunk: 12_000, recent: 1, reportFile: 16_000, reportTotal: 40_000, preserve: false },
  medium: { recall: 1_800, preview: 16_000, group: 0, worker: 4_000, chunk: 24_000, recent: 2, reportFile: 32_000, reportTotal: 64_000, preserve: false },
  high: { recall: 3_600, preview: 48_000, group: 48_000, worker: 16_000, chunk: 64_000, recent: 4, reportFile: 64_000, reportTotal: 160_000, preserve: true },
  xhigh: { recall: 7_200, preview: Infinity, group: 96_000, worker: 64_000, chunk: Infinity, recent: Infinity, reportFile: Infinity, reportTotal: Infinity, preserve: true },
};

export function depthPolicy(value?: ContextDepth) {
  return policies[isContextDepth(value) ? value : 'medium'];
}
