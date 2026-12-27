// Run using Node 24 after npm run build:engine. Optionally pass the path
// to a signed app's Contents/Resources/engine/index.js. No account needed.
require('tsx/cjs');
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http'),
  { Worker, MessageChannel } = require('node:worker_threads'),
  { execFileSync } = require('node:child_process'),
  assert = require('node:assert/strict'),
  { createHash } = require('node:crypto');
const target = path.resolve(process.argv[2] || path.join(__dirname, '../engine/index.js'));
const retryCheck = process.argv.includes('--retry-check');
const omittedFinish = process.argv.includes('--cli-no-finish');
const cliCheck = omittedFinish || process.argv.includes('--cli-review');
let refusedCli;
const cliSource = [
  '#!/usr/bin/env node',
  'const fs = require("node:fs");',
  'const [operation, input, output] = process.argv.slice(2);',
  'if (operation === "--help") console.log("Usage: demo convert <input> <output>");',
  'else if (fs.existsSync(input)) fs.copyFileSync(input, output);',
  'else fs.writeFileSync(output, "");',
  '',
].join('\n');
const cliTest = [
  'const assert = require("node:assert/strict");',
  'require("node:test")("copies a file", () => {',
  '  const fs = require("node:fs");',
  '  const file = require("node:path").join(require("node:os").tmpdir(), "copy.txt");',
  '  require("node:child_process").execFileSync(process.execPath, ["cli.js", "convert", "cli.js", file]);',
  '  assert.equal(fs.readFileSync(file, "utf8"), fs.readFileSync("cli.js", "utf8"));',
  '  fs.unlinkSync(file);',
  '});',
  '',
].join('\n');
let blockedChecks = 0;
let staleFinishRequests = 0;
fs.accessSync(target);
const cache = path.join(require('node:os').homedir(), '.cache');
fs.mkdirSync(cache, { recursive: true });
const dir = fs.realpathSync(fs.mkdtempSync(path.join(cache, 'Bimax Long Run ')));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const repo = dir + '/source',
  file = dir + '/checkpoint.json',
  saved = dir + '/thread.json';
process.env.HOME = dir;
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
let awake = false;
require.cache[require.resolve('electron')] = {
  exports: {
    app: { getPath: () => dir },
    Notification: { isSupported: () => false },
    powerSaveBlocker: {
      start() {
        awake = true;
        return 1;
      },
      stop() {
        awake = false;
      },
    },
  },
};
const { ThreadManager } = require('../src/main/thread.manager.ts');
const {
  shiftEnvironment,
  threadCapabilityEnvironment,
  threadIndexEnvironment,
  spendLedgerEnvironment,
} = require('../src/main/thread.environment.ts');
const { threadStateEnvironment } = require('../src/main/thread.undo.ts');
const {
  activeShift,
  startNightShift,
  afterNightTurn,
  setNightRunnerHost,
  interruptNightShift,
} = require('../src/main/night.runner.ts');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
fs.mkdirSync(repo);
git(repo, 'init', '-q');
git(repo, 'config', 'user.email', 'test@example.com');
git(repo, 'config', 'user.name', 'Test');
const source = 'module.exports = (a, b) => a - b;\n';
if (cliCheck) git(repo, 'commit', '--allow-empty', '-qm', 'base');
else {
  fs.writeFileSync(repo + '/add.js', source);
  fs.writeFileSync(
    repo + '/add.test.js',
    "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst add = require('./add');\ntest('adds', () => assert.equal(add(6, 2),8));\n",
  );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
}
// A milestone must not invoke repository hooks in unattended mode.
fs.writeFileSync(repo + '/.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n', { mode: 0o700 });

