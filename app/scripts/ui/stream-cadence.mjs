/* global window, document, getComputedStyle, performance, requestAnimationFrame, console, process */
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
  const burst = '123456789012345👩🏽‍💻 The first burst of text arrives from the provider with enough words to show how steadily the reply appears.';
  const samples = await page.evaluate(async (selector, text) => {
    const values = [];
    const start = performance.now();
    window.replayStream('stream_token', text);
    // Observe the initial buffer and the whole first burst, including catch-up.
    while (performance.now() - start < 2000) {
      await new Promise(requestAnimationFrame);
      const value = document.querySelector(selector)?.textContent ?? '';
      if (value && value !== values.at(-1)?.value) values.push({ at: performance.now() - start, value });
      if (value === text) break;
    }
    return values;
  }, live, burst);
  console.log('Visible prefix lengths and times (ms)', samples.map(({ at, value }) => [value.length, Math.round(at)]));
  assert.equal(samples.at(-1)?.value, burst);
  assert(samples.every(({ value }) => value.length <= 15 || value.startsWith('123456789012345👩🏽‍💻')),
    'Pacing must keep the joined emoji intact');
  assert(samples.every(({ value }, index) => burst.startsWith(value) && value.startsWith(samples[index - 1]?.value ?? '')));
  if (!process.argv.includes('--baseline')) {
    assert(samples.length >= 10, 'A provider burst must produce a sequence of visible prefixes');
    const gaps = samples.slice(1).map((sample, i) => sample.at - samples[i].at);
    assert(Math.max(...gaps) < 150, 'Playback stalled after the buffer opened');
    assert(await page.$eval(live, node => {
      const paragraph = node.querySelector('p:last-child');
      return paragraph && getComputedStyle(paragraph, '::after').animationName === 'conversation-blink'
        && node.parentElement.offsetHeight === node.offsetHeight;
    }), 'The streaming caret must stay on the last line of prose');
    assert(samples[0].at >= 800 && samples[0].at < 1500 && samples.at(-1).at < 1850,
      'Playback must buffer the burst, then catch up within the first two seconds');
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
    assert.equal(await reduced.evaluate(node => getComputedStyle(node.querySelector('p:last-child'), '::after').animationName),
      'none', 'Reduce Motion leaves the inline caret steady');

    const timestamp = new Date().toISOString();
    const turnId = 'timeline';
    const pos = (sequence, offset = 0) => ({ turnId, itemId: `timeline-${sequence}`, sequence, offset, timestamp });
    const message = (sequence, segment, content) => ({
      id: pos(sequence).itemId, turnId, role: 'assistant', sequence, segment, content, timestamp,
    });
    const first = message(0, 'commentary', 'I’ll inspect the two inputs.');
    const second = message(1, 'commentary', 'Both inputs loaded. I’ll run the check.');
    const finalReply = { ...message(2, 'response', 'The check finished with exit code 0.'), thoughtMs: 2600 };
    const call = (id, toolName, input) => ({ id, activityId: `activity-${id}`, toolName, input, output: '', status: 'running', startTime: timestamp });
    const a = call('a', 'ReadFileTool', '{"path":"a.txt"}');
    const b = call('b', 'ReadFileTool', '{"path":"b.txt"}');
    const check = call('check', 'BashTool', '{"command":"npm run lint"}');
    const approval = { id: 'approval-check', role: 'system', uiComponent: 'approval-activity', content: 'Run lint', timestamp };
    const user = { id: 'timeline-user', role: 'user', content: 'Check both inputs.', timestamp };
    const complete = (tool, output) => ({ ...tool, output, status: 'success', endTime: timestamp });
    const feed = (name, ...args) => page.evaluate(({ name, args }) => window.replayStream(name, ...args), { name, args });
    await feed('spinner_state', 'idle', 'Ready');
    await feed('spinner_state', 'executing', 'Working');
    await feed('status', 'Review · 0 of 279 files reviewed · Analyzing 2 files');
    for (const read of [a, b]) {
      const entry = { ...read, reviewRead: true };
      await feed('tool_call', entry);
      await feed('tool_call_result', complete(entry, 'Fixture'));
    }
    await page.waitForFunction(() =>
      document.querySelector('[data-tool-activity] button')?.textContent.includes('Loaded 2 files for review')
      && document.querySelector('.thinking-status')?.textContent.includes('0 of 279 files reviewed'), { timeout: 4000 });
    assert.equal(await page.$('.thinking-verb'), null);
    await feed('status', 'Review · 2 of 279 files reviewed');
    await page.waitForFunction(() => document.querySelector('.thinking-status')?.textContent === '2 of 279 files reviewed');
    await feed('spinner_state', 'idle', 'Ready');
    await page.waitForSelector('.thinking-status', { hidden: true });
    // Keep this whole turn on screen so a virtualized row scrolling away
    // cannot be mistaken for a premature fold.
    await page.setViewport({ ...WINDOW_SIZES[1], deviceScaleFactor: 2 });
    await page.evaluate(msg => window.selectCadenceHistory([{ kind: 'msg', msg }], 1), user);
    await page.waitForSelector('[data-message-id=timeline-user]', { visible: true });
    await feed('stream_token', 'I’ll inspect ', pos(0));
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('I’ll inspect'), {}, live);
    await feed('stream_token', 'the two inputs.', pos(0, 'I’ll inspect '.length));
    await feed('message', first);
    await page.waitForSelector('[data-assistant-segment=commentary] [data-message-id=timeline-0]', { timeout: 4000 })
      .catch(() => assert.fail('The first commentary disappeared at the tool boundary.'));
    await feed('tool_call', a);
    await feed('tool_call', b);
    await page.waitForFunction(() => document.querySelector('[data-tool-activity] button')?.textContent.includes('2 running'));
    await feed('tool_call_result', complete(b, 'Second input'));
    await page.waitForFunction(() => document.querySelector('[data-tool-activity] button')?.textContent.includes('1/2'));
    await feed('tool_call_result', complete(a, 'First input'));
    await feed('stream_token', second.content, pos(1));
    await page.waitForFunction((selector, expected) => document.querySelector(selector)?.textContent === expected, {}, live, second.content);
    assert(await page.$('[data-message-id=timeline-0]'), 'A streaming progress note must not hide earlier commentary');
    assert(await page.$eval('[data-tool-activity] > button', el => el.textContent.includes('Explored 2')),
      'The previous reads must stay visible while a new progress note streams');
    await feed('message', second);
    await page.waitForSelector('[data-message-id=timeline-1]');
    const connected = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.chat-progress > .reading-column')];
      return rows.length === 3 && rows.every((el, i) => {
        const previous = rows[i - 1]?.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return getComputedStyle(el, '::before').width === '1px'
          && (!previous || (Math.abs(previous.bottom - box.top) < 1.5 && previous.left === box.left));
      });
    });
    assert(connected, 'Commentary and tool results should share one continuous line');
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
    const group = '[data-tool-activity] > button';
    const compact = async () => {
      await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('3 tool calls'), {}, group);
      assert.equal(await page.$$eval(group, nodes => nodes.length), 1);
      assert.equal(await page.$eval(group, el => el.getAttribute('aria-expanded')), 'false');
      assert.equal(await page.$('[data-assistant-segment=commentary]'), null);
      assert.equal(await page.$('[data-message-id=approval-check]'), null);
    };
    // A provider can still append tool calls to this text. Until the response
    // is confirmed, leave progress visible and preserve the expanded receipt.
    assert(await page.$('[data-message-id=timeline-1]'));
    assert(await page.$('[data-message-id=approval-check]'));
    assert.equal(await page.$$eval(group, nodes => nodes.length), 2);
    await feed('message', finalReply);
    await page.waitForSelector('[data-assistant-segment=response] [data-message-id=timeline-2] .conversation-thought-toggle');
    await page.waitForSelector(live, { hidden: true });
    await compact();
    const verifyDetails = async () => {
      // Wait for the restored list to finish measuring its hidden probe row.
      await page.waitForFunction(selector => {
        const button = document.querySelector(selector);
        const rect = button?.getBoundingClientRect();
        return rect && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }, { timeout: 4000 }, group);
      await page.click(group);
      await page.waitForSelector('[data-message-id=approval-check]', { visible: true, timeout: 4000 });
      const text = await page.$eval('[data-tool-activity]', el => el.innerText);
      let cursor = 0;
      for (const part of ['a.txt', 'b.txt', 'npm run lint', 'Approved · Run lint']) {
        const at = text.indexOf(part, cursor);
        assert(at >= 0, 'Missing or out-of-order tool detail ' + part + ' in ' + text);
        cursor = at + part.length;
      }
      assert(!text.includes(first.content) && !text.includes(second.content));
      await page.click(group);
      await compact();
    };
    await verifyDetails();
    // Reopening selects a fresh history revision.
    const savedMessage = msg => ({ kind: 'msg', msg });
    const savedTool = call => ({ kind: 'tool', call });
    const items = [savedMessage(user), savedMessage(first), savedTool(complete(a, 'First input')),
      savedTool(complete(b, 'Second input')), savedMessage(second), savedTool(complete(check, 'Lint exited with code 0')),
      savedMessage({ ...approval, payload: { state: 'approved' } }), savedMessage(finalReply)];
    await page.evaluate(items => window.selectCadenceHistory(items, 2), items);
    await page.waitForSelector('[data-message-id=timeline-user]');
    await compact();
    await verifyDetails();

    const issue = { ...complete(call('bad', 'BashTool', '{"command":"npm test"}'), 'test result'), exitCode: 2 };
    await feed('tool_call_result', issue);
    await page.waitForFunction(() => document.querySelector('[data-chat-transcript]')?.textContent.includes('Exit 2'));
    await page.click('.inspector-chrome-toggle');
    const review = '[aria-label="Right panel pages"] [data-pane-page="review"]';
    await page.waitForSelector(review, { visible: true });
    await page.click(review);
    await page.waitForFunction(() => document.querySelector('#inspector h2')?.textContent.trim() === 'Tool calls');
    await page.waitForFunction(() => document.querySelector('#inspector')?.textContent.includes('Exit 2'));
    await page.evaluate(entries => window.selectCadenceHistory(entries, 3), [...items, savedTool(issue)]);
    await page.waitForFunction(() => document.querySelector('#inspector')?.textContent.includes('Exit 2')
      && document.querySelector('[data-chat-transcript]')?.textContent.includes('Exit 2'));
    const diagnostic = text => feed('log', { id: text, text, level: 'error', timestamp: new Date().toISOString() });
    const failure = 'Agent error: 429 Too Many Requests';
    await diagnostic(failure);
    await feed('message', { id: 'throttle', role: 'system', level: 'error', content: 'Turn failed: 429 Too Many Requests' });
    await page.waitForFunction(() => document.querySelector('[data-chat-transcript]')?.textContent.includes('Turn failed: 429'));
    assert.equal(await page.$('.workspace-problem, [aria-label="Dismiss error"]'), null);
    assert.equal(await page.evaluate(text => document.body.innerText.includes(text), failure), false);
    assert.equal(await page.$('[aria-label^="Context mode,"]'), null);

    // Toggle the other pane while dragging, then resize the window mid-gesture.
    // The saved pivot and current constraints must still describe the same three panels.
    const box = await page.$eval('#task + [data-separator]', node => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    for (let n = 0; n < 6; n++) {
      await page.evaluate(() => document.querySelector('.sidebar-chrome-toggle').click());
      await page.setViewport({ ...WINDOW_SIZES[n % 2], deviceScaleFactor: 2 });
      await page.mouse.move(box.x - (n + 1) * 5, box.y);
    }
    await page.mouse.up();
    assert.equal(await page.$$eval('[data-panel]', nodes => nodes.filter(n =>
      ['sidebar','task','inspector'].includes(n.id)).length), 3);
    assert(await page.$('textarea[data-bimax-composer]'));
    assert(!(await page.evaluate(() => document.body.innerText.includes('could not draw this screen'))));
  }
  assert.deepEqual(pageErrors, []);
} finally {
  if (browser) await browser.close();
  server.close();
}
