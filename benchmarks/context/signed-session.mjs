// Node 24.15+ · node benchmarks/context/signed-session.mjs /absolute/path/to/Bimax.app
// Two packaged workers, one disposable checkout. Only the second synthetic edit may land.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MessageChannel, Worker } from 'node:worker_threads';

const app = resolve(process.argv[2]);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
const entry = join(app, 'Contents/Resources/engine/index.js');
const hash = () => createHash('sha256').update(readFileSync(entry)).digest('hex');
const engine = hash();
const scheduled = process.argv.includes('--scheduled');
const scheduler = (() => {
  if (!scheduled) return;
  const require = createRequire(import.meta.url);
  require('tsx/cjs');
  const { JobScheduler } = require('../../app/src/main/job.scheduler.ts');
  return new JobScheduler(() => 2 ** 32);
})();
const sessionContext = process.env.BIMAX_SESSION_CONTEXT === '1';
// The Mac file governor protects /private/var. Create a fresh project under
// the home directory and give both workers that synthetic HOME and no inherited keys.
const home = realpathSync(mkdtempSync(join(homedir(), 'bimax-session-')));
const root = join(home, 'repo');
const config = join(home, 'config');
const model = 'minimaxai/minimax-m3.1-flash';
const server = createServer();
const clients = [];
let failure;

async function until(done, label) {
  const deadline = Date.now() + 25000;
  while (!failure && !done()) {
    if (Date.now() >= deadline) throw Error('Timeout waiting for ' + label);
    await delay(10);
  }
  if (failure) throw failure;
}

function launch(id, early = false) {
  const url = 'http://127.0.0.1:' + server.address().port + '/' + id + '/v1';
  const { port1: port, port2 } = new MessageChannel();
  const jobs = scheduler?.attach(root, id);
  const checkpoint = join(config, id + '.json');
  const worker = new Worker(entry, {
    env: {
      HOME: home, TMPDIR: home, PATH: process.env.PATH, USER: process.env.USER,
      BIMAX_CWD: root, BIMAX_THREAD_ROOT: root, BIMAX_THREAD_ID: id, BIMAX_ENGINE_MODULE: entry,
      BIMAX_HEADLESS: '1',
      ...(jobs && { BIMAX_DESKTOP_RUN_CHECKPOINT: checkpoint }),
      ...(process.env.BIMAX_SESSION_CONTEXT === undefined ? {} : { BIMAX_SESSION_CONTEXT: sessionContext ? '1' : '0' }),
      BIMAX_BREAKGLASS_DIR: config, BIMAX_DESKTOP_PROVIDER: 'nvidia', BGW_PROVIDER: 'nvidia',
      BIMAX_DESKTOP_PROVIDER_BASE_URL: url, BGW_BASE_URL: url, BGW_MODEL: model, NVIDIA_API_KEY: 'loopback-only',
      BIMAX_DESKTOP_ONE_MODEL: '1', BIMAX_CODE_INDEX_REMOTE: '0', BIMAX_KEY_LEDGER_PATH: 'memory',
      BIMAX_KEY_RPM: '0', BIMAX_DISABLE_CODEMEM: '1', BIMAX_AUTO_INDEX: '0', BIMAX_DRIVES_BOOT: '0',
      BIMAX_MCP_BOOT_DELAY_MS: '3600000', BIMAX_AUTO_RESUME_AGENTS: '0', BIMAX_SOVEREIGN: '1',
    },
    workerData: { bimaxEngineRoot: root, bimaxEnginePort: port2,
      ...(jobs && { bimaxJobsPort: jobs.port, bimaxJobOwner: { thread: id, directory: jobs.directory, checkpoint } }) },
    transferList: jobs ? [port2, jobs.port] : [port2],
    stdout: true, stderr: true,
  });
  const c = { id, port, worker, checkpoint, sequence: 0, calls: 0, messages: [], file: id + '.ts', content: 'export const marker = "' + id + '";' };
  clients.push(c);
  worker.stdout.resume();
  worker.stderr.resume();
  worker.on('error', err => { failure ??= err; });
  worker.on('exit', code => {
    jobs?.close();
    if (!c.closing || code) failure ??= Error('Unexpected exit ' + id + ' ' + code);
    c.exited = true;
  });
  port.on('message', frame => {
    try {
      const m = JSON.parse(frame);
      port.postMessage(jobs ? { t: '__ack', bytes: Buffer.byteLength(frame), sequence: ++c.sequence }
        : { t: '__ack', bytes: frame.length });
      if (m.t === 'boot' && m.phase === 'loading_storage') {
        assert.equal(m.detail === 'Thread session initialized', sessionContext);
        c.boot = true;
        if (early) { c.closing = true; port.close(); }
      }
      if (m.t === 'ready') { assert(c.boot && !early); c.ready = true; }
      if (m.t === 'request') {
        assert(!c.request && m.options.includes('Allow') && m.body.includes(c.file), 'Unexpected approval for ' + id);
        c.request = m;
      }
      if (m.t === 'event' && m.name === 'tool_call_result') {
        assert(c.request, 'The edit did not pass through the approval channel');
        assert.equal(m.args[0].toolName, 'WriteFileTool');
        c.wrote = m.args[0].status === 'success';
      }
      if (m.t === 'event' && m.name === 'message') {
        c.messages.push(m.args[0]);
        if (/Turn interrupted/.test(m.args[0].content)) c.stopped = true;
      }
      if (m.t === 'event' && m.name === 'spinner_state' && c.request && m.args[0] === 'idle') c.done = true;
    } catch (err) { failure ??= err; }
  });
  return c;
}

