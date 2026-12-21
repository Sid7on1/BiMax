import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openRenderer, serveRenderer, WINDOW_SIZES } from './harness.mjs';
import { baseFixture, PROJECT, uiSnapshot } from './fixtures.mjs';
import { checkPanelCornersAndFullscreen, checkPanelLayout } from './panel-layout.mjs';

const output = process.argv[2];
if (output) mkdirSync(output, { recursive: true });
const { base, server } = await serveRenderer();
const results = {};

const date = '2026-12-09T08:00:00.000Z';
const message = (id, role, content, level) => ({ kind: 'msg', msg: { id, role, content, level, timestamp: date } });
const state = (items = []) => ({
  project: PROJECT, items, streaming: '', thinking: '', spinner: { state: 'idle', message: '' },
  status: '', snapshot: uiSnapshot({ sessions: [] }), todos: [], subagents: [], request: null, completions: { id: 0, items: [] },
  engine: { state: 'ready', detail: '' }, protocolMismatch: null, mode: '', tier: '', streamedChars: 0,
  diagnostics: [], notices: {}, capabilities: {}, review: null, awaitingNewTurn: false,
});
const input = '[data-bimax-composer]';
const empty = '[data-chat-empty]';
const transcript = '[data-chat-transcript]';
const scroll = transcript + ' [data-virtuoso-scroller]';
const jump = '.chat-scroll-actions button';
const wideCells = Array.from({ length: 10 }, (_, index) => `Field ${index + 1}`);
const table = [wideCells, wideCells.map(() => '---'), wideCells.map((_, index) => `Value ${index + 1}`)]
  .map(cells => '| ' + cells.join(' | ') + ' |').join('\n');
const longHistory = [
  ...Array.from({ length: 90 }, (_, index) => message('prior-' + index, index % 2 ? 'assistant' : 'user', `Saved ${index} ` + 'Some project context. '.repeat(12))),
  message('timeout', 'assistant', "⚠ The provider returned an error: LLM stream timeout: model 'fixture' sent no response headers for 45s"),
  message('auth', 'system', '⚠ Provider rejected the API key (fixture: unauthorized).', 'error'),
];
const chat = (id, title, extra = {}) => ({
  id, title, root: PROJECT, updatedAt: Date.parse(date), lastMessageAt: extra.empty ? undefined : Date.parse(date),
  status: 'idle', peers: [], origin: 'project', ...extra,
});
const legacy = (id, title, messageCount, extra = {}) => ({
  id, title, cwd: PROJECT, startedAt: date, messageCount, ...extra,
});
const chatsFixture = {
  artifacts: [],
  threads: [
    chat('saved', 'Repair the catalog', { sessionId: 'linked', outcome: 'failed' }),
    chat('older-chat', 'Library notes'),
    chat('foreign', 'A different project', { root: '/Users/dev/projects/other', outcome: 'completed' }),
    chat('quick', 'A quick conversation', { origin: 'quick' }),
    chat('unused', 'New thread in bimax', { empty: true }),
  ],
  sessionsMeta: [
    legacy('linked', '(no messages yet)', 4),
    legacy('older-legacy', 'Original opening', 7, { summary: 'Restoring the original catalog' }),
    legacy('placeholder', '(no messages yet)', 4),
    legacy('blank', '(no messages yet)', 0),
  ],
};
const select = (page, id, items, history) => page.evaluate(({ id, state, history }) => {
  window.__bimaxHarness.callbacks.threadSelected.forEach(callback => callback({ id, state, history }));
}, { id, state: state(items), history });
const event = (page, threadId, name, args) => page.evaluate(({ threadId, name, args }) => {
  window.__bimaxHarness.callbacks.msg.forEach(callback => callback({ t: 'event', name, args }, threadId));
}, { threadId, name, args });
const clickLabel = async (page, scope, label) => {
  const handle = await page.waitForFunction((scope, label) => [...document.querySelectorAll(scope + ' button')]
    .find(button => button.textContent.trim().startsWith(label)), {}, scope, label);
  try { await handle.asElement().click(); }
  finally { await handle.dispose(); }
};

