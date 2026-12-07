import { isChatModel, mediaKind } from '../shared/media.models';

it('puts recognized generators in media settings and retains multimodal chat models', () => {
  expect(mediaKind('openai/gpt-image-2.6-flare')).toBe('image');
  expect(mediaKind('black-forest-labs/flux.1-dev')).toBe('image');
  expect(mediaKind('openai/sora-2')).toBe('video');
  expect(mediaKind('nvidia/cosmos-2.5-predict')).toBe('video');
  expect(isChatModel('openai/gpt-image-2.6-flare')).toBe(false);
  expect(isChatModel('openai/sora-2')).toBe(false);
  expect(isChatModel('nvidia/ai-synthetic-video-detector')).toBe(false);
  expect(isChatModel('nvidia/nv-embedqa-mistral-7b-v2')).toBe(false);
  expect(isChatModel('nvidia/cosmos-reason2-8b')).toBe(true);
  expect(isChatModel('nvidia/nemotron-3.5-super-vl-120b-a12b')).toBe(true);
});
