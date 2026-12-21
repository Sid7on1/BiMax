import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ThinkingIndicator } from '../renderer/src/components/ThinkingIndicator';
import { EngineStore } from '../renderer/src/engine.store';
import { Outbound } from '../renderer/src/protocol';

/**
 * A turn that is waiting on the provider says why. The engine always sent "Provider hiccup —
 * retrying in 2s" and "Rate limit — waiting 12s…", but the in-flight row showed only a rotating
 * word, so a 45-second provider stall looked exactly like a hang.
 */

test('the in-flight row shows the engine status when there is one', () => {
  const html = renderToStaticMarkup(<ThinkingIndicator thinking="" status="Rate limit — waiting 12s for a free slot on 3 keys" />);
  expect(html).toContain('Rate limit — waiting 12s for a free slot on 3 keys');
  expect(html).toContain('aria-live="polite"');
});

test('and nothing extra when there is none', () => {
  expect(renderToStaticMarkup(<ThinkingIndicator thinking="" />)).not.toContain('thinking-status');
});

test('review progress replaces the rotating word and clears when the turn ends', () => {
  const store = new EngineStore();
  const event = (name: string, ...args: string[]) =>
    store.dispatch({ type: 'outbound', msg: { t: 'event', name, args } as Outbound });
  event('spinner_state', 'executing', 'Working');
  event('status', 'Review · 8 of 279 files reviewed · Analyzing 6 files');
  const html = renderToStaticMarkup(<ThinkingIndicator thinking="" status={store.getState().status} />);
  expect(html.match(/8 of 279 files reviewed/g)).toHaveLength(1);
  expect(html).not.toMatch(/thinking-verb|Bimax is working/);
  event('spinner_state', 'idle', 'Ready');
  expect(store.getState().status).toBe('');
});

test('the stream slice the transcript reads carries the status', () => {
  const store = new EngineStore();
  store.dispatch({ type: 'outbound', msg: { t: 'event', name: 'status', args: ['Provider hiccup — retrying in 2s (1/2)'] } as Outbound });
  expect(store.domains.stream.getSnapshot().status).toBe('Provider hiccup — retrying in 2s (1/2)');
});
