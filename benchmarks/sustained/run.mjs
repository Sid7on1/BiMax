// Run with Node 24. Pass a signed .app, duration in seconds, and optionally the interval between turns.
// A single host process, as in the desktop: RSS includes both workers and the loopback fixture.
// Each worker reports its own JS heap. Timings end at the protocol boundary, before React rendering.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MessageChannel, Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';

const [app, seconds = '60', period = '10'] = process.argv.slice(2);
assert(app && Number.isFinite(+seconds) && +seconds > 0 && Number.isFinite(+period) && +period >= 0,
  'Usage: node benchmarks/sustained/run.mjs path/to/Bimax.app seconds [turn interval in seconds] [--rate-trial]');
// Fixed work for before/after scheduler trials. Both builds see the same
// demand, rolling cap, cancellation, 503 and mid-turn 429 on loopback.
const rateTrial = process.argv[5] === '--rate-trial';
const bundle = resolve(app);
execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
const entry = join(bundle, 'Contents/Resources/engine/index.js');
const temp = mkdtempSync(join(tmpdir(), 'bimax-sustained-'));
const model = 'stepfun-ai/step-5-preview';
const now = () => Math.round(performance.now());
const start = now();

const log = (event, fields) => console.log(JSON.stringify({ event, ms: now() - start, ...fields }));
const threads = [];
let stopping = false;
function diskBytes(dir) {
  let n = 0;
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, item.name);
    try {
      if (item.isDirectory()) n += diskBytes(p);
      else if (item.isFile()) n += statSync(p).blocks * 512;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return n;
}

