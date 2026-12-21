// Node 24.15+ · node benchmarks/context/shared-project.mjs <engine/index.js | Bimax.app> <new report.json> [--verify-writer]
// Each sample has a fresh Node host. Only the synthetic checkout(s) survive a reopen.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { MessageChannel, Worker } from 'node:worker_threads';

const model = 'minimaxai/minimax-m3.1-flash';
const files = 160;
const writer = process.env.BIMAX_INDEX_WRITER === '0' ? '0' : '1';
const sessionContext = process.env.BIMAX_SESSION_CONTEXT === '1';
const comparison = process.env.BIMAX_PROJECT_SERVICE === 'compare';
const require = createRequire(import.meta.url);
// Load the actual desktop directory from this checkout, never project code.
require('tsx/cjs');
const { ProjectServices } = require('../../app/src/main/project.services.ts');
const { JobScheduler } = require('../../app/src/main/job.scheduler.ts');
const scheduled = process.env.BIMAX_JOB_SCHEDULER === '1';
const jobs = scheduled ? new JobScheduler(() => 2 ** 32) : undefined;
const services = new ProjectServices();
const query = 'calculate parcel allowance';
const prompt = 'Find the function that calculates parcel allowance in this project. Give its path.';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ms = start => Math.round(performance.now() - start);
const source = (rootId, i) => i === 0
  ? `export function calculateParcelAllowance() { return 'checkout-${rootId}'; }\n`
  : Array.from({ length: 24 }, (_, j) => `export const rate${i}_${j} = (n: number) => n + ${i + j};\n`).join('');
const name = i => i === 0 ? 'parcel.ts' : `rate-${i}.ts`;

function seed(home, roots) {
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/config.json'), JSON.stringify({
    model, provider: 'nvidia', onboardingComplete: true, autoIndex: false, subAgentsEnabled: false,
  }));
  for (let id = 0; id < roots; id++) {
    const root = join(home, 'project-' + id);
    mkdirSync(root);
    // A project must not disable the desktop's default writer reservation.
    writeFileSync(join(root, '.env'), 'BIMAX_INDEX_WRITER=0\n');
    execFileSync('git', ['init', '-q'], { cwd: root, env: { HOME: home, PATH: process.env.PATH } });
    for (let i = 0; i < files; i++) writeFileSync(join(root, name(i)), source(id, i));
  }
}

function reply(res, data) {
  const reason = data.tool_calls ? 'tool_calls' : 'stop';
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [delta, finish_reason] of [[{ role: 'assistant', ...data }, null], [{}, reason]]) {
    const frame = { id: 'local', model, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] };
    res.write('data: ' + JSON.stringify(frame) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
}

// Wait at the second provider call until every Thread has searched. This gives a simultaneous
// active sample and lets us interrupt one request while its peers are still running.
async function respond(req, res, threads) {
  if (req.url.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: model }] }));
  const match = /^\/(\d+)\/v1\/chat\/completions$/.exec(req.url);
  assert(match, 'Unexpected loopback path ' + req.url);
  const t = threads[Number(match[1])];
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Parcel' }, finish_reason: 'stop' }] }));
  assert(body.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes(prompt)));
  if (++t.calls === 1) {
    return reply(res, { tool_calls: [{ index: 0, id: 'search', type: 'function',
      function: { name: 'CodeSearchTool', arguments: JSON.stringify({ query, limit: 1 }) } }] });
  }
  assert.equal(t.calls, 2);
  assert(body.messages.some(m => m.role === 'tool' && JSON.stringify(m.content).includes(t.marker)),
    'Expected source was missing from the model request');
  t.held = res;
}

