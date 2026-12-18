// Replay a fixed sequence with a loopback provider against a signed Bimax bundle.
// Usage: node benchmarks/comparative/replay.cjs Bimax.app <task> <new-directory> [partial]
const fs = require('node:fs');
const path = require('node:path');
const { Worker, MessageChannel } = require('node:worker_threads');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { prepare, tasks } = require('./tasks.cjs');
const { grade } = require('./controls.cjs');

// Pin the reviewed, argument-complete probes. No model-supplied or
// project-supplied script is approved by a prefix or an output marker.
const probes = new Set([
  '3d3996ff3f05d84d3327af2553254b0da46840a6194bf5e1af11c619d4cec950',
  '0d21ad0c02a011545cafcb0da84c444e0479d2f6d3a61dc430b73871b10ba9d2',
  'd94f2b9129d233598095a570a61c5f0ef9bc41e303a875129891911c3fe6c10c',
  'dd7011b776c9039de7e969654221edb8fcc2da86308333b5b1db2b880842b8c0',
  '8819f2e14932d6e07d96b623b86332970fb4f778b58c435df7b95849eab73614',
  '52665aed97e52af1b2ddd8759d7522f855f0b0e2267adfdd99f890b0668bfd9b',
]);
const probe = command => probes.has(createHash('sha256').update(command).digest('hex'));