async function checkUsagePopover(page) {
  const trigger = '#sidebar-usage';
  const popover = '[role="dialog"][aria-label="Usage on this Mac"]';
  await page.evaluate(() => {
    const total = { input: 450, output: 250, estimated: 100, pending: 100, cached: 0, reasoning: 0, requests: 4 };
    window.__bimaxHarness.dailyTokenCap = 2000;
    window.bimax.tokenUsage = {
      get: async () => ({
        dashboard: { day: '2026-12-09', limits: { daily: window.__bimaxHarness.dailyTokenCap, perRun: 1000 }, total, activities: [], models: [], chats: [], runs: [] },
        chatNames: {},
      }),
    };
  });
  await page.focus(trigger);
  await page.keyboard.press('Enter');
  await page.waitForSelector(popover + ' meter');
  assert.equal(await page.$eval(popover + ' meter', meter => meter.value), 1100);
  assert.equal(await page.$eval(popover + ' .usage-popover-total strong', node => node.textContent), '800');
  assert(await page.$eval(popover, node => {
    const { left, right, top, bottom } = node.getBoundingClientRect();
    return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
  }));
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Manage usage');
  await page.keyboard.press('Escape');
  await page.waitForSelector(popover, { hidden: true });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'sidebar-usage');

  await page.click(trigger);
  await clickLabel(page, popover, 'Manage usage');
  await page.waitForSelector('[aria-label="Token limits"]', { visible: true });
  assert.equal(await page.$eval('[aria-label="Token limits"] input', node => node.value), '2000');
  await page.click('[aria-label="Close settings"]');
  await page.waitForSelector('.settings-shell', { hidden: true });
  await page.waitForFunction(selector => {
    const node = document.querySelector(selector);
    const box = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }, {}, trigger);
  await page.evaluate(() => { window.__bimaxHarness.dailyTokenCap = 750; });
  await page.click(trigger);
  await page.waitForFunction(selector => {
    const meter = document.querySelector(selector + ' meter');
    return meter?.max === 750 && meter.value === 0;
  }, {}, popover);
  await page.keyboard.press('Escape');
  await page.waitForSelector(popover, { hidden: true });
  await page.evaluate(() => { window.__bimaxHarness.dailyTokenCap = 0; });
  await page.click(trigger);
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('No daily cap'), {}, popover);
  assert.equal(await page.$(popover + ' meter'), null);
  await clickLabel(page, popover, 'Provider keys');
  await page.waitForSelector('[aria-label="NVIDIA NIM keys"]', { visible: true });
  assert.match(await page.$eval('[aria-label="NVIDIA NIM keys"]', node => node.parentElement.innerText), /Key pool · 2 keys/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[aria-label="NVIDIA NIM keys"]', { hidden: true });
}

async function checkProfileMenu(page) {
  const profile = '#sidebar-profile';
  const menu = '[role="menu"][aria-label="Profile"]';
  const isSelected = '[role="menuitemradio"][aria-checked="true"]';
  await page.focus(profile);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Settings');
  await clickLabel(page, menu, 'Themes');
  const original = await page.$eval(menu + ' ' + isSelected, item => item.textContent.trim());
  const choice = original === 'Starlight' ? 'Moonlight' : 'Starlight';
  await clickLabel(page, menu, choice);
  await page.waitForFunction(theme => localStorage.getItem('bimax:appearance') === theme
    && document.documentElement.dataset.appearance === theme, {}, choice.toLowerCase());
  await page.waitForSelector(menu, { hidden: true });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'sidebar-profile');
  await page.keyboard.press('Enter');
  await clickLabel(page, menu, 'Themes');
  await page.waitForSelector(menu + ' ' + isSelected);
  assert.equal(await page.$eval(menu + ' ' + isSelected, item => item.textContent.trim()), choice);
  await clickLabel(page, menu, original);
  await page.waitForSelector(menu, { hidden: true });
  await page.click(profile);
  await clickLabel(page, menu, 'Settings');
  await page.waitForSelector('.settings-shell', { visible: true });
  await page.click('[aria-label="Close settings"]');
  await page.waitForSelector('.settings-shell', { hidden: true });
}

