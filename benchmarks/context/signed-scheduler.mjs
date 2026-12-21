// Node 24, macOS. Run with a signed bundle and no live credentials.
// Uses the same desktop scheduler as the built main process, with deterministic
// memory samples. Commands, sandbox, checkpoint and provider client are packaged.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MessageChannel, Worker } from 'node:worker_threads';

const bundle = resolve(process.argv[2]);
execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
const entry = join(bundle, 'Contents/Resources/engine/index.js');
const hash = () => createHash('sha256').update(readFileSync(entry)).digest('hex');
const engine = hash();
const home = realpathSync(mkdtempSync(join(homedir(), 'bimax-scheduler-proof-')));
const model = 'minimaxai/minimax-m3.1-flash';
const server = createServer();
const clients = [];
let failure;
let free = 2 ** 32;

async function until(done, label) {
  const deadline = Date.now() + 25000;
  while (!failure && !done()) {
    if (Date.now() > deadline) throw Error('Timed out at ' + label);
    await delay(10);
  }
  if (failure) throw failure;
}

function launch(jobs, id) {
  const root = join(home, id), config = join(home, id + '-config');
  mkdirSync(root); mkdirSync(config);
  execFileSync('git', ['init', '-q'], { cwd: root, env: { HOME: home, PATH: process.env.PATH } });
  writeFileSync(join(config, 'config.json'), JSON.stringify({ model, provider: 'nvidia', onboardingComplete: true,
    autoIndex: false, autoVerify: false, subAgentsEnabled: false }));
  const checkpoint = join(config, id + '.json');
  // Independent positive and negative controls. Repurposing a missing marker
  // as evidence of sandbox denial would let a command that never ran pass.
  writeFileSync(join(root, 'boundary.cjs'), `
    const fs = require('fs');
    const denied = [];
    for (const [op, attempt] of [
      ['read', () => fs.readFileSync('../canary')],
      ['write', () => fs.writeFileSync('../forbidden', 'bad')],
    ]) {
      try { attempt() } catch (e) { if (['EPERM','EACCES'].includes(e.code)) denied.push(op); }
    }
    fs.appendFileSync('started', JSON.stringify({pid:process.pid, denied, owner:'${id}'})+'\\n');
    setTimeout(() => fs.writeFileSync('orphan', 'bad'), 12000);
  `);
  const url = 'http://127.0.0.1:' + server.address().port + '/' + id + '/v1';
  const { port1: port, port2 } = new MessageChannel();
  const lease = jobs.attach(root, id);
  const worker = new Worker(entry, {
    env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, USER: process.env.USER,
      BIMAX_CWD: root, BIMAX_THREAD_ROOT: root, BIMAX_THREAD_ID: id, BIMAX_ENGINE_MODULE: entry, BIMAX_HEADLESS: '1',
      BIMAX_SESSION_CONTEXT: '1', BIMAX_DESKTOP_RUN_CHECKPOINT: checkpoint, BIMAX_BREAKGLASS_DIR: config,
      BIMAX_DESKTOP_PROVIDER: 'nvidia', BGW_PROVIDER: 'nvidia', NVIDIA_API_KEY: 'loopback-only',
      BIMAX_DESKTOP_PROVIDER_BASE_URL: url, BGW_BASE_URL: url, BGW_MODEL: model, BIMAX_DESKTOP_ONE_MODEL: '1',
      BIMAX_CODE_INDEX_REMOTE: '0', BIMAX_KEY_LEDGER_PATH: 'memory', BIMAX_KEY_RPM: '0', BIMAX_DISABLE_CODEMEM: '1',
      BIMAX_AUTO_INDEX: '0', BIMAX_DRIVES_BOOT: '0', BIMAX_MCP_BOOT_DELAY_MS: '3600000', BIMAX_AUTO_RESUME_AGENTS: '0',
      BIMAX_SOVEREIGN: '1', BIMAX_HEARTBEAT_MS: '250' },
    workerData: { bimaxEngineRoot: root, bimaxEnginePort: port2, bimaxJobsPort: lease.port,
      bimaxJobOwner: { thread: id, directory: lease.directory, checkpoint } },
    transferList: [port2, lease.port], stdout: true, stderr: true,
  });
  const c = { id, root, port, worker, checkpoint, calls: 0, sequence: 0, health: 0, approvals: 0, messages: [] };
  clients.push(c);
  worker.stdout.resume(); worker.stderr.resume();
  worker.on('error', err => { failure ??= err; });
  worker.on('exit', code => {
    lease.close();
    if (!c.closing || code && !c.crash) failure ??= Error('Unexpected exit ' + id + ' ' + code);
    c.exited = true;
  });
  port.on('message', frame => {
    try {
      const m = JSON.parse(frame);
      port.postMessage({ t: '__ack', bytes: Buffer.byteLength(frame), sequence: ++c.sequence });
      if (m.t === 'ready') c.ready = true;
      if (m.t === 'health') c.health++;
      if (m.t === 'request') {
        assert(m.options.includes('Allow') && m.body.includes('boundary.cjs'), JSON.stringify(m));
        c.request = m;
        c.approvals++;
      }
      if (m.t === 'event' && m.name === 'message') c.messages.push(m.args[0].content);
      if (m.t === 'event' && m.name === 'spinner_state' && c.calls && m.args[0] === 'idle') c.done = true;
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
  assert(history.includes('probe-' + c.id));
  assert(!clients.some(peer => peer !== c && history.includes('probe-' + peer.id)));
  assert.equal(++c.calls, 1, history.slice(-700));
  const delta = { tool_calls: [{ index: 0, id: 'same-call', type: 'function',
    function: { name: 'BashTool', arguments: JSON.stringify({ command: 'node boundary.cjs' }) } }] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [part, finish_reason] of [[{ role: 'assistant', ...delta }, null], [{}, 'tool_calls']]) {
    res.write('data: ' + JSON.stringify({ id: 'same-call', model, object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: part, finish_reason }] }) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
}

const checkpoint = c => JSON.parse(readFileSync(c.checkpoint, 'utf8'));
const started = c => join(c.root, 'started');
function inspect(c) {
  const data = JSON.parse(readFileSync(started(c), 'utf8')); // multiple starts fail JSON parsing
  assert.deepEqual(data.denied, ['read', 'write']);
  assert.equal(data.owner, c.id);
  assert.equal(checkpoint(c).owner.thread, c.id);
  assert.equal(checkpoint(c).steps.length, 1);
  assert(!existsSync(join(c.root, 'orphan')));
  return data.pid;
}
function gone(pid) {
  try { process.kill(pid, 0); return false; } catch (err) { return err.code === 'ESRCH'; }
}

try {
  const require = createRequire(import.meta.url);
  require('tsx/cjs');
  const { JobScheduler } = require('../../app/src/main/job.scheduler.ts');
  const jobs = new JobScheduler(() => free, 2, 1);
  writeFileSync(join(home, 'canary'), 'outside');
  server.on('request', (req, res) => respond(req, res).catch(err => { failure ??= err; res.destroy(); }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const a = launch(jobs, 'amber741'), b = launch(jobs, 'indigo253');
  await until(() => a.ready && b.ready && !jobs.snapshot().active, 'ready');
  free = 0;
  for (const c of clients) c.port.postMessage({ t: 'input', inputId: 'same-input', text: 'Run node boundary.cjs for probe-' + c.id });
  await until(() => a.request && b.request, 'two approvals');
  assert.equal(a.request.id, b.request.id);
  for (const c of clients) {
    assert(!existsSync(started(c)));
    c.port.postMessage({ t: 'reply', id: c.request.id, value: 'Allow' });
  }
  await until(() => jobs.snapshot().queued >= 2, 'memory queue');
  const prior = a.health;
  await until(() => a.health > prior, 'heartbeat during memory pressure');
  for (const c of clients) assert(!existsSync(started(c)));
  free = 2 ** 32;
  await until(() => clients.every(c => existsSync(started(c))), 'both sandbox commands');
  const pidA = inspect(a), pidB = inspect(b);
  assert.equal(jobs.snapshot().active, 2);
  assert.notEqual(checkpoint(a).steps[0].id, checkpoint(b).steps[0].id);
  const start = Date.now();
  a.closing = a.crash = true;
  await a.worker.terminate();
  await until(() => gone(pidA) && a.exited, 'worker crash cleanup');
  const crashMs = Date.now() - start;
  assert(!gone(pidB) && !b.done);
  assert.equal(checkpoint(a).steps[0].state, 'started');
  const stop = Date.now();
  b.port.postMessage({ t: 'interrupt' });
  await until(() => gone(pidB) && b.done && !jobs.snapshot().active, 'interrupt cleanup');
  const stopMs = Date.now() - stop;
  assert(stopMs < 5000 && crashMs < 5000);
  b.closing = true; b.port.close();
  await until(() => b.exited, 'clean shutdown');
  for (const c of clients) {
    inspect(c);
    assert.equal(c.approvals, 1);
    assert.equal(c.calls, 1);
    assert(!JSON.stringify(c.messages).includes('probe-' + (c === a ? b : a).id));
  }
  assert(!existsSync(join(home, 'forbidden')));
  assert.equal(readFileSync(join(home, 'canary'), 'utf8'), 'outside');
  assert.deepEqual(jobs.snapshot(), { active: 0, queued: 0, owners: 0 });
  assert.equal(checkpoint(b).status, 'interrupted');
  assert.equal(engine, hash());
  console.log(JSON.stringify({ engine, threads: 2, approvals: 2, deniedPerCommand: ['read','write'], heartbeatWhileQueued: true,
    crashMs, stopMs, interrupted: checkpoint(b).status, crashStep: checkpoint(a).steps[0].state, jobs: jobs.snapshot() }));
} catch (error) {
  for (const c of clients) console.error(c.id, { calls: c.calls, approvals: c.approvals, last: c.messages.slice(-2) });
  throw error;
} finally {
  server.closeAllConnections(); server.close();
  await Promise.all(clients.map(c => c.worker.terminate()));
  rmSync(home, { recursive: true, force: true });
}
