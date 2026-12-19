import { SubAgentManager } from '../core/subagent.manager';
import { globalSubAgentBlackboard } from '../core/subagent.blackboard';
import { engineEvents, ToolCallEntry } from '../engine/events';
import { createWorktree } from '../core/worktree.manager';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

describe('SubAgentManager — worker watchdog timeout', () => {
  let dir: string;
  let hangScript: string;
  let quickScript: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgw-worker-'));
    // A worker that never posts a message and never exits.
    hangScript = path.join(dir, 'hang.js');
    fs.writeFileSync(hangScript, 'setInterval(() => {}, 1000);\n');
    // A worker that immediately reports success.
    quickScript = path.join(dir, 'quick.js');
    fs.writeFileSync(quickScript, "const { parentPort } = require('worker_threads'); parentPort.postMessage({ type: 'success', result: 'ok' });\n");
  });

  afterAll(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const cfg = { agentType: 'test', prompt: 'x', cwd: os.tmpdir(), parentMode: 'safe' };

  it('never rounds a disabled worker limit up to one at launch', async () => {
    const mgr = new SubAgentManager({ workerScriptPath: quickScript, timeoutMs: 5000 });
    await expect(mgr.spawnWorker('t-disabled', { ...cfg, workerLimit: 0 })).rejects.toThrow(/disabled/i);
    expect(mgr.activeCount()).toBe(0);
    expect(globalSubAgentBlackboard.all().some(c => c.taskId === 't-disabled')).toBe(false);
  });

  // Regression: sub-agents crashed at module load ("Cannot find package 'minimatch'") because the
  // worker ran the TypeScript source with a tsx loader that doesn't propagate into worker threads.
  // The default entry must resolve to a COMPILED .js worker with no TS-loader execArgv.
  it('defaults to a compiled .js worker entry with no tsx loader', () => {
    const mgr = new SubAgentManager() as any;
    expect(mgr.workerScriptPath.endsWith('.js')).toBe(true);
    expect(mgr.workerExecArgv).toEqual([]);
  });

  it('a clean exit without a worker report leaves no ghost worker or passing receipt', async () => {
    const script = path.join(dir, 'silent.js');
    fs.writeFileSync(script, 'process.exit(0);');
    const mgr = new SubAgentManager({ workerScriptPath: script, timeoutMs: 5000 });
    await expect(mgr.spawnWorker('t-silent', cfg)).rejects.toThrow(/without returning a report/);
    expect(mgr.activeCount()).toBe(0);
    expect(globalSubAgentBlackboard.all().find(c => c.taskId === 't-silent')?.status).toBe('failed');
  });

  it('parent stop terminates its running worker before the watchdog', async () => {
    const mgr = new SubAgentManager({ workerScriptPath: hangScript, timeoutMs: 60_000 });
    const stop = new AbortController();
    const worker = mgr.spawnWorker('t-stop', cfg, stop.signal);
    expect(mgr.activeCount()).toBe(1);
    stop.abort();
    await expect(worker).rejects.toThrow(/parent turn/);
    expect(mgr.activeCount()).toBe(0);
    expect(globalSubAgentBlackboard.active().some(c => c.taskId === 't-stop')).toBe(false);
    await expect(mgr.spawnWorker('t-never', cfg, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('delivers an early report request only to the matching live team', async () => {
    const script = path.join(dir, 'join.js');
    fs.writeFileSync(script, `
      const {parentPort} = require('worker_threads');
      parentPort.on('message', m => {
        if (m.type === 'report_request') { parentPort.postMessage({type:'success',result:'joined'}); parentPort.close(); }
      });
    `);
    const mgr = new SubAgentManager({workerScriptPath:script,timeoutMs:4000});
    const team = {id:'reader',request:'Review'};
    const job = mgr.spawnWorker('join-reader', {...cfg,team,cwd:dir});
    for (let i=0;i<100 && !mgr.activeCount();i++) await new Promise(r=>setTimeout(r,10));
    mgr.requestReport('join-reader','other');
    expect(await Promise.race([job, new Promise(r=>setTimeout(()=>r('waiting'),120))])).toBe('waiting');
    mgr.requestReport('join-reader',team.id);
    expect((await job).report).toBe('joined');
  });

  it('terminates and rejects a worker that exceeds the timeout', async () => {
    const mgr = new SubAgentManager({ workerScriptPath: hangScript, timeoutMs: 300 });
    const start = Date.now();
    await expect(mgr.spawnWorker('t-hang', cfg)).rejects.toThrow(/timed out/i);
    // Rejected promptly (not left hanging) and the worker was cleaned up.
    expect(Date.now() - start).toBeLessThan(3000);
    expect(mgr.activeCount()).toBe(0);
  });

  it('resolves a healthy worker and clears the watchdog (no late rejection)', async () => {
    const mgr = new SubAgentManager({ workerScriptPath: quickScript, timeoutMs: 5000 });
    await expect(mgr.spawnWorker('t-ok', cfg)).resolves.toMatchObject({
      version: 1, taskId: 't-ok', report: 'ok', observedChangedFiles: [],
    });
    expect(mgr.activeCount()).toBe(0);
    // Give any (incorrectly uncleared) timer a chance to fire — it must not.
    await new Promise(r => setTimeout(r, 50));
  });

  it('relays a live note and the settled report between scoped Node workers', async () => {
    const script = path.join(dir, 'handoff.js');
    fs.writeFileSync(script, `
      const { parentPort, workerData } = require('worker_threads');
      const publisher = workerData.scope === 'publisher';
      let sent = false;
      parentPort.on('message', ({ type, context }) => {
        if (type !== 'peer_context' || !context) return;
        const peers = JSON.parse(context);
        if (peers.some(p => p.scope === workerData.scope || p.scope === 'unrelated')) throw Error('crossed scope');
        if (publisher && !sent && peers.some(p => p.scope === 'consumer')) {
          sent = true;
          parentPort.postMessage({ type: 'memory_note', note: 'inspect this location' });
        } else if (publisher && peers.some(p => p.savedNote === 'seen')) {
          parentPort.postMessage({ type: 'success', result: 'complete finding' });
          parentPort.close();
        } else if (!publisher && !sent && peers.some(p => p.savedNote === 'inspect this location')) {
          sent = true;
          parentPort.postMessage({ type: 'memory_note', note: 'seen' });
        } else if (!publisher && sent && peers.some(p => p.status === 'done' && p.report === 'complete finding')) {
          parentPort.postMessage({ type: 'success', result: 'handoff received' });
          parentPort.close();
        }
      });
    `);
    const manager = new SubAgentManager({ workerScriptPath: script, timeoutMs: 4000 });
    const team = { id: 'handoff', request: 'Test two independent assignments' };
    globalSubAgentBlackboard.register('unrelated-peer', 'test', 'unrelated', '', undefined, 'other');
    globalSubAgentBlackboard.markDone('unrelated-peer', 'out of scope');
    const [, consumer] = await Promise.all(['publisher', 'consumer'].map(scope =>
      manager.spawnWorker('handoff-' + scope, { ...cfg, cwd: dir, scope, team, capacityPath: path.join(dir, 'slots.json') })));
    expect(consumer.report).toBe('handoff received');
    expect(manager.activeCount()).toBe(0);
  });

  // Regression: after a timeout, terminate() fires an 'exit' event. The exit handler used to run
  // its side-effects unconditionally, overwriting the board's "timed out after Nms" reason with
  // "worker exited with code N". The settled-guard must keep the real (timeout) reason.
  it('keeps the timeout reason on the board after the terminate-driven exit fires', async () => {
    const mgr = new SubAgentManager({ workerScriptPath: hangScript, timeoutMs: 200 });
    await expect(mgr.spawnWorker('t-clobber', cfg)).rejects.toThrow(/timed out/i);
    // Let the exit event (from terminate) land — the guard must suppress its board write.
    await new Promise(r => setTimeout(r, 150));
    const claim = globalSubAgentBlackboard.all().find(c => c.taskId === 't-clobber');
    expect(claim?.status).toBe('failed');
    expect(claim?.error).toMatch(/timed out/i);
    expect(claim?.error).not.toMatch(/exited with code/i);
  });
});

describe('SubAgentManager — T3 sub-agent tool-event relay', () => {
  let dir: string;
  let toolScript: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgw-relay-'));
    toolScript = path.join(dir, 'tool.js');
    // A worker that forwards one tool_call event, then reports success.
    fs.writeFileSync(toolScript,
      "const { parentPort } = require('worker_threads');\n" +
      "parentPort.postMessage({ type: 'tool_event', subtype: 'worker_progress', call: 'Checking inputs.' });\n" +
      "parentPort.postMessage({ type: 'tool_event', subtype: 'tool_call', call: { id: 'c1', toolName: 'BashTool', input: 'ls', output: '', status: 'running', startTime: new Date() } });\n" +
      "parentPort.postMessage({ type: 'tool_event', subtype: 'tool_call_result', call: { id: 'c1', toolName: 'BashTool', input: 'ls', output: 'done', status: 'success', startTime: new Date(), endTime: new Date() } });\n" +
      "parentPort.postMessage({ type: 'success', result: 'ok' });\n");
  });

  afterAll(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it('re-emits forwarded tool events on the main bus, tagged with parentId + agentLabel', async () => {
    const calls: ToolCallEntry[] = [];
    const results: ToolCallEntry[] = [];
    const onCall = (c: ToolCallEntry) => calls.push(c);
    const onResult = (c: ToolCallEntry) => results.push(c);
    engineEvents.on('tool_call', onCall);
    engineEvents.on('tool_call_result', onResult);
    try {
      const mgr = new SubAgentManager({ workerScriptPath: toolScript, timeoutMs: 5000 });
      await mgr.spawnWorker('t-relay', { agentType: 'Hermes', prompt: 'x', cwd: os.tmpdir(), parentMode: 'safe' });
    } finally {
      engineEvents.off('tool_call', onCall);
      engineEvents.off('tool_call_result', onResult);
    }

    const tagged = calls.find(c => c.id === 'c1');
    expect(tagged).toBeDefined();
    expect(tagged!.parentId).toBe('t-relay');
    expect(tagged!.agentLabel).toBe('Hermes');
    expect(globalSubAgentBlackboard.all().find(c => c.taskId === 't-relay')).toMatchObject({ toolCalls: 1, progress: 'Checking inputs.' });
    expect(results.find(c => c.id === 'c1')?.status).toBe('success');
  });
});

describe('SubAgentManager — crash-surviving worktree recovery', () => {
  it('reopens the exact checkpointed worktree and preserves its partial edits', async () => {
    const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-recovery-wt-')));
    const workerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-recovery-worker-'));
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@bimax'], { cwd: repo });
      execFileSync('git', ['config', 'user.name', 'test'], { cwd: repo });
      fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n');
      execFileSync('git', ['add', '.'], { cwd: repo });
      execFileSync('git', ['commit', '-m', 'base'], { cwd: repo, stdio: 'ignore' });
      const wt = createWorktree(repo, 'subagent-recovery1')!;
      fs.writeFileSync(path.join(wt.path, 'a.txt'), 'partial work survived\n');
      const worker = path.join(workerDir, 'success.js');
      fs.writeFileSync(worker, "const { parentPort } = require('worker_threads'); parentPort.postMessage({ type: 'success', result: 'continued' });\n");

      const manager = new SubAgentManager({ workerScriptPath: worker, timeoutMs: 5000 });
      const result = await manager.spawnWorker('subagent-replacement', {
        agentType: 'BiMax', prompt: 'continue', cwd: wt.path, parentMode: 'default',
        scope: 'a.txt', outcomeTaskId: 'build', outcomeSessionId: 'session-1',
        isolation: 'worktree', isolationRequired: true, recoveryWorktree: wt, recoveryOf: 'subagent-recovery1',
      });
      expect(result.observedChangedFiles).toEqual(['a.txt']);
      expect(result.isolation).toMatchObject({ path: wt.path, branch: wt.branch, baseCommit: wt.baseCommit });
      expect(fs.readFileSync(path.join(wt.path, 'a.txt'), 'utf8')).toBe('partial work survived\n');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(workerDir, { recursive: true, force: true });
    }
  });
});

describe('SubAgentManager — sub-agents run the engine bundle the app started (record 64, M1)', () => {
  let dir: string;
  let bundle: string;
  const previous = process.env.BIMAX_ENGINE_MODULE;

  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bgw-bundle-')));
    // A stand-in engine bundle in sub-agent mode: it reports, over the stdout sentinels, what it was given.
    bundle = path.join(dir, 'engine.cjs');
    fs.writeFileSync(bundle, `
      const { workerData } = require('node:worker_threads');
      const config = JSON.parse(process.env.BIMAX_SUBAGENT_CONFIG || '{}');
      const heapMb = Math.round(require('node:v8').getHeapStatistics().heap_size_limit / 1048576);
      process.stdout.write('\\u0000BIMAX_SUB_READY\\u0000\\n');
      process.stdout.write('\\u0000BIMAX_SUB_RESULT\\u0000' + JSON.stringify({ result: JSON.stringify({ root: workerData.bimaxEngineRoot, prompt: config.prompt, heapMb }) }) + '\\n');
    `);
    process.env.BIMAX_ENGINE_MODULE = bundle;
  });

  afterAll(() => {
    if (previous === undefined) delete process.env.BIMAX_ENGINE_MODULE; else process.env.BIMAX_ENGINE_MODULE = previous;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it('runs the bundle in a worker, in the sub-agent\'s folder, under its heap share', async () => {
    const { SUBAGENT_WORKER_HEAP_MB } = await import('../core/subagent.manager');
    const mgr = new SubAgentManager({ timeoutMs: 10_000 });
    const envelope = await mgr.spawnWorker('t-bundle', { agentType: 'test', prompt: 'look around', cwd: dir, parentMode: 'safe' } as any);
    const report = JSON.parse(envelope.report);
    expect(report.root).toBe(dir);
    expect(report.prompt).toBe('look around');
    expect(report.heapMb).toBeLessThanOrEqual(SUBAGENT_WORKER_HEAP_MB + 64);
    expect(mgr.activeCount()).toBe(0);
  });
});

test('a provider interruption cannot turn a partial worker draft into a successful report', async () => {
  const { workerReport } = await import('../engine/worker.report');
  const before = engineEvents.listenerCount('turn_failure');
  await expect(workerReport(async () => {
    engineEvents.emit('turn_failure', { kind: 'provider' });
    return 'Starting the inspection...';
  })).rejects.toThrow(/provider interrupted/);
  await expect(workerReport(async () => '  ')).rejects.toThrow(/without returning/);
  await expect(workerReport(async () => 'The rate limit test passed.')).resolves.toBe('The rate limit test passed.');
  expect(engineEvents.listenerCount('turn_failure')).toBe(before);
});

test('isolated assignment resolves only the parent checkout and its descendants', async () => {
  const { localAssignment } = await import('../core/subagent.context');
  const parent = '/projects/one + two';
  const checkout = parent + '/.trees/topic';
  const request = 'from "' + parent + '" read ' + parent + '/src/lib';
  const keep = [parent + '-archive', '/another' + parent, checkout, parent + '/../other', parent + '/dir/../../tmp'];
  expect(localAssignment(request,parent,checkout)).toBe('from "' + checkout + '" read ' + checkout + '/src/lib');
  for (const item of keep) expect(localAssignment(item,parent,checkout)).toBe(item);
});

test('worker control frames and bare calls cannot turn into reports', async () => {
  const { workerReport } = await import('../engine/worker.report');
  const call = '{"name":"Inspect","arguments":{"scope":"file"}}';
  for (const body of [call,'<tool_call>'+call+'</tool_call>',']<]tool[>[]<]tool[>[<tool_call>'+call]) {
    await expect(workerReport(async () => body)).rejects.toThrow(/without returning/);
  }
  const prose = 'Here is an example call: <tool_call>'+call+'</tool_call>.';
  await expect(workerReport(async () => prose)).resolves.toBe(prose);
});
