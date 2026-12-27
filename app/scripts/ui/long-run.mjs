// Run against the built renderer with `node app/scripts/ui/long-run.mjs [--shots=DIR]`.
import assert from 'node:assert/strict';
import { bridgeCalls, openRenderer, serveRenderer, settle, shot, typeInComposer, WINDOW_SIZES } from './harness.mjs';
import { baseFixture, PROJECT, uiSnapshot } from './fixtures.mjs';

const shots = process.argv.find(arg => arg.startsWith('--shots='))?.slice(8);
const owner = 'long-run-project';
const draft = 'Add exponential backoff to the fetch client.';
const goal = 'Test offline retries and document the timeout behavior.';
const composer = 'textarea[data-bimax-composer]';
const textarea = '.long-run textarea';
const budget = '.long-run input[type=number]';
const submit = '.long-run button[type=submit]';
const approval = 'button[aria-label="Approvals"]';

async function exercise(base, size) {
  const fixture = baseFixture({
    threadsActive: owner,
    threads: [{ id: owner, root: PROJECT, origin: 'project', title: 'Fetch client', status: 'idle', updatedAt: Date.now(), peers: [] }],
  });
  const { browser, page, pageErrors } = await openRenderer({ base, size, fixture });
  try {
    page.setDefaultTimeout(6000);
    await page.waitForSelector('.project-welcome');
    await page.evaluate(({ id, project, snapshot }) => {
      const state = {
        project, snapshot, items: [], spinner: { state: 'idle', message: '' }, streaming: '', thinking: '',
        status: '', todos: [], subagents: [], request: null, completions: { id: 0, items: [] },
        engine: { state: 'ready', detail: '' }, protocolMismatch: null, mode: '', tier: '', streamedChars: 0,
        diagnostics: [], notices: {}, capabilities: {}, review: null, awaitingNewTurn: false,
      };
      const harness = window.__bimaxHarness;
      harness.callbacks.threadSelected.forEach(select => select({ id, state }));
      window.bimax.threads.nightStart = (...args) => new Promise(resolve => {
        harness.calls.push({ name: 'threads.nightStart', payload: args });
        harness.finishStart = resolve;
      });
    }, { id: owner, project: PROJECT, snapshot: uiSnapshot({ sessions: [] }) });
    await settle(page);
    await typeInComposer(page, draft);
    const fill = async (selector, text) => {
      await page.$eval(selector, el => { el.focus(); el.select(); });
      await page.keyboard.sendCharacter(text);
    };
    const launches = async () => (await bridgeCalls(page))
      .filter(call => call.name === 'threads.nightStart').map(call => call.payload);
    const disabled = () => page.$eval(submit, button => button.disabled);
    const open = async () => {
      await page.click(approval);
      await page.locator('[role=menuitem] ::-p-text(Plan a long run…)').click();
      await page.waitForSelector('.long-run textarea:focus');
      assert.equal(await page.$eval(textarea, el => el.value), draft);
    };
    const closed = async () => {
      await page.waitForSelector('.long-run', { hidden: true });
      await page.waitForSelector(approval + ':focus');
      await settle(page);
      assert.equal(await page.$eval(composer, el => el.value), draft);
    };
    const checkLayout = async name => {
      await settle(page);
      assert.ok(await page.$eval('.long-run-dialog', dialog =>
        dialog.scrollWidth <= dialog.clientWidth + 1 && dialog.scrollHeight <= dialog.clientHeight + 1),
      'Controls must fit the project dialog at ' + size.name + ' / ' + name);
      if (shots) await shot(page, shots, size.name + '-' + name);
    };

    await open();
    assert.equal(await page.$eval('.long-run select', el => el.value), '8h');
    assert.equal(await page.$eval('.long-run input[type=checkbox]', el => el.checked), false);
    await checkLayout('duration');
    await page.select('.long-run select', 'clock');
    for (const hours of [20, 4]) {
      await page.$eval('.long-run input[type=time]', (el, hours) => {
        const time = new Date(Date.now() + hours * 3600_000).toTimeString().slice(0, 5);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, time);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, hours);
      assert.equal(await disabled(), hours > 16);
    }
    await checkLayout('clock');
    await page.keyboard.press('Escape');
    await closed();
    await open();

    await fill(textarea, '   ');
    assert.ok(await disabled());
    await fill(textarea, 'a'.repeat(4001));
    assert.equal(await page.$eval(textarea, el => el.value.length), 4000);
    await fill(textarea, '  ' + goal + '  ');
    for (const amount of ['0.99', '100.01', '1.001']) {
      await fill(budget, amount);
      assert.ok(await disabled(), 'Should reject $' + amount);
      assert.match(await page.$eval('.long-run [role=alert]', el => el.innerText), /\$1 to \$100/);
    }
    for (const amount of ['1', '100', '12.34']) {
      await fill(budget, amount);
      assert.equal(await disabled(), false, 'Should accept $' + amount);
    }
    await page.select('.long-run select', '168h');
    await page.click('.long-run input[type=checkbox]');
    assert.deepEqual(await launches(), []);
    await page.click(submit);
    await page.waitForSelector('.long-run button[type=submit]:disabled');
    await page.keyboard.press('Escape');
    assert.ok(await disabled());
    const payload = [goal, 12.34, '168h', owner, true];
    assert.deepEqual(await launches(), [payload]);
    const message = 'Commit your changes first.';
    await page.evaluate(error => window.__bimaxHarness.finishStart({ ok: false, error }), message);
    await page.waitForSelector('.long-run [role=alert]');
    assert.equal(await page.$eval('.long-run [role=alert]', el => el.innerText), message);
    await checkLayout('error');
    await page.click(submit);
    await page.waitForSelector('.long-run button[type=submit]:disabled');
    assert.deepEqual(await launches(), [payload, payload]);
    await page.evaluate(() => window.__bimaxHarness.finishStart({ ok: true }));
    await closed();
    assert.ok(!(await bridgeCalls(page)).some(call => call.name === 'send' && call.payload?.t === 'input'));
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
}

const { server, base } = await serveRenderer();
try {
  for (const size of WINDOW_SIZES.slice(0, 2)) {
    await exercise(base, size);
    console.log('Passed long run at ' + size.width + '×' + size.height);
  }
} finally {
  server.close();
}
