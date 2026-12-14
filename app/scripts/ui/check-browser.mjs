import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { readFileSync, readdirSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import puppeteer, { ExtensionTransport } from 'puppeteer-core';
import { chromeExecutable } from './harness.mjs';

// Puppeteer's single-tab adapter supplies target lifecycle without granting
// the test process a browser debugger port or access to any desktop tab.
export async function checkBrowser(folder) {
  const endpoint = process.env.BIMAX_CHECK_BROWSER;
  if (!endpoint) return puppeteer.launch({ executablePath: chromeExecutable(), headless: true });
  const files = Object.fromEntries(readdirSync(folder).filter(name => /^[\w-]+\.(html|css|js)$/.test(name))
    .map(name => [name, readFileSync(join(folder, name), 'utf8')]));
  const tabs = new Map(), listeners = new Set();
  const previous = globalThis.chrome;
  globalThis.chrome = { debugger: {
    attach: ({ tabId }) => tabs.get(tabId).ready,
    detach: ({ tabId }) => tabs.get(tabId)?.socket.destroy(),
    onEvent: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) },
    sendCommand: ({ tabId, sessionId }, method, params) => method === 'Target.setAutoAttach' || (sessionId === 'tabTargetSessionId' && method === 'Runtime.runIfWaitingForDebugger')
      ? Promise.resolve({}) : tabs.get(tabId).command(method, params, sessionId),
  } };
  return {
    fixtureURL: 'https://fixture.invalid/',
    async newPage() {
      const tabId = tabs.size + 1;
      const socket = createConnection(endpoint);
      const calls = new Map();
      let sequence = 0;
      const ready = Promise.withResolvers();
      const command = (method, params, sessionId) => new Promise((resolve, reject) => {
        if (socket.destroyed) { reject(new Error('Offline page disconnected')); return; }
        const id = ++sequence;
        calls.set(id, { resolve, reject });
        socket.write(JSON.stringify({ id, method, params, sessionId }) + '\n');
      });
      const tab = { socket, ready: ready.promise, command };
      tabs.set(tabId, tab);
      socket.on('error', error => ready.reject(error));
      socket.once('close', () => {
        const error = new Error('Offline page disconnected');
        ready.reject(error);
        for (const call of calls.values()) call.reject(error);
        calls.clear();
        tab.transport?.onclose?.();
      });
      createInterface({ input: socket }).on('line', line => {
        const msg = JSON.parse(line);
        if (msg.ready) { ready.resolve(); return; }
        if (msg.ok === false) { ready.reject(new Error(msg.error)); return; }
        if (msg.method) {
          for (const fn of listeners) fn({ tabId, sessionId: msg.sessionId }, msg.method, msg.params);
          return;
        }
        const call = calls.get(msg.id);
        calls.delete(msg.id);
        if (msg.error) call.reject(new Error(msg.error));
        else call.resolve(msg.result);
      });
      const timeout = setTimeout(() => socket.destroy(new Error('Offline browser did not respond')), 55000);
      socket.once('close', () => clearTimeout(timeout));
      await ready.promise;
      await command('fixture', files);
      tab.transport = await ExtensionTransport.connectTab(tabId);
      tab.browser = await puppeteer.connect({ transport: tab.transport, defaultViewport: { width: 800, height: 600 }, protocolTimeout: 10000 });
      const [page] = await tab.browser.pages();
      clearTimeout(timeout);
      return page;
    },
    async close() {
      try {
        for (const tab of tabs.values()) await tab.browser?.disconnect();
      } finally {
        for (const tab of tabs.values()) tab.socket.destroy();
        if (previous === undefined) delete globalThis.chrome;
        else globalThis.chrome = previous;
      }
    },
  };
}
