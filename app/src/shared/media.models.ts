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

export function isChatModel(id: string): boolean {
  return !mediaKind(id)
    && !/(?:^|[/.\-_])(?:embeddings?|embed(?:qa)?|rerank(?:er)?|moderation|whisper|transcribe|tts|nemoguard|content-safety|safety-guard|video-detector)(?:[/.\-_]|$)/i.test(id);
}