const goal = cliCheck ? 'Build a Node.js command to convert files.' : 'Fix the addition function in add.js. Run node --test.';
const implementation = 'module.exports = (a, b) => a + b;\n';
const delegate = "require('./sum')(a, b)";
const regression = "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst add = require('./add');\ntest('negative inputs', () => assert.equal(add(-5, 2), -3));\n";
const cliMilestone = [
  ['BashTool', { command: 'node --test' }],
  ['GitTool', { action: 'commit', paths: 'cli.js package.json cli.test.js', message: 'milestone: convert files' }],
  ['BashTool', { command: 'node --test' }],
  ['OutcomeTool', { action: 'finish', finish_status: 'verified' }],
];
const cliFirst = [
  ['GitTool', { action: 'status' }],
  ['OutcomeTool', { action: 'define', objective: goal, criteria: [{ description: 'Copies data', verification: 'build_test' }] }],
  ['WriteFileTool', { path: 'package.json', content: JSON.stringify({ name: 'demo', bin: './cli.js', scripts: { test: 'node --test' } }) }],
  ['WriteFileTool', { path: 'cli.js', content: cliSource }],
  ['WriteFileTool', { path: 'cli.test.js', content: cliTest }],
  ...(omittedFinish ? cliMilestone.slice(0, -1) : cliMilestone),
];
const cliFix = [
  ['ReadFileTool', { paths: ['cli.js'] }],
  ['EditFileTool', { path: 'cli.js', oldString: 'else fs.writeFileSync(output, "");', newString: 'else process.exitCode = 2;' }],
  ...cliMilestone,
];
const calls = [
  ['ReadFileTool', { paths: ['add.js', 'add.test.js'] }],
  [
    'OutcomeTool',
    {
      action: 'define',
      objective: goal,
      criteria: [{ id: 'sums', description: 'Adds both inputs correctly', verification: 'build_test' }],
    },
  ],
  ['ReadFileTool', { paths: ['add.js', 'add.test.js'] }],
  ['BashTool', { command: 'node --test' }],
  ['WriteFileTool', { path: 'sum.js', content: implementation }],
  ['EditFileTool', { path: 'add.js', oldString: 'a - b', newString: delegate }],
  ['WriteFileTool', { path: 'negative.test.js', content: regression }],
  ['BashTool', { command: 'node --test' }],
  ['GitTool', { action: 'commit', paths: 'add.js negative.test.js sum.js', message: 'milestone: fix addition' }],
  // A passing pre-commit check cannot verify the commit. The same request
  // must work after a fresh check, even after two precondition refusals.
  ...(retryCheck ? Array.from({ length: 2 }, () => ['OutcomeTool', { action: 'finish', finish_status: 'verified' }]) : []),
  ['BashTool', { command: 'node --test' }],
  ['OutcomeTool', { action: 'finish', finish_status: 'verified' }],
];
let i = 0,
  worker,
  proof,
  done = false,
  id,
  exit,
  turns = 0;
const model = 'meta/llama-3.3-70b-instruct';
let planResponses = 0;
const offeredTools = [];
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] }));
    return;
  }
  let body = '';
  for await (const c of req) body += c;
  const data = JSON.parse(body);
  if (!data.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'summary',
        model,
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Fix addition' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
      }),
    );
    return;
  }
  // The model reports its inspection on turn one. A new turn is
  // dispatched by the real desktop runner, with the same objective.
  const item = cliCheck ? (turns === 1 ? cliFirst : cliFix)[i++] : turns === 1 && i >= (retryCheck ? 2 : 1)
    ? retryCheck ? ['BashTool', { command: 'node --test' }] : undefined
    : calls[i++];
  if (item) {
    const tools = Object.fromEntries((data.tools || []).map(({ function: tool }) => [tool.name, tool]));
    offeredTools.push({ requested: item[0], tools });
  }
  if (turns === 1 && i === 1 && !item && ++planResponses > 8) {
    res.end();
    void end(new Error('Too many planning responses'));
    return;
  }

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const chunk = (delta, finish_reason = null, usage) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'chatcmpl-' + i,
          model,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          choices: [{ index: 0, delta, finish_reason }],
          usage,
        }) +
        '\n\n',
    );
  chunk({ role: 'assistant' });
  if (item)
    chunk({
      tool_calls: [
        {
          index: 0,
          id: 'call_' + i,
          type: 'function',
          function: { name: item[0], arguments: JSON.stringify(item[1]) },
        },
      ],
    });
  else
    chunk({
      content:
        cliCheck ? 'File conversion implemented and tested.' : turns === 1
          ? 'The implementation subtracts. Next I will fix the operator and verify the committed branch.'
          : 'Changed add.js to add the two numbers. The addition test passed on the committed branch.',
    });
  chunk({}, item ? 'tool_calls' : 'stop', { prompt_tokens: 1024, completion_tokens: 128, total_tokens: 1152 });
  res.end('data: [DONE]\n\n');
});

