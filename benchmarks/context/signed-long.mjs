// node benchmarks/context/signed-long.mjs /path/to/Bimax.app [number of sources] [--pairs] [--ranges] [--cache | --interrupt] [--large-window=16000] [--promise]
// Actual engine worker, loopback transport. No provider credentials or real project.
import { Buffer } from 'node:buffer';
import process from 'node:process';
import console from 'node:console';
import { setTimeout, clearTimeout } from 'node:timers';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';
import { countTokens } from 'gpt-tokenizer';

const app = resolve(process.argv[2]);
const count = Number(process.argv[3] || 24);
assert(Number.isInteger(count) && count >= 2 && count <= 48);
const paired = process.argv.includes('--pairs');
const ranges = process.argv.includes('--ranges');
const promise = process.argv.includes('--promise');
let announced = false;
// The large fixture puts each requested value beyond the initial file preview.
// Use the same source with different configured windows to separate read loss
// from request overflow. The grader still sees only actual provider messages.
const windowArg = process.argv.find(arg => arg.startsWith('--large-window='));
const windowTokens = windowArg && Number(windowArg.split('=')[1]);
if (windowArg) assert(paired && !ranges && Number.isSafeInteger(windowTokens) && windowTokens > 0);
const group = paired ? 2 : 1;
assert.equal(count % group, 0);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
const entry = join(app, 'Contents/Resources/engine/index.js');
const engine = createHash('sha256').update(readFileSync(entry)).digest('hex');
const model = 'minimaxai/minimax-m3.1-flash';
const home = mkdtempSync(join(tmpdir(), 'bimax-long-'));
const root = join(home, 'project'),
  cfg = join(home, 'config');
const { port1: port, port2 } = new MessageChannel();
const requests = [];
// Report reuse against a separate byte-prefix cache per synthetic key.
// Faults drop exactly one socket and reject one subsequent request.
const interrupt = process.argv.includes('--interrupt');
const measure = process.argv.includes('--cache') || interrupt;
const pool = Array.from({ length: 5 }, () => randomUUID());
const cache = new Map();
const faults = [];
let retryPayload;
if (interrupt) assert(count / group >= 4);
let previous = Buffer.alloc(0),
  reads = 0,
  answer = '',
  worker,
  timer;
const observed = new Set();
const field = paired ? 'defaultLocale' : 'releaseToken';
const expected = Array.from(
  { length: count },
  (_, i) => 'R' + (paired ? (i * 493 + 737) % 9871 : (i * 991 + 4357) % 9973) + 'z',
);

async function respond(req, res) {
  if (!req.url.endsWith('/chat/completions')) return res.end(JSON.stringify({ data: [{ id: model }] }));
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const request = JSON.parse(raw);
  assert.equal(request.model, model);
  if (!request.stream) {
    res.setHeader('Content-Type', 'application/json');
    return res.end(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'File inspection' }, finish_reason: 'stop' }],
      }),
    );
  }
  const serialized = JSON.stringify([request.tools, request.messages]);
  const bytes = Buffer.from(serialized);
  if (retryPayload) {
    assert.equal(serialized, retryPayload, 'The failed exchange changed before retry');
    retryPayload = undefined;
  } else if (interrupt && ((requests.length === 2 && !faults.length) ||
      (requests.length === 4 && faults.length === 1))) {
    retryPayload = serialized;
    if (!faults.length) {
      faults.push('socket');
      return req.socket.destroy();
    }
    faults.push('throttle');
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
    return res.end(JSON.stringify({ error: { message: 'Temporary capacity limit' } }));
  }
  const key = pool.findIndex(k => req.headers.authorization === 'Bearer ' + k);
  const last = cache.get(key) ?? Buffer.alloc(0);
  let hit = 0;
  if (measure) {
    assert(key >= 0);
    while (hit < last.length && hit < bytes.length && last[hit] === bytes[hit]) hit++;
    cache.set(key, bytes);
  }
  const cached = measure ? countTokens(bytes.subarray(0, hit).toString()) : 0;
  let prefix = 0;
  while (prefix < Math.min(previous.length, bytes.length) && previous[prefix] === bytes[prefix]) prefix++;
  previous = bytes;
  const values = [...serialized.matchAll(/\bR\d+z\b/g)].map((m) => m[0]);
  for (const value of values) observed.add(value);
  const i = requests.length * group;
  requests.push({
    bytes: bytes.length,
    suffix: bytes.length - prefix,
    ...(measure ? { key, cached } : {}),
    estimatedInput: countTokens(serialized),
    values: values.length,
  });
  // Introduce modest time-to-first-token variation on the same route.
  if (measure) await new Promise(done => setTimeout(done, requests.length === 1 ? 1150 : 1350));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const packet = (delta, finish_reason = null) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'trial',
          created: 1,
          model,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n',
    );
  if (request.tools?.length && i < count) {
    packet({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: 'r' + i,
          type: 'function',
          function: {
            name: 'ReadFileTool',
            arguments: JSON.stringify({
              paths: Array.from({ length: group }, (_, j) => 'job' + (i + j) + '.ts'),
              ...(ranges ? { startLine: 1, endLine: 135 } : {}),
            }),
          },
        },
      ],
    });
    packet({}, 'tool_calls');
  } else if (promise && !announced) {
    // The provider can stop normally on a status update after a long run.
    // A correction must use the retained observations without replaying reads.
    announced = true;
    packet({ role: 'assistant', content: 'I will review the remaining files now.' });
    packet({}, 'stop');
  } else {
    // Read only visible observations. No access to the grader's expected values.
    packet({ role: 'assistant', content: 'Observed values in order: ' + values.join(', ') + '.' });
    packet({}, 'stop');
  }
  if (measure) {
    const usage = { prompt_tokens: requests.at(-1).estimatedInput, completion_tokens: 50, prompt_tokens_details: { cached_tokens: cached } };
    res.write('data: ' + JSON.stringify({ choices: [], usage }) + '\n\n');
  }
  return res.end('data: [DONE]\n\n');
}

