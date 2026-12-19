// node benchmarks/context/signed-workers.mjs /path/to/Bimax.app
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';

const app = resolve(process.argv[2]);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
const entry = join(app, 'Contents/Resources/engine/index.js');
const engine = createHash('sha256').update(readFileSync(entry)).digest('hex');
const home = mkdtempSync(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'bimax-worker-trial-'));
const cfg = join(home, 'config');
const model = 'minimaxai/minimax-m3.1-flash';
const server = createServer();
const root = join(home, 'project');
const interrupt = process.argv.includes('--interrupt');
const ambient = process.argv.includes('--ambient');
const retry = process.argv.includes('--retry');
const ledger = join(home, 'capacity.json');
const records = join(cfg, 'workers', createHash('sha256').update(root).digest('hex'));
const before = 'export const count = 1;';
const after = 'export const count = 2;';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
async function run(restart = false, busy = false) {
  const text = 'Delegate the sample.js update to one isolated worker. Leave the parent checkout untouched.';
  let child = 0;
  let complete;
  const ready = new Promise((resolve) => {
    complete = resolve;
  });
  const { port1: port, port2 } = new MessageChannel();
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const env = {
    HOME: home,
    BIMAX_AGENT_CAPACITY_PATH: ledger,
    ...(ambient ? { GIT_DIR: join(home, 'foreign.git'), GIT_INDEX_FILE: join(home, 'wrong-index') } : {}),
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
    BIMAX_MCP_BOOT_DELAY_MS: '500',
    BIMAX_AUTO_INDEX: '0',
    BIMAX_CODE_INDEX_BUDGET: '1000',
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
    approvals = 0;
  const tools = [];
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
          assert.ok(!restart && !busy, 'Unexpected provider call after interruption');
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
          const delegated = body.messages.some(
            (m) => m.role === 'user' && JSON.stringify(m.content).includes('WORKER_TRIAL'),
          );

          if (retry) assert.ok(delegated, 'Only the recovered worker may call the provider');
          const step = delegated ? child++ : calls++;
          const pair =
            retry && step > 0
              ? undefined
              : delegated
                ? [
                    ['ReadFileTool', { path: 'sample.js' }],
                    ['EditFileTool', { path: 'sample.js', oldString: before, newString: after }],
                  ][step]
                : step === 0
                  ? [
                      'SpawnSubagentTool',
                      {
                        agentType: 'BiMax',
                        isolation: 'worktree',
                        scope: 'sample.js',
                        prompt: 'WORKER_TRIAL Read sample.js then change count from 1 to 2.',
                      },
                    ]
                  : undefined;
          if (!pair && delegated && interrupt) return;
          if (!pair && !delegated) await ready;
          const search = !!pair;
          const delta = search
            ? {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call' + step,
                    type: 'function',
                    function: {
                      name: pair[0],
                      arguments: JSON.stringify(pair[1]),
                    },
                  },
                ],
              }
            : { role: 'assistant', content: 'Finished the isolated assignment.' };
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
          if (
            retry &&
            !sent &&
            m.t === 'event' &&
            m.name === 'status' &&
            /interrupted assignment.+found/.test(String(m.args[0]))
          ) {
            sent = true;
            port.postMessage({ t: 'input', inputId: randomUUID(), text: '/subagents resume' });
          }
          if (
            busy &&
            sent &&
            m.t === 'event' &&
            m.name === 'message' &&
            /Respawning|preserved|slot/.test(JSON.stringify(m.args))
          )
            done();
          if (restart) {
            if (m.t === 'request') throw Error('Unexpected replay approval');
            if (m.t !== 'event') return;
            if (!sent && m.name === 'status' && /interrupted assignment.+found/.test(String(m.args[0]))) {
              sent = true;
              port.postMessage({ t: 'input', inputId: randomUUID(), text: '/subagents resume' });
            }
            if (sent && m.name === 'message' && JSON.stringify(m.args).includes('No worker restarted.')) done();
            return;
          }
          if (!retry && m.t === 'ready') {
            sent = true;
            port.postMessage({ t: 'input', inputId: randomUUID(), text });
          }
          if (m.t === 'request') {
            assert.equal(m.question, 'Sub-agent BiMax · Edit “sample.js”');
            assert.ok(m.body.startsWith('Working folder: ' + join(root, '.bimax', 'worktrees') + '/'));
            assert.ok(m.body.endsWith('-' + before + '\n+' + after));
            approvals++;
            port.postMessage({ t: 'reply', id: m.id, value: 'Allow' });
          }
          if (!sent || m.t !== 'event') return;
          const [a] = m.args;

          if (m.name === 'tool_call_result') {
            assert.equal(a.status, 'success', String(a.output).slice(0, 300));
            tools.push(a.toolName);
            if (interrupt && a.toolName === 'EditFileTool') port.postMessage({ t: 'interrupt' });
          }
          if (m.name === 'subagent_update' && a.some((c) => c.status === 'failed')) {
            assert.ok(interrupt);
            done();
          }
          if (m.name === 'subagent_update' && a.some((c) => c.status === 'done')) {
            assert.ok(!interrupt);
            complete();
            if (retry) done();
          }
          if (!interrupt && m.name === 'spinner_state' && a === 'idle' && calls > 1 && child === 3) done();
        } catch (error) {
          reject(error);
        }
      });
    });
    if (restart || busy) {
      assert.equal(approvals, 0);
      assert.equal(tools.length, 0);
      return;
    }
    if (retry) assert.equal(child, 2);
    assert.deepEqual(tools, retry ? ['ReadFileTool'] : ['SpawnSubagentTool', 'ReadFileTool', 'EditFileTool']);
    assert.equal(approvals, retry ? 0 : 1);
  } finally {
    complete();
    clearTimeout(timer);
    server.removeAllListeners('request');
    port.close();
    await worker.terminate();
  }
}

