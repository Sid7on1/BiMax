// node benchmarks/context/signed-memory.mjs /path/to/Bimax.app
// A fresh packaged engine for each turn. Deliberately share storage across two roots.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';

const app = resolve(process.argv[2]);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
const entry = join(app, 'Contents/Resources/engine/index.js');
const engine = createHash('sha256').update(readFileSync(entry)).digest('hex');
const home = mkdtempSync(join(tmpdir(), 'bimax-memory-trial-'));
const cfg = join(home, 'config');
const model = 'minimaxai/minimax-m3.1-flash';
const server = createServer();
const shortQuery = 'Which production releaseChannel do we use?';
const query = 'What releaseChannel does this project use? Check the saved project memory.';
const markers = ['OrchidNine', 'SaffronSix', 'TealFour', 'AzureEight', 'IndigoFive'];
const fact = (value) => 'The production releaseChannel uses ' + value + '.';
const records = () => JSON.parse(readFileSync(join(home, '.breakglass/memory/vectors.json'), 'utf8'));
const projectA = join(home, 'a');
const projectB = join(home, 'b');

async function run(root, text, expected, searchText = 'production releaseChannel') {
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
    NVIDIA_API_KEY: 'loopback-only',
  };
  const worker = new Worker(entry, {
    env,
    workerData: { bimaxEngineRoot: root, bimaxEnginePort: port2 },
    transferList: [port2],
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let timer;
  let calls = 0,
    tools = 0;
  let sent = false;
  try {
    return await new Promise((done, reject) => {
      timer = setTimeout(() => reject(Error('Timeout on ' + text)), 20000);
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
          assert.ok(text === query || text === shortQuery || text === searchText);
          const visible = JSON.stringify(body.messages);
          const found = (s) => markers.filter((value) => s.includes(value));
          assert.deepEqual(found(visible), expected, 'automatic recall in ' + root);
          if (calls === 1) {
            const result = body.messages.filter((m) => m.role === 'tool');
            assert.ok(result.length);
            assert.deepEqual(found(JSON.stringify(result)), expected, 'explicit search in ' + root);
          }
          assert.ok(calls < 2);
          const search = calls++ === 0;
          const delta = search
            ? {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'read',
                    type: 'function',
                    function: {
                      name: 'MemoryQueryTool',
                      arguments: JSON.stringify({ query: searchText }),
                    },
                  },
                ],
              }
            : { role: 'assistant', content: 'Memory search complete.' };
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
          if (m.t === 'ready') {
            sent = true;
            port.postMessage({ t: 'input', inputId: randomUUID(), text });
          }
          if (m.t === 'request') throw Error('Unexpected approval');
          if (!sent || m.t !== 'event') return;
          const [a] = m.args;
          if (
            m.name === 'message' &&
            a?.role === 'system' &&
            text.startsWith('/remember') &&
            /Remembered|Removed the project note/.test(a.content)
          )
            done(a.content);
          if (m.name === 'tool_call_result') {
            assert.equal(a.toolName, 'MemoryQueryTool');
            assert.equal(a.status, 'success');
            tools++;
          }
          if (m.name === 'spinner_state' && a === 'idle' && calls) {
            assert.equal(calls, 2);
            assert.equal(tools, 1);
            done();
          }
        } catch (error) {
          reject(error);
        }
      });
    });
  } finally {
    clearTimeout(timer);
    server.removeAllListeners('request');
    port.close();
    await worker.terminate();
  }
}

try {
  for (const dir of [cfg, projectA, projectB]) mkdirSync(dir);
  writeFileSync(
    join(cfg, 'config.json'),
    JSON.stringify({ provider: 'nvidia', model, onboardingComplete: true, autoIndex: false }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const save = async (root, value, replace = '') => {
    const result = await run(root, '/remember ' + replace + fact(value));
    const id = result.match(/pmem-[\w-]+/)?.[0];
    assert.ok(id);
    assert.equal(records().find((d) => d.id === id)?.metadata.content, fact(value));
    return id;
  };
  // Exercise the previous engine's shared-state failure before relying on revision IDs.
  const initial = await run(projectA, '/remember ' + fact(markers[0]));
  assert.equal(records()[0].metadata.content, fact(markers[0]));
  await run(projectA, shortQuery, [markers[0]]);
  await run(projectB, shortQuery, []);
  const first = records()[0].id;
  assert.ok(initial.includes(first));
  const other = await save(projectB, markers[2]);
  const next = await save(projectA, markers[1], '--replace ' + first + ' ');
  assert.notEqual(first, next);
  const note = records().find((d) => d.id === next).metadata.projectNote;
  assert.equal(note.revision, 2);
  assert.equal(note.source, 'manual');
  assert.equal(note.supersedes, first);
  assert.ok(!JSON.stringify(records()).includes(markers[0]));
  await run(projectA, query, [markers[1]]);
  await run(projectB, query, [markers[2]]);
  await run(projectA, '/remember --forget ' + next);
  await run(projectA, query, []);
  await run(projectB, query, [markers[2]]);
  assert.deepEqual(
    records().map((d) => d.id),
    [other],
  );
  // Test both automatic injection and MemoryQueryTool across worker restarts.
  await run(projectA, '/remember The production releaseChannelArchive uses ' + markers[3] + '.');
  await run(projectA, shortQuery, []);
  await save(projectA, markers[1]);
  await run(projectA, '/remember The staging releaseChannel uses ' + markers[4] + '.');
  await run(projectA, shortQuery, [markers[1]]);
  const staging = 'Which staging releaseChannel do we use?';
  await run(projectA, staging, [markers[4]], staging);
  const ambiguous = 'Which releaseChannel do we use?';
  await run(projectA, ambiguous, [], ambiguous);
  await run(projectB, shortQuery, [markers[2]]);
  console.log(
    JSON.stringify({ engine, transport: 'loopback', workers: 18, recalls: 11, explicitQueries: 11, accepted: true }),
  );
} finally {
  server.close();
  rmSync(home, { recursive: true, force: true });
}