const server = createServer();
try {
  mkdirSync(root);
  mkdirSync(cfg);
  writeFileSync(
    join(cfg, 'config.json'),
    JSON.stringify({ provider: 'nvidia', model, onboardingComplete: true, autoIndex: false, ...(windowTokens && { contextWindowTokens: windowTokens }) }),
  );
  const sources = expected.map((code, i) => {
    const call = paired ? 'backend.resolve' : 'service.delay';
    const lines = Array.from(
      { length: windowTokens ? 950 : 135 },
      (_, n) => 'export const wait' + i + '_' + n + ' = ' + call + '(' + n + ', "background");',
    );
    lines[paired ? (windowTokens ? 440 : 11) + ((i * 17) % 110) : 28 + ((i * 29) % 85)] = 'export const ' + field + ' = "' + code + '";';
    const text = lines.join('\n');
    writeFileSync(join(root, 'job' + i + '.ts'), text);
    return text;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    TMPDIR: home,
    USER: process.env.USER,
    BIMAX_KEY_RPM: '0',
    BIMAX_DESKTOP_ONE_MODEL: '1',
    BIMAX_KEY_LEDGER_PATH: 'memory',
    BIMAX_STATE_DIR: home,
    BIMAX_CWD: root,
    BIMAX_THREAD_ROOT: root,
    BIMAX_ISOLATED_PROJECT: '1',
    BIMAX_HEADLESS: '1',
    BIMAX_ENGINE_MODULE: entry,
    BIMAX_BREAKGLASS_DIR: cfg,
    BIMAX_DESKTOP_PROVIDER: 'nvidia',
    BGW_MODEL: model,
    BGW_PROVIDER: 'nvidia',
    BIMAX_AUTO_INDEX: '0',
    BIMAX_CODE_INDEX_REMOTE: '0',
    BIMAX_AUTO_RESUME_AGENTS: '0',
    BIMAX_DESKTOP_PROVIDER_BASE_URL: url,
    BGW_BASE_URL: url,
    ...(measure ? { BIMAX_DESKTOP_STRICT_MODEL: model } : {}),
    NVIDIA_API_KEY: measure ? pool.join(',') : 'loopback-only',
  };
  await new Promise((done, reject) => {
    timer = setTimeout(() => reject(Error('Timeout')), measure ? 150000 : 60000);
    server.on('request', (req, res) =>
      respond(req, res).catch((e) => {
        res.destroy();
        reject(e);
      }),
    );
    worker = new Worker(entry, {
      env,
      workerData: { bimaxEngineRoot: root, bimaxEnginePort: port2 },
      transferList: [port2],
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    worker.on('error', reject);
    worker.on('exit', (code) => reject(Error('Worker exited ' + code)));
    port.on('message', (frame) => {
      try {
        port.postMessage({ t: '__ack', bytes: typeof frame === 'string' ? Buffer.byteLength(frame) : 0 });
        const m = typeof frame === 'string' ? JSON.parse(frame) : frame;
        if (m.t === 'ready')
          port.postMessage({
            t: 'input',
            inputId: randomUUID(),
            text: 'Inspect every job0.ts through job' + (count - 1) + '.ts and list each ' + field + ' in order.',
          });
        if (m.t === 'request') throw Error('Unexpected permission request');
        if (m.t !== 'event') return;
        const [a] = m.args;
        if (m.name === 'tool_call_result') {
          assert.equal(a.toolName, 'ReadFileTool');
          assert.equal(a.status, 'success');
          reads++;
        }
        if (m.name === 'message' && a?.role === 'assistant') answer = a.content;
        if (m.name === 'spinner_state' && a === 'idle' && requests.length) done();
      } catch (e) {
        reject(e);
      }
    });
  });
  const actual = answer.match(/\bR\d+z\b/g) ?? [];
  const unchanged = sources.every((s, i) => s === readFileSync(join(root, 'job' + i + '.ts'), 'utf8'));
  const recovered = !promise || (announced && requests.length === count / group + 2 &&
    !answer.includes('I will review the remaining files now.'));
  const accepted = recovered && (!interrupt || (faults.length === 2 && !retryPayload)) &&
    reads * group === count && actual.join() === expected.join() && unchanged;
  console.log(
    JSON.stringify({
      engine,
      ...(windowTokens && { windowTokens }),
      count,
      reads,
      group,
      ranges,
      seen: observed.size,
      returned: actual.length,
      unchanged,
      accepted,
      ...(promise && { announced, recovered }),
      ...(measure ? { faults } : {}),
      requests,
    }),
  );
  if (!accepted) process.exitCode = 1;
} finally {
  clearTimeout(timer);
  port.close();
  server.closeAllConnections();
  server.close();
  await worker?.terminate();
  rmSync(home, { recursive: true, force: true });
}
