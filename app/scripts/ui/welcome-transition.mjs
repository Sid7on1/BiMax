/* global requestAnimationFrame, performance, window, document, getComputedStyle, DOMMatrix, innerWidth, console */
// Run after electron-vite build with electron scripts/ui/welcome-transition.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { assistantMessage, baseFixture, PROJECT } from './fixtures.mjs';
import { installBridge, serveRenderer, WINDOW_SIZES } from './renderer.mjs';

const profile = mkdtempSync(path.join(os.tmpdir(), 'bimax-welcome-motion-'));
app.setPath('userData', profile);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(profile, { recursive: true, force: true }));

async function exercise({ project, reply, route, reduced }) {
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const until = async (probe) => {
    const deadline = performance.now() + 3000;
    let result;
    while (!(result = probe()) && performance.now() < deadline) await nextFrame();
    if (!result) throw new Error('Timed out waiting for the expected view');
    return result;
  };
  const { callbacks, calls } = window.__bimaxHarness;
  const resume = route === 'Resume mission';
  const chooseFolder = route === 'Open project';
  const open = (id, items = []) => {
    callbacks.project.forEach(callback => callback(project));
    callbacks.threadSelected.forEach(callback => callback({ id, state: {
      project, items, spinner: { state: 'idle', message: '' }, streaming: '', thinking: '',
      status: '', snapshot: null, todos: [], subagents: [], request: null, completions: { id: 0, items: [] },
      engine: { state: 'ready', detail: '' }, protocolMismatch: null, mode: '', tier: '', streamedChars: 0,
      diagnostics: [], notices: {}, capabilities: {}, review: null, awaitingNewTurn: false,
    } }));
  };
  window.bimax.threads.select = async (id) => {
    calls.push({ name: 'select', id });
    open(id, [{ kind: 'msg', msg: reply }]);
    return true;
  };
  window.bimax.threads.runState = async (id) => id === 'saved' ? { id: 'run', canResume: true, status: 'interrupted', steps: [] } : null;
  window.bimax.threads.runAction = async (id, run, action) => {
    calls.push({ name: 'run', id, run, action });
    return { ok: true };
  };
  window.bimax.openProject = async (folder) => {
    if (folder !== project) return null;
    open('recent');
    return folder;
  };

  if (reduced === 'app') await until(() => document.documentElement.hasAttribute('data-reduce-motion'));
  const primary = await until(() => {
    const button = document.querySelector('.welcome-action-primary');
    return button?.textContent.trim() === route && button;
  });

  let cancelled;
  if (chooseFolder) {
    primary.click(); // The standard fixture cancels the picker.
    await nextFrame();
    await until(() => !primary.disabled);
    cancelled = {
      welcome: primary.isConnected && calls.some(call => call.name === 'pickFolder'),
      sidebar: document.querySelector('#sidebar').getBoundingClientRect().width > 0,
      animations: document.querySelector('.chat-canvas').getAnimations().length,
    };
    window.bimax.pickFolder = async () => { open('fresh'); return project; };
  }

  const readFrame = () => {
    const sidebar = document.querySelector('#sidebar');
    const canvas = document.querySelector('.chat-canvas');
    const style = getComputedStyle(canvas);
    return { width: sidebar.getBoundingClientRect().width, opacity: Number(style.opacity),
      x: style.transform === 'none' ? 0 : new DOMMatrix(style.transform).m41 };
  };
  primary.click();
  await until(() => document.querySelector('.chat-canvas[data-sidebar-joined]'));
  const frames = [];
  await until(() => {
    frames.push(readFrame());
    return !document.querySelector('[data-flight-sidebar]') && !document.querySelector('.chat-canvas').getAnimations().length;
  });

  const composer = await until(() => document.querySelector('[data-bimax-composer]'));
  composer.focus();
  const destination = await until(() => resume
    ? document.querySelector('[data-message-id="saved-reply"] [data-classic-markdown]')?.textContent
    : document.querySelector('[data-chat-empty] .chat-project-label')?.title);
  const usable = document.activeElement === composer && composer.value === ''
    && document.documentElement.scrollWidth === innerWidth && !document.querySelector('.project-welcome');
  if (chooseFolder) {
    if (!composer.placeholder.includes('what you expected')) throw new Error('No first-message guidance');
    const selector = '[aria-label="Approval required"]';
    const sent = [];
    window.bimax.threads.reply = async (...args) => { sent.push(args); return true; };
    for (const [id, label, expected] of [[1, 'Approve', 'Allow'], [2, 'Deny', 'Deny']]) {
      callbacks.msg.forEach(cb => cb({ t: 'request', kind: 'prompt', id, approvalToken: 'grant-' + id,
        question: 'Edit checkout.cjs?', body: 'Change one line', options: ['Allow', 'Allow for this task', 'Deny'] }, 'fresh'));
      const card = await until(() => document.querySelector('.chat-content ' + selector));
      const button = [...card.querySelectorAll('button')].find(b => b.textContent === label);
      // The resizable panel stays mounted at zero width while closed.
      if (!button || document.querySelectorAll(selector).length !== 1 || document.querySelector('.chat-canvas[data-inspector-joined]'))
        throw new Error('Expected one permission in chat with no panel switch');
      if (!card.textContent.includes('Edit checkout.cjs?') || !card.textContent.includes('Change one line'))
        throw new Error('Missing action details');
      if (id === 1) {
        for (const dismiss of ['Escape', 'Close']) {
          const popup = await until(() => document.querySelector('.chat-content ' + selector));
          if (dismiss === 'Escape') window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          else popup.querySelector('[aria-label="Dismiss approval"]').click();
          const reopen = await until(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Approval pending'));
          if (sent.length || document.querySelector(selector)) throw new Error('Dismissal answered the request');
          if (document.activeElement !== reopen) throw new Error('Pending approval lost keyboard focus');
          const escape = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
          reopen.dispatchEvent(escape);
          if (escape.defaultPrevented || sent.length) throw new Error('Collapsed approval captured Escape');
          reopen.click();
          await until(() => document.activeElement?.matches(selector));
        }
      }
      const reopened = await until(() => document.querySelector('.chat-content ' + selector));
      [...reopened.querySelectorAll('button')].find(b => b.textContent === label).click();
      await until(() => !document.querySelector(selector));
      if (JSON.stringify(sent.at(-1)) !== JSON.stringify(['fresh', id, expected, 'grant-' + id]))
        throw new Error('Incorrect grant response');
    }
    if (sent.length !== 2 || !composer.isConnected) throw new Error('Approval disrupted the conversation');
    const launcher = document.querySelector('button[aria-label="Git"]');
    if (!launcher?.disabled) throw new Error('Git should be disabled outside a repository');
    callbacks.msg.forEach(cb => cb({ t: 'request', kind: 'diff', id: 3, approvalToken: 'grant-3',
      question: 'Apply the new label?', body: '+New label', options: ['Approve', 'Reject'] }, 'fresh'));
    const popup = await until(() => document.querySelector('.chat-content ' + selector));
    [...popup.querySelectorAll('button')].find(b => b.textContent === 'View details').click();
    const focused = await until(() => document.activeElement?.matches(selector) && document.activeElement);
    if (document.querySelectorAll(selector).length !== 1 || !focused.closest('#inspector'))
      throw new Error('View details left an approval in chat');
    if (!focused.textContent.includes('Apply the new label?') || sent.length !== 2 || document.querySelector('#inspector h2')?.textContent.trim() !== 'Tool calls'
      || document.body.textContent.includes('not a git repository') || document.querySelector('[role="tab"][title="Git"]'))
      throw new Error('Incorrect non-Git approval details');
    [...focused.querySelectorAll('button')].find(b => b.textContent === 'Reject').click();
    await until(() => sent.length === 3 && !document.querySelector(selector));
    if (JSON.stringify(sent.at(-1)) !== JSON.stringify(['fresh', 3, 'Reject', 'grant-3'])) throw new Error('Wrong diff decision');
    callbacks.msg.forEach(cb => cb({ t: 'request', kind: 'prompt', id: 4, approvalToken: 'grant-4',
      question: 'Change title?', options: ['Allow', 'Deny'] }, 'fresh'));
    const single = async area => {
      const card = await until(() => document.querySelector(area + ' ' + selector));
      if (document.querySelectorAll(selector).length !== 1 || sent.length !== 3 || !card.textContent.includes('Change title?'))
        throw new Error('Moving the pending approval duplicated or answered it');
      return card;
    };
    await single('#inspector');
    document.querySelector('[aria-label="Right panel pages"] button[aria-label="Files"]').click();
    await single('.chat-content');
    document.querySelector('[aria-label="Right panel pages"] button[aria-label="Tool calls"]').click();
    await single('#inspector');
    callbacks.menu.forEach(cb => cb('toggle-panel'));
    const moved = await single('.chat-content');
    for (const [label, autonomy] of [['Work automatically in this project', 'auto'], ['Turbo', 'turbo'], ['Ask before changes', 'ask']]) {
      const start = calls.length;
      document.querySelector('button[aria-label="Approvals"]').click();
      const option = await until(() => [...document.querySelectorAll('[role="menuitemradio"]')].find(b => b.textContent === label || (autonomy === 'turbo' && b.textContent.startsWith(label))));
      if (autonomy === 'turbo') {
        const risk = option.querySelector('.text-orange-500');
        const canvas = document.createElement('canvas').getContext('2d');
        canvas.fillStyle = getComputedStyle(risk).color;
        canvas.fillRect(0, 0, 1, 1);
        const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data;
        if (!(r > g && g > b && r - b > 100)) throw new Error('Missing Turbo risk color');
      }
      option.click();
      const frame = await until(() => calls.slice(start).find(c => c.name === 'send' && c.payload?.t === 'controls')?.payload);
      if (frame.autonomy !== autonomy || (autonomy !== 'ask'
          ? frame.reconsiderId !== 4 || frame.approvalToken !== 'grant-4'
          : 'reconsiderId' in frame || 'approvalToken' in frame)) throw new Error('Wrong in-flight permission change');
      await until(() => !option.isConnected);
      const trigger = document.querySelector('button[aria-label="Approvals"]');
      const expected = { auto: 'Approvals', turbo: 'Turbo', ask: 'Ask me first' };
      if (trigger.textContent.trim() !== expected[autonomy]) throw new Error('Wrong approval label');
      await single('.chat-content');
    }
    [...moved.querySelectorAll('button')].find(b => b.textContent === 'Deny').click();
    await until(() => sent.length === 4 && !document.querySelector(selector));
    if (JSON.stringify(sent.at(-1)) !== JSON.stringify(['fresh', 4, 'Deny', 'grant-4'])) throw new Error('Wrong pending decision');
    callbacks.msg.forEach(cb => cb({ t: 'request', kind: 'prompt', id: 5, approvalToken: 'grant-5',
      question: 'Allow network access?', options: ['Yes', 'No'] }, 'fresh'));
    const network = await until(() => document.querySelector('.chat-content ' + selector));
    if (document.querySelectorAll(selector).length !== 1) throw new Error('Duplicate network approval');
    [...network.querySelectorAll('button')].find(b => b.textContent === 'No').click();
    await until(() => sent.length === 5 && !document.querySelector(selector));
    const clean = { project, generation: 1, branch: 'main', files: [], ahead: 0, behind: 0 };
    window.bimax.git.status = async () => clean;
    window.bimax.git.browse = async ({ worktree, commit, branch }) => ({
      worktrees: [{ path: '/linked', branch: 'topic' }], status: worktree ? { ...clean, branch: 'topic',
        files: [{ path: 'edited.ts', status: 'M', insertions: 1, deletions: 0 }] } : clean,
      branches: ['main', 'topic'], log: [{ hash: 'abcdef1234', subject: branch || (worktree ? 'Linked edit' : 'First commit'), when: 'now' }],
      patch: commit ? 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+replacement' : undefined,
    });
    callbacks.files.forEach(cb => cb(1));
    await until(() => !launcher.disabled);
    launcher.click();
    const trees = await until(() => document.querySelector('[aria-label="Browse worktree"]'));
    if (!document.body.textContent.includes('No changes') || !document.body.textContent.includes('First commit'))
      throw new Error('Clean repo lost Git history');
    trees.value = '/linked';
    trees.dispatchEvent(new window.Event('change', { bubbles: true }));
    await until(() => document.body.textContent.includes('edited.ts') && document.body.textContent.includes('Linked edit'));
    if (document.body.textContent.includes('Commit changes')) throw new Error('Write controls while browsing');
    const branches = document.querySelector('[aria-label="Browse branch history"]');
    branches.value = 'main';
    branches.dispatchEvent(new window.Event('change', { bubbles: true }));
    const entry = await until(() => document.querySelector('button[title="main"]'));
    entry.click();
    await until(() => document.body.textContent.includes('replacement'));
  }
  // The next project snapshot while already in chat must stay at rest.
  open('another-chat');
  await until(() => {
    const next = document.querySelector('[data-bimax-composer]');
    return next && next !== composer;
  });
  return { frames, cancelled, destination, usable, nextChat: readFrame(),
    actions: calls.filter(call => call.name === 'select' || call.name === 'run') };
}

async function checkScenario(base, { label, size, reduced }) {
  const resume = label === 'Resume mission';
  const fixture = baseFixture({ recentProjects: label === 'Continue project' ? [PROJECT] : [], threads: resume ? [{
    id: 'saved', root: PROJECT, origin: 'project', title: 'Saved work', status: 'idle',
    updatedAt: Date.now(), peers: [], runAction: 'resume', lastInputId: 'run',
  }] : [] });
  if (label === 'Open project') fixture.git.status = null;
  fixture.config.reducedMotion = reduced === 'app';
  const preload = path.join(profile, 'preload.cjs');
  writeFileSync(preload, `(${installBridge})(${JSON.stringify(fixture)});
window.bimax.account = { state: async () => ({user: {id: 'fixture', email: null}}), onState: () => () => {} };`);
  const win = new BrowserWindow({ width: size.width, height: size.height, useContentSize: true, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: false, sandbox: false, preload } });
  try {
    await win.loadURL(base);
    const debug = win.webContents.debugger;
    debug.attach('1.3');
    await debug.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: reduced === 'system' ? 'reduce' : 'no-preference' }],
    });
    const reply = assistantMessage('saved-reply', 'Saved reply from this project.');
    const args = { project: PROJECT, reply, route: label, reduced };
    const result = await win.webContents.executeJavaScript(`(${exercise})(${JSON.stringify(args)})`);
    const { frames, nextChat } = result;
    assert(result.usable, 'The selected chat should settle with a usable composer');
    if (label === 'Open project') assert.deepEqual(result.cancelled, { welcome: true, sidebar: false, animations: 0 },
      'Cancelling leaves Welcome in place');
    assert.equal(result.destination, resume ? reply.content : PROJECT);
    assert.deepEqual(result.actions, resume ? [{ name: 'select', id: 'saved' },
      { name: 'run', id: 'saved', run: 'run', action: 'resume' }] : []);
    const last = frames.at(-1);
    assert.deepEqual(last, { width: last.width, opacity: 1, x: 0 });
    assert(last.width >= 136, `The sidebar must settle open. Final width was ${last.width}px.`);
    assert.deepEqual(nextChat, last, 'Changing chats must skip the project entrance');
    if (reduced) {
      assert.deepEqual(frames[0], last, 'Reduce Motion must show the full layout immediately');
    } else {
      const sidebarLeads = frames.findIndex(frame => frame.width > 8 && frame.width < last.width && frame.opacity === 0);
      const chatSlides = frames.findIndex(frame => frame.opacity > 0.04 && frame.opacity < 0.96 && frame.x < -1);
      assert(sidebarLeads >= 0 && chatSlides > sidebarLeads, 'The sidebar must lead the rightward chat slide');
    }
    console.log(`PASS ${label} at ${size.width} × ${size.height}${reduced ? ` with ${reduced} Reduce Motion` : ''}`);
  } finally { win.destroy(); }
}

async function main() {
  const { base, server } = await serveRenderer();
  try {
    for (const scenario of [
      { label: 'Open project', size: WINDOW_SIZES[0] },
      { label: 'Continue project', size: WINDOW_SIZES[0] },
      { label: 'Resume mission', size: WINDOW_SIZES[1] },
      { label: 'Open project', size: WINDOW_SIZES[0], reduced: 'system' },
      { label: 'Resume mission', size: WINDOW_SIZES[0], reduced: 'app' },
    ]) await checkScenario(base, scenario);
  } finally {
    server.close();
  }
}

app.whenReady().then(main).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
