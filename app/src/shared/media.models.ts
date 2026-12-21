export type MediaKind = 'image' | 'video';
export type MediaModel = { provider: string; id: string };
export type MediaModels = Partial<Record<MediaKind, MediaModel>>;

/** Generic provider inventories expose IDs without a uniform output modality field. */
export function mediaKind(id: string): MediaKind | undefined {
  const name = id.toLowerCase().split('/').at(-1) ?? '';
  if (/^(?:gpt-image(?:-|$)|chatgpt-image(?:-|$)|dall-e(?:-|$)|imagen(?:-|\d)|stable-diffusion(?:-|$)|sdxl(?:-|$)|flux(?:[.\d-]|$))/.test(name)) return 'image';
  if (/^(?:sora(?:-|\d|$)|veo(?:-|\d)|cosmos-(?:\d+(?:\.\d+)?-)?predict(?:-|$)|stable-video-diffusion(?:-|$)|wan(?:[.\d-]|$)|hunyuanvideo(?:-|$))/.test(name)) return 'video';
  return undefined;
}

// NVIDIA's /models inventory also includes dedicated decision, extraction,
// calibration, translation and embedding APIs. They cannot serve Bimax chat.
const specializedModels = new Set([
  'nvidia/nemotron-3.5-decision-8b',
  'perplexity-ai/pplx-decider-v1.3',
  'fastino/gliner2-pii',
  'nvidia/ising-calibration-1.5-31b',
  'nvidia/ising-calibration-1-35b-a3b',
  'nvidia/riva-translate-4b-instruct-v2',
  'nvidia/nvclip',
]);

export function isChatModel(id: string): boolean {
  return !specializedModels.has(id.toLowerCase()) && !mediaKind(id)
    && !/(?:^|[/.\-_])(?:embeddings?|embed(?:qa)?|rerank(?:er)?|moderation|whisper|transcribe|tts|nemoguard|content-safety|safety-guard|video-detector)(?:[/.\-_]|$)/i.test(id);
}
