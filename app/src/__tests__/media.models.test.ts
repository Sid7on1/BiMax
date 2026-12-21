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

it('keeps specialized NVIDIA endpoints out of the chat menu', () => {
  for (const id of [
    'nvidia/nemotron-3.5-decision-8b', 'perplexity-ai/pplx-decider-v1.3', 'fastino/gliner2-pii',
    'nvidia/riva-translate-4b-instruct-v2', 'nvidia/ising-calibration-1.5-31b', 'nvidia/nvclip',
  ]) expect(isChatModel(id)).toBe(false);
  expect(isChatModel('thinkingmachines/inkling-2-mini')).toBe(true);
  expect(isChatModel('poolside/laguna-xs-2.1')).toBe(true);
});
