import assert from 'node:assert/strict';
import { openRenderer, serveRenderer } from './harness.mjs';
import { baseFixture, PROJECT } from './fixtures.mjs';

const { base, server } = await serveRenderer();
const owner = 'artifact-race-chat';
const { browser, page, pageErrors } = await openRenderer({
  base, fixture: baseFixture({ artifacts: [], threadsActive: owner }),
});
page.setDefaultTimeout(8000);
const editor = '.output-source .cm-content';
const click = async label => {
  const handle = await page.waitForFunction(label => Array.from(document.querySelectorAll('.output-toolbar button'))
    .find(button => button.textContent === label && !button.disabled), {}, label);
  try { await handle.asElement().click(); } finally { await handle.dispose(); }
};

try {
  await page.waitForSelector('.project-welcome');
  await page.evaluate(({ owner, project }) => {
    const state = { project, items: [], spinner: { state: 'idle', message: '' }, streaming: '', thinking: '',
      status: '', snapshot: null, todos: [], subagents: [], request: null, completions: { id: 0, items: [] },
      engine: { state: 'ready', detail: '' }, protocolMismatch: null, mode: '', tier: '', streamedChars: 0,
      diagnostics: [], notices: {}, capabilities: {}, review: null, awaitingNewTurn: false };
    window.__bimaxHarness.callbacks.threadSelected.forEach(callback => callback({ id: owner, state }));
  }, { owner, project: PROJECT });
  await page.waitForSelector('[data-bimax-composer]');
  await page.evaluate(async () => {
    const owner = (await window.bimax.threads.list()).activeId;
    if (!owner) throw new Error('Fixture chat is missing');
    const version = { id: 'first', createdAt: new Date().toISOString(), sha256: '', byteLength: 7 };
    const document = { content: 'Initial', state: 'available', version,
      record: { id: 'race', format: 'markdown', title: 'Save race', ownerThreadId: owner, versions: [version] } };
    const proof = window.__bimaxHarness.artifactRace = { owner, document, saves: [] };
    Object.assign(window.bimax.outputs, {
      read: async () => proof.document,
      cancelPreview: async () => true,
      save: async (_owner, input) => {
        proof.saves.push(input);
        return await new Promise(resolve => {
          proof.complete = id => {
            const next = { ...version, id };
            proof.document = { ...proof.document, content: input.content, version: next,
              record: { ...proof.document.record, versions: [...proof.document.record.versions, next] } };
            resolve(proof.document);
          };
        });
      },
    });
    window.dispatchEvent(new CustomEvent('bimax:open-output', { detail: { id: 'race' } }));
  });
  await click('Source');
  await page.focus(editor);
  await page.keyboard.press('End');
  await page.keyboard.type(' save this');
  await click('Save version');
  await page.waitForFunction(() => window.__bimaxHarness.artifactRace.saves.length === 1);
  await page.focus(editor);
  await page.keyboard.press('End');
  await page.keyboard.type(' and keep typing');
  await page.evaluate(() => window.__bimaxHarness.artifactRace.complete('second'));
  await page.waitForFunction(() => document.querySelector('select[aria-label="Saved version"]')?.value === 'second');
  assert.equal(await page.$eval(editor, node => node.textContent), 'Initial save this and keep typing');
  await page.waitForFunction(() => {
    const { owner } = window.__bimaxHarness.artifactRace;
    return localStorage.getItem(`bimax:output-draft:${owner}:race:second`) === 'Initial save this and keep typing';
  });
  await click('Save version');
  await page.waitForFunction(() => window.__bimaxHarness.artifactRace.saves.length === 2);
  assert.deepEqual(await page.evaluate(() => window.__bimaxHarness.artifactRace.saves.map(save => [save.baseVersion, save.content])), [
    ['first', 'Initial save this'], ['second', 'Initial save this and keep typing'],
  ]);
  await page.evaluate(() => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (key.includes('bimax:output-draft:')) throw new Error('Draft cleanup fixture');
      return remove.call(this, key);
    };
    window.__bimaxHarness.artifactRace.complete('third');
  });
  await page.waitForFunction(() => document.querySelector('select[aria-label="Saved version"]')?.value === 'third');
  assert.equal(await page.$eval(editor, node => node.textContent), 'Initial save this and keep typing');
  assert.doesNotMatch(await page.$eval('.output-heading', node => node.textContent), /Unsaved draft/);
  assert.deepEqual(pageErrors, []);
  console.log('PASS delayed Artifact save retains newer edits, rebases the draft and survives local cleanup failure');
} finally {
  await browser.close();
  server.close();
}
