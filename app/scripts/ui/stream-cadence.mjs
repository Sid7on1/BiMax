import assert from 'node:assert/strict';
import { openRenderer, serveRenderer, WINDOW_SIZES } from './harness.mjs';
import { baseFixture } from './fixtures.mjs';

const live = '[data-message-id="live-response"] [data-classic-markdown]';
const { base, server } = await serveRenderer();
let browser;
try {
  const opened = await openRenderer({ base, fixture: baseFixture(), size: WINDOW_SIZES[0] });
  ({ browser } = opened);
  const { page, pageErrors } = opened;
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.waitForSelector('.project-welcome');
  await page.evaluate(() => {
    const id = 'cadence-probe';
    const state = {
      project: '/tmp/bimax-cadence-fixture', items: [], spinner: { state: 'idle', message: '' },
      streaming: '', thinking: '', status: '', snapshot: null, todos: [], subagents: [], request: null,
      completions: { id: 0, items: [] }, engine: { state: 'ready', detail: '' }, protocolMismatch: null,
      mode: '', tier: '', streamedChars: 0, diagnostics: [], notices: {}, capabilities: {},
      review: null, awaitingNewTurn: false,
    };
    window.selectCadenceHistory = (items, revision) => window.__bimaxHarness.callbacks.threadSelected
      .forEach(callback => callback({ id, state: { ...state, items }, history: { revision, before: 0 } }));
    window.__bimaxHarness.callbacks.threadSelected.forEach(callback => callback({ id, state }));
    window.replayStream = (name, ...args) => window.__bimaxHarness.callbacks.msg
      .forEach(callback => callback({ t: 'event', name, args }, id));
    window.replayStream('message', { id: 'cadence-user', role: 'user', content: 'Stream a reply.' });
  });
  await page.waitForSelector('[data-chat-transcript]');
  const burst = 'The first burst of text arrives from the provider with enough words to show how steadily the reply appears.';
  const samples = await page.evaluate(async (selector, text) => {
    const values = [];
    const start = performance.now();
    window.replayStream('stream_token', text);
    while (performance.now() - start < 390) {
      await new Promise(requestAnimationFrame);
      const value = document.querySelector(selector)?.textContent ?? '';
      if (value && value !== values.at(-1)?.value) values.push({ at: performance.now() - start, value });
      if (value === text) break;
    }
    return values;
  }, live, burst);
  console.log('Visible prefix lengths and times (ms)', samples.map(({ at, value }) => [value.length, Math.round(at)]));
  assert.equal(samples.at(-1)?.value, burst);
  assert(samples.every(({ value }, index) => burst.startsWith(value) && value.startsWith(samples[index - 1]?.value ?? '')));
  if (!process.argv.includes('--baseline')) {
    assert(samples.length >= 3, 'A provider burst must paint at least three increasing prefixes');
    assert(samples[0].at < 150 && samples.at(-1).at < 350, 'The first text and catch-up must be bounded');
  }

  const suffix = ' The final fragment arrives before the stored reply.';
  const final = burst + suffix;
  await page.evaluate((value) => window.replayStream('stream_token', value), suffix);
  await page.evaluate((value) => window.replayStream('message', { id: 'cadence-final', role: 'assistant', content: value }), final);
  await page.waitForFunction((selector, text) => !document.querySelector(selector)
    && [...document.querySelectorAll('[data-message-id="cadence-final"] [data-classic-markdown]')]
      .some(node => node.textContent === text), {}, live, final);

  if (!process.argv.includes('--baseline')) {
    const rich = Array.from({ length: 90 }, (_, i) =>
      `### Section ${i + 1}\n\n${'The renderer should keep the whole reply available while the provider is open. '.repeat(2)}\n\n`).join('');
    const tail = '| Metric | Value |\n| --- | --- |\n| Tail received | Yes |';
    await page.evaluate(value => window.replayStream('stream_token', value), rich);
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Section 90'), {}, live);
    await page.evaluate(value => window.replayStream('stream_token', value), tail);
    await page.waitForFunction(selector => document.querySelector(selector)?.querySelector('table')?.textContent.includes('Tail received'), {}, live);
    const scroller = '[data-chat-transcript] [data-virtuoso-scroller]';
    await page.waitForFunction(selector => {
      const viewport = document.querySelector(selector);
      return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 4;
    }, {}, scroller);
    await page.evaluate(value => window.replayStream('message', { id: 'rich-final', role: 'assistant', content: value }), rich + tail);
    await page.waitForSelector('[data-message-id="rich-final"] table');
    await page.waitForSelector(live, { hidden: true });

    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.evaluate(value => window.replayStream('stream_token', value), burst);
    const reduced = await page.waitForSelector(live);
    assert.equal(await reduced.evaluate(node => node.textContent), burst, 'Reduce Motion reveals the full available burst');

    const timestamp = new Date().toISOString();
    const turnId = 'timeline';
    const pos = (sequence, offset = 0) => ({ turnId, itemId: `timeline-${sequence}`, sequence, offset, timestamp });
    const message = (sequence, segment, content) => ({
      id: pos(sequence).itemId, turnId, role: 'assistant', sequence, segment, content, timestamp,
    });
    const first = message(0, 'commentary', 'I’ll inspect the two inputs.');
    const second = message(1, 'commentary', 'Both inputs loaded. I’ll run the check.');
    const finalReply = message(2, 'response', 'The check finished with exit code 0.');
    const call = (id, toolName, input) => ({ id, activityId: `activity-${id}`, toolName, input, output: '', status: 'running', startTime: timestamp });
    const a = call('a', 'ReadFileTool', '{"path":"a.txt"}');
    const b = call('b', 'ReadFileTool', '{"path":"b.txt"}');
    const check = call('check', 'BashTool', '{"command":"npm run lint"}');
    const approval = { id: 'approval-check', role: 'system', uiComponent: 'approval-activity', content: 'Run lint', timestamp };
    const user = { id: 'timeline-user', role: 'user', content: 'Check both inputs.', timestamp };
    const complete = (tool, output) => ({ ...tool, output, status: 'success', endTime: timestamp });
    const feed = (name, ...args) => page.evaluate(({ name, args }) => window.replayStream(name, ...args), { name, args });
    await feed('spinner_state', 'idle', 'Ready');
    await feed('message', user);
    await feed('stream_token', 'I’ll inspect ', pos(0));
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('I’ll inspect'), {}, live);
    await feed('stream_token', 'the two inputs.', pos(0, 'I’ll inspect '.length));
    await feed('message', first);
    await page.waitForSelector('[data-assistant-segment=commentary] [data-message-id=timeline-0]', { timeout: 4000 })
      .catch(() => assert.fail('The first commentary disappeared at the tool boundary.'));
    await feed('tool_call', a);
    await feed('tool_call', b);
    await feed('tool_call_result', complete(b, 'Second input'));
    await feed('tool_call_result', complete(a, 'First input'));
    await feed('stream_token', second.content, pos(1));
    await feed('message', second);
    await feed('tool_call', check);
    await feed('message', { ...approval, payload: { state: 'waiting' } });
    await page.waitForFunction(() => document.querySelector('[data-message-id=approval-check]')?.textContent.includes('Waiting for approval'));
    await feed('message', { ...approval, payload: { state: 'approved' } });
    await feed('tool_progress', { activityId: check.activityId, output: 'Running lint\n', offset: 0, timestamp });
    const runningCheck = await page.waitForFunction(() => [...document.querySelectorAll('[data-transcript-row] button')]
      .find(button => button.textContent.includes('npm run lint')));
    try { await runningCheck.asElement().click(); }
    finally { await runningCheck.dispose(); }
    await page.waitForFunction(() => [...document.querySelectorAll('[data-transcript-row] pre')]
      .some(output => output.textContent.includes('Running lint')));
    await feed('tool_call_result', complete(check, 'Lint exited with code 0'));
    const prefix = 'The check finished ';
    await feed('stream_token', prefix, pos(2));
    await page.waitForFunction((selector, expected) => document.querySelector(selector)?.textContent.includes(expected), {}, live, prefix.trim());
    await feed('message', finalReply);
    await page.waitForSelector('[data-assistant-segment=response] [data-message-id=timeline-2]');
    const expected = [first.content, 'Explored 2', second.content, 'Ran', 'Approved · Run lint', finalReply.content];
    const verifyRows = async () => {
      const rows = await page.$$eval('[data-transcript-row]', nodes => nodes.map(node => node.textContent.trim()).join('\n'));
      let start = 0;
      for (const text of expected) {
        const at = rows.indexOf(text, start);
        assert(at >= 0, `Missing or out-of-order transcript row: ${text}\n${rows}`);
        start = at + text.length;
      }
    };
    await verifyRows();
    await page.waitForSelector(live, { hidden: true });
    // Reopening selects a fresh history revision. The previous live list is already scrolled
    // past a very tall reply, and its mounted DOM rows are not the saved transcript.
    const savedMessage = msg => ({ kind: 'msg', msg });
    const savedTool = call => ({ kind: 'tool', call });
    const items = [savedMessage(user), savedMessage(first), savedTool(complete(a, 'First input')),
      savedTool(complete(b, 'Second input')), savedMessage(second), savedTool(complete(check, 'Lint exited with code 0')),
      savedMessage({ ...approval, payload: { state: 'approved' } }), savedMessage(finalReply)];
    await page.setViewport({ ...WINDOW_SIZES[1], deviceScaleFactor: 2 });
    await page.evaluate(items => window.selectCadenceHistory(items, 2), items);
    await page.waitForSelector('[data-assistant-segment=commentary] [data-message-id=timeline-0]');
    await verifyRows();
  }
  assert.deepEqual(pageErrors, []);
} finally {
  if (browser) await browser.close();
  server.close();
}
