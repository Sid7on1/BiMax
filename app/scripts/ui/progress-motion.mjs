/* global window, document, requestAnimationFrame, performance, setTimeout */
import assert from 'node:assert/strict';
import { openRenderer, serveRenderer, WINDOW_SIZES } from './harness.mjs';
import { baseFixture } from './fixtures.mjs';

const { base, server } = await serveRenderer();
let browser;
try {
  const opened = await openRenderer({ base, fixture: baseFixture(), size: WINDOW_SIZES[1] });
  ({ browser } = opened);
  const { page, pageErrors } = opened;
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.waitForSelector('.project-welcome');
  await page.evaluate(() => {
    const id = 'progress-motion';
    const items = Array.from({ length: 50 }, (_, i) => ({ kind: 'msg', msg: {
      id: 'row' + i, turnId: 'p', role: i ? 'assistant' : 'user', segment: i ? 'commentary' : undefined,
      content: 'Investigating the check ' + i, timestamp: new Date(Date.now() - 50000 + i * 1000).toISOString(),
    } }));
    const state = {
      project: '/tmp/bimax-progress-fixture', items, spinner: { state: 'thinking', message: '' },
      streaming: '', thinking: '', status: '', snapshot: null, todos: [], subagents: [], request: null,
      completions: { id: 0, items: [] }, engine: { state: 'ready', detail: '' }, protocolMismatch: null,
      mode: '', tier: '', streamedChars: 0, diagnostics: [], notices: {}, capabilities: {},
      review: null, awaitingNewTurn: false,
    };
    const { threadSelected, msg } = window.__bimaxHarness.callbacks;
    threadSelected.forEach(callback => callback({ id, state }));
    window.feedProgress = (name, ...args) => msg.forEach(callback => callback({ t: 'event', name, args }, id));
  });
  const selector = '[data-virtuoso-scroller]';
  await page.waitForFunction(sel => {
    const el = document.querySelector(sel);
    return el?.querySelector('.progress-dot') && el.scrollTop > 500 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  }, {}, selector);

  await new Promise(resolve => setTimeout(resolve, 600));
  const sample = mode => page.evaluate(async (sel, mode) => {
    const el = document.querySelector(sel);
    const send = window.feedProgress;
    const content = 'The check just finished. I will look at the test results and compare the app with the planned changes.';
    const tool = () => send('tool_call', {
      id: 'tool-' + mode, status: 'running', toolName: 'ReadFileTool', input: '{"path":"a.ts"}', startTime: new Date().toISOString(),
    });
    if (mode === 'stream') {
      send('stream_token', content);
      await new Promise(resolve => setTimeout(resolve, 450));
    }
    const start = el.scrollTop;
    send('message', { id: mode, role: 'assistant', turnId: 'p', segment: 'commentary', content, timestamp: new Date().toISOString() });
    if (mode === 'burst') setTimeout(tool, 75);
    else tool();
    const frames = [];
    const since = performance.now();
    while (performance.now() - since < 500) {
      // Sample after the frame's resize observers have measured virtual rows.
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
      const dot = el.querySelector('.progress-dot');
      if (dot) frames.push({ scroll: el.scrollTop, tip: dot.getBoundingClientRect().top + el.scrollTop });
    }
    return { start, frames, gap: el.scrollHeight - el.clientHeight - el.scrollTop };
  }, selector, mode);

  for (const mode of ['stream', 'burst']) {
    const { start, frames, gap } = await sample(mode);
    assert(Math.abs(gap) <= 1 && frames.at(-1).scroll > start + 10, mode + ' should follow to the bottom');
    let together = 0;
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1], b = frames[i];
      assert(b.tip >= a.tip - 1 && b.scroll >= a.scroll - 1, mode + ' jumped backwards');
      if (b.tip > a.tip && b.scroll > a.scroll) together++;
    }
    assert(together >= 3, mode + ' should advance the line and scroll together over multiple frames');
  }
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  const reduced = await sample('reduced');
  assert(Math.abs(reduced.gap) <= 1 && reduced.frames.at(-1).scroll > reduced.start);
  assert(new Set(reduced.frames.map(f => f.scroll)).size <= 2, 'Reduced motion should skip the animation');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.hover(selector);
  await page.mouse.wheel({ deltaY: -550 });
  await page.waitForSelector('.chat-scroll-actions button', { timeout: 2000 });
  // Wait for the wheel gesture and virtualized history measurements to settle.
  await new Promise(resolve => setTimeout(resolve, 350));
  const reading = await sample('reading');
  assert(reading.gap > 100 && reading.frames.length && reading.frames.every(f => f.scroll === reading.start), 'Activity should leave readers in place');
  assert.deepEqual(pageErrors, []);
} finally {
  await browser?.close();
  server.close();
}