function launch(entry, home, rootId, url, fail) {
  const root = join(home, 'project-' + rootId);
  const link = services.attach(root, {
    BIMAX_THREAD_ORIGIN: 'project', BIMAX_THREAD_ROOT: root, BIMAX_INDEX_WRITER: writer,
    BIMAX_SESSION_CONTEXT: sessionContext ? '1' : '0', BIMAX_PROJECT_SERVICE: process.env.BIMAX_PROJECT_SERVICE,
  }, entry);
  assert.equal(!!link, comparison);
  const { port1: port, port2 } = new MessageChannel();
  const trace = join(home, 'git-' + randomUUID() + '.jsonl');
  writeFileSync(trace, '', { flag: 'wx', mode: 0o600 });
  const id = randomUUID(), checkpoint = join(home, 'config', id + '.json');
  const lease = jobs?.attach(root, id);
  let sequence = 0;
  const start = performance.now();
  const worker = new Worker(entry, {
    env: {
      HOME: home, TMPDIR: home, PATH: process.env.PATH, USER: process.env.USER,
      GIT_TRACE2_EVENT: trace,
      BIMAX_THREAD_ID: id, BIMAX_DESKTOP_RUN_CHECKPOINT: checkpoint, BIMAX_THREAD_ORIGIN: 'project',
      BIMAX_CWD: root, BIMAX_THREAD_ROOT: root, BIMAX_HEADLESS: '1', BIMAX_ENGINE_MODULE: entry,
      BIMAX_BREAKGLASS_DIR: join(home, 'config'), BIMAX_HEARTBEAT_MS: '100',
      BIMAX_DESKTOP_PROVIDER: 'nvidia', BGW_PROVIDER: 'nvidia', BGW_MODEL: model,
      BIMAX_DESKTOP_PROVIDER_BASE_URL: url, BGW_BASE_URL: url, NVIDIA_API_KEY: 'loopback-only',
      BIMAX_KEY_RPM: '0', BIMAX_KEY_LEDGER_PATH: 'memory', BIMAX_DESKTOP_ONE_MODEL: '1',
      BIMAX_AUTO_INDEX: '0', BIMAX_CODE_INDEX_REMOTE: '0', BIMAX_CODE_INDEX_BUDGET: String(files),
      ...(process.env.BIMAX_INDEX_WRITER === undefined ? {} : { BIMAX_INDEX_WRITER: writer }),
      BIMAX_SESSION_CONTEXT: sessionContext ? '1' : '0',
      BIMAX_AUTO_RESUME_AGENTS: '0', BIMAX_DRIVES_BOOT: '0', BIMAX_MCP_BOOT_DELAY_MS: '3600000',
      BIMAX_DISABLE_CODEMEM: '1', BIMAX_DISABLE_HEADROOM: '1', BIMAX_SOVEREIGN: '1',
    },
    workerData: { bimaxEngineRoot: root, bimaxEnginePort: port2, ...link?.data,
      ...(lease ? { bimaxJobsPort: lease.port, bimaxJobOwner: { thread: id, directory: lease.directory, checkpoint } } : {}) },
    transferList: [port2, ...(lease ? [lease.port] : []), ...(link ? [link.port] : [])],
    resourceLimits: { maxOldGenerationSizeMb: 768, maxYoungGenerationSizeMb: 16 },
    stdout: true, stderr: true,
  });
  const t = { worker, port, root, rootId, trace, marker: 'checkout-' + rootId, calls: 0, log: '', latency: 0 };
  worker.stdout.resume();
  worker.stderr.setEncoding('utf8').on('data', data => { t.log += data; });
  worker.on('error', fail);
  worker.on('exit', code => {
    link?.close();
    lease?.close();
    t.exited = true;
    if (!t.closing || code !== 0) fail(Error('Worker exited ' + code + '\n' + t.log.slice(-500)));
  });
  port.on('message', frame => {
    try {
      port.postMessage({ t: '__ack', bytes: lease ? Buffer.byteLength(frame) : frame.length, ...(lease ? { sequence: ++sequence } : {}) });
      const m = JSON.parse(frame);
      if (m.t === 'boot' && m.detail === 'Thread session initialized') t.scoped = true;
      if (m.t === 'ready') {
        assert.equal(!!t.scoped, sessionContext, 'Unexpected session binding');
        t.readyMs = ms(start);
      }
      if (m.t === 'health') {
        t.latency = Math.max(t.latency, m.eventLoopDelayMs);
        t.active = m.activeTurn;
      }
      if (m.t === 'request') throw Error('Unexpected approval');
      if (m.t !== 'event' || !t.sent) return;
      const [a] = m.args;
      if (m.name === 'tool_call_result') {
        assert.equal(a.toolName, 'CodeSearchTool');
        assert.equal(a.status, 'success', [a.output, ...t.log.split('\n').filter(s => /CodeIndex|SqliteCodeVectorStore/.test(s))].join('\n'));
        assert.equal(t.firstMs, undefined);
        assert.match(a.output, /^parcel\.ts:1-\d+ · /m);
        assert(a.output.includes(source(rootId, 0).trim()), 'Wrong checkout or source excerpt');
        t.firstMs = ms(t.sent);
      }
      if (m.name === 'message' && a.role === 'system' && /Turn interrupted/.test(a.content)) t.stopped = true;
      if (m.name === 'message' && a.role === 'assistant' && a.content.includes('parcel.ts')) t.answered = true;
      if (m.name === 'spinner_state' && a === 'idle' && t.held) t.done = true;
    } catch (err) { fail(err); }
  });
  return t;
}

