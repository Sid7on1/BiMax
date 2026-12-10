// Run against the built Mac renderer with node scripts/ui/chat-composer-profile.mjs.
import assert from 'node:assert/strict';
import { baseFixture, PROJECT } from './fixtures.mjs';
import { openRenderer, serveRenderer, WINDOW_SIZES } from './harness.mjs';

const composer = '[data-bimax-composer]';
const centered = '[data-composer-centered]';
const profile = '#sidebar-profile';
const menu = '[role="menu"][aria-label="Profile"]';
const prompt = 'Keep my first draft until it is accepted.';

async function entry(page, label) {
  const button = await page.waitForFunction((menu, label) => [...document.querySelectorAll(menu + ' button')]
    .find(row => row.textContent.trim() === label), {}, menu, label);
  try { await button.asElement().click(); }
  finally { await button.dispose(); }
}

async function openProfile(page) {
  await page.focus(profile);
  await page.keyboard.press('Enter');
  await page.waitForFunction(menu => document.activeElement?.closest(menu), {}, menu);
}

async function checkAccountDetails(page, container, user) {
  await page.waitForFunction((selector, email) => document.querySelector(selector)?.innerText.includes(email), {}, container, user.email);
  const account = await page.$eval(container, node => ({ text: node.innerText,
    actions: [...node.querySelectorAll('button')].map(button => button.textContent.trim()) }));
  assert(account.actions.includes('Sign out'));
  assert(!account.text.includes(user.id));
  assert.doesNotMatch(account.text, /Account ID|account usage/i);
}

async function checkComposer(page, reduced) {
  await page.waitForSelector(centered + ' ' + composer);
  const initial = await page.$eval('.launch-console', node => node.getBoundingClientRect().top);
  const windowHeight = await page.evaluate(() => innerHeight);
  assert(initial > windowHeight * 0.34 && initial < windowHeight * 0.70, 'The empty composer must start near the center');
  await page.evaluate(() => {
    const fixture = window.__bimaxHarness;
    const originalAnimate = Element.prototype.animate;
    fixture.dockAnimations = [];
    Element.prototype.animate = function (keyframes, options) {
      if (this.matches('.chat-composer-slot')) fixture.dockAnimations.push(keyframes);
      return originalAnimate.call(this, keyframes, options);
    };
    fixture.originalComposer = document.querySelector('[data-bimax-composer]');
    fixture.sends = [];
    window.bimax.submit = (threadId, inputId, display) => new Promise(resolve => {
      fixture.sends.push({ threadId, inputId, display });
      fixture.finishSend = ok => {
        if (ok) fixture.callbacks.msg.forEach(handler => handler({ t: 'event', name: 'thread_user', args: [display, inputId] }, threadId));
        resolve(ok ? { ok } : { ok, error: 'Test rejection' });
      };
    });
  });
  await page.type(composer, prompt);
  assert(await page.$(centered), 'Typing must leave the draft centered');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__bimaxHarness.sends.length === 1);
  assert(await page.$(centered), 'The pending send must leave the draft centered');
  await page.evaluate(() => window.__bimaxHarness.finishSend(false));
  await page.waitForSelector('.composer-delivery [role="alert"]');
  assert(await page.$(centered));
  assert.equal(await page.$eval(composer, node => node.value), prompt);
  await page.focus(composer);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__bimaxHarness.sends.length === 2);
  await page.evaluate(() => window.__bimaxHarness.finishSend(true));
  await page.waitForFunction(() => !document.querySelector('[data-composer-centered]')
    && !document.querySelector('.chat-composer-slot').getAnimations().length
    && document.querySelector('[data-bimax-composer]')?.value === '');
  const result = await page.evaluate(() => {
    const fixture = window.__bimaxHarness;
    const textarea = document.querySelector('[data-bimax-composer]');
    const box = document.querySelector('.launch-console').getBoundingClientRect();
    return { sends: fixture.sends, motion: fixture.dockAnimations, sameComposer: textarea === fixture.originalComposer,
      text: textarea.value, bottom: innerHeight - box.bottom, widthFits: document.documentElement.scrollWidth === innerWidth };
  });
  assert.deepEqual(result.sends[1], result.sends[0]);
  assert.equal(result.sends[1].display, prompt);
  assert(result.sameComposer && result.widthFits && result.bottom >= 0 && result.bottom < 40);
  assert.equal(result.text, '');
  assert.equal(result.motion.length, reduced ? 0 : 1);
  if (!reduced) {
    assert.match(result.motion[0][0].transform, /^translateY\(-/);
    assert.equal(result.motion[0][1].transform, 'none');
  }
  await page.waitForFunction(prompt => document.querySelector('[data-chat-transcript]')?.textContent.includes(prompt), {}, prompt);
}

