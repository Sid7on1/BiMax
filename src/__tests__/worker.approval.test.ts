import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SubAgentManager, type SubAgentConfig } from '../core/subagent.manager';
import { workerApprovals } from '../core/worker.approval';
import { ProtocolHost } from '../protocol/host';
import type { RequestMsg } from '../protocol/protocol';
import { engineEvents } from '../engine/events';

const config: SubAgentConfig = { team: { id: 'team1', request: 'read' }, depth: 1, agentType: 'BiMax',
  prompt: 'Inspect a file', cwd: process.cwd(), parentMode: 'interactive' };
const ask = { type: 'worker_approval' as const, id: 'one', question: 'Run a command?', body: 'cat file.txt' };

function fixture() {
  const cards: RequestMsg[] = [];
  const closed: number[] = [];
  const host = new ProtocolHost(msg => {
    if (msg.t === 'request') cards.push(msg);
    if (msg.t === 'event' && msg.name === 'request_closed') closed.push((msg.args[0] as {id: number}).id);
  });
  host.attach(engineEvents);
  const send = jest.fn();
  const worker = workerApprovals(config, send);
  return { host, cards, closed, worker, send };
}

test('simultaneous approvals retain each owner, a stale decision cannot approve the next worker', () => {
  const { host, cards, worker, send } = fixture();
  const otherSend = jest.fn();
  const other = workerApprovals(config, otherSend);
  const main = jest.fn();
  try {
    worker.receive(ask);
    other.receive({ ...ask, body: 'cat other.txt' });
    engineEvents.emit('veto_prompt', 'Parent request', ['Allow', 'Deny'], main);
    expect(cards).toHaveLength(1);
    expect(cards[0].body).toContain(ask.body);
    expect(cards[0].options).toEqual(['Allow', 'Deny']);
    host.ingest({ t: 'reply', id: cards[0].id, value: 'Allow' });
    expect(send).toHaveBeenCalledWith({ type: 'worker_decision', id: ask.id, allowed: true });
    expect(cards[1].body).toContain('cat other.txt');
    host.ingest({ t: 'reply', id: cards[0].id, value: 'Allow' });
    expect(otherSend).not.toHaveBeenCalled();
    host.ingest({ t: 'reply', id: cards[1].id, value: 'Allow for task' });
    expect(otherSend).toHaveBeenCalledWith(expect.objectContaining({ allowed: false }));
    expect(cards[2].question).toBe('Parent request');
    host.ingest({ t: 'interrupt' });
    expect(main).toHaveBeenCalledWith('');
  } finally { host.detach(); }
});

test('worker termination withdraws only its own card and interrupt denies queued workers', () => {
  const { host, cards, closed, worker, send } = fixture();
  const other = workerApprovals(config, send);
  const queued = workerApprovals(config, send);
  try {
    worker.receive(ask);
    other.receive(ask);
    queued.receive(ask);
    worker.close();
    expect(closed).toEqual([cards[0].id]);
    expect(cards).toHaveLength(2);
    host.ingest({ t: 'reply', id: cards[0].id, value: 'Allow' });
    expect(send).not.toHaveBeenCalled();
    host.ingest({ t: 'interrupt' });
    expect(host.pendingCount()).toBe(0);
    expect(cards).toHaveLength(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.every(([reply]) => !reply.allowed)).toBe(true);
  } finally { host.detach(); }
});

test('a missing host, restricted worker or invalid request cannot grant access', () => {
  const send = jest.fn();
  workerApprovals(config, send).receive(ask);
  const { host, cards } = fixture();
  try {
    workerApprovals({ ...config, sandboxFloorRoot: config.cwd }, send).receive(ask);
    workerApprovals({ ...config, depth: 2 }, send).receive(ask);
    workerApprovals(config, send).receive({ ...ask, body: '' });
    expect(cards).toEqual([]);
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls.every(([reply]) => !reply.allowed)).toBe(true);
  } finally { host.detach(); }
});

test('desktop worker transport asks the parent before a gated shell operation and obeys the reply', async () => {
  const saved = process.env;
  const cwd = mkdtempSync(join(process.cwd(), '.thread-scope-test-'));
  const bundle = join(cwd, 'worker.cjs');
  const cards: RequestMsg[] = [];
  const host = new ProtocolHost(msg => {
    if (msg.t !== 'request') return;
    cards.push(msg);
    host.ingest({ t: 'reply', id: msg.id, value: cards.length === 1 ? 'Deny' : 'Allow' });
  });
  host.attach(engineEvents);
  try {
    process.env = { ...saved, BIMAX_ENGINE_MODULE: bundle, BIMAX_THREAD_ROOT: cwd,
      BIMAX_STATE_DIR: cwd, WORKSPACE_ROOT: cwd, BIMAX_SUBAGENT_DEPTH: '1' };
    const entry = (file: string) => JSON.stringify(require.resolve(file));
    writeFileSync(bundle, `
      require(${entry('tsx/cjs')});
      const { parentPort } = require('node:worker_threads');
      const { connectWorkerApprovals } = require(${entry('../core/worker.approval')});
      const { Governor } = require(${entry('../governor/governor')});
      const config = JSON.parse(process.env.BIMAX_SUBAGENT_CONFIG);
      const close = connectWorkerApprovals(config, parentPort);
      const governor = new Governor({ emit() {} });
      async function check() {
        try {
          await governor.approveTaskExecution('OS_COMMAND', {
            tool: 'BashTool', command: 'node -e "console.log(42)"', context: { cwd: config.cwd }
          });
          return 'yes';
        } catch { return 'no'; }
      }
      (async () => {
        const result = [await check(), await check()].join(',');
        close();
        process.stdout.write('\\u0000BIMAX_SUB_RESULT\\u0000' + JSON.stringify({ result }) + '\\n');
        process.exit(0);
      })();
    `);
    const manager = new SubAgentManager({ timeoutMs: 12000 });
    const result = await manager.spawnWorker('test-approvals', { ...config, cwd });
    expect(cards).toHaveLength(2);
    expect(cards[0].body).toContain('console.log(42)');
    expect(result.report).toBe('no,yes');
    expect(host.pendingCount()).toBe(0);
  } finally {
    host.detach();
    process.env = saved;
    rmSync(cwd, { recursive: true, force: true });
  }
}, 16000);

test('a shared worker cannot obtain an unrestricted command lease by asking for approval', async () => {
  const saved = process.env;
  const {createBashTool} = await import('../tools/implementations/bash.tool');
  const approveTaskExecution = jest.fn(async () => {throw new Error('Denied by test');});
  const governor = {approveTaskExecution} as unknown as import('../core/interfaces').IGovernor;
  try {
    process.env = {...saved,BIMAX_WRITE_OWNER:'sample',BIMAX_WORKER_ISOLATED:''};
    const bash = createBashTool(governor);
    expect(bash.description).toContain('Shared checkout');
    await expect(bash.execute({command:'node -e "console.log(42)"'})).rejects.toThrow('isolated worktree');
    expect(approveTaskExecution).not.toHaveBeenCalled();
    await expect(bash.execute({command:'git status'})).rejects.toThrow('Denied by test');
    expect(approveTaskExecution).toHaveBeenCalledTimes(1);
    process.env.BIMAX_WORKER_ISOLATED='1';
    await expect(createBashTool(governor).execute({command:'node -e "console.log(42)"'})).rejects.toThrow('Denied by test');
    expect(approveTaskExecution).toHaveBeenCalledTimes(2);
  } finally { process.env=saved; }
});