try {
  mkdirSync(cfg);
  mkdirSync(root);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(root, 'sample.js'), before + '\n');
  git('add', 'sample.js');
  git('-c', 'user.name=Trial', '-c', 'user.email=trial@local', 'commit', '-qm', 'seed');
  const head = git('rev-parse', 'HEAD');
  writeFileSync(
    join(cfg, 'config.json'),
    JSON.stringify({ provider: 'nvidia', model, onboardingComplete: true, autoIndex: false, subAgentsEnabled: true }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  if (retry) {
    // Seed a dead read-only assignment and a live lease occupying its only slot.
    const taskId = 'subagent-' + randomUUID();
    const prompt = 'WORKER_TRIAL Read sample.js and report the count.';
    const agent = {
      claim: {
        taskId,
        agentType: 'BiMax',
        scope: 'sample.js',
        prompt,
        status: 'running',
        phase: 'booting',
        startedAt: Date.now(),
        toolCalls: 0,
      },
      config: { agentType: 'BiMax', cwd: root, prompt, scope: 'sample.js', parentMode: 'default', workerLimit: 1 },
    };
    mkdirSync(records, { recursive: true, mode: 0o700 });
    const file = join(records, createHash('sha256').update(taskId).digest('hex') + '.json');
    writeFileSync(file, JSON.stringify({ pid: 999999999, agent }), { mode: 0o600 });
    writeFileSync(
      ledger,
      JSON.stringify({
        version: 1,
        leases: [
          {
            id: 'busy',
            holderPid: process.pid,
            expiresAt: Date.now() + 60000,
          },
        ],
      }),
    );
    await run(false, true);
    assert.deepEqual(
      readdirSync(records).filter((f) => f.includes('.json')),
      [basename(file)],
    );
    rmSync(ledger);
  }
  await run();
  if (interrupt) await run(true);
  const dir = join(root, '.bimax', 'worktrees');
  if (!retry) {
    const trees = readdirSync(dir);
    assert.equal(trees.length, 1);
    assert.equal(readFileSync(join(dir, trees[0], 'sample.js'), 'utf8'), after + '\n');
  }
  assert.equal(readFileSync(join(root, 'sample.js'), 'utf8'), before + '\n');
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(git('diff', '--name-only'), '');
  assert.ok(!readdirSync(home).includes('wrong-index'));
  assert.equal(git('diff', '--cached'), '');

  const entries = readdirSync(records).filter((name) => name.endsWith('.json'));
  assert.equal(entries.length, interrupt ? 1 : 0);
  if (interrupt) {
    const { agent } = JSON.parse(readFileSync(join(records, entries[0]), 'utf8'));
    assert.equal(agent.claim.status, 'failed');
    assert.ok(agent.interruption.uncertain);
    const files = agent.interruption.manifest.files;
    assert.equal(files.length, 1);
    assert.equal(files[0].path, 'sample.js');
    assert.equal(
      files[0].digest.split(':')[0],
      createHash('sha256')
        .update(after + '\n')
        .digest('hex'),
    );
  }
  console.log(
    JSON.stringify({
      engine,
      interrupt,
      ambient,
      retry,
      restartRefused: interrupt,
      transport: 'loopback',
      workerEdit: !retry,
      resumedReadOnce: retry,
      parentUntouched: true,
    }),
  );
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true });
}
