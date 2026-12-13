#!/usr/bin/env node
// Uses the installed app's real main process, preload, engine, renderer and storage with a deterministic HTTP provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { checkPanelLayout } from './panel-layout.mjs';

const bundle = path.resolve(process.argv[2] || '/Applications/Bimax.app');
const evidence = path.resolve(process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-chat-evidence-')));
fs.mkdirSync(evidence, { recursive: true });
const fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-chat-installed-')));
const profile = path.join(fixture, 'profile');
const project = path.join(fixture, 'library');
const config = path.join(fixture, 'config');
for (const directory of [profile, project, config]) fs.mkdirSync(directory);
execFileSync('git', ['init', '-q', project]);
fs.writeFileSync(path.join(project, 'README.md'), '# Library fixture\n');
const legacyDirectory = path.join(project, '.breakglass', 'sessions');
fs.mkdirSync(legacyDirectory, { recursive: true });
fs.writeFileSync(path.join(legacyDirectory, 'sessions-meta.jsonl'), JSON.stringify({
  id: 'older-library-fixture', title: '(no messages yet)', summary: 'Older lending records', cwd: project,
  startedAt: '2024-01-02T03:04:00Z', messageCount: 4,
}) + '\n');
const model = 'z-ai/glm-4.7';
fs.writeFileSync(path.join(config, 'config.json'), JSON.stringify({
  provider: 'nvidia', model, onboardingComplete: true, autoIndex: false, autoResumeAgents: false, autoContinueOutcome: false,
}));
const draftA = 'Draft A stays in the library chat.';
const draftB = 'Draft B stays in the catalog chat.';
const titleA = 'Library discussion';
const titleB = 'Catalog discussion';
const starter = 'Library streaming proof starts here.';
const tail = 'Library streaming proof ends here.';
const reasoning = 'Group the shelves by subject and keep location labels consistent.';
const prompt = 'Write a long Markdown guide to organizing a small library. Explain it in plain language without using tools.';
const wideTable = ['| A | B | C | D | E | F | G | H |', '|---|---|---|---|---|---|---|---|',
  '| Accession | Bookcase | Collection | Due date | Edition | Format | Genre | Handling |'].join('\n');
const code = 'const catalog = "' + 'Accession and permanent location codes. '.repeat(6) + '";\n  index(catalog);';
const longInlineCode = 'reference_location_code_'.repeat(12);
const response = [starter, ...Array.from({ length: 22 }, (_, i) =>
  `## Shelf ${i + 1}\n\nOrganize the books by subject. Mark the location on the catalog card and record the edition, format, and lending history. Reserve space for new books and check the labels every season.`),
wideTable, `The field \`${longInlineCode}\` belongs to the [catalog](https://example.com/catalog).`,
'```js\n' + code + '\n```', tail].join('\n\n');
const chunks = response.match(/[\s\S]{1,88}/g);
let release;
const released = new Promise(resolve => { release = resolve; });
const requests = [];
const server = http.createServer(async (req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model', owned_by: 'nvidia' }] }));
  }
  if (!req.url.endsWith('/chat/completions')) return res.writeHead(404).end('{}');
  const parts = [];
  for await (const part of req) parts.push(part);
  const input = JSON.parse(Buffer.concat(parts));
  const naming = input.messages.some(message => message.role === 'system' && String(message.content).startsWith('You name conversations.'));
  const record = { kind: naming ? 'title' : 'reply', model: input.model,
    sawPrompt: input.messages.some(message => JSON.stringify(message.content).includes(prompt)), chunks: 0, done: false };
  requests.push(record);
  assert.equal(req.headers.authorization, 'Bearer bimax-fixture-key');
  const frame = (delta, finish_reason = null) =>
    ({ id: 'library-proof', object: 'chat.completion.chunk', model: input.model, choices: [{ index: 0, delta, finish_reason }] });
  if (naming) {
    const title = 'Library organization guide';
    record.done = true;
    if (!input.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'library-title', object: 'chat.completion', model: input.model,
      choices: [{ index: 0, message: { role: 'assistant', content: title }, finish_reason: 'stop' }],
    }));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    return res.end('data: ' + JSON.stringify(frame({ content: title }, 'stop')) + '\n\ndata: [DONE]\n\n');
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify(frame({ reasoning_content: reasoning })) + '\n\n');
  for (const [index, content] of chunks.entries()) {
    if (index === 4) await released;
    if (res.destroyed) return;
    res.write('data: ' + JSON.stringify(frame({ content })) + '\n\n');
    record.chunks++;
    await delay(45);
  }
  const done = { ...frame({}, 'stop'), usage: { prompt_tokens: 300, completion_tokens: 1150, total_tokens: 1450 } };
  record.done = true;
  res.end('data: ' + JSON.stringify(done) + '\n\ndata: [DONE]\n\n');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
