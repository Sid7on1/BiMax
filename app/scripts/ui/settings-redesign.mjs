import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openRenderer, serveRenderer, WINDOW_SIZES } from './harness.mjs';
import { baseFixture } from './fixtures.mjs';

const pages = [
  ['General', 'Interface and notifications'],
  ['Keyboard shortcuts', 'Show quick task bar'],
  ['Providers', 'Saved provider keys'],
  ['Chat model', 'Reasoning and context'],
  ['Usage & limits', 'Today on this Mac'],
  ['Agent behavior', 'Git automation'],
  ['Agent safety', 'Shell boundary'],
  ['MCP Servers', 'Official MCP Registry'],
  ['Skills', 'Discover skills'],
  ['Installed', 'Catalog check fixture'],
  ['Extension updates', 'Available updates'],
  ['Account', 'tester@example.com'],
  ['Phone connection', 'Local pairing'],
  ['Voice', 'Spoken behavior'],
  ['Environment', 'Tools on this Mac'],
  ['ML Alchemist', 'Experiment steps'],
  ['Support', 'Hardware resources'],
];
const sections = {
  General: ['General', 'Keyboard shortcuts'],
  'Models & usage': ['Chat model', 'Providers', 'Usage & limits'],
  'Agent defaults': ['Agent safety', 'Agent behavior'],
  Extensions: ['MCP Servers', 'Skills', 'Installed', 'Extension updates'],
  'Account & devices': ['Account', 'Phone connection', 'Voice'],
  Support: ['Support', 'Environment', 'ML Alchemist'],
};

async function clickLabel(page, selector, label) {
  const handle = await page.waitForFunction((query, text) => [...document.querySelectorAll(query)]
    .find(node => node.textContent.trim() === text), {}, selector, label);
  await handle.asElement().click();
  await handle.dispose();
}