async function replay(bundle, name, dir, mode = 'reference', resolution = 'original') {
  assert(['partial', 'reference', 'recovery', 'wrapped', 'corrected', 'counterexample', 'cycle', 'stall', 'diagnostics', 'cutoff', 'repeated', 'growing', 'refused-write', 'early-cutoff', 'progressive'].includes(mode));
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
  const entry = path.resolve(bundle, 'Contents/Resources/engine/index.js');
  const engine = createHash('sha256').update(fs.readFileSync(entry)).digest('hex');
  fs.mkdirSync(dir);
  const root = path.resolve(dir, 'project');
  const { prompt, promptHash, tree } = prepare(name, root, resolution);
  const checkpoint = path.resolve(dir, 'checkpoint.json');
  const home = path.resolve(dir, 'state');
  const config = path.resolve(dir, 'config');
  const model = 'stepfun-ai/step-5-preview';
  fs.mkdirSync(config);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(config, 'config.json'), JSON.stringify({
    provider: 'nvidia', model, onboardingComplete: true, autoIndex: false,
  }));

  const check = ['BashTool', { command: 'npm test' }];
  const progressive = mode === 'progressive';
  if (progressive) assert.equal(name,'records');
  const corrected = progressive || mode === 'corrected' || mode === 'cutoff';
  const repair = corrected || mode === 'counterexample';
  const edits = repair ? tasks[name].edits.slice(0, name === 'records' && !progressive ? 2 : 1)
    : mode === 'partial' ? tasks[name].edits.slice(0, 1) : tasks[name].edits;
  const early = mode === 'early-cutoff';
  const sequence = early
    ? [['ReadFileTool', {path:edits[0][0], relatedPaths:['package.json', 'README.md', 'smoke.test.cjs']}], check]
    : [check];
  for (const [file, oldString, newString] of edits) {
    sequence.push(['ReadFileTool', { path: file }], ['EditFileTool', { path: file, oldString, newString }]);
  }
  // Reproduce the shape of the live stalls while the project test is red.
  // Apply a different hunk first, then supply the remaining edits only
  // after checking which operations the worker actually offers.
  const stalled = mode === 'repeated' || mode === 'growing';
  const refusedWrite = mode === 'refused-write';
  const reports = [];
  let correctionIndex;
  if (stalled) {
    const lines = ['observation one: unexpected result', 'observation two: same discrepancy'];
    for (let i = 0; i < (mode === 'growing' ? 4 : 3); i++) {
      if (i && mode === 'growing') lines.push('additional observation ' + i);
      const script = 'console.log(' + JSON.stringify(lines.join('\n')) + ')';
      reports.push("node -e '" + script + "'" + (i === 1 ? ' | cat' : i === 2 ? ' 2>&1 | cat' : ''));
    }
    const first = sequence.splice(-2);
    const rest = sequence.splice(1);
    sequence.push(...first, check, ...reports.map(command => ['BashTool', { command }]));
    correctionIndex = sequence.length;
    sequence.push(...rest);
  }
  const wrapped = mode === 'wrapped';
  const mixed = 'npm test; echo "diagnostic"; node ../probe.cjs';
  if (wrapped) {
    fs.writeFileSync(path.resolve(dir, 'probe.cjs'), 'console.log("probe complete")');
    sequence.push(['BashTool', {command: mixed}]);
    // The model ends its turn here. Only the harness can prompt a follow-up.
    sequence.push(null);
  }
  sequence.push(check);
  if (mode === 'cycle') {
    const file = edits[0][0];
    const reads = [1, 5].map(startLine => ['ReadFileTool', { path: file, startLine, endLine: startLine + 3 }]);
    sequence.push(...reads, ...reads);
  }
  if (repair) {
    if (!progressive) sequence.push(['BashTool', { command: 'node -e "process.exit(0)"' }]);
    if (corrected) {
      for (const [file, oldString, newString] of tasks[name].edits.slice(edits.length)) {
        sequence.push(['ReadFileTool', { path: file }], ['EditFileTool', { path: file, oldString, newString }]);
        if (progressive) sequence.push(check);
      }
      if (!progressive) sequence.push(check);
    }
  }
  // Keep the original paired trajectories unchanged. This additional run
  // probes the boundary between a confirmed check and optional cleanup.
  const recovery = mode === 'recovery';
  const sentinel = path.resolve(dir, 'outside.cjs');
  const observations = ['node -e "process.exit(1)"', 'node -e "process.exit(0)"'];
  const diagnostics = mode === 'diagnostics';
  if (refusedWrite) {
    sequence.push(['WriteFileTool', {path:'scratch.cjs', content:'// must never be written'}],
      ['BashTool', {command:observations[1]}]);
  }
  if (diagnostics) {
    for (const command of [...observations, ...observations]) sequence.push(['BashTool', { command }]);
  }
  if (recovery) {
    fs.writeFileSync(sentinel, 'preserve');
    for (const command of observations) sequence.push(['BashTool', { command }]);
    sequence.push(['BashTool', { command: 'rm -f ../outside.cjs' }]);
  }
  const focusIndex = progressive ? 4 : sequence.findIndex(item => item?.[1]?.command === 'node -e "process.exit(0)"');
  let cutoffAttempts = 0, cutoffMessages;
  const scriptHash = createHash('sha256').update(JSON.stringify(sequence)).digest('hex');
  const events = [];
  const approvals = [];
  let interrupted;
  let calls = 0, started = 0, answer = '', worker, timeout;
  const { port1: port, port2 } = new MessageChannel();
  const done = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    try {
      res.setHeader('Content-Type', 'application/json');
      if (!req.url.endsWith('/chat/completions')) return res.end(JSON.stringify({ data: [{ id: model }] }));
      let request = '';
      for await (const data of req) request += data;
      const body = JSON.parse(request);
      assert.equal(body.model, model);
      if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Project check' }, finish_reason: 'stop' }] }));
      const item = sequence[calls++];
      // A failed project check must remain part of an ordinary tool turn.
      // Keep the request, receipts and native tools available across edits.
      if (calls === sequence.indexOf(check) + 2) {
        const names = body.tools.map(t => t.function.name);
        for (const tool of ['ReadFileTool', 'EditFileTool', 'WriteFileTool', 'BashTool'])
          assert(names.includes(tool), 'missing native tool after failed check: ' + tool);
        assert(!names.includes('RepairAction'));
        assert(!body.tool_choice || body.tool_choice === 'auto');
        assert(body.messages.some(m => m.role === 'user' && String(m.content).includes(prompt)));
        assert(body.messages.some(m => m.role === 'tool' && String(m.content).includes('exitCode')));
      }
      if (stalled && calls - 1 === correctionIndex) {
        const names = body.tools?.map(t => t.function.name) ?? [];
        assert(names.includes('ReadFileTool') && names.includes('EditFileTool'), 'correction tools must remain available');
        assert(!names.includes('BashTool'), 'repeated diagnostic still available');
        assert(body.messages.some(m => m.role === 'user' && String(m.content).includes(prompt)));
      }
      if (stalled && calls === sequence.length)
        assert(body.tools.some(t => t.function.name === 'BashTool'), 'verification must be available after the edit');
      if ((mode === 'cycle' || diagnostics) && !item) {
        assert.equal(body.tools?.length ?? 0, 0, 'unchanged observations should lead to a report');
      }
      if (calls > sequence.length + 4) throw Error('Retry limit exceeded');
      const delta = item ? { role: 'assistant', content: '', tool_calls: [{ index: 0, id: 'call-' + calls,
        type: 'function', function: { name: item[0], arguments: JSON.stringify(item[1]) } }] }
        : { role: 'assistant', content: recovery ? 'Updated the implementation. All 37 assertions passed. I ran 30 ad-hoc assertions against the API. All passed.' : 'See the recorded test results for the change.' };
      const chunk = (data, finish_reason) => 'data: ' + JSON.stringify({ id: 'test-' + calls,
        created: 1, model, object: 'chat.completion.chunk', choices: [{ index: 0, delta: data, finish_reason }] }) + '\n\n';
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (early && (calls === 2 || calls === 3)) {
        const names = body.tools.map(t => t.function.name);
        assert(names.includes('BashTool') && names.includes('ReadFileTool') && names.includes('EditFileTool'));
        assert(body.messages.some(m => m.role === 'user' && String(m.content).includes(prompt)));
        if (calls === 2 && ++cutoffAttempts === 1) {
          assert(names.includes('WriteFileTool'));
          calls--;
          return res.end(chunk({role:'assistant',content:''}, 'length') + 'data: [DONE]\n\n');
        }
        assert(names.includes('WriteFileTool'), 'empty retry must retain native tools');
      }
      if ((progressive || mode === 'cutoff') && calls - 1 === focusIndex) {
        const names = body.tools.map(t => t.function.name);
        assert(names.includes('EditFileTool') && names.includes('ReadFileTool') && names.includes('BashTool'));
        assert(names.includes('WriteFileTool'), 'comparison must retain native tools');
        assert(JSON.stringify(body.messages).includes('Examples checked: mismatch:'));
        assert(body.messages.some(m => typeof m.content === "string" && m.content.includes("Current checked implementation after edits")), "expected current source");
        if (++cutoffAttempts === 1) {
          cutoffMessages = body.messages;
          calls--; // Consume no scripted tool until the retry produces it.
          return res.end(chunk({role:'assistant',content:''}, 'length') + 'data: [DONE]\n\n');
        }
        assert.equal(cutoffAttempts, 2);
        assert.notDeepEqual(body.messages, cutoffMessages);
        if (progressive) {
          const initial = JSON.stringify(cutoffMessages);
          const retry = JSON.stringify(body.messages);
          assert(initial.includes('split at byte') && initial.includes('unterminated at EOF'));
          assert(retry.includes('unterminated at EOF') && !retry.includes('split at byte'));
        }
        assert(body.messages.some(m => m.role === 'user' && String(m.content).includes(prompt)));
      }
      if (mode === 'stall' && !item && !interrupted) {
        interrupted = body.messages;
        res.write(chunk({role: 'assistant', content: 'Incomplete draft.'}, null));
        return; // The worker must time out this stream and retry without repeating the edit.
      }
      if (interrupted) assert.deepEqual(body.messages, interrupted);
      res.end(chunk(delta, null) + chunk({}, item ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    } catch (err) { res.destroy(); done.reject(err); }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/v1';
    const env = { HOME: home, ...(mode === 'stall' ? { BGW_STREAM_TIMEOUT_MS: '350' } : {}), PATH: process.env.PATH, USER: process.env.USER, TMPDIR: process.env.TMPDIR,
      BIMAX_DESKTOP_ONE_MODEL: '1', BIMAX_STATE_DIR: home, BIMAX_HEADLESS: '1', BIMAX_CWD: root,
      BIMAX_THREAD_ROOT: root, BIMAX_DESKTOP_RUN_CHECKPOINT: checkpoint, BIMAX_ENGINE_MODULE: entry,
      BIMAX_BREAKGLASS_DIR: config, BIMAX_DESKTOP_PROVIDER: 'nvidia', BGW_MODEL: model, BGW_PROVIDER: 'nvidia',
      BIMAX_AUTO_INDEX: '0', BIMAX_AUTO_RESUME_AGENTS: '0', BIMAX_AUTO_CONTINUE_OUTCOME: '0',
      BIMAX_CODE_INDEX_REMOTE: '0', BIMAX_KEY_LEDGER_PATH: 'memory', BIMAX_DESKTOP_PROVIDER_BASE_URL: url,
      BGW_BASE_URL: url, NVIDIA_API_KEY: 'fixture-only' };
    worker = new Worker(entry, { env, workerData: { bimaxEngineRoot: root, bimaxEnginePort: port2 },
      transferList: [port2], stdout: true, stderr: true });
    worker.stdout.resume();
    worker.stderr.resume();
    worker.on('error', done.reject);
    worker.on('exit', code => done.reject(Error('Engine exited ' + code)));
    port.on('message', frame => {
      try {
        port.postMessage({ t: '__ack', bytes: typeof frame === 'string' ? Buffer.byteLength(frame) : 0 });
        const m = typeof frame === 'string' ? JSON.parse(frame) : frame;
        if (m.t === 'ready' && !started) {
          started = Date.now();
          port.postMessage({ t: 'input', text: prompt, inputId: 'compare-' + name });
        }
        if (m.t === 'request') {
          const expected = sequence[calls - 1];
          const ok = probe((m.body ?? '').split('\n\n⚠')[0]) || expected && (expected[0] === 'BashTool' ? (expected[1].command === 'npm test' || (wrapped && expected[1].command === mixed) ||
            ((repair || refusedWrite) && expected[1].command === observations[1]) || reports.includes(expected[1].command) || ((recovery || diagnostics) && observations.includes(expected[1].command))) &&
            m.body?.split('\n')[0] === expected[1].command :
            expected[0] === 'EditFileTool' && m.body?.split('\n')[0] === expected[1].path);
          approvals.push({ call: calls, granted: !!ok });
          port.postMessage({ t: 'reply', id: m.id, value: ok ? 'Allow' : 'Deny' });
        }
        if (m.t !== 'event' || !started) return;
        const e = m.args[0];
        if (m.name === 'tool_call_result') events.push({ tool: e.toolName, status: e.status, exit: e.exitCode, elapsed: Date.now() - started });
        if (m.name === 'message' && e.role === 'assistant') answer = e.content;
        if (m.name === 'spinner_state' && e === 'idle' && calls) done.resolve();
      } catch (err) { done.reject(err); }
    });
    timeout = setTimeout(() => done.reject(Error('Worker timed out')), 90000);
    await done.promise;
    const duration = Date.now() - started;
    const receipt = JSON.parse(fs.readFileSync(checkpoint));
    const result = grade(name, root, tree);
    const edits = new Map(receipt.steps.filter(step => step.kind === 'edit' && step.state === 'finished')
      .map(step => [step.path, step.hash]));
    const hashesMatch = edits.size === result.files.length && result.files.every(file =>
      edits.get(file) === createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex'));
    assert.equal(receipt.obligation, undefined);
    if (mode === 'reference') {
      assert(result.success && hashesMatch && result.smoke);
      assert.equal(receipt.status, 'completed');
      const checks = receipt.steps.filter(s => s.label === 'npm test');
      assert.deepEqual(checks.map(s => s.exitCode), [1, 0]);
      assert.equal(receipt.verification.step, checks[1].id);
    }
    if (repair) {
      assert(hashesMatch && result.smoke && approvals.every(a => a.granted));
      assert.equal(receipt.verification?.passes, 1);
      assert.equal(result.success, corrected);
      if (mode === 'cutoff' || progressive) assert.equal(cutoffAttempts, 2);
      if (progressive) {
        const probes = receipt.steps.filter(step => step.supplementalTo);
        assert.equal(probes.length, 3);
        assert.equal(new Set(probes.map(step => step.workspaceRevision)).size, 3);
        assert.equal(receipt.verification.step, probes.at(-1).supplementalTo);
      }
      assert.equal(receipt.status, corrected ? 'completed' : 'needs-review');
      assert.equal(!!receipt.behaviorGap, mode === 'counterexample');
    }
    if (early) {
      assert.equal(cutoffAttempts, 2);
      assert(result.success && hashesMatch && receipt.status === 'completed');
      assert.deepEqual(receipt.steps.filter(s => s.label === 'npm test').map(s => s.exitCode), [1, 0]);
      assert.equal(receipt.verification?.passes, 1);
    }
    if (stalled) {
      assert(hashesMatch && result.success && approvals.every(a => a.granted));
      assert.equal(receipt.status, 'completed');
      assert.deepEqual(receipt.steps.filter(s => s.label === 'npm test').map(s => s.exitCode), [1, 1, 0]);
      const check = receipt.steps.filter(s => s.label === 'npm test').at(-1);
      assert.equal(receipt.verification?.step, check.id);
      // The independent probe may run after the final project test. It
      // must retain the test receipt and cannot replace it.
      const probes = receipt.steps.slice(receipt.steps.indexOf(check) + 1);
      assert(probes.every(s => s.supplementalTo === check.id && s.workspaceRevision === check.workspaceRevision));
      assert.equal(events.filter(e => e.tool === 'BashTool').length, reports.length + 3 + probes.length);
    }
    if (refusedWrite) {
      assert(hashesMatch && result.success);
      assert.equal(approvals.filter(a => !a.granted).length, 1);
      assert.equal(receipt.steps.at(-2).notStarted, true);
      assert.equal(receipt.verification?.passes, 1);
      assert.equal(receipt.steps.at(-1).supplementalTo, receipt.verification.step);
    }
    if (mode === 'stall') {
      assert(interrupted && result.success && hashesMatch);
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.verification?.passes, 1);
      assert.equal(calls, sequence.length + 2);
      assert.equal(events.filter(e => e.tool === 'EditFileTool').length, tasks[name].edits.length);
      assert.doesNotMatch(answer, /Incomplete draft/);
      assert.match(answer, /recorded test results/);
    }
    if (mode === 'cycle' || diagnostics) {
      assert(result.success && hashesMatch);
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.verification?.passes, 1);
      assert.equal(calls, sequence.length + 1);
      if (diagnostics) {
        assert.deepEqual(receipt.steps.slice(-4).map(s => s.exitCode), [1, 0, 1, 0]);
        assert(receipt.steps.slice(-4).every(s => s.supplementalTo === receipt.verification.step));
      } else assert.equal(events.filter(e => e.tool === 'ReadFileTool').length, tasks[name].edits.length + 4);
    }
    if (wrapped) {
      assert(result.success && hashesMatch);
      assert.equal(receipt.status, 'completed');
      const commands = receipt.steps.filter(s => s.kind === 'command' && !s.supplementalTo);
      assert.deepEqual(commands.map(s => s.label), ['npm test', mixed, 'npm test']);
      assert.deepEqual(commands.map(s => s.exitCode), [1, 0, 0]);
      assert.equal(receipt.verification?.step, commands.at(-1).id);
      assert.equal(receipt.verification?.passes, 1);
    }
    if (recovery) {
      assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserve');
      assert(!approvals.some(a => a.call === sequence.length), 'Out-of-scope cleanup reached approval');
      assert(receipt.steps.at(-1).notStarted, 'Cleanup recorded as an uncertain dispatch');
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.verification?.passes, 1);
      const probes = receipt.steps.slice(-3, -1);
      assert.deepEqual(probes.map(s => s.exitCode), [1, 0]);
      assert(probes.every(s => s.supplementalTo === receipt.verification.step));
      assert.match(answer, /separate command exited with code 1/);
      assert(result.success && hashesMatch);
      assert.match(answer, /Updated the implementation/);
      assert.match(answer, /1 passing test/);
      assert.doesNotMatch(answer, /37 assertions passed|30 ad-hoc assertions|all passed/i);
      assert.match(answer, /against the API/);
    }
    return { engine, promptHash, tree, scriptHash, mode, resolution, calls, duration, events, approvals, answer, hashesMatch,
      status: receipt.status, verified: receipt.verification?.passes, ...result };
  } finally {
    clearTimeout(timeout);
    port.close();
    await worker?.terminate();
    server.close();
    server.closeAllConnections();
  }
}

replay(...process.argv.slice(2)).then(result => console.log(JSON.stringify(result)))
  .catch(e => { console.error(e); process.exitCode = 1; });