const env = { ...process.env, BIMAX_BREAKGLASS_DIR: config, NVIDIA_API_KEY: 'bimax-fixture-key',
  BGW_PROVIDER: 'nvidia', BGW_BASE_URL: endpoint, BGW_MODEL: model,
  BIMAX_DESKTOP_PROVIDER: 'nvidia', BIMAX_DESKTOP_PROVIDER_BASE_URL: endpoint,
  BIMAX_AUTO_INDEX: '0', BIMAX_CODE_INDEX_REMOTE: '0', BIMAX_AUTO_RESUME_AGENTS: '0',
  BIMAX_AUTO_CONTINUE_OUTCOME: '0', BIMAX_RECORDER: '0', BIMAX_KEY_LEDGER_PATH: 'memory',
  BIMAX_MCP_BOOT_DELAY_MS: '3600000' };
delete env.BIMAX_CWD;
const appLog = fs.openSync(path.join(evidence, 'app.log'), 'a');
let child, browser, page;

async function until(check, description, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  throw new Error('Timed out waiting for ' + description);
}
async function start(size) {
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
  child = spawn(path.join(bundle, 'Contents/MacOS/Bimax'), [
    '--user-data-dir=' + profile, '--remote-debugging-port=0', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling',
  ], { cwd: fixture, env, stdio: ['ignore', appLog, appLog] });
  const port = await until(() => {
    try { return Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); }
    catch { return 0; }
  }, 'the installed app debug port');
  browser = await until(() => puppeteer.connect({ browserURL: 'http://127.0.0.1:' + port, protocolTimeout: 12000 }).catch(() => null), 'Chromium connection');
  page = await until(async () => (await browser.pages()).find(candidate => candidate.url().includes('/Contents/Resources/app.asar/out/renderer/index.html')), 'the app renderer');
  assert(page.url().startsWith('file://' + bundle + '/'), page.url());
  page.setDefaultTimeout(12000);
  await page.setViewport(size);
  await page.waitForFunction(() => window.bimax?.threads?.list);
}
async function stop() {
  browser?.disconnect();
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await Promise.race([exited, delay(3500)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await exited;
  }
}
const field = 'textarea[data-bimax-composer]';
const workbench = '[aria-label="Workbench"]';
const scroller = '[data-chat-transcript] [data-virtuoso-scroller]';
const jump = '.chat-scroll-actions button';
const snapshot = id => path.join(profile, 'threads', id + '.json');
const hash = value => createHash('sha256').update(value).digest('hex');
const replyRequests = () => requests.filter(request => request.kind === 'reply');
const waitActive = id => page.waitForFunction(async id => (await window.bimax.threads.list()).activeId === id, {}, id);
const waitDraftless = id => page.waitForFunction(async ({ id, field }) => {
  const list = await window.bimax.threads.list();
  const composer = document.querySelector(field);
  return list.activeId === id && document.activeElement === composer && composer?.value === '';
}, {}, { id, field });
const waitDraft = (id, text) => page.waitForFunction(({ key, text, field }) =>
  document.querySelector(field)?.value === text && JSON.parse(localStorage.getItem(key) || '{}').draft?.text === text,
{}, { key: `bimax:composer:v1:${project}#${id}`, text, field });

async function click(selector) {
  await page.waitForSelector(selector, { visible: true });
  await page.waitForFunction(selector => {
    const button = document.querySelector(selector);
    const rect = button?.getBoundingClientRect();
    return rect && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }, {}, selector);
  await page.click(selector);
}
async function selectChat(id) {
  // Select the exact fixture chat while the separate Artifacts pane is open. The test also opens
  // a saved chat through Workspace after restart, exercising the regular navigation path.
  assert.equal(await page.evaluate(id => window.bimax.threads.select(id), id), true);
  await waitActive(id);
}
async function showArtifacts() {
  await click('button[title="Open saved artifacts"]');
  await page.waitForFunction(selector => document.querySelector(selector + ' h2')?.textContent === 'Artifacts', {}, workbench);
}
async function assertFinal(id) {
  const message = await until(() => {
    const disk = JSON.parse(fs.readFileSync(snapshot(id), 'utf8'));
    const relevant = disk.state.items.filter(item => item.kind === 'msg' && item.msg.role === 'assistant');
    return relevant.some(item => item.msg.content.includes(tail)) && relevant.map(item => item.msg);
  }, 'the completed assistant reply on disk');
  assert.equal(message.length, 1);
  assert.equal(message[0].content, response);
  await page.waitForFunction(({ id, tail }) => [...document.querySelectorAll('[data-message-id]')]
    .some(node => node.dataset.messageId === id && node.innerText.includes(tail)), {}, { id: message[0].id, tail });
  return { id: message[0].id, bytes: Buffer.byteLength(message[0].content), sha256: hash(message[0].content) };
}

async function checkReplyViewport(messageId) {
  const waitForEnd = () => page.waitForFunction(({ scroller, jump, messageId }) => {
    const list = document.querySelector(scroller);
    const paragraph = [...list.querySelectorAll('[data-message-id]')]
      .find(node => node.dataset.messageId === messageId)?.querySelector('.md > p:last-child');
    return paragraph && !document.querySelector(jump)
      && list.scrollHeight - list.scrollTop - list.clientHeight <= 2
      && paragraph.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom;
  }, {}, { scroller, jump, messageId });
  await waitForEnd();
  const scrollBox = await (await page.$(scroller)).boundingBox();
  await page.mouse.move(scrollBox.x + scrollBox.width / 2, scrollBox.y + scrollBox.height / 2);
  await page.mouse.wheel({ deltaY: -8 });
  await page.waitForFunction(scroller => {
    const list = document.querySelector(scroller);
    const gap = list.scrollHeight - list.scrollTop - list.clientHeight;
    return gap >= 6 && gap < 48;
  }, {}, scroller);
  assert.equal(await page.$(jump), null, 'A small scroll near the end should keep following enabled');
  await page.mouse.wheel({ deltaY: -280 });
  await page.waitForSelector(jump, { visible: true });
  assert(await page.evaluate(({ scroller, jump, height }) => {
    const list = document.querySelector(scroller).getBoundingClientRect();
    const button = document.querySelector(jump);
    const box = button.getBoundingClientRect();
    return Math.abs(list.height - height) <= 1 && box.bottom <= list.bottom && box.top > list.top
      && button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }, { scroller, jump, height: scrollBox.height }), 'Jump should float over the transcript without shrinking it');
  await click(jump);
  await waitForEnd();
}

const selectionButton = '[data-artifact-action] button';
async function dragSelection(selector, end, reverse = false) {
  const { start, finish, expected } = await page.$eval(selector, (element, end) => {
    const text = element.firstChild;
    const point = offset => {
      const range = document.createRange();
      range.setStart(text, offset);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.left, y: rect.y + rect.height / 2, top: rect.top, bottom: rect.bottom };
    };
    return { start: point(0), finish: point(end), expected: text.textContent.slice(0, end) };
  }, end);
  const [from, to] = reverse ? [finish, start] : [start, finish];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(text => window.getSelection().toString() === text, {}, expected);
  await page.waitForSelector(selectionButton, { visible: true });
  await page.hover(selectionButton);
  assert(await page.$eval(selectionButton, async button => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    await Promise.allSettled(button.getAnimations().map(animation => animation.finished));
    const context = document.createElement('canvas').getContext('2d');
    context.fillStyle = getComputedStyle(button).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data[3] === 255;
  }), 'The hovered button should have an opaque background');
  const box = await (await page.$(selectionButton)).boundingBox();
  const viewport = page.viewport();
  const center = Math.max(8 + box.width / 2, Math.min(to.x, viewport.width - 8 - box.width / 2));
  assert(Math.abs(box.x + box.width / 2 - center) <= 5,
    `Expected selection button center ${center}, got ${box.x + box.width / 2}`);
  assert(reverse ? box.y + box.height <= to.top - 4 : box.y >= to.bottom + 4,
    'Button should sit outside the highlighted line');
}