async function respond(req, res) {
  if (req.url.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: model }] }));
  const c = clients.find(client => req.url === '/' + client.id + '/v1/chat/completions');
  assert(c);
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Fixture' }, finish_reason: 'stop' }] }));
  const history = JSON.stringify(body.messages);
  assert(history.includes(c.file));
  assert(!clients.some(other => other !== c && history.includes(other.file)), 'Peer history reached the provider');
  const first = ++c.calls === 1;
  assert(c.calls <= 2);
  if (!first) assert(c.wrote && existsSync(join(root, c.file)), 'Expected a completed edit before responding');
  const delta = first ? { tool_calls: [{ index: 0, id: 'same-tool-id', type: 'function',
    function: { name: 'WriteFileTool', arguments: JSON.stringify({ path: c.file, content: c.content }) } }] }
    : { content: 'Created ' + c.file + '.' };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [part, finish_reason] of [[{ role: 'assistant', ...delta }, null], [{}, first ? 'tool_calls' : 'stop']]) {
    res.write('data: ' + JSON.stringify({ id: 'same-call-id', model, object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: part, finish_reason }] }) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
}

try {
  mkdirSync(config);
  mkdirSync(root);
  // In particular a launch with no switch must stay on the original bindings.
  writeFileSync(join(root, '.env'), 'BIMAX_SESSION_CONTEXT=' + (sessionContext ? '0' : '1'));
  execFileSync('git', ['init', '-q'], { cwd: root, env: { HOME: home, PATH: process.env.PATH } });
  writeFileSync(join(config, 'config.json'), JSON.stringify({ model, provider: 'nvidia', onboardingComplete: true,
    autoIndex: false, subAgentsEnabled: false, autoVerify: false }));
  server.on('request', (req, res) => respond(req, res).catch(err => { failure ??= err; res.destroy(); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  if (sessionContext) {
    const early = launch('startup-only', true);
    await until(() => early.exited, 'shutdown during startup');
    assert(early.boot && !early.ready && !early.calls);
  }
  const a = launch('amber741'), b = launch('indigo253');
  await until(() => a.ready && b.ready, 'both workers');
  for (const c of [a, b]) {
    c.port.postMessage({ t: 'input', inputId: 'same-input-id', text: 'Create ' + c.file + ' containing ' + c.content });
  }
  await until(() => a.request && b.request, 'two approvals');
  assert.equal(a.request.id, b.request.id);
  assert(!existsSync(join(root, a.file)) && !existsSync(join(root, b.file)));
  a.port.postMessage({ t: 'interrupt' });
  await until(() => a.stopped && a.done, 'interrupted approval');
  assert(!b.stopped && !b.done);
  for (const c of [a, b]) c.port.postMessage({ t: 'reply', id: c.request.id, value: 'Allow' });
  await until(() => b.done && b.calls === 2, 'approved edit');
  for (const c of [a, b]) { c.closing = true; c.port.close(); }
  await until(() => a.exited && b.exited, 'settled shutdown');
  assert.equal(a.calls, 1);
  assert.equal(b.calls, 2);
  assert(!a.wrote && b.wrote);
  assert(!existsSync(join(root, a.file)));
  assert.equal(readFileSync(join(root, b.file), 'utf8').trim(), b.content);
  const dir = join(root, '.breakglass/sessions');
  const records = readdirSync(dir).filter(name => name.endsWith('.jsonl') && name !== 'sessions-meta.jsonl')
    .map(name => readFileSync(join(dir, name), 'utf8'));
  assert.equal(records.length, 2);
  for (const c of [a, b]) {
    const other = c === a ? b : a;
    assert.equal(records.filter(text => text.includes(c.file) && !text.includes(other.file)).length, 1);
    assert(!JSON.stringify(c.messages).includes(other.file));
    assert(c.messages.some(m => m.role === 'user' && m.id === 'input-same-input-id' && m.content.includes(c.file)));
  }
  if (scheduler) {
    const read = client => JSON.parse(readFileSync(client.checkpoint, 'utf8'));
    assert.deepEqual(scheduler.snapshot(), { active: 0, queued: 0, owners: 0 });
    assert(!read(a).steps.some(step => step.state === 'finished'));
    assert.equal(read(b).owner.thread, b.id);
    assert.equal(read(b).steps.length, 1);
    assert.equal(read(b).steps[0].state, 'finished');
    assert.equal(read(b).steps[0].hash, createHash('sha256').update(readFileSync(join(root, b.file))).digest('hex'));
  }
  assert.equal(hash(), engine);
  console.log(JSON.stringify({ engine, sessionContext, scheduled, transport: 'loopback', sharedRequestId: a.request.id,
    separateTranscripts: records.length, interruptedWrite: false, approvedWrite: true, startupClose: sessionContext }));
} finally {
  server.closeAllConnections();
  server.close();
  await Promise.all(clients.map(c => c.worker.terminate()));
  rmSync(home, { recursive: true, force: true });
}
