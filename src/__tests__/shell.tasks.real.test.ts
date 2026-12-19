import * as fs from 'fs';
import { createBashTool } from '../tools/implementations/bash.tool';
import { engineEvents } from '../engine/events';
import type { IGovernor } from '../core/interfaces';
import * as os from 'os';
import * as path from 'path';
import { startShellTask } from '../core/shell.tasks';
import { claimWrite } from '../core/file.claims';
import { __resetTaskRegistryForTests, TaskRegistry } from '../core/task.registry';
import { getExecutionLedger, __resetExecutionLedgerForTests } from '../core/execution.ledger';
import { createTasksTool } from '../tools/implementations/tasks.tool';

const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(ready: () => boolean, limit = 4000) {
  const deadline = Date.now() + limit;
  while (!ready()) {
    if (Date.now() >= deadline) throw new Error('fixture did not reach its expected state');
    await delay(20);
  }
}

describe('real background shell end states', () => {
  let dir: string, registry: TaskRegistry, pids: number[];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-shell-real-'));
    __resetExecutionLedgerForTests(dir); registry = __resetTaskRegistryForTests(); pids = [];
  });
  test('a conflicting lease is a proven non-start and the owner keeps the claim', async () => {
    const cwd = fs.realpathSync(dir);
    const release = claimWrite(cwd, ['**']);
    const notRun = jest.fn();
    try {
      const tool = createBashTool({ approveTaskExecution: async () => {} } as unknown as IGovernor);
      await expect(tool.execute({command:'echo unexpected > probe',background:true},
        {cwd, reportToolNotRun:notRun})).rejects.toThrow('No write started');
      expect(notRun).toHaveBeenCalledTimes(1);
      expect(() => claimWrite(cwd, ['**'])).toThrow('No write started');
      expect(fs.existsSync(path.join(cwd, 'probe'))).toBe(false);
    } finally { release(); }
  });

  test('background checks wait for the previous child to release its lease', async () => {
    const cwd = fs.realpathSync(dir);
    fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({scripts:{
      lint:'sleep 0.5 && echo lint >> order', test:'echo test >> order',
    }}));
    const tool = createBashTool({ approveTaskExecution: async () => {} } as unknown as IGovernor);
    for (const command of ['npm run lint','npm test']) {
      const reply = await tool.execute({command,background:true},{cwd});
      expect(JSON.parse(reply).taskId).toBeTruthy();
    }
    await until(() => registry.live().length === 0);
    expect(fs.readFileSync(path.join(cwd,'order'),'utf8')).toBe('lint\ntest\n');
  });

  test('failed shell diagnostics survive restart with bounded, redacted output', async () => {
    const secret = 'sk-' + 'z'.repeat(45);
    const { task } = startShellTask("echo unneeded; echo 'TypeError EPERM " + secret + "' >&2; seq 120 >&2; exit 1", { cwd: dir });
    await until(() => registry.live().length === 0);
    expect(registry.displayOutput(task.id)).toContain('TypeError EPERM');
    expect(registry.displayOutput(task.id)).not.toContain(secret);
    __resetTaskRegistryForTests();
    const output = getExecutionLedger().reconstruct().find(t => t.taskId === task.id)?.failureOutput;
    expect(output).toContain('EPERM');
    expect(output).not.toContain(secret);
    expect(output).not.toContain('unneeded');
    const tasks = createTasksTool({ approveTaskExecution: async () => {} } as unknown as IGovernor);
    expect(await tasks.execute({ action: 'get', taskId: task.id })).toContain(output);
    expect(await tasks.execute({ action: 'get', taskId: task.id + 'x' })).not.toContain(output);
  });
  afterEach(async () => {
    for (const task of registry.live()) registry.cancel(task.id);
    for (const pid of pids) { try { process.kill(-pid, 'SIGKILL'); } catch { /* already dead */ } }
    await until(() => registry.live().length === 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function fixture(body: string) {
    const file = path.join(dir, 'job.cjs');
    fs.writeFileSync(file, body);
    return startShellTask(`exec ${quote(process.execPath)} ${quote(file)}`, { cwd: dir }).task;
  }
  it('stop only cancels the parent turn’s own background checks', async () => {
    const stop = new AbortController();
    const other = startShellTask('sleep 30', { cwd: dir }).task;
    const owned = startShellTask('sleep 30', { cwd: dir, signal: stop.signal }).task;
    stop.abort();
    await until(() => registry.get(owned.id)?.state === 'cancelled');
    expect(registry.get(other.id)?.state).toBe('running');
  });

  it('keeps a background runner failure separate from a successful wrapper exit', async () => {
    fs.writeFileSync(path.join(dir, 'verify.cjs'), "console.error('1 failed, 2 passed in 0.42s');");
    const { task } = startShellTask('node verify.cjs', { cwd: dir });
    await until(() => registry.live().length === 0);
    expect(registry.get(task.id)).toMatchObject({ exitCode: 0, state: 'failed-resumable' });
  });
  it.each([false, true])('tracks the actual background check despite a successful log wrapper (changed: %s)', async changed => {
    const env = process.env;
    const evidence = jest.fn();
    engineEvents.on('review_evidence', evidence);
    try {
      const cwd = path.join(fs.realpathSync(dir), 'project');
      fs.mkdirSync(cwd);
      process.env = { ...env, BIMAX_THREAD_ROOT: cwd };
      fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { check: changed ? 'echo fresh > changed.txt; exit 7' : 'exit 7' } }));
      // The wrapper needs an accessible, non-source log inside the project.
      const cache = path.join(cwd, 'node_modules', '.cache');
      fs.mkdirSync(cache, { recursive: true });
      const log = path.join(cache, 'check.log');
      try {
        const command = '(npm run check > ' + log + ' 2>&1; echo "EXIT=$?" >> ' + log + ')';
        const tool = createBashTool({ approveTaskExecution: async () => {} } as unknown as IGovernor);
        const { taskId } = JSON.parse(await tool.execute({ command, background: true }, { cwd }));
        expect(evidence).not.toHaveBeenCalled();
        await until(() => registry.live().length === 0);
        const task = registry.get(taskId);
        expect(task?.state).toBe('failed-resumable');
        expect(task?.exitCode).toBe(0);
        expect(task?.failure).toContain('npm run check exited 7');
        expect(fs.readFileSync(log, 'utf8')).toContain('EXIT=7');
        if (changed) {
          expect(fs.existsSync(path.join(cwd, 'changed.txt'))).toBe(true);
          await delay(100);
          expect(evidence).not.toHaveBeenCalled();
        } else {
          await until(() => evidence.mock.calls.length > 0);
          expect(evidence).toHaveBeenCalledWith(expect.objectContaining({ command: 'npm run check', ok: false, repoWide: false }));
        }
      } finally { fs.rmSync(log, { force: true }); }
    } finally {
      process.env = env;
      engineEvents.off('review_evidence', evidence);
    }
  });
  it('cooperative cancellation wakes a genuinely paused job and drains its final output', async () => {
    const task = fixture(`process.on('SIGTERM', () => { console.log('TERM handled'); process.exit(0); });
      console.log('PID=' + process.pid); setInterval(() => {}, 1000);`);
    await until(() => registry.output(task.id).includes('PID='));
    const pid = Number(registry.output(task.id).split('PID=')[1]); pids.push(pid);
    expect(registry.pause(task.id)).toContain('Paused');
    registry.cancel(task.id);
    await until(() => task.state === 'cancelled');
    expect(registry.output(task.id)).toContain('TERM handled');
    expect(() => process.kill(pid, 0)).toThrow();
  });
  it('kills a SIGTERM-resistant job and its inherited process-group descendant', async () => {
    const task = fixture(`const {spawn} = require('child_process');
      const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); console.log('child ready'); setInterval(()=>{},1000)"], {stdio:['ignore','pipe','inherit']});
      process.on('SIGTERM',()=>{});
      child.stdout.once('data', () => console.log('PIDS=' + process.pid + ',' + child.pid));
      setInterval(()=>{},1000);`);
    await until(() => registry.output(task.id).includes('PIDS='));
    const [pid, descendant] = registry.output(task.id).split('PIDS=')[1].split(',').map(Number); pids.push(pid);
    registry.cancel(task.id); await until(() => task.state === 'cancelled');
    expect(task.lastEvent).toContain('SIGKILL');
    expect(() => process.kill(pid, 0)).toThrow();
    await until(() => { try { process.kill(descendant, 0); return false; } catch { return true; } });
  });
  it('a real BashTool background task is inspectable and waitable through TasksTool', async () => {
    const { createBashTool } = await import('../tools/implementations/bash.tool');
    const governor: any = { approveTaskExecution: async () => {} };
    const bash = createBashTool(governor), tasks = createTasksTool(governor);
    const launched = JSON.parse(await bash.execute({ command: "printf 'parser: ready\\n'; exit 3", background: true }, { cwd: dir }));
    const result = await tasks.execute({ action: 'wait', taskId: launched.taskId, timeout_seconds: 2 });
    expect(result).toContain('[failed-resumable]'); expect(result).toContain('exit 3'); expect(result).toContain('parser: ready');
    expect(await tasks.execute({ action: 'get', taskId: launched.taskId })).toContain('parser: ready');
  });
});