async function saveSelection(title, text) {
  await click(selectionButton);
  const handle = await page.waitForFunction(async title => (await window.bimax.outputs.list()).find(item => item.title === title), {}, title);
  const { id } = await handle.jsonValue();
  await handle.dispose();
  assert.equal((await page.evaluate(id => window.bimax.outputs.read(id), id)).content, text);
}

async function checkCodeBlock() {
  const block = await page.waitForSelector('.chat-code:has(pre[data-artifact-code="js"])', { visible: true });
  const layout = await block.evaluate((card, expected) => {
    const header = card.querySelector('.chat-code-header');
    const pre = card.querySelector('pre');
    const before = header.getBoundingClientRect();
    const startsBelowHeader = pre.getBoundingClientRect().top >= before.bottom - 1;
    const optionsVisible = [...header.querySelectorAll('button')].every(button =>
      getComputedStyle(button).visibility === 'visible' && button.getBoundingClientRect().width > 0);
    pre.scrollLeft = 80;
    const localScroll = pre.scrollLeft > 0 && header.getBoundingClientRect().left === before.left;
    pre.scrollLeft = 0;
    return { startsBelowHeader, optionsVisible, localScroll, exactCode: pre.textContent === expected };
  }, code);
  await block.dispose();
  assert.deepEqual(layout, { startsBelowHeader: true, optionsVisible: true, localScroll: true, exactCode: true });
  assert(await page.evaluate(() => {
    const link = document.querySelector('.md a[href="https://example.com/catalog"]');
    const paragraph = link.closest('p');
    return paragraph.scrollWidth <= paragraph.clientWidth + 1
      && getComputedStyle(link).textDecorationLine.includes('underline');
  }));

  await page.screenshot({ path: path.join(evidence, 'code-narrow.png') });
  await click('.chat-code .classic-keep-output');
  const saved = await page.waitForFunction(async () =>
    (await window.bimax.outputs.list()).find(output => output.title === 'Saved js artifact'));
  const { id } = await saved.jsonValue();
  await saved.dispose();
  assert.equal((await page.evaluate(id => window.bimax.outputs.read(id), id)).content, code);
  return id;
}