async function prepareFixture(page) {
  await page.evaluate(() => {
    const harness = window.__bimaxHarness;
    const bridge = window.bimax;
    harness.fixture.config.settingSources = { reasoningEffort: 'env' };
    const record = (name, payload) => harness.calls.push({ name, payload });
    const project = harness.fixture.project;
    const skill = { name: 'catalog-check', folder: 'catalog-check', scope: 'project', enabled: true, active: true,
      description: 'Catalog check fixture' };
    const details = { ...skill, body: 'Compare the inventory count.', files: ['SKILL.md'], tools: [] };
    const skillView = () => ({ ok: true, value: { hasProject: Boolean(project), skills: [skill] } });
    bridge.skills = {
      list: async () => skillView(),
      details: async (target, scope, folder) => {
        record('skills.details', { target, scope, folder });
        return { ok: true, value: details };
      },
      pick: async () => ({ ok: true, value: { ...details, name: 'imported-check', token: 'fixture' } }),
      import: async (target, scope, token) => { record('skills.import', { target, scope, token }); return skillView(); },
      setEnabled: async (target, scope, folder, enabled) => {
        record('skills.enabled', { target, scope, folder, enabled });
        skill.enabled = skill.active = enabled;
        return skillView();
      },
    };
    const servers = [];
    const tool = 'mcp__catalog-fixture__inventory_summary';
    const registryListing = { id: 'fixture-market', kind: 'mcp', name: 'Fixture inventory', publisher: 'example',
      available: true, version: '1.0.0', description: 'Fixture registry listing', permissions: ['External network connection'],
      transport: 'remote', hasIcon: true };
    const fallbackListing = { ...registryListing, id: 'fixture-fallback', name: 'Document archive',
      description: 'Find documents, notes and references across collections with long names.', hasIcon: false, transport: 'local' };
    const skillListing = { kind: 'skill', id: 'fixture-skill', name: 'Fixture workflow', publisher: 'example',
      version: 'deadbeef', description: 'Fixture workflow listing', available: true, permissions: [] };
    bridge.extensionsMarket = { request: async (target, request) => {
      record('extensions.' + request.action, { target, ...request });
      if (request.action === 'list') return { ok: true, value: {
        entries: request.query.kind === 'mcp' ? [registryListing, fallbackListing] : [skillListing], stale: false,
      } };
      if (request.action === 'icon' && request.id === 'fixture-market') return { ok: true,
        value: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=' };
      if (request.action === 'updates') return { ok: true, value: { updates: [], incomplete: false } };
      if (request.action === 'previewSkill') return { ok: true, value: { ...details, token: 'approved-fixture-preview' } };
      return { ok: true, value: true };
    } };
    bridge.mcpServers = { request: async (target, request) => {
      if (request.action !== 'list') record('mcp.' + request.action, { target, ...request });
      if (request.action === 'add') servers.push({ name: request.draft.name, scope: 'project',
        state: 'disabled', transport: 'stdio', tools: [] });
      if (request.action === 'probe') servers[0].preview = { tools: [tool] };
      if (request.action === 'connect') Object.assign(servers[0], { state: 'connected', tools: [tool], preview: undefined });
      if (request.action === 'disable' || request.action === 'disconnect') Object.assign(servers[0], { state: 'disabled', tools: [] });
      if (request.action === 'remove') servers.length = 0;
      return { ok: true, value: { servers } };
    } };
    const status = {
      enabled: false, busy: false, halted: false, paired: false, phoneConnected: false,
      relayStatus: 'offline', addresses: [{ address: '192.168.1.2', name: 'Wi-Fi fixture' }],
    };
    bridge.mobile = {
      status: async () => status,
      advertisement: async () => 'bimax-fixture-pairing',
      enable: async address => {
        record('mobile.enable', address);
        Object.assign(status, { address, enabled: true, relayStatus: 'online' });
        return { ok: true };
      },
    };
    bridge.tokenUsage = {
      get: async () => ({
        dashboard: { day: '2026-12-10', limits: harness.limits ?? { daily: 2000, perRun: 500 },
          total: { input: 120, output: 50, estimated: 5, pending: 2, cached: 2, reasoning: 0 }, activities: [],
          models: [], chats: [], runs: [] }, chatNames: {},
      }),
      setLimits: async limits => { harness.limits = limits; return true; },
    };
    const voice = {
      voices: [{ id: 'fixture-voice', name: 'Fixture Voice', language: 'en-US', quality: 'enhanced' }],
      automatic: 'fixture-voice', chosen: '', rate: 1, rates: [.8, 1, 1.2], speakUpdates: false, bargeIn: false,
    };
    bridge.voice = {
      available: async () => false,
      onEvent: () => () => {},
      voices: async () => voice,
      choose: async (id, rate) => { record('voice.choose', { id, rate }); voice.rate = rate; return true; },
      preview: async (id, rate) => { record('voice.preview', { id, rate }); return true; },
    };
    bridge.supervisor.engineLog = async () => 'Fixture diagnostic entry.';
    const id = 'settings-design';
    const send = bridge.send;
    bridge.send = message => {
      if (message.t === 'configSet') Object.assign(harness.fixture.config, message.patch);
      if (message.t === 'configGet' || message.t === 'configSet') {
        record('send', message);
        const reply = { t: 'configResult', id: message.id, config: harness.fixture.config };
        setTimeout(() => harness.callbacks.msg.forEach(callback => callback(reply, id)), 10);
      } else send(message);
    };
    const state = {
      project: harness.fixture.project, items: [], spinner: { state: 'idle', message: '' }, streaming: '', thinking: '',
      status: '', snapshot: null, todos: [], subagents: [], request: null, completions: { id: 0, items: [] },
      engine: { state: 'ready', detail: '' }, protocolMismatch: null, mode: '', tier: '', streamedChars: 0,
      diagnostics: [], notices: {}, capabilities: {}, review: null, awaitingNewTurn: false,
    };
    harness.callbacks.threadSelected.forEach(callback => callback({ id, state }));
  });
}

const { base, server } = await serveRenderer();
try {
  for (const size of WINDOW_SIZES.slice(0, 2)) {
    const fixture = baseFixture({
      recentProjects: [],
      account: { user: { id: 'fixture-private-id', email: 'tester@example.com', displayName: 'Test Account' } },
    });
    Object.assign(fixture.catalog.providers[0], { hasKey: false, keyCount: 0, keyHint: '' });
    const { browser, page, pageErrors } = await openRenderer({ base, fixture, size });
    const openPage = async label => {
      const section = Object.keys(sections).find(key => sections[key].includes(label));
      await clickLabel(page, '.settings-nav-item', section);
      await clickLabel(page, '.settings-subnav-item', label);
    };
    try {
      await page.waitForSelector('.project-welcome');
      await page.evaluate(() => {
        const bridge = window.bimax;
        bridge.getProject = async () => '';
        bridge.providers.localModels = async () => {
          const model = { id: 'local-fixture', label: 'Local fixture', servable: true };
          return { servable: [model], runtimes: [{ id: 'fixture', label: 'Local runtime', running: true,
            installed: true, baseURL: 'http://127.0.0.1:11434/v1', models: [model] }] };
        };
      });
      await clickLabel(page, '.welcome-actions button', 'Set up a model');
      await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] button')].some(button =>
        button.textContent.trim() === 'Use' && button.disabled));
      const provider = '[aria-label="NVIDIA NIM keys"]';
      await page.waitForSelector(provider, { visible: true });
      await page.focus(provider);
      await page.keyboard.press('Enter');
      await page.waitForSelector('textarea[placeholder="NVIDIA_API_KEY"]', { visible: true });
      await page.type('textarea[placeholder="NVIDIA_API_KEY"]', 'fixture-key');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] [role="status"]')].some(status =>
        status.textContent.includes('Provider saved. Open a project to choose a model.')));
      assert.equal(await page.evaluate(() => window.__bimaxHarness.calls.filter(call => call.name === 'providers.configure').length), 1);
      await page.keyboard.press('Escape');
      await page.waitForSelector('[role="dialog"]', { hidden: true });
      await page.waitForSelector('.project-welcome');
      await page.evaluate(() => { window.bimax.getProject = async () => window.__bimaxHarness.fixture.project; });
      await prepareFixture(page);
      await page.waitForSelector('#sidebar-profile');
      await page.click('#sidebar-profile');
      await clickLabel(page, '[role="menu"][aria-label="Profile"] button', 'Settings');
      await page.waitForSelector('.settings-shell');
      assert.equal(await page.$eval('.settings-heading h2', node => node.textContent), 'General');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Search settings');
      await page.type('[aria-label="Search settings"]', 'sandbox');
      await page.waitForFunction(() => document.querySelector('.settings-search-results')?.textContent.includes('Agent safety'));
      await page.click('[aria-label="Clear search"]');
      const routes = await page.$$eval('.settings-nav-item', nodes => nodes.map(node => node.textContent.trim()));
      assert.deepEqual(routes, Object.keys(sections));
      for (const [label, expected] of pages) {
        await openPage(label);
        await page.waitForFunction((heading, copy) =>
          document.querySelector('.settings-heading h2')?.textContent === heading
          && document.querySelector('.settings-page')?.innerText.includes(copy), {}, label, expected);
        const layout = await page.$eval('.settings-shell', shell => {
          const content = shell.querySelector('.settings-page');
          const rect = shell.getBoundingClientRect();
          return { selected: shell.querySelector('[aria-current=page]').textContent.trim(),
            overflow: content.scrollWidth - content.clientWidth, inside: rect.width <= innerWidth && rect.height <= innerHeight };
        });
        assert.equal(layout.selected, label);
        assert(layout.overflow <= 1 && layout.inside, `${label} overflows at ${size.name}`);
        if (process.env.BIMAX_SETTINGS_SHOTS && ['General', 'Usage & limits', 'Voice', 'Skills', 'MCP Servers', 'Support'].includes(label)) {
          await page.screenshot({ path: join(process.env.BIMAX_SETTINGS_SHOTS, `${size.name}-${label.split(' ')[0]}.png`) });
        }
      }

      await openPage('Agent safety');
      assert.equal(await page.$eval('.settings-page-scope', node => node.textContent), 'Default for projects');
      await page.waitForSelector('[aria-label="Sandboxed shell"]:disabled[aria-checked="true"]');
      await openPage('Chat model');
      await page.waitForFunction(() => [...document.querySelectorAll('.settings-row')].some(row =>
        row.textContent.includes('Set at launch') && row.querySelector('select:disabled')));
      await openPage('Support');

      await clickLabel(page, '.settings-page button', 'Engine log');
      await page.waitForFunction(() => document.querySelector('.settings-page pre')?.textContent === 'Fixture diagnostic entry.');
      await openPage('Phone connection');
      assert.equal(await page.evaluate(() => window.__bimaxHarness.calls.filter(call => call.name === 'mobile.enable').length), 0);
      await clickLabel(page, '.settings-page button', 'Enable phone connection');
      await page.waitForSelector('[aria-label="Pair your phone"] img');
      assert.equal(await page.evaluate(() => window.__bimaxHarness.calls.find(call => call.name === 'mobile.enable').payload), '192.168.1.2');
      await openPage('Voice');
      await page.click('.settings-voice-speeds label:last-child');
      await page.waitForSelector('input[name=settings-voice-speed][value="1.2"]:checked');
      await clickLabel(page, '.settings-page button', 'Preview');
      await page.waitForFunction(() => window.__bimaxHarness.calls.some(call => call.name === 'voice.preview' && call.payload.rate === 1.2));

      await openPage('MCP Servers');
      await page.waitForFunction(() => document.querySelector('.settings-extension-icon img')?.naturalWidth === 1);
      assert.equal(await page.$$eval('.settings-extension-grid summary', summaries => {
        const [first, second] = summaries.map(item => item.getBoundingClientRect());
        return Math.abs(first.y - second.y) < 2 ? 'columns' : 'stack';
      }), size.name === 'minimum' ? 'stack' : 'columns');
      assert.equal(await page.$$eval('.settings-extension-grid summary', summaries =>
        summaries.every(summary => summary.querySelector('.settings-extension-icon')?.getAttribute('aria-hidden') === 'true')), true);
      assert.equal(await page.$eval('.settings-extension-item:nth-child(2) summary', summary =>
        summary.querySelector('.settings-extension-icon svg') !== null), true);
      await page.type('[aria-label="Search marketplace"]', 'inventory');
      await page.waitForFunction(() => window.__bimaxHarness.calls.some(call =>
        call.name === 'extensions.list' && call.payload.query.search === 'inventory'));
      await page.click('[aria-label="Extension discovery"] .settings-extension-item > summary');
      await clickLabel(page, '[aria-label="Extension discovery"] button', 'Connect');
      await page.waitForFunction(() => window.__bimaxHarness.calls.some(call =>
        call.name === 'extensions.installMcp' && call.payload.version === '1.0.0'));
      await openPage('Skills');
      const addSkills = await page.$('.settings-market-import summary');
      assert(addSkills);
      await addSkills.focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('[aria-label="GitHub repository"]', { visible: true });
      await page.keyboard.press('Enter');
      await page.waitForSelector('[aria-label="Extension discovery"] .settings-extension-item > summary');
      await page.click('[aria-label="Extension discovery"] .settings-extension-item > summary');
      await clickLabel(page, '[aria-label="Extension discovery"] button', 'Preview skill');
      await page.waitForSelector('[aria-label="Skill installation preview"]');
      await clickLabel(page, '[aria-label="Skill installation preview"] button', 'Install skill');
      await page.waitForFunction(() => window.__bimaxHarness.calls.some(call =>
        call.name === 'extensions.installSkill' && call.payload.token === 'approved-fixture-preview'));
      await openPage('Installed');
      assert.equal(await page.evaluate(() => window.__bimaxHarness.calls.some(call => call.name === 'skills.details')), false);
      await page.click('.settings-extension-item > summary');
      await page.waitForSelector('[aria-label="Skill instructions"]', { visible: true });
      await clickLabel(page, '.settings-extension-item button', 'Disable skill');
      await page.waitForFunction(() => document.querySelector('.settings-extension-state')?.textContent.includes('Disabled'));
      await clickLabel(page, '.settings-extension-item button', 'Enable skill');
      await page.waitForFunction(() => document.querySelector('.settings-extension-state')?.textContent.includes('Available'));
      await clickLabel(page, '.settings-page button', 'Import SKILL.md');
      await page.waitForSelector('[aria-label="Import preview"]');
      await page.select('[aria-label="Skill scope"]', 'home');
      await clickLabel(page, '.settings-page button', 'Import skill');
      await page.waitForFunction(() => window.__bimaxHarness.calls.some(call => call.name === 'skills.import' && call.payload.scope === 'home'));

      await clickLabel(page, '.settings-page button:not([disabled])', 'Add server');
      await page.type('.settings-extension-form label:first-child input', 'catalog-fixture');
      await page.type('.settings-extension-form label:nth-child(3) input', '/opt/homebrew/bin/node');
      assert.equal(await page.$eval('.settings-extension-form details', item => item.open), false);
      await page.click('.settings-extension-form details > summary');
      await page.type('.settings-extension-form textarea', '/tmp/fixture/server.mjs');
      await clickLabel(page, '.settings-page button', 'Save disabled');
      const serverRow = '[aria-label="Configured MCP servers"] .settings-extension-item';
      await page.waitForSelector(serverRow + ' > summary');
      await page.click(serverRow + ' > summary');
      assert.doesNotMatch(await page.$eval(serverRow, node => node.textContent), /homebrew|fixture\/server/);
      assert.equal(await page.evaluate(() => window.__bimaxHarness.calls.some(call => call.name === 'mcp.connect')), false);
      await clickLabel(page, '.settings-extension-item button', 'Test & preview');
      await clickLabel(page, '.settings-extension-item button', 'Approve tools and connect');
      await page.waitForFunction(() => document.querySelector('.settings-extension-state')?.textContent.includes('Connected'));
      assert.doesNotMatch(await page.$eval(serverRow, node => node.textContent), /Test & preview/);
      await clickLabel(page, serverRow + ' button', 'Disconnect');
      await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Disabled'), {}, serverRow);
      assert.doesNotMatch(await page.$eval(serverRow, node => node.textContent), /inventory_summary/);

      await openPage('General');
      for (const [choice, appearance] of [['starlight', 'starlight'], ['moonlight', 'moonlight']]) {
        await page.click(`.settings-theme:has(input[value=${choice}])`);
        await page.waitForFunction(expected => document.documentElement.dataset.appearance === expected, {}, appearance);
        if (process.env.BIMAX_SETTINGS_SHOTS && appearance === 'starlight') {
          await page.screenshot({ path: join(process.env.BIMAX_SETTINGS_SHOTS, `${size.name}-General-light.png`) });
        }
      }
      await page.type('[aria-label="Search settings"]', 'temperature');
      await page.waitForSelector('.settings-search-results button');
      await page.click('.settings-search-results button');
      await page.waitForSelector('[data-settings-match] [aria-label=Temperature]:enabled', { visible: true });
      assert.equal(await page.$eval('.settings-heading h2', node => node.textContent), 'Chat model');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Temperature');

      await openPage('Agent safety');
      await page.click('[role=switch][aria-label="Diff approval"]:enabled');
      await page.waitForFunction(() => window.__bimaxHarness.fixture.config.diffApproval === false);
      await openPage('Agent behavior');
      await openPage('Agent safety');
      assert.equal(await page.$eval('[role=switch][aria-label="Diff approval"]', node => node.getAttribute('aria-checked')), 'false');

      await openPage('Usage & limits');
      const limitInputs = 'form[aria-label="Token limits"] input';
      await page.waitForSelector(limitInputs);
      for (const [index, value] of ['1680', '420'].entries()) {
        await page.$$eval(limitInputs, (nodes, i, text) => {
          const input = nodes[i];
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }, index, value);
      }
      assert.deepEqual(await page.$$eval(limitInputs, nodes => nodes.map(node => node.value)), ['1680', '420']);
      await clickLabel(page, '.settings-page button', 'Save limits');
      await page.waitForFunction(() => window.__bimaxHarness.limits?.daily === 1680 && window.__bimaxHarness.limits?.perRun === 420);
      await openPage('Providers');
      await page.click('.settings-page button.settings-action-card');
      await page.waitForSelector('[aria-label="NVIDIA NIM keys"]');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('.settings-heading h2')?.textContent === 'Providers');
      await openPage('Usage & limits');
      await page.waitForFunction(() => [...document.querySelectorAll('form[aria-label="Token limits"] input')]
        .map(node => node.value).join(',') === '1680,420');
      assert.deepEqual(pageErrors, []);
      console.log(`PASS ${size.name}: first-run model setup, six Settings sections, all 17 pages, extension discovery and approvals`);
    } catch (error) {
      console.error(size.name, pageErrors, (await page.evaluate(() => document.body.innerText)).slice(0, 420));
      throw error;
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
