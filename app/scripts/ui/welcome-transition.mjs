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
      sidebar: Boolean(document.querySelector('#sidebar')),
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
  await until(() => document.querySelector('#sidebar'));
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