try {
  await start({ width: 720, height: 480 });
  await page.waitForSelector('#welcome-draft', { visible: true });
  assert.equal(await page.$eval('#welcome-draft', node => node.value), '');
  assert.equal(await page.evaluate(project => window.bimax.openProject(project), project), project);
  const a = await page.waitForFunction(async project => {
    const list = await window.bimax.threads.list();
    return list.threads.find(chat => chat.id === list.activeId && chat.root === project)?.id;
  }, {}, project).then(handle => handle.jsonValue());
  await page.waitForSelector(field, { visible: true });
  assert.equal(await page.$eval(field, node => node.value), '');
  assert.equal(await page.$('[data-composer-project-scope]'), null);
  const newButton = 'nav[aria-label="Navigation"] button.glass-pill';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt === 1) {
      await page.focus(newButton);
      await page.keyboard.down('Meta');
      await page.keyboard.press('n');
      await page.keyboard.up('Meta');
    } else await click(newButton);
    try { await waitDraftless(a); } catch (error) {
      throw new Error(`New did not refocus the same blank chat on attempt ${attempt + 1}`, { cause: error });
    }
  }
  assert.equal(await page.evaluate(async () => (await window.bimax.threads.list()).threads.length), 1);
  await until(() => fs.existsSync(snapshot(a)), 'the first blank chat to save');
  assert.deepEqual(fs.readdirSync(path.dirname(snapshot(a))).filter(file => file.endsWith('.json')), [a + '.json']);
  const narrowPanels = await checkPanelLayout(page, 720, path.join(evidence, 'panels-narrow.png'));
  assert.equal((await page.evaluate((id, title) => window.bimax.threads.rename(id, title), a, titleA)).ok, true);
  await click('.inspector-chrome-toggle');
  await click('[aria-label="Right panel pages"] [data-pane-page="files"]');
  await click('nav[aria-label="Navigation"] button.glass-pill');
  const b = await page.waitForFunction(async a => {
    const { activeId } = await window.bimax.threads.list();
    return activeId && activeId !== a ? activeId : null;
  }, {}, a).then(handle => handle.jsonValue());
  assert.equal(await page.$eval('.inspector-chrome-toggle', element => element.getAttribute('aria-expanded')), 'true');
  await page.waitForFunction(() => document.querySelector('#inspector h2')?.textContent.trim() === 'Files');
  assert.equal((await page.evaluate((id, title) => window.bimax.threads.rename(id, title), b, titleB)).ok, true);
  await page.waitForSelector(field, { visible: true });
  await page.type(field, draftB);
  await waitDraft(b, draftB);
  await selectChat(a);
  await showArtifacts();
  const artifact = await page.evaluate(id => window.bimax.outputs.save(id, {
    key: 'library-fixture-artifact', title: 'Library reference notes', format: 'markdown', content: '# Reference notes\n\nFixture artifact.',
  }), a);
  assert(artifact?.record.id);
  await click('.output-catalog button');
  await page.waitForSelector('.output-back', { visible: true });

  await page.waitForSelector(field, { visible: true });
  await page.type(field, prompt);
  await click('[aria-label="Send message"]');
  await page.waitForFunction(starter => [...document.querySelectorAll('[data-message-id="live-response"]')]
    .some(node => node.innerText.includes(starter)), { timeout: 35000 }, starter);
  assert.equal(replyRequests().length, 1);
  assert.equal(requests[0].done, false);
  assert.equal(requests[0].model, model);
  assert.equal(requests[0].sawPrompt, true);
  await page.type(field, draftA);
  await waitDraft(a, draftA);
  await page.screenshot({ path: path.join(evidence, 'streaming.png') });
  await selectChat(b);
  await waitDraft(b, draftB);
  await page.waitForFunction(selector => document.querySelector(selector + ' h2')?.textContent === 'Artifacts', {}, workbench);
  await page.waitForSelector('input[aria-label="Find artifacts"]', { visible: true });
  assert.equal(await page.$('.output-back'), null);
  assert.equal(await page.$('[data-message-id="live-response"]'), null);
  assert(!(await page.evaluate(() => document.querySelector('[data-chat-stage]').innerText)).includes(starter));
  assert.equal(requests[0].done, false);
  release();
  await until(() => requests[0].done, 'the HTTP stream to finish');
  await page.waitForFunction(async a => {
    const { threads } = await window.bimax.threads.list();
    return threads.find(chat => chat.id === a)?.outcome === 'completed';
  }, { timeout: 30000 }, a);
  await selectChat(a);
  await waitDraft(a, draftA);
  const before = await assertFinal(a);
  await checkReplyViewport(before.id);
  const codeArtifact = await checkCodeBlock();
  assert.equal(replyRequests().length, 1);
  await until(() => requests.some(request => request.kind === 'title' && request.done), 'the separate title call');
  await stop();

  await start({ width: 1180, height: 800 });
  await page.waitForFunction(() => document.querySelector('.welcome-action-primary')?.textContent.includes('Continue project'));
  await click('.welcome-action-primary');
  const continued = await page.waitForFunction(async (a, b) => {
    const list = await window.bimax.threads.list();
    const id = list.activeId;
    return id && id !== a && id !== b && id;
  }, {}, a, b).then(handle => handle.jsonValue());
  await page.waitForSelector('[data-chat-empty]');
  assert.equal(await page.$eval(field, node => node.value), '');
  const continuedSnapshot = await until(() => fs.existsSync(snapshot(continued))
    && JSON.parse(fs.readFileSync(snapshot(continued), 'utf8')), 'the new project chat to save');
  assert.equal(continuedSnapshot.summary.root, project);
  assert.equal(continuedSnapshot.state.items.filter(item => item.kind === 'msg').length, 0);
  await click('nav[aria-label="Navigation"] button:has(svg.lucide-layout-grid)');
  await click(`[aria-label="Project activity"] button[aria-label$="for ${titleA} in library"]`);
  await waitActive(a);
  await waitDraft(a, draftA);
  const normalPanels = await checkPanelLayout(page, 1180, path.join(evidence, 'panels-normal.png'));
  const asarSha256 = hash(fs.readFileSync(path.join(bundle, 'Contents/Resources/app.asar')));
  const panelLayout = { narrow: narrowPanels, normal: normalPanels };
  fs.writeFileSync(path.join(evidence, 'panel-proof.json'), JSON.stringify({ bundle, asarSha256, panelLayout }, null, 2) + '\n');
  const after = await assertFinal(a);
  assert.deepEqual(after, before);
  if (await page.$eval('.inspector-chrome-toggle', element => element.getAttribute('aria-expanded')) === 'true') {
    await click('.inspector-chrome-toggle');
    await page.waitForFunction(() => !document.querySelector('#inspector .evidence-studio'));
  }
  await click('.sidebar-chrome-toggle[aria-pressed="true"]');
  await page.waitForSelector('#sidebar', { hidden: true });
  await checkReplyViewport(after.id);
  const readingColumn = await page.evaluate(({ id, scroller }) => {
    const list = document.querySelector(scroller);
    const listBox = list.getBoundingClientRect();
    const paragraph = [...list.querySelectorAll('[data-message-id]')]
      .find(node => node.dataset.messageId === id).querySelector('.md > p:last-child').getBoundingClientRect();
    const composer = document.querySelector('.composer-column').getBoundingClientRect();
    return {
      leftGutter: paragraph.left - listBox.left,
      rightGutter: listBox.right - paragraph.right,
      replyWidth: paragraph.width,
      composerWidth: composer.width,
      leftAlignment: Math.abs(paragraph.left - composer.left),
    };
  }, { id: after.id, scroller });
  assert(readingColumn.leftGutter >= 24 && Math.abs(readingColumn.replyWidth - 720) <= 1
    && Math.abs(readingColumn.leftGutter - readingColumn.rightGutter) <= 12
    && readingColumn.leftAlignment <= 12 && Math.abs(readingColumn.replyWidth - readingColumn.composerWidth) <= 12,
  JSON.stringify(readingColumn));
  await page.screenshot({ path: path.join(evidence, 'reply-centered.png') });

  const reply = `[data-message-id="${after.id}"]`;
  await dragSelection(`${reply} .md > p:last-child`, tail.length, true);
  assert.equal(await page.evaluate(() => window.getSelection().toString()), tail);
  await page.keyboard.press('Escape');
  await page.waitForSelector(selectionButton, { hidden: true });
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await dragSelection(`${reply} .md > p:last-child`, tail.length);
  assert.equal(await page.evaluate(() => window.getSelection().toString()), tail);
  await page.screenshot({ path: path.join(evidence, 'selection-hover.png') });
  await saveSelection('Text selection', tail);

  await click('[aria-label="Right panel pages"] [data-pane-page="files"]');
  await click('[title="README.md — open in editor"]');
  await page.waitForSelector('.cm-content', { visible: true });
  await page.click('.cm-content');
  await page.keyboard.down('Meta');
  await page.keyboard.press('a');
  await page.keyboard.up('Meta');
  await page.waitForSelector(selectionButton, { visible: true });
  await saveSelection('README.md selection', '# Library fixture\n');

  await page.focus(scroller);
  await page.keyboard.press('Home');
  await click(`${reply} .conversation-thought-toggle`);
  const thought = await page.$eval(`${reply} .conversation-thought-content`, element => {
    const style = getComputedStyle(element);
    return { text: element.textContent, transparent: style.backgroundColor === 'rgba(0, 0, 0, 0)', border: style.borderTopWidth };
  });
  assert.deepEqual(thought, { text: reasoning, transparent: true, border: '0px' });
  await click(`${reply} .conversation-thought-toggle`);
  await click('.sidebar-chrome-toggle[aria-pressed="false"]');
  await page.waitForSelector('#sidebar nav[aria-label="Navigation"]', { visible: true });
  await page.waitForFunction(selector => document.querySelector(selector + ' h2')?.textContent === 'Artifacts', {}, workbench);
  await page.waitForFunction(() => !document.querySelector('[data-flight-inspector]'));
  await page.waitForSelector('.chat-project-caption', { visible: true });
  await page.click('.chat-project-caption');
  assert(await page.evaluate(() => {
    const caption = document.querySelector('.chat-project-caption');
    const sidebar = document.querySelector('nav[aria-label="Navigation"]');
    return caption.textContent.trim() === 'library'
      && !caption.closest('button, [role="button"], [aria-haspopup]')
      && !document.querySelector('[role="menu"]')
      && [...sidebar.querySelectorAll('button')].some(button => button.textContent.trim() === 'Recents')
      && [...sidebar.querySelectorAll('button')].some(button => button.textContent.trim().startsWith('Workspace'));
  }));
  const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert(noOverflow);
  await page.screenshot({ path: path.join(evidence, 'reopened.png') });
  const sidebar = 'nav[aria-label="Navigation"]';
  const sidebarList = await page.$eval(sidebar, element => element.innerText);
  assert(sidebarList.includes(titleA) && sidebarList.includes(titleB));
  assert(!sidebarList.includes('Untitled'));
  await click(sidebar + ' button:has(svg.lucide-arrow-right)');
  await page.waitForSelector('#chat-library-heading');
  await page.waitForSelector('[aria-labelledby="older-chats-heading"] button:has([title="Older lending records"])');
  await page.waitForFunction(() => !document.querySelector('[aria-labelledby="chat-library-heading"] button [title="New chat"]'));
  await page.type('[aria-label="Search chats"]', 'Catalog');
  await click(`[aria-labelledby="chat-library-heading"] button:has([title="${titleB}"])`);
  await waitActive(b);
  await waitDraft(b, draftB);
  await click(`${sidebar} button:has([title="${titleA}"])`);
  await waitActive(a);
  await waitDraft(a, draftA);
  const bItems = JSON.parse(fs.readFileSync(snapshot(b), 'utf8')).state.items;
  assert.equal(bItems.filter(item => item.kind === 'msg' && (item.msg.role === 'user' || item.msg.role === 'assistant')).length, 0);
  assert.equal(replyRequests().length, 1);
  assert.equal(requests.filter(request => request.kind === 'title').length, 1);
  const savedArtifact = await page.evaluate(id => window.bimax.outputs.read(id), artifact.record.id);
  assert.equal(savedArtifact.content, artifact.content);
  assert.equal((await page.evaluate(id => window.bimax.outputs.read(id), codeArtifact)).content, code);
  const report = { bundle, asarSha256,
    provider: 'deterministic loopback HTTP through the real Bimax engine', requests, reply: after, switchedBeforeCompletion: true,
    artifactsOpenBeforeAndAfterSwitch: true, previousArtifactPreviewCleared: true, savedArtifactMatchedAfterRelaunch: true,
    panelLayout, newChatKeptFilesOpen: true, continueProjectOpenedFreshChat: true,
    bothDraftsReopenedExactly: true, noCrossChatMessages: true, noOverflow, appRelaunched: true,
    staticProjectCaption: true, recentsAndWorkspaceInSidebar: true, savedChatTitlesAndExactNavigation: true, olderSessionTitleVisible: true,
    blankWelcomeAndNewChat: true, repeatedNewReusedBlank: true, unusedChatHiddenFromGallery: true, codeToolbarAndScrollVerified: true, exactCodeArtifactReopened: true,
    replyEndVisibleAfterJumpAtBothSizes: true, jumpFloatedWithoutResizing: true, minorScrollKeptFollowing: true, readingColumn,
    inlineReasoning: true, opaqueSelectionHover: true, forwardAndReverseSelectionAnchored: true, chatAndFilesSelectionSavedExactly: true };
  fs.writeFileSync(path.join(evidence, 'chat-proof.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error);
  console.error({ fixture, requests });
  if (page && !page.isClosed()) {
    console.error(await page.evaluate(() => document.body.innerText.slice(0, 1300)).catch(() => 'Renderer closed.'));
    await page.screenshot({ path: path.join(evidence, 'failed.png') }).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  release();
  await stop();
  server.closeAllConnections();
  server.close();
  fs.closeSync(appLog);
}