const timer = setTimeout(() => end(new Error('Timed out')), 60000);
const save = (value) => fs.writeFileSync(saved, JSON.stringify(value));
const threads = new ThreadManager({
  save,
  saveNow: save,
  changed() {},
  selected() {},
  message() {},
  approval() {
    void end(new Error('Unexpected approval'));
  },
  shiftInterrupted: interruptNightShift,
  engine(thread) {
    const { port1, port2 } = new MessageChannel();
    return {
      openProject(worktree) {
        const shift = activeShift(thread);
        assert.ok(shift);
        const env = {
          HOME: dir,
          TMPDIR: process.env.TMPDIR,
          PATH: process.env.PATH,
          USER: 'fixture',
          SHELL: '/bin/zsh',
          BIMAX_BREAKGLASS_DIR: dir + '/.breakglass',
          BIMAX_CWD: worktree,
          BIMAX_THREAD_ROOT: worktree,
          WORKSPACE_ROOT: worktree,
          BIMAX_THREAD_ID: thread,
          BIMAX_HEADLESS: '1',
          BIMAX_ENGINE_MODULE: target,
          ...threadCapabilityEnvironment('quick'),
          ...threadIndexEnvironment('quick'),
          ...threadStateEnvironment(dir, worktree, 'quick'),
          ...shiftEnvironment(true, shift),
          ...spendLedgerEnvironment(dir, thread, shift.budgetUsd),
          BIMAX_DESKTOP_ONE_MODEL: '1',
          BIMAX_DESKTOP_PROVIDER: 'nvidia',
          BIMAX_DESKTOP_PROVIDER_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
          NVIDIA_API_KEY: 'local-fixture-key',
          BGW_MODEL: model,
          BGW_LITE_MODEL: model,
          BIMAX_DESKTOP_RUN_CHECKPOINT: file,
          BIMAX_THREAD_PROTECTED: JSON.stringify([worktree + '/.git']),
        };
        worker = new Worker(target, {
          env,
          workerData: { bimaxEngineRoot: worktree, bimaxEnginePort: port2 },
          transferList: [port2],
          stdout: true,
          stderr: true,
        });
        worker.on('error', end);
        worker.stdout.resume();
        worker.stderr.resume();
        port1.on('message', (raw) => {
          if (typeof raw !== 'string') return;
          port1.postMessage({ t: '__ack', bytes: raw.length });
          const m = JSON.parse(raw);
          if (m.t === 'event' && m.name === 'night_shift_verified') proof = m.args[0];
          if (m.t === 'event' && m.name === 'turn_failure') console.log('Turn status', m.args[0]);
          if (m.t === 'event' && m.name === 'tool_call_result' && m.args[0].toolName === 'BashTool' &&
            /already used its retry/.test(String(m.args[0].output))) blockedChecks++;
          if (m.t === 'event' && m.name === 'tool_call_result' && m.args[0].toolName === 'OutcomeTool' &&
            /Completion rejected by the engine/.test(String(m.args[0].output))) staleFinishRequests++;
          if (m.t === 'event' && m.name === 'tool_call_result')
            console.log('Tool', m.args[0].toolName, m.args[0].status);
          threads.receive(thread, m);
        });
      },
      sendFromRenderer(frame) {
        if (frame.t === 'input') {
          turns++;
          if (cliCheck && turns === 2) {
            refusedCli = JSON.parse(fs.readFileSync(file, 'utf8'));
            assert.equal(refusedCli.status, 'needs-review');
            assert.deepEqual(refusedCli.cliReview.failed, ['missingInput', 'lostOutput']);
            assert.equal(refusedCli.steps.filter(s => s.tool === 'BashTool').at(-1).exitCode, 0);
            assert.equal(proof, undefined);
            assert.match(frame.text, /previously successful output/);
            i = 0;
          }
          if (turns > 2) { void end(new Error('Unexpected third turn')); return; }
        }
        port1.postMessage(frame);
      },
      dispose() {
        port1.close();
        return (exit = worker?.terminate());
      },
    };
  },
  finished(thread) {
    afterNightTurn(thread).then(() => {
      if (!activeShift(thread)) void end();
    }, end);
  },
});
setNightRunnerHost({
  threads: () => threads,
  quickModel: () => model,
  openThread() {},
  showQuickThread(thread) {
    id = thread;
  },
});
async function end(err) {
  if (done) return;
  done = true;
  clearTimeout(timer);
  try {
    if (err) throw err;
    const { summary } = JSON.parse(fs.readFileSync(saved, 'utf8'));
    const { worktree, branch, base, inputId, verification, state, head, continuations } = summary.nightShift;
    assert.equal(summary.id, id);
    assert.equal(summary.status, 'stopped');
    assert.equal(awake, false);
    const before = offeredTools[0].tools;
    assert.deepEqual(before.OutcomeTool.parameters.properties.action.enum, ['define']);
    assert.ok(before.OutcomeTool.parameters.properties.criteria.items.required.includes('verification'));
    assert.ok(!before.WriteFileTool && !before.EditFileTool);
    assert.deepEqual(before.BashTool.parameters.properties.command.enum, ['node --test']);
    const editRequest = offeredTools.find(({ requested }) => requested === 'EditFileTool');
    assert.ok(editRequest, `Expected a repair turn before stopping (state=${state}, turns=${turns}, blocked checks=${blockedChecks})`);
    const afterDefine = editRequest.tools;
    assert.match(afterDefine.WriteFileTool.description, /NEW file/);
    assert.deepEqual(afterDefine.GitTool.parameters.properties.action.enum, ['status', 'diff', 'log', 'commit']);
    assert.match(afterDefine.GitTool.parameters.properties.paths.description, /Required for commit/);
    for (const { requested, tools } of offeredTools) assert.ok(tools[requested], 'Missing tool ' + requested);
    assert.equal(state, 'finished');
    assert.equal(continuations, 1);
    assert.equal(turns, 2);
    if (retryCheck) assert.equal(blockedChecks, 1);
    assert.equal(staleFinishRequests, retryCheck ? 2 : 0);
    assert.equal(git(worktree, 'rev-parse', 'HEAD'), head);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), base);
    assert.equal(git(repo, 'status', '--porcelain'), '');
    const note = fs.readFileSync(worktree + '-briefing.md', 'utf8');
    assert.ok(note.includes(head));
    assert.ok(note.includes('node --test'));
    if (cliCheck) {
      assert.ok(refusedCli);
      const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.id, inputId);
      assert.equal(proof.inputId, inputId);
      assert.equal(summary.nightShift.pendingCliChecks, undefined);
      assert.deepEqual(receipt.cliReview.failed, []);
      assert.ok(receipt.cliReview.checked.includes('lostOutput'));
      assert.deepEqual(receipt.cliReview, summary.nightShift.lastCliReview);
      assert.equal(receipt.cliReview.revision, verification.revision);
      assert.equal(receipt.steps.filter(s => s.kind === 'command').at(-1).workspaceRevision, verification.revision);
      assert.equal(verification.revision, proof.revision);
      assert.notEqual(verification.revision, refusedCli.cliReview.revision);
      assert.match(note, /output preservation/);
      assert.equal(git(worktree, 'status', '--porcelain'), '');
      assert.equal(git(worktree, 'branch', '--show-current'), branch);
      assert.equal(git(worktree, 'diff', '--name-only', base, head), 'cli.js\ncli.test.js\npackage.json');
      assert.equal(git(worktree, 'rev-list', '--count', base + '..' + head), '2');
      assert.equal(git(worktree, 'diff', '--name-only', 'HEAD~', 'HEAD'), 'cli.js');
      assert.equal(fs.readFileSync(worktree + '/cli.js', 'utf8'), cliSource.replace('fs.writeFileSync(output, "")', 'process.exitCode = 2'));
      assert.equal(fs.readFileSync(worktree + '/cli.test.js', 'utf8'), cliTest);
      assert.equal(createHash('sha256').update(fs.readFileSync(worktree + '/cli.js')).digest('hex'), receipt.steps.find(s => s.kind === 'edit').hash);
      assert.match(execFileSync(process.execPath, ['--test'], {cwd: worktree, encoding: 'utf8'}), /pass 1/);
      const output = dir + '/preserve.txt';
      fs.writeFileSync(output, 'previous');
      const result = require('node:child_process').spawnSync(process.execPath, ['cli.js', 'convert', 'missing.md', output], {cwd: worktree});
      assert.equal(result.status, 2);
      assert.equal(fs.readFileSync(output, 'utf8'), 'previous');
      console.log('PASS: working unit test, independent failure, automatic repair turn, verified new commit');
    } else {
      assert.ok(note.includes('milestone: fix addition'));
      const ledger = JSON.parse(fs.readFileSync(dir + '/spend-ledger.json', 'utf8'));
      assert.equal(summary.nightShift.spentUsd, ledger.scopes[id] ?? 0);
      assert.equal(summary.nightShift.heldUsd, 0);
      const r = JSON.parse(fs.readFileSync(file, 'utf8'));
      console.log(
        'RECEIPT',
        r.status,
        JSON.stringify(r.steps.map((s) => [s.tool, s.state, s.exitCode, s.passedTests, s.workspaceRevision])),
      );
      console.log('STATUS', git(worktree, 'status', '--porcelain'));
      console.log('DIFF', git(worktree, 'diff', 'HEAD~', 'HEAD'));
      assert.equal(r.id, inputId);
      assert.equal(r.status, 'completed');
      assert.equal(r.verificationCommand, 'node --test');
      assert.equal(git(worktree, 'branch', '--show-current'), branch);
      assert.equal(git(worktree, 'status', '--porcelain'), '');
      assert.equal(git(worktree, 'rev-list', '--count', base + '..' + head), '1');
      assert.equal(git(worktree, 'diff', '--name-only', base, head), 'add.js\nnegative.test.js\nsum.js');
      assert.equal(fs.readFileSync(repo + '/add.js', 'utf8'), source);
      const after = fs.readFileSync(worktree + '/add.js', 'utf8');
      assert.equal(after, source.replace('a - b', delegate));
      const edit = r.steps.find((s) => s.tool === 'EditFileTool');
      assert.equal(edit.hash || edit.edits[0].hash, createHash('sha256').update(after).digest('hex'));
      const created = r.steps.filter((s) => s.tool === 'WriteFileTool');
      assert.equal(created.length, 2);
      for (const [step, name, expected] of [[created[0], 'sum.js', implementation], [created[1], 'negative.test.js', regression]]) {
        const file = path.join(worktree, name);
        assert.equal(fs.readFileSync(file, 'utf8'), expected);
        assert.equal(path.resolve(worktree, step.path || step.edits[0].path), file);
        assert.equal(step.hash || step.edits[0].hash, createHash('sha256').update(expected).digest('hex'));
      }
      const checks = r.steps.filter((s) => s.tool === 'BashTool');
      assert.deepEqual(checks.map((step) => step.exitCode), [1, 0, 0]);
      assert.ok(checks[0].checkEntries);
      assert.equal(checks[1].checkExtendedFrom, checks[0].checkEntries);
      assert.notEqual(checks[0].checkEntries, checks[1].checkEntries);
      assert.equal(checks[1].checkEntries, checks[2].checkEntries);
      assert.notEqual(checks[0].workspaceRevision, checks[1].workspaceRevision);
      assert.notEqual(checks[1].workspaceRevision, checks[2].workspaceRevision);
      const test = checks.at(-1);
      assert.equal(test.exitCode, 0);
      const out = execFileSync(process.execPath, ['--test'], { cwd: worktree, encoding: 'utf8' });
      console.log(out);
      assert.match(out, /pass 2/);
      assert.equal(verification.revision, test.workspaceRevision);
      assert.deepEqual(verification.commands, ['node --test']);
      assert.equal(proof.inputId, inputId);
      assert.equal(proof.revision, test.workspaceRevision);
      console.log('PASS: two turns, one isolated commit, saved receipt, briefing and independent test agree');
    }
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }

  if (id && activeShift(id)) threads.stop(id);
  if (worker) await (exit ?? worker.terminate());
  server.closeAllConnections();
  server.close();
}
server.listen(0, '127.0.0.1', async () => {
  try {
    // Exercise the sustained path inside its real closing window, so the
    // first verified result must end it. No clock or worker substitution.
    const until = new Date(Date.now() + 10 * 60000).toTimeString().slice(0, 5);
    const result = await startNightShift(repo, goal, 5, retryCheck || cliCheck ? until : '48h', undefined, retryCheck || cliCheck);
    assert.ok(result.ok, result.error);
    assert.ok(awake);
  } catch (e) {
    await end(e);
  }
});