async function provider(thread, req, res) {
  if (!req.url.endsWith('/chat/completions')) return res.end(JSON.stringify({ data: [{ id: model }] }));
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const request = JSON.parse(raw);
  const turn = thread.active;
  assert.equal(request.model, model);
  assert(!raw.includes(thread.other), 'Evidence from another thread entered this request');
  if (!request.stream) {
    thread.auxiliary = (thread.auxiliary ?? 0) + 1;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Sample file inspection' }, finish_reason: 'stop' }] }));
  }
  assert(turn, 'Unexpected streamed request outside turn');
  ++turn.requests;
  if (rateTrial) {
    const at = now();
    if (turn.retryAt) assert(at >= turn.retryAt, 'Retried before Retry-After');
    if (turn.fault === 'throttle' && turn.read && !turn.retryAt) {
      turn.retryAt = at + 2000;
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '2' });
      res.end(JSON.stringify({ error: { message: 'Temporary rate limit' } }));
      return;
    }
    if (turn.retryAt) turn.retryDelayMs = at - turn.retryAt + 2000;
  }
  if (turn.fault === 'interrupt') {
    thread.port.postMessage({ t: 'interrupt' });
    return;
  }
  if (turn.fault === 'outage' && turn.requests === 1) {
    res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
    res.end(JSON.stringify({ error: { message: 'Temporary provider outage' } }));
    return;
  }
  const packet = (delta, finish_reason = null) => {
    const data = { id: turn.key, created: 1, model, object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }] };
    res.write('data: ' + JSON.stringify(data) + '\n\n');
  };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (!turn.read) {
    packet({ role: 'assistant', tool_calls: [{ index: 0, id: turn.key, type: 'function',
      function: { name: 'ReadFileTool', arguments: JSON.stringify({ path: 'sample.txt' }) } }] });
    packet({}, 'tool_calls');
  } else {
    assert(raw.includes(turn.value), 'Missing current read evidence');
    turn.sent = now();
    for (const content of turn.answer.match(/.{1,18}/g)) {
      packet({ content });
      await delay(12);
    }
    packet({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
}

async function boot(identity, other) {
  const home = join(temp, identity);
  const root = join(home, 'project');
  const cfg = join(home, 'config');
  for (const p of [home, root, cfg]) mkdirSync(p);
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ provider: 'nvidia', model, onboardingComplete: true, autoIndex: false }));
  const thread = { identity, other, root, count: 0, active: null };
  thread.reject = err => {
    thread.error ??= err;
    thread.failActive?.(err);
  };
  threads.push(thread);
  const server = thread.server = createServer((req, res) => provider(thread, req, res).catch(err => {
    res.destroy();
    thread.reject(err);
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const env = { HOME: home, PATH: process.env.PATH, TMPDIR: home, USER: process.env.USER,
    ...(rateTrial ? { BIMAX_KEY_RPM: '40' } : {}),
    BIMAX_DESKTOP_ONE_MODEL: '1', BIMAX_KEY_LEDGER_PATH: 'memory', BIMAX_STATE_DIR: home, BIMAX_CWD: root, BIMAX_THREAD_ROOT: root,
    BIMAX_ISOLATED_PROJECT: '1', BIMAX_HEADLESS: '1', BIMAX_ENGINE_MODULE: entry,
    BIMAX_BREAKGLASS_DIR: cfg, BIMAX_DESKTOP_PROVIDER: 'nvidia', BGW_MODEL: model, BGW_PROVIDER: 'nvidia',
    BIMAX_AUTO_INDEX: '0', BIMAX_CODE_INDEX_REMOTE: '0', BIMAX_AUTO_RESUME_AGENTS: '0',
    BIMAX_DESKTOP_PROVIDER_BASE_URL: url, BGW_BASE_URL: url, NVIDIA_API_KEY: 'loopback-only' };
  const { port1: port, port2 } = new MessageChannel();
  thread.port = port;
  const worker = thread.worker = new Worker(entry, { env, workerData: { bimaxEngineRoot: root, bimaxEnginePort: port2 },
    transferList: [port2], stdout: true, stderr: true });
  worker.stdout.resume();
  worker.stderr.resume();
  return new Promise((ready, reject) => {
    thread.failActive = reject;
    worker.on('error', err => thread.reject(err));
    worker.on('exit', code => { if (!stopping) thread.reject(Error('Worker exited ' + code)); });
    port.on('message', frame => {
      try {
        port.postMessage({ t: '__ack', bytes: typeof frame === 'string' ? Buffer.byteLength(frame) : 0 });
        const msg = typeof frame === 'string' ? JSON.parse(frame) : frame;
        if (msg.t === 'ready') return ready(thread);
        if (msg.t === 'health') { thread.health = msg; return; }
        if (msg.t === 'request') throw Error('Unexpected approval for a read');
        const turn = thread.active;
        if (msg.t !== 'event' || !turn) return;
        const [arg] = msg.args;
        if (msg.name === 'tool_call_result') {
          assert.equal(arg.status, 'success');
          assert.equal(arg.toolName, 'ReadFileTool');
          assert(!turn.read);
          turn.read = true;
        }
        if (msg.name === 'stream_token' && arg) {
          turn.first ??= now();
          turn.gap = Math.max(turn.gap, now() - (turn.last ?? now()));
          turn.last = now();
          turn.stream += arg;
        }
        if (msg.name === 'message' && arg?.role === 'assistant') turn.final = arg.content;
        if (msg.name === 'spinner_state' && arg === 'idle') turn.done();
      } catch (err) { thread.reject(err); }
    });
  });
}

async function run(thread, fault) {
  if (thread.error) throw thread.error;
  const key = randomUUID();
  const value = thread.identity + '-' + key;
  writeFileSync(join(thread.root, 'sample.txt'), value);
  const turn = thread.active = { key, value, fault, requests: 0, stream: '', gap: 0,
    answer: 'The current value read from the sample in this workspace is ' + value + '.' };
  const at = now();
  await new Promise((done, reject) => {
    turn.done = done;
    thread.failActive = reject;
    thread.port.postMessage({ t: 'input', inputId: key, text: 'Read sample.txt and report the current value. Request ' + key });
  });
  thread.active = null;
  if (thread.error) throw thread.error;
  if (fault === 'interrupt') {
    assert(turn.requests && !turn.read && !turn.final, 'Interrupted turn completed unexpectedly');
  } else {
    if (fault === 'throttle') assert(turn.retryDelayMs >= 2000 && turn.requests === 3, 'Missing 429 recovery');
    if (fault === 'outage') assert(turn.requests >= 3, 'Missing outage recovery');
    assert(turn.read && turn.sent && turn.first, 'Missing read or stream');
    assert.equal(turn.stream, turn.answer);
    assert(turn.final?.includes(value), 'Missing current response');
    assert.equal(readFileSync(join(thread.root, 'sample.txt'), 'utf8'), value);
    thread.count++;
  }
  log('turn', { thread: thread.identity, fault, requests: turn.requests, duration: now() - at, retryDelayMs: turn.retryDelayMs,
    firstToken: turn.first && turn.first - turn.sent, maxGap: turn.gap });
}

function sample() {
  log('sample', { pid: process.pid, rss: process.memoryUsage.rss(), disk: diskBytes(temp),
    hostHeap: process.memoryUsage().heapUsed,
    threads: threads.map(t => ({ count: t.count, auxiliary: t.auxiliary ?? 0, heapMiB: t.health?.heapMb, delayMs: t.health?.eventLoopDelayMs })) });
}

async function timed(task, ms) {
  let timer;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Worker timed out')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

try {
  const ids = [randomUUID(), randomUUID()];
  await timed(Promise.all(ids.map((id, i) => boot(id, ids[1-i]))), 30000);
  log('ready', { bundle, seconds: +seconds, ...(rateTrial ? { rateTrial: true, rpm: 40, period: +period } : {}) });
  sample();
  const begin = now();
  let round = 0;
  do {
    const at = now();
    const cycle = round % 60;
    const fault = cycle === 1 ? 'interrupt' : cycle === 2 ? 'outage' : rateTrial && cycle === 4 ? 'throttle' : undefined;
    await timed(Promise.all(threads.map((t, i) => run(t, i === 0 ? fault : undefined))), 90000);
    sample();
    round++;
    if (rateTrial ? round === 41 : round >= 4 && !fault && now() - begin >= +seconds * 1000) break;
    await delay(Math.max(0, period * 1000 - (now() - at)));
  } while (true);
  for (const thread of threads) {
    if (thread.error) throw thread.error;
    assert(thread.count >= 3);
  }
  log('complete', { elapsed: now() - begin, rounds: round });
} finally {
  stopping = true;
  for (const t of threads) { t.server?.close(); t.server?.closeAllConnections(); t.port?.close(); }
  await Promise.all(threads.map(t => t.worker?.terminate()));
  rmSync(temp, { recursive: true, force: true });
}