try {
  for (const size of WINDOW_SIZES) {
    const { browser, page, pageErrors } = await openRenderer({ base, fixture: baseFixture(chatsFixture), size });
    page.setDefaultTimeout(9000);
    try {
      await page.waitForFunction(() => window.__bimaxHarness.calls.some(call => call.name === 'rendererReady'));
      await select(page, 'initial', []);
      await page.waitForSelector(empty);
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
      const panels = await checkPanelLayout(page, size.width, output && path.join(output, size.name + '-panels.png'), size.name === 'default');
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'dark' }]);
      const chrome = size.name === 'default' ? await checkPanelCornersAndFullscreen(page) : undefined;
      if (size.name !== 'wide') await checkUsagePopover(page);
      if (size.name === 'default') await checkProfileMenu(page);
      await select(page, 'saved', longHistory);
      await page.waitForSelector('[data-message-id="auth"]', { visible: true });
      await page.waitForSelector('[data-message-id="timeout"]', { visible: true });
      assert.equal(await page.$(empty), null);
      assert.equal(await page.$eval('[data-message-id="timeout"] h3', node => node.textContent), 'Provider timed out');
      assert.equal(await page.$eval('[data-message-id="auth"] button', node => node.textContent), 'Open Providers');
      await page.waitForFunction(() => {
        const summary = document.querySelector('[data-message-id="timeout"] summary');
        const rect = summary?.getBoundingClientRect();
        return rect && document.elementFromPoint(rect.x + 4, rect.y + rect.height / 2) === summary;
      });
      await page.click('[data-message-id="timeout"] summary');
      const technical = await page.waitForSelector('[data-message-id="timeout"] details[open]', { visible: true });
      assert.match(await technical.evaluate(node => node.textContent), /45s/);

      await page.type(input, 'Keep this draft');
      await page.waitForFunction(key => localStorage.getItem(key)?.includes('Keep this draft'), {}, `bimax:composer:v1:${PROJECT}#saved`);
      await page.evaluate(() => {
        const h = window.__bimaxHarness;
        h.picks = 0;
        window.bimax.pickFiles = () => new Promise(resolve => { ++h.picks; h.finishPick = resolve; });
        const send = window.bimax.send;
        window.bimax.send = message => {
          if (!message.text?.startsWith('\0composer:ingest:')) return send(message);
          h.callbacks.msg.forEach(callback => callback({
            t: 'queryResult', id: message.id, items: [{ label: 'read', value: '1', kind: 'path' }],
          }, 'saved'));
        };
      });
      const attach = '[aria-label="Attach files"]';
      await page.waitForSelector(attach + ':enabled');
      await page.click(attach);
      await page.waitForFunction(() => window.__bimaxHarness.picks === 1);
      assert.equal(await page.$('[role="dialog"][aria-label="Attach files"]'), null);
      await page.evaluate(() => window.__bimaxHarness.finishPick([]));
      await page.waitForSelector(attach + ':enabled');
      assert.equal(await page.$eval(input, node => node.value), 'Keep this draft');
      await page.click(attach);
      await page.waitForFunction(() => window.__bimaxHarness.picks === 2);
      await page.evaluate(() => window.__bimaxHarness.finishPick(['fixture-notes.txt']));
      await page.waitForSelector('[aria-label="Remove fixture-notes.txt"]');
      await page.waitForFunction(() => document.querySelector('.composer-attachments')?.textContent.includes('1 passage'));
      await page.click('[aria-label="Remove fixture-notes.txt"]');
      await page.waitForSelector('.composer-attachments', { hidden: true });
      await page.evaluate(() => {
        const h = window.__bimaxHarness;
        window.bimax.threads.create = () => new Promise(resolve => { h.finishCreate = resolve; });
      });
      await page.click('.inspector-chrome-toggle');
      await page.waitForSelector('[aria-label="Right panel pages"] [data-pane-page="files"]', { visible: true });
      await page.click('[aria-label="Right panel pages"] [data-pane-page="files"]');
      await page.evaluate(() => {
        const h = window.__bimaxHarness;
        h.callbacks.menu.forEach(callback => callback('new-thread'));
      });
      await page.waitForSelector('.chat-opening');
      assert.equal(await page.$(transcript), null);
      assert.equal(await page.$(empty), null);
      await page.evaluate(project => window.__bimaxHarness.callbacks.project.forEach(callback => callback(project)), PROJECT);
      await event(page, 'saved', 'stream_token', ['late from the old chat']);
      assert.equal(await page.$(transcript), null);
      assert.equal(await page.$(empty), null);
      await select(page, 'new', []);
      await page.evaluate(() => window.__bimaxHarness.finishCreate('new'));
      await page.waitForSelector(empty);
      assert.equal(await page.$eval('[aria-label="Workbench"] h2', node => node.textContent.trim()), 'Files');
      assert.equal(await page.$(transcript), null);
      assert.equal(await page.$eval(input, node => node.value), '');
      if (output && size.name === 'default') await page.screenshot({ path: path.join(output, 'new-chat.png') });
      await page.type(input, 'Plan a feature');
      assert.equal(await page.$eval(input, node => node.value), 'Plan a feature');
      if (size.name === 'default') {
        await page.click('.composer-model');
        await page.waitForSelector('[role="dialog"]', { visible: true });
        await page.keyboard.press('Escape');
        await page.waitForSelector('[role="dialog"]', { hidden: true });
        const sidebar = 'nav[aria-label="Navigation"]';
        const navText = await page.$eval(sidebar, node => node.innerText);
        assert.match(navText, /Repair the catalog/);
        assert.doesNotMatch(navText, /Untitled|A different project|A quick conversation|New chat/);
        await clickLabel(page, sidebar, 'Browse chats');
        await page.waitForSelector('#chat-library-heading');
        await page.waitForSelector('#older-chats-heading');
        const gallery = '[aria-labelledby="chat-library-heading"]';
        const galleryText = await page.$eval(gallery, node => node.innerText);
        assert.match(galleryText, /Library notes/);
        assert.match(galleryText, /Restoring the original catalog/);
        assert.equal(galleryText.match(/Chat without a title/g)?.length, 1);
        assert.doesNotMatch(galleryText, /A different project|A quick conversation|\(no messages yet\)/);
        await page.type('[aria-label="Search chats"]', 'library');
        await page.waitForFunction(selector => !document.querySelector(selector)?.innerText.includes('Repair the catalog'), {}, gallery);
        await page.evaluate(({ selectedState }) => {
          const h = window.__bimaxHarness;
          window.bimax.threads.select = async id => {
            h.openedChat = id;
            h.callbacks.threadSelected.forEach(callback => callback({ id, state: selectedState }));
            return true;
          };
        }, { selectedState: state(longHistory) });
        await clickLabel(page, gallery, 'Library notes');
        await page.waitForSelector(transcript);
        assert.equal(await page.evaluate(() => window.__bimaxHarness.openedChat), 'older-chat');
        await clickLabel(page, sidebar, 'Workspace');
        await page.waitForSelector('#workspace-heading');
        const workspace = await page.$eval('[aria-label="Project activity"]', node => node.innerText);
        assert.match(workspace, /Recent work/);
        assert.match(workspace, /A different project/);
        await clickLabel(page, sidebar, 'Repair the catalog');
        await page.waitForSelector(transcript);
        assert.equal(await page.evaluate(() => window.__bimaxHarness.openedChat), 'saved');
      }

      await select(page, 'saved', longHistory);
      await page.waitForFunction(selector => document.querySelector(selector)?.value === 'Keep this draft', {}, input);
      assert.equal(await page.$(empty), null);
      await page.click('button[title="Open saved artifacts"]');
      await page.waitForSelector('[aria-label="Workbench"]', { visible: true });
      await page.waitForFunction(() => {
        const button = document.querySelector('[aria-label="Hide the panel"]');
        const rect = button?.getBoundingClientRect();
        return rect && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
          && !document.querySelector('[data-flight-inspector]');
      });
      await page.waitForSelector(scroll);
      const scrollBounds = await (await page.$(scroll)).boundingBox();
      await page.mouse.move(scrollBounds.x + scrollBounds.width / 2, scrollBounds.y + scrollBounds.height / 2);
      await page.mouse.wheel({ deltaY: -400 });
      await page.waitForSelector(jump);
      const jumpFloats = () => page.evaluate(({ scroll, jump, height }) => {
        const transcript = document.querySelector(scroll).getBoundingClientRect();
        const button = document.querySelector(jump).getBoundingClientRect();
        return Math.abs(transcript.height - height) <= 1 && button.bottom <= transcript.bottom && button.top > transcript.top;
      }, { scroll, jump, height: scrollBounds.height });
      assert(await jumpFloats());
      if (size.name === 'minimum') {
        const footer = await page.addStyleTag({ content: '.chat-scroll-actions { position: static; }' });
        assert.equal(await jumpFloats(), false);
        await footer.evaluate(node => node.remove());
      }

      await event(page, 'saved', 'spinner_state', ['thinking', 'Fixture is streaming']);
      await event(page, 'saved', 'stream_token', ['Streaming fixture\n\n' + table]);
      assert(await page.$(jump));
      await page.click(jump);
      await page.waitForSelector('[data-message-id="live-response"] table');
      await page.waitForFunction(selector => {
        const node = document.querySelector(selector);
        return node.scrollHeight - node.scrollTop - node.clientHeight <= 48;
      }, {}, scroll);
      const finished = 'Streaming fixture\n\n' + table;
      await event(page, 'saved', 'message', [message('final', 'assistant', finished).msg]);
      await event(page, 'saved', 'spinner_state', ['idle', '']);
      await page.waitForSelector('[data-message-id="final"] table', { visible: true });
      await page.waitForFunction((scroll, jump) => {
        const list = document.querySelector(scroll);
        return !document.querySelector(jump) && list.scrollHeight - list.scrollTop - list.clientHeight <= 48;
      }, {}, scroll, jump);
      assert.equal(await page.$('[data-message-id="live-response"]'), null);
      assert(await page.$eval(input, node => node.value === 'Keep this draft'));
      const bounds = await page.evaluate(expectLocalTableScroll => {
        const box = node => node.getBoundingClientRect();
        const stage = box(document.querySelector('[data-chat-stage]'));
        const composer = box(document.querySelector('[data-chat-composer]'));
        const field = box(document.querySelector('[data-bimax-composer]'));
        const send = box(document.querySelector('.composer-send'));
        const model = document.querySelector('.composer-model');
        return { fullWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
          fieldFits: field.left >= stage.left && field.right <= stage.right,
          sendFits: send.left >= stage.left && send.right <= stage.right,
          sendIsCircle: send.width === send.height && parseInt(getComputedStyle(document.querySelector('.composer-send')).borderRadius, 10) >= send.width / 2,
          modelFitsWithoutBorder: box(model).left >= stage.left && box(model).right <= stage.right && getComputedStyle(model).borderLeftWidth === '0px',
          composerBelowChat: stage.bottom <= composer.top,
          tableFits: [...document.querySelectorAll('[data-message-id="final"] .md-table-scroll')]
            .some(node => box(node).left >= stage.left && box(node).right <= stage.right
              && (!expectLocalTableScroll || node.scrollWidth > node.clientWidth)) };
      }, size.name !== 'large');
      assert(bounds.fullWidth <= bounds.viewportWidth && bounds.fieldFits && bounds.sendFits && bounds.sendIsCircle && bounds.modelFitsWithoutBorder && bounds.composerBelowChat && bounds.tableFits, JSON.stringify(bounds));
      if (output) await page.screenshot({ path: path.join(output, size.name + '.png') });

      await page.evaluate(() => {
        const h = window.__bimaxHarness;
        h.submissions = [];
        window.bimax.submit = async (id, inputId, text) => {
          h.submissions.push({ id, inputId, text });
          if (h.submissions.length === 1) return { ok: false, error: 'Fixture rejected the first send' };
          h.callbacks.msg.forEach(callback => callback({ t: 'event', name: 'thread_user', args: [text, inputId] }, id));
          return { ok: true };
        };
      });
      await page.click('[aria-label="Send message"]');
      await page.waitForSelector('[aria-label="Retry send"]');
      assert.equal(await page.$eval(input, node => node.value), 'Keep this draft');
      const first = await page.evaluate(() => window.__bimaxHarness.submissions[0]);
      assert.equal(await page.$('[data-message-id="input-' + first.inputId + '"]'), null);
      await page.click('[aria-label="Retry send"]');
      await page.waitForFunction(selector => document.querySelector(selector)?.value === '', {}, input);
      await page.waitForSelector('[data-message-id="input-' + first.inputId + '"]');
      assert.equal((await page.$$('[data-message-id="input-' + first.inputId + '"]')).length, 1);
      const submissions = await page.evaluate(() => window.__bimaxHarness.submissions);
      assert.deepEqual(submissions, [first, first]);
      await event(page, 'saved', 'spinner_state', ['thinking', 'Fixture still working']);
      await page.waitForSelector('[aria-label="Hold next message for review"]');
      await page.type(input, 'Held follow-up');
      await page.click('[aria-label="Hold next message for review"]');
      await page.waitForSelector('[aria-label="Send now"]:disabled');
      assert.equal(await page.evaluate(() => window.__bimaxHarness.submissions.length), 2);
      await event(page, 'saved', 'spinner_state', ['idle', '']);
      await page.waitForSelector('[aria-label="Send now"]:enabled');

      await page.evaluate(({ items }) => {
        const h = window.__bimaxHarness;
        window.bimax.threads.olderMessages = async (id, revision, before) => {
          h.calls.push({ name: 'olderMessages', id, revision, before });
          return { before: 0, items };
        };
      }, { items: [message('older', 'assistant', '56.')] });
      await select(page, 'older-chat', [message('hidden', 'system', 'Internal status', 'info')], { revision: 17, before: 1 });
      await page.waitForSelector('[data-message-id="older"]', { visible: true });
      assert.match(await page.$eval('[data-message-id="older"]', node => node.innerText), /56\./);
      assert.equal(await page.$(empty), null);
      assert.deepEqual(pageErrors, []);
      results[size.name] = { ...bounds, panels, chrome, scrollAndStreamPassed: true, providerCardsPassed: true,
        draftSurvivedChatSwitch: true, retryUsedSameId: true, acceptedMessageCount: 1, heldFollowUpWaited: true,
        olderPageOpened: true, directPickerCancelAndAttach: true };
    } catch (error) {
      console.error(size.name, pageErrors, await page.evaluate(() => document.body.innerText.slice(0, 1000)));
      if (output) await page.screenshot({ path: path.join(output, size.name + '-failure.png') });
      throw error;
    } finally {
      await browser.close();
    }
  }
  results.regressionChecks = { inFlowJumpMutationRejected: true, savedNumericReplyVisible: true, savedChatNavigation: true };
  if (output) writeFileSync(path.join(output, 'report.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(results, null, 2));
} finally {
  server.close();
}
