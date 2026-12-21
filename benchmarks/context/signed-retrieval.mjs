// node benchmarks/context/signed-retrieval.mjs /path/to/Bimax.app FROZEN_ROOT BASELINE_REPORT [--desktop]
// Feed only the questions to CodeSearchTool. Independently grade reported source locations.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';

const sessionContext = process.env.BIMAX_SESSION_CONTEXT === '1';
const comparison = process.env.BIMAX_PROJECT_SERVICE === 'compare';
const require = createRequire(import.meta.url);
require('tsx/cjs');
const { ProjectServices } = require('../../app/src/main/project.services.ts');
const services = new ProjectServices();
let matched = 0;
const app = resolve(process.argv[2]);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
const entry = join(app, 'Contents/Resources/engine/index.js');
const engine = createHash('sha256').update(readFileSync(entry)).digest('hex');
const home = realpathSync(mkdtempSync(join(tmpdir(), 'bimax-retrieval-trial-')));
const cfg = join(home, 'config');
const model = 'minimaxai/minimax-m3.1-flash';
const server = createServer();
const root = join(home, 'project');
const corpus = resolve(process.argv[3], 'src');
const baseline = JSON.parse(readFileSync(process.argv[4], 'utf8'));
const questions = baseline.passes[0].rows.map(({ query, file }) => ({ query, file }));
const desktop = process.argv.includes('--desktop');
assert.equal(questions.length, desktop ? 16 : 50);
assert.equal(new Set(questions.map(q => q.query)).size, questions.length);
assert.equal(createHash('sha256').update(JSON.stringify(questions)).digest('hex'), baseline.questionsHash);
const results = [];
async function run(batch) {
  const text = 'Locate the implementation for each question in this project. ' + batch.join('? ');
  const { port1: port, port2 } = new MessageChannel();
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    TMPDIR: home,
    USER: process.env.USER,
    BIMAX_KEY_RPM: '0',
    BIMAX_DESKTOP_ONE_MODEL: '1',
    BIMAX_KEY_LEDGER_PATH: 'memory',
    ...(comparison ? { BIMAX_PROJECT_SERVICE: 'compare', BIMAX_THREAD_ORIGIN: 'project' }
      : { BIMAX_STATE_DIR: home, BIMAX_ISOLATED_PROJECT: '1' }),
    BIMAX_CWD: root,
    BIMAX_THREAD_ROOT: root,
    BIMAX_SESSION_CONTEXT: sessionContext ? '1' : '0',
    BIMAX_HEADLESS: '1',
    BIMAX_ENGINE_MODULE: entry,
    BIMAX_BREAKGLASS_DIR: cfg,
    BIMAX_DESKTOP_PROVIDER: 'nvidia',
    BGW_MODEL: model,
    BGW_PROVIDER: 'nvidia',
    BIMAX_AUTO_INDEX: '0',
    BIMAX_CODE_INDEX_BUDGET: '1000',
    BIMAX_CODE_INDEX_REMOTE: '0',
    BIMAX_AUTO_RESUME_AGENTS: '0',
    BIMAX_DESKTOP_PROVIDER_BASE_URL: url,
    BGW_BASE_URL: url,
    NVIDIA_API_KEY: 'loopback-only',
  };
  const link = services.attach(root, env, entry);
  assert.equal(!!link, comparison);
  const worker = new Worker(entry, {
    env,
    workerData: { bimaxEngineRoot: root, bimaxEnginePort: port2, ...link?.data },
    transferList: [port2, ...(link ? [link.port] : [])],
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  let log = '';
  worker.stderr.setEncoding('utf8').on('data', data => { log += data; });
  let timer, scoped = false;
  let calls = 0,
    tools = 0;
  let sent = false;
  try {
    await new Promise((done, reject) => {
      timer = setTimeout(() => reject(Error('Timeout on ' + text)), 60000);
      worker.on('error', reject);
      worker.on('exit', (code) => reject(Error('Worker closed ' + code)));
      server.on('request', async (req, res) => {
        try {
          if (!req.url.endsWith('/chat/completions')) {
            res.end(JSON.stringify({ data: [{ id: model }] }));
            return;
          }
          let raw = '';
          for await (const chunk of req) raw += chunk;
          const body = JSON.parse(raw);
          if (!body.stream) {
            res.end(
              JSON.stringify({
                choices: [{ message: { role: 'assistant', content: 'Memory trial' }, finish_reason: 'stop' }],
              }),
            );
            return;
          }
          const search = calls < batch.length;
          const query = batch[calls++];
          const delta = search
            ? {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'read' + calls,
                    type: 'function',
                    function: {
                      name: 'CodeSearchTool',
                      arguments: JSON.stringify({ query, limit: 7 }),
                    },
                  },
                ],
              }
            : { role: 'assistant', content: 'Source search complete.' };
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          for (const [part, finish_reason] of [
            [delta, null],
            [{}, search ? 'tool_calls' : 'stop'],
          ]) {
            res.write(
              'data: ' +
                JSON.stringify({
                  id: 'trial',
                  model,
                  object: 'chat.completion.chunk',
                  choices: [{ index: 0, delta: part, finish_reason }],
                }) +
                '\n\n',
            );
          }
          res.end('data: [DONE]\n\n');
        } catch (error) {
          res.destroy();
          reject(error);
        }
      });
      port.on('message', (frame) => {
        try {
          port.postMessage({ t: '__ack', bytes: typeof frame === 'string' ? Buffer.byteLength(frame) : 0 });
          const m = typeof frame === 'string' ? JSON.parse(frame) : frame;
          if (m.t === 'boot' && m.detail === 'Thread session initialized') scoped = true;
          if (m.t === 'ready') {
            assert.equal(scoped, sessionContext, 'Unexpected session binding');
            sent = true;
            port.postMessage({ t: 'input', inputId: randomUUID(), text });
          }
          if (m.t === 'request') throw Error('Unexpected approval');
          if (!sent || m.t !== 'event') return;
          const [a] = m.args;
          if (m.name === 'tool_call_result') {
            assert.equal(a.toolName, 'CodeSearchTool');
            assert.equal(a.status, 'success');
            const top = [];
            for (const chunk of String(a.output).split('\n---\n').slice(0, 5)) {
              const match = /^(.+?):(\d+)-(\d+) · /m.exec(chunk);
              assert.ok(match, 'Missing source location');
              const [, file, first, last] = match;
              const source = resolve(corpus, file);
              assert(source.startsWith(corpus + sep));
              const excerpt = readFileSync(source, 'utf8')
                .split('\n')
                .slice(Number(first) - 1, Number(last))
                .join('\n');
              assert(
                excerpt.length && chunk.includes('\n```\n' + excerpt + '\n```'),
                'Incorrect excerpt for ' + file + ':' + first,
              );
              top.push(file);
            }
            assert.ok(top.length, String(a.output).slice(0, 300));
            const { file, query } = questions[results.length];
            assert.equal(batch[tools], query);
            results.push({ file, top, rank: top.indexOf(file) + 1 || null });
            tools++;
          }
          if (m.name === 'spinner_state' && a === 'idle' && calls) {
            assert.equal(calls, batch.length + 1);
            assert.equal(tools, batch.length);
            done();
          }
        } catch (error) {
          reject(error);
        }
      });
    });
    const outcomes = () => [...log.matchAll(/\[ProjectService\] (match|different|invalidated|unavailable|fallback)/g)].map(m => m[1]);
    if (comparison) {
      const deadline = Date.now() + 3000;
      while (outcomes().length < batch.length && Date.now() < deadline) await delay(10);
      assert.deepEqual(outcomes(), batch.map(() => 'match'));
      matched += batch.length;
    } else assert.deepEqual(outcomes(), []);
  } finally {
    link?.close();
    clearTimeout(timer);
    server.removeAllListeners('request');
    port.close();
    await worker.terminate();
  }
}

try {
  mkdirSync(cfg);
  cpSync(corpus, root, {
    recursive: true,
    filter: (file) => file !== join(corpus, '__tests__') && file !== join(corpus, 'memory', 'code.eval.ts'),
  });
  writeFileSync(
    join(cfg, 'config.json'),
    JSON.stringify({ provider: 'nvidia', model, onboardingComplete: true, autoIndex: false }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  for (let start = 0; start < questions.length; start += 5)
    await run(questions.slice(start, start + 5).map((q) => q.query));
  assert.equal(results.length, questions.length);
  const score = (k) => results.filter((r) => r.rank && r.rank <= k).length;
  const duplicates = results.reduce((n, r) => n + r.top.length - new Set(r.top).size, 0);
  console.log(
    JSON.stringify({
      engine,
      transport: 'loopback',
      sessionContext,
      ...(comparison ? { matched } : {}),
      questionsHash: baseline.questionsHash,
      top1: score(1),
      top3: score(3),
      top5: score(5),
      duplicates,
      results,
    }),
  );
  assert.equal(duplicates, 0);
  assert.equal(score(5), questions.length);
} finally {
  server.close();
  rmSync(home, { recursive: true, force: true });
}