async function checkProfile(page, avatarUrl) {
  const user = { id: 'fixture-user', email: 'fixture@example.test', displayName: 'Fixture Person', avatarUrl };
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (request.url() !== avatarUrl) return void request.continue();
    void request.respond({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8" fill="blue"/></svg>' });
  });
  await page.evaluate(user => {
    window.bimax.tokenUsage = { get: async () => ({ dashboard: {
      day: '2026-12-10', total: { input: 12, output: 18, estimated: 0, pending: 0, cached: 0, reasoning: 0 },
      limits: { daily: 1000, perRun: 400 }, activities: [], models: [], runs: [], chats: [],
    }, chatNames: {} }) };
    window.__bimaxHarness.callbacks.account.forEach(callback => callback({ user }));
  }, user);
  await page.waitForFunction(profile => document.querySelector(profile + ' img')?.naturalWidth > 0, {}, profile);
  assert.equal(await page.$eval(profile + ' img', image => image.src), avatarUrl);
  const geometry = await page.evaluate(profile => {
    const centerX = box => box.left + box.width / 2;
    const centerY = box => box.top + box.height / 2;
    const button = document.querySelector(profile).getBoundingClientRect();
    const photo = document.querySelector(profile + ' img');
    const image = photo.getBoundingClientRect();
    const rail = photo.closest('.sidebar-rail').getBoundingClientRect();
    return { width: image.width, height: image.height, crop: getComputedStyle(photo).objectFit,
      buttonOffset: Math.hypot(centerX(image) - centerX(button), centerY(image) - centerY(button)),
      railOffset: Math.abs(centerX(image) - centerX(rail)) };
  }, profile);
  assert.deepEqual(geometry, { width: 20, height: 20, crop: 'cover', buttonOffset: 0, railOffset: 0 });

  await openProfile(page);
  const items = await page.$$eval(menu + ' button', buttons => buttons.map(button => [button.textContent.trim(), button.disabled]));
  assert.deepEqual(items, [['Settings', false], ['Themes', false], ['Help', true], ['API keys', false], ['Usage', false], ['Sign out', false]]);
  assert.equal(await page.$eval(menu, node => node.firstElementChild?.textContent?.trim()), user.email);
  assert.equal(await page.$eval(menu, node => node.lastElementChild?.textContent?.trim()), 'Sign out');

  await entry(page, 'Themes');
  const selected = await page.waitForSelector(menu + ' [aria-checked="true"]');
  const chosen = await selected.evaluate(item => item.textContent.trim());
  await entry(page, chosen === 'Moonlight' ? 'Starlight' : 'Moonlight');
  await page.waitForSelector(menu, { hidden: true });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'sidebar-profile');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.appearance), chosen === 'Moonlight' ? 'starlight' : 'moonlight');

  for (const [label, destination] of [['API keys', '[aria-label="NVIDIA NIM keys"]'],
    ['Usage', '[aria-label="Token limits"]'], ['Settings', '.settings-shell']]) {
    await openProfile(page);
    await entry(page, label);
    await page.waitForSelector(destination, { visible: true });
    if (label === 'Settings') {
      const account = await page.waitForFunction(() => [...document.querySelectorAll('.settings-nav button')]
        .find(button => button.textContent.trim() === 'Account'));
      await account.asElement().click();
      await checkAccountDetails(page, '.settings-shell', user);
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector(destination, { hidden: true });
  }
  await page.waitForSelector('#sidebar-usage');
  await page.evaluate(user => window.__bimaxHarness.callbacks.account.forEach(callback => callback({ user })), { ...user, avatarUrl: undefined });
  await page.waitForSelector(profile + ' svg');
  await page.evaluate(() => {
    const fixture = window.__bimaxHarness;
    window.bimax.account.providers = async () => null;
    fixture.signOutCalls = 0;
    window.bimax.account.signOut = async () => {
      fixture.signOutCalls++;
      if (fixture.signOutCalls === 1) return { ok: false, error: 'Sign-out failed in this fixture' };
      fixture.callbacks.account.forEach(callback => callback({ user: null }));
      return { ok: true };
    };
  });
  await openProfile(page);
  await entry(page, 'Sign out');
  await page.waitForFunction(menu => document.querySelector(menu + ' [role="alert"]')?.textContent.includes('Sign-out failed'), {}, menu);
  assert(await page.$(profile), 'A failed sign-out must keep the workspace open');
  await entry(page, 'Sign out');
  await page.waitForSelector('#bimax-sign-in-heading', { visible: true });
  assert.equal(await page.evaluate(() => window.__bimaxHarness.signOutCalls), 2);
}

const { base, server } = await serveRenderer();
try {
  for (const [index, avatar] of ['https://lh3.googleusercontent.com/a/fixture', 'https://avatars.githubusercontent.com/u/1234'].entries()) {
    const size = WINDOW_SIZES[index];
    const { browser, page, pageErrors } = await openRenderer({ base, fixture: baseFixture(), size });
    page.setDefaultTimeout(7000);
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: index ? 'reduce' : 'no-preference' }]);
      await page.waitForSelector('.project-welcome');
      await page.evaluate(project => {
        const state = { project, items: [], spinner: { state: 'idle', message: '' }, streaming: '', thinking: '',
          status: '', snapshot: null, todos: [], subagents: [], request: null, completions: { id: 0, items: [] },
          engine: { state: 'ready', detail: '' }, protocolMismatch: null, mode: '', tier: '', streamedChars: 0,
          diagnostics: [], notices: {}, capabilities: {}, review: null, awaitingNewTurn: false };
        window.__bimaxHarness.callbacks.threadSelected.forEach(callback => callback({ id: 'fixture-chat', state }));
      }, PROJECT);
      await checkComposer(page, Boolean(index));
      await checkProfile(page, avatar);
      assert.deepEqual(pageErrors, []);
      console.log(`PASS centered composer and profile at ${size.width} × ${size.height}`);
    } finally { await browser.close(); }
  }
} finally { server.close(); }
