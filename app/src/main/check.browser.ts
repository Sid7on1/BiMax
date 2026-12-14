import { session, WebContentsView } from 'electron';
import { createServer, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';

const origin = 'https://fixture.invalid/';
const limit = 12 * 1024 * 1024;
const methods = new Set([
  'Page.enable', 'Page.setDocumentContent', 'Page.getFrameTree', 'Page.setLifecycleEventsEnabled',
  'Page.addScriptToEvaluateOnNewDocument', 'Page.removeScriptToEvaluateOnNewDocument',
  'Page.getLayoutMetrics', 'Page.bringToFront', 'Page.reload',
  'Runtime.enable', 'Runtime.callFunctionOn', 'Runtime.evaluate', 'Runtime.releaseObject',
  'Runtime.getProperties', 'Runtime.addBinding', 'Runtime.removeBinding', 'Runtime.runIfWaitingForDebugger',
  'Network.enable', 'Emulation.setTouchEmulationEnabled',
  'Emulation.setEmulatedMedia', 'DOM.describeNode',
  'DOM.resolveNode',
  'Input.dispatchMouseEvent', 'Audits.enable', 'Performance.enable', 'Log.enable',
]);

// Only the page under test. Never forward arbitrary session IDs, browser/target commands,
// file inputs, download controls, arbitrary URLs or clipboard shortcuts.
export function pageCommand(method: string, params: Record<string, unknown> = {}) {
  if (methods.has(method)) return params;
  if (method === 'Page.createIsolatedWorld') return { frameId: params.frameId, worldName: params.worldName };
  if (method === 'Page.navigate' && params.url === origin) return { url: origin };
  if (method === 'Input.dispatchKeyEvent' && !params.modifiers && !params.commands) return params;
  if (method === 'Page.captureScreenshot' && !params.clip) return { format: 'png' };
  if (method === 'Emulation.setDeviceMetricsOverride') {
    const { width, height, deviceScaleFactor, mobile } = params;
    if ([width, height].every(n => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 2048)
      && typeof deviceScaleFactor === 'number' && deviceScaleFactor >= 0 && deviceScaleFactor <= 2)
      return { width, height, deviceScaleFactor, mobile: !!mobile };
  }
  throw new Error('Unavailable in offline UI checks: ' + method);
}

let active = 0;
// A second macOS sandbox cannot be initialized from sandbox-exec. Keep the
// runner confined and serve only its in-memory fixture to a sandboxed renderer.
export async function serveCheckPage(socket: Socket) {
  if (active >= 4 || socket.destroyed) { socket.destroy(); return; }
  active++;
  const sink = createServer(peer => peer.destroy());
  const timer = setTimeout(() => socket.destroy(), 65_000);
  const files = new Map<string,string>();
  const isolated = session.fromPartition('check-' + randomUUID(), { cache: false });
  socket.once('close', () => {
    active--;
    clearTimeout(timer);
    files.clear();
    void isolated.closeAllConnections().catch(() => {}).finally(() => sink.close());
  });
  await new Promise<void>((resolve, reject) => {
    sink.once('error', reject);
    sink.listen(0, '127.0.0.1', resolve);
  });
  const address = sink.address();
  if (socket.destroyed || !address || typeof address === 'string') { sink.close(); return; }
  await isolated.setProxy({ proxyRules: 'http://127.0.0.1:' + address.port, proxyBypassRules: '<-loopback>' });
  if (socket.destroyed) return;
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_wc,_permission,reply) => reply(false));
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((req, reply) => reply({ cancel: !files.has(req.url) && !req.url.startsWith('data:') && req.url !== 'about:blank' }));
  isolated.protocol.handle('https', req => {
    const content = files.get(req.url);
    if (content === undefined) return new Response(null, { status: 404 });
    return new Response(content, { headers: {
      'Content-Type': req.url.endsWith('.css') ? 'text/css' : req.url.endsWith('.js') ? 'text/javascript' : 'text/html',
      'Content-Security-Policy': "connect-src 'none'; object-src 'none'; worker-src 'none'; frame-src 'self'; form-action 'none'; base-uri 'none'",
    } });
  });
  const view = new WebContentsView({ webPreferences: { session: isolated, sandbox: true, contextIsolation: true,
    nodeIntegration: false, webSecurity: true, offscreen: true, backgroundThrottling: false, disableDialogs: true } });
  view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
  const wc = view.webContents;
  socket.once('close', () => {
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  });

  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('will-redirect', event => event.preventDefault());
  wc.on('will-attach-webview', event => event.preventDefault());
  wc.on('render-process-gone', () => socket.destroy());
  await wc.loadURL('about:blank');
  if (socket.destroyed) return;
  wc.debugger.attach('1.3');
  await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
  const send = (message: object) => {
    if (socket.destroyed) return;
    const line = JSON.stringify(message);
    if (socket.writableLength + line.length > limit) { socket.destroy(); return; }
    socket.write(line + '\n');
  };
  // Sandboxed srcdoc frames may have their own renderer process. Only
  // accept the sessions that this view actually reported for its iframes.
  const frames = new Set<string>();
  wc.debugger.on('message', (_event, method, params, sessionId) => {
    if (sessionId && !frames.has(sessionId)) return;
    if (method === 'Page.fileChooserOpened') return;
    if (method === 'Target.attachedToTarget') {
      if (params.targetInfo.type !== 'iframe') return;
      frames.add(params.sessionId);
    }
    if (method === 'Target.detachedFromTarget') frames.delete(params.sessionId);
    send({ method, params, sessionId: sessionId || undefined });
  });
  await wc.debugger.sendCommand('Target.setAutoAttach', { autoAttach: true, flatten: true,
    waitForDebuggerOnStart: false, filter: [{ type: 'iframe' }, { exclude: true }] });
  let raw = '', pending = 0;
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    raw += chunk;
    if (raw.length > limit) { socket.destroy(); return; }
    let end;
    while ((end = raw.indexOf('\n')) !== -1) {
      try {
        const { id, method, params, sessionId } = JSON.parse(raw.slice(0, end));
        raw = raw.slice(end + 1);
        if (!Number.isSafeInteger(id) || typeof method !== 'string' || pending >= 64) { socket.destroy(); return; }
        if (method === 'fixture' && !files.size) {
          for (const [name, text] of Object.entries(params)) {
            if (!/^[\w-]+\.(html|js|css)$/.test(name) || typeof text !== 'string') { socket.destroy(); return; }
            files.set(origin + (name === 'index.html' ? '' : name), text);
          }
          send({ id, result: {} });
          continue;
        }
        // A frame can detach while Puppeteer is still initializing it.
        // Reject just that command. The parent page must remain connected.
        if (sessionId !== undefined && !frames.has(sessionId)) {
          send({ id, error: 'Session closed. Frame detached.' });
          continue;
        }
        pending++;
        Promise.resolve().then(() => wc.debugger.sendCommand(method, pageCommand(method, params), sessionId))
          .then(result => send({ id, result }), error => send({ id, error: String(error.message) }))
          .finally(() => pending--);
      } catch { socket.destroy(); return; }
    }
  });
  send({ ready: true });
}