async function sample(threads) {
  const heaps = await Promise.all(threads.map(async t => (await t.worker.getHeapStatistics()).used_heap_size));
  return { rssBytes: process.memoryUsage.rss(), workerHeapBytes: heaps };
}

async function measure(entry, home, count, roots, cold) {
  const threads = [];
  let failure;
  const fail = err => { failure ??= err; };
  const server = createServer((req, res) => respond(req, res, threads).catch(fail));
  const loop = monitorEventLoopDelay({ resolution: 10 });
  async function until(check, label) {
    const deadline = performance.now() + 30000;
    while (!failure && !threads.every(check)) {
      if (performance.now() > deadline) throw Error('Timeout waiting for ' + label);
      await delay(5);
    }
    if (failure) throw failure;
  }
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    loop.enable();
    const hostRssBytes = process.memoryUsage.rss();
    for (let i = 0; i < count; i++) {
      const url = `http://127.0.0.1:${server.address().port}/${i}/v1`;
      threads.push(launch(entry, home, i % roots, url, fail));
    }
    await until(t => t.readyMs !== undefined && t.active === false, 'ready');
    for (const t of threads) {
      t.sent = performance.now();
      t.port.postMessage({ t: 'input', text: prompt, inputId: randomUUID() });
    }
    await until(t => t.active && t.held && t.firstMs !== undefined, 'active search');
    if (comparison) {
      await until(t => /\[ProjectService\] (match|different|invalidated|unavailable|fallback)/.test(t.log), 'comparison');
    }
    const active = await sample(threads);
    const [target, ...peers] = threads;
    const cancelStart = performance.now();
    target.port.postMessage({ t: 'interrupt' });
    await until(t => t !== target || (t.done && t.stopped && t.held.destroyed), 'cancellation');
    const cancelMs = ms(cancelStart);
    assert(!target.answered);
    for (const peer of peers) {
      assert(!peer.done && !peer.held.destroyed);
      reply(peer.held, { content: 'The function is in parcel.ts.' });
    }
    await until(t => t.done && !t.active, 'peer replies and idle heartbeats');
    assert(peers.every(t => t.answered && !t.stopped));
    const idle = await sample(threads);
    loop.disable();
    for (const t of threads) {
      t.closing = true;
      t.port.close();
    }
    await until(t => t.exited, 'shutdown');
    if (jobs) assert.deepEqual(jobs.snapshot(), { active: 0, queued: 0, owners: 0 });
    const workers = threads.map(t => {
      // Count committed files per worker. A shared on-disk manifest alone hides duplicate work.
      const commits = [...t.log.matchAll(/\[CodeIndex\] (\d+) file\(s\) indexed, (\d+) removed, (\d+) pending/g)];
      assert(!t.log.includes('[CodeIndex] initial sync failed'), t.log.split('\n').filter(s => /CodeIndex|SqliteCodeVectorStore/.test(s)).join('\n'));
      assert(commits.every(m => m[2] === '0' && m[3] === '0'));
      const events = [...t.log.matchAll(/\[ProjectService\] (\w+)/g)].map(m => m[1]);
      if (comparison) {
        assert.deepEqual(events.filter(e => !['writer', 'adopted'].includes(e)), ['match'], events.join(','));
      } else assert.equal(events.length, 0);
      // Count actual inventory walks independently of writer election logs.
      // A follower might never spawn Git, so give each trace an empty file.
      const listing = ['-C', t.root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'];
      const scans = readFileSync(t.trace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
        .filter(event => event.event === 'start' && JSON.stringify(event.argv.slice(1)) === JSON.stringify(listing)).length;
      return { readyMs: t.readyMs, firstUsefulMs: t.firstMs, maxHeartbeatP99Ms: t.latency,
        scans,
        ...(comparison ? { events } : {}),
        indexedFiles: commits.reduce((sum, m) => sum + Number(m[1]), 0) };
    });
    if (comparison || scheduled) assert(workers.reduce((sum, w) => sum + w.scans, 0) >= roots, 'Missing checkout inventory traces');
    for (let id = 0; id < roots; id++) {
      const root = threads[id].root;
      const manifest = JSON.parse(readFileSync(join(root, '.breakglass/memory/code-index.db.manifest.json')));
      assert.equal(Object.keys(manifest).length, files);
      for (let i = 0; i < files; i++) {
        assert.equal(readFileSync(join(root, name(i)), 'utf8'), source(id, i));
        assert.equal(manifest[name(i)]?.h, sha(source(id, i)));
      }
      if (cold) assert(workers.some((w, i) => threads[i].rootId === id && w.indexedFiles >= files));
    }
    return { count, roots, phase: cold ? 'cold' : 'reopen', hostRssBytes, idle, active,
      peakRssBytes: process.resourceUsage().maxRSS * 1024, mainLoopP99Ms: loop.percentile(99) / 1e6,
      workers, cancelMs, peersCompleted: peers.length };
  } finally {
    loop.disable();
    server.closeAllConnections();
    server.close();
    await Promise.all(threads.map(t => t.worker.terminate()));
  }
}

function run(candidate, output, verifyWriter) {
  const app = candidate.endsWith('.app') ? resolve(candidate) : undefined;
  if (app) execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  const entry = app ? join(app, 'Contents/Resources/engine/index.js') : resolve(candidate);
  const engine = sha(readFileSync(entry));
  const service = comparison ? join(dirname(entry), 'project.service.worker.js') : undefined;
  const trials = [];
  const benchmark = sha(readFileSync(import.meta.filename));
  const report = { version: 1, scheduled, app, engine, writer, sessionContext, verifyWriter,
    service: service && sha(readFileSync(service)), node: process.version, platform: process.platform,
    arch: process.arch, model, transport: 'loopback', files, benchmark, trials };
  for (const count of [1, 2, 4]) {
    // For one Thread the two topologies coincide.
    for (const roots of new Set([1, count])) {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'bimax-shared-')));
      try {
        seed(home, roots);
        for (const phase of ['cold', 'reopen']) {
          try {
            const data = execFileSync(process.execPath, [import.meta.filename, '--sample', entry, home, count, roots, phase],
              { encoding: 'utf8', timeout: 60000, cwd: home, stdio: 'pipe' });
            const trial = JSON.parse(data);
            if (verifyWriter) {
              for (let id = 0; id < roots; id++) {
                const indexed = trial.workers.reduce((sum, w, i) => sum + (i % roots === id ? w.indexedFiles : 0), 0);
                const expected = phase === 'cold' ? files : 0;
                if (indexed !== expected) trial.failure = `Root ${id} indexed ${indexed} files, expected ${expected}`;
              }
            }
            trials.push(trial);
            console.log(count, 'Threads,', roots, 'roots,', phase, trial.workers.map(w => w.indexedFiles));
          } catch (error) {
            trials.push({ count, roots, phase, failure: String(error.stderr || error.message).slice(0, 1500) });
            break; // A failed cold start cannot provide the next sample's persisted index.
          }
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  }
  assert.equal(sha(readFileSync(entry)), engine);
  if (service) assert.equal(sha(readFileSync(service)), report.service);
  assert.equal(sha(readFileSync(import.meta.filename)), benchmark);
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  if (trials.filter(t => !t.failure).length !== 10) {
    console.error('Failed trials saved to ' + output);
    process.exitCode = 1;
  }
}

const [arg, output, home, count, roots, phase] = process.argv.slice(2);
if (arg === '--sample') {
  console.log(JSON.stringify(await measure(output, home, Number(count), Number(roots), phase === 'cold')));
} else {
  assert(arg && output && (!home || home === '--verify-writer') && !count,
    'Usage: node shared-project.mjs <engine/index.js | Bimax.app> <new report.json> [--verify-writer]');
  run(arg, output, home === '--verify-writer');
}
