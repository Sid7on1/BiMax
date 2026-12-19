import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { prepareTestLoopback } from '../sandbox/test.loopback';
import { sandboxArgv, floorChildEnv } from '../sandbox/exec.sandbox';
import { createBashTool } from '../tools/implementations/bash.tool';
import { OFFLINE_CHECK, type IGovernor } from '../core/interfaces';

const mac = process.platform === 'darwin' ? test : test.skip;
const env = process.env;
let owner: string;
let cwd: string;
beforeEach(() => {
  owner = realpathSync(mkdtempSync(path.join(tmpdir(), 'private-tests-')));
  cwd = path.join(owner, 'worktree');
  mkdirSync(cwd);
  mkdirSync(path.join(owner, 'scratch'));
  process.env = { ...env, BIMAX_THREAD_ROOT: cwd, BIMAX_ISOLATED_PROJECT: '1' };
});
afterEach(() => { process.env = env; rmSync(owner, { recursive: true, force: true }); });

test('check disposal uses the physical filesystem for Electron archives and leaves external links alone', async () => {
  const { prepareCheckWorkspace } = await import('../sandbox/check.workspace');
  const workspace = await prepareCheckWorkspace(cwd);
  const outside = path.join(owner, 'scratch', 'keep');
  writeFileSync(outside, 'preserve');
  const modules = path.join(workspace.work, 'node_modules', 'electron', 'dist');
  mkdirSync(modules, { recursive: true });
  writeFileSync(path.join(modules, 'default_app.asar'), 'archive');
  symlinkSync(outside, path.join(modules, 'link'));
  const physicalRemove = jest.fn((await import('node:fs/promises')).rm);
  const builtin = process.getBuiltinModule;
  const lookup = jest.spyOn(process, 'getBuiltinModule').mockImplementation(id =>
    id === 'original-fs' ? { promises: { rm: physicalRemove } } : builtin(id));
  try {
    await workspace.dispose();
    expect(physicalRemove).toHaveBeenCalledWith(workspace.dir, expect.objectContaining({ recursive: true }));
    expect(existsSync(workspace.dir)).toBe(false);
    expect(existsSync(outside)).toBe(true);
  } finally {
    lookup.mockRestore();
    if (existsSync(workspace.dir)) await workspace.dispose();
  }
});

mac.each([true, false])('a refused snapshot reports no launch or exit (background %s)', async background => {
  symlinkSync(path.join(owner, 'scratch'), path.join(cwd, 'unsafe'));
  const reportToolNotRun = jest.fn();
  const reportOutcome = jest.fn();
  const bash = createBashTool({
    approveTaskExecution: async (_type: string, payload: { [OFFLINE_CHECK]: () => void }) => payload[OFFLINE_CHECK](),
  } as unknown as IGovernor);
  await expect(bash.execute({ command: 'npm run check 2>&1 | tail -80', background },
    { cwd, reportToolNotRun, reportOutcome })).rejects.toThrow('No check ran');
  expect(reportToolNotRun).toHaveBeenCalledTimes(1);
  expect(reportOutcome).not.toHaveBeenCalled();
});

mac('a Node HTTP test can stream to itself without access to host listeners, wildcard binds or writes outside the sandbox', async () => {
  const host = createServer(c => c.destroy());
  await new Promise<void>(resolve => host.listen(0, '127.0.0.1', resolve));
  const address = host.address();
  if (!address || typeof address === 'string') throw new Error('No host listener');
  const privateService = createServer(c => c.destroy());
  const outside = path.join(owner, 'host.sock');
  await new Promise<void>(resolve => privateService.listen(outside, resolve));
  const command = 'npm test';
  const run = prepareTestLoopback(command, cwd)!;
  try {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node test.mjs' } }));
    writeFileSync(path.join(cwd, 'test.mjs'), `
      import http from 'node:http';
      import net from 'node:net';
      import fs from 'node:fs';
      import assert from 'node:assert/strict';
      const server=http.createServer((req,res)=>{ res.write("first"); setTimeout(()=>res.end(" second"),8) });
      await new Promise(r=>server.listen(0,'127.0.0.1',r));
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/test');
      assert.equal(await response.text(),'first second');
      await new Promise(r=>server.close(r));
      const denied = start => assert.rejects(new Promise((resolve,reject)=>start(resolve).once('error',reject)),{code:'EPERM'});
      await denied(cb=>net.connect(${address.port},'127.0.0.1',cb));
      await denied(cb=>net.connect(443,'192.0.2.1',cb));
      const external = ${JSON.stringify(outside)};
      await denied(cb=>net.connect(external,cb));
      const link = ${JSON.stringify(path.join(run.dir, 'alias'))};
      fs.symlinkSync(external, link);
      await denied(cb=>net.connect(link,cb));
      fs.unlinkSync(link);
      await denied(cb=>net.createServer().listen(0,'0.0.0.0',cb));
      await denied(cb=>net.createServer().listen(34567,'127.0.0.1',cb));
      assert.throws(()=>fs.writeFileSync('../outside','no'),{code:'EPERM'});
      console.log('private stream passed');
    `);
    const args = sandboxArgv(command, cwd, run)!;
    const output = execFileSync('sandbox-exec', args, { cwd, timeout: 10000, encoding: 'utf8',
      env: { ...floorChildEnv(), NODE_OPTIONS: '--require=' + run.preload }, stdio: 'pipe' });
    expect(output).toContain('private stream passed');
  } finally {
    privateService.close();
    host.close();
    run.dispose();
    expect(existsSync(run.preload)).toBe(false);
  }
}, 16000);

mac('isolated BashTool runs the direct test with disclosure, not a general shell, mixed commands or sovereign mode', async () => {
  const bash = createBashTool({ approveTaskExecution: async () => {} } as unknown as IGovernor);
  writeFileSync(path.join(cwd, 'stream-test.cjs'), "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>s.close())");
  const result = JSON.parse(await bash.execute({ command: 'node stream-test.cjs' }, { cwd }));
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain('private Unix socket');
  expect(prepareTestLoopback('node serve.cjs', cwd)).toBeUndefined();
  expect(prepareTestLoopback('npm test && node serve.cjs', cwd)).toBeUndefined();
  expect(sandboxArgv('npm test', cwd, { preload: '/private/tmp/bimax-ipc-123456/local.cjs', dir: '/tmp/ipc-123456' })![1]).not.toContain('network-bind');
  process.env.BIMAX_SANDBOX_FLOOR = cwd;
  expect(prepareTestLoopback('npm test', cwd)).toBeUndefined();
  delete process.env.BIMAX_SANDBOX_FLOOR;
  process.env.BIMAX_SOVEREIGN = '1';
  expect(prepareTestLoopback('npm test', cwd)).toBeUndefined();
  expect(sandboxArgv('npm test', cwd, { dir: path.join(owner, 'scratch/ipc-123456'), preload: '/private/tmp/bimax-ipc-123456/local.cjs' })![1]).not.toContain('network-bind');
  expect(JSON.parse(await bash.execute({ command: 'node stream-test.cjs' }, { cwd })).exitCode).not.toBe(0);
});

mac('disposable checks can reach a sibling Node listener but cannot reach a host TCP server', async () => {
  const { prepareCheckWorkspace } = await import('../sandbox/check.workspace');
  const { offlineCheckArgv } = await import('../sandbox/exec.sandbox');
  const host = createServer(c => c.destroy());
  await new Promise<void>(resolve => host.listen(0, '127.0.0.1', resolve));
  const address = host.address();
  if (!address || typeof address === 'string') throw new Error('Missing host listener');
  const workspace = await prepareCheckWorkspace(cwd);
  try {
    const script = [
      "const net = require('node:net'), assert = require('node:assert');",
      "const host = net.connect(" + address.port + ", '127.0.0.1', () => assert.fail('host connection'));",
      "host.on('error', () => {",
      "  const server = net.createServer(socket => socket.end('private'));",
      "  server.listen(0, '127.0.0.1', () => {",
      "    const child = require('node:child_process').spawn(process.execPath, ['-e', \"require('net').connect(\" + server.address().port + \",'127.0.0.1' ).pipe(process.stdout)\"]);",
      "    child.stdout.pipe(process.stdout); child.on('close', code => { server.close(); process.exitCode = code; });",
      "  });",
      "});",
    ].join('\n');
    writeFileSync(path.join(workspace.work, 'check.cjs'), script);
    const args = offlineCheckArgv('node check.cjs', undefined, workspace.dir, workspace.ipc);
    expect(execFileSync('/usr/bin/sandbox-exec', args, { cwd: workspace.work, timeout: 8000,
      env: { ...floorChildEnv(), ...workspace.env }, encoding: 'utf8', stdio: 'pipe' })).toBe('private');
  } finally {
    host.close();
    await workspace.dispose();
  }
}, 15000);

mac('native test listeners advertise private ports and retain the disposable check boundaries', async () => {
  const { prepareCheckWorkspace } = await import('../sandbox/check.workspace');
  const { offlineCheckArgv } = await import('../sandbox/exec.sandbox');
  const workspace = await prepareCheckWorkspace(cwd);
  try {
    const outside = path.join(cwd, 'outside');
    writeFileSync(path.join(workspace.work, 'workerd'), String.raw`#!/usr/bin/env node
      const assert = require('node:assert/strict'), fs = require('node:fs');
      const args = process.argv.slice(2);
      assert.match(args[1], /^--socket-addr=entry=unix:.*\/v4-\d+$/);
      assert.match(args[2], /^--external-addr=loopback=unix:.*\/v4-45000$/);
      assert.equal(args[3], '--external-addr=other=192.0.2.1:443');
      assert.throws(() => fs.writeFileSync(${JSON.stringify(outside)}, 'test'), {code:'EPERM'});
      require('node:net').createServer().once('error', e => {
        assert.equal(e.code, 'EPERM');
        fs.writeSync(3, '{"event":"other","port":0}\n{"event":"lis');
        setTimeout(() => fs.writeSync(3, 'ten","socket":"entry","port":0}\n'), 10);
        console.log(args[1].split('-').pop());
      }).listen(0, '0.0.0.0', () => process.exit(2));
    `, { mode: 0o755 });
    writeFileSync(path.join(workspace.work, 'check.cjs'), `
      const child = require('node:child_process').spawn('./workerd', [
        'serve', '--socket-addr=entry=127.0.0.1:0', '--external-addr=loopback=127.0.0.1:45000',
        '--external-addr=other=192.0.2.1:443', '--control-fd=3'
      ], {stdio:['ignore','pipe','inherit','pipe']});
      let port = '', messages = '';
      child.stdout.on('data', s => port += s);
      child.stdio[3].on('data', s => messages += s);
      child.on('close', code => process.exitCode = code ?? 1);
      process.on('beforeExit', () => console.log(JSON.stringify({port:Number(port), messages})));
    `);
    const args = offlineCheckArgv('node check.cjs', undefined, workspace.dir, workspace.ipc);
    const result = JSON.parse(execFileSync('/usr/bin/sandbox-exec', args, { cwd: workspace.work, timeout: 8000,
      env: { ...floorChildEnv(), ...workspace.env }, encoding: 'utf8', stdio: 'pipe' }));
    expect(result.port).toBeGreaterThan(0);
    expect(result.messages.trim().split('\n').map((s: string) => JSON.parse(s))).toEqual([
      { event: 'other', port: 0 }, { event: 'listen', socket: 'entry', port: result.port },
    ]);
    expect(existsSync(outside)).toBe(false);
  } finally {
    await workspace.dispose();
  }
}, 15000);

mac('offline lint ignores other Bimax checkouts and preserves the source', async () => {
  mkdirSync(path.join(cwd, '.bimax/worktrees/other'), { recursive: true });
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({scripts:{lint:'node lint.cjs'}}));
  writeFileSync(path.join(cwd, 'lint.cjs'), "const fs=require('fs');if(fs.existsSync('.bimax/worktrees/other'))process.exit(1);fs.writeFileSync('scratch','copy');console.log('lint finished')");
  const bash = createBashTool({
    approveTaskExecution: async (_type: string, payload: { [OFFLINE_CHECK]: () => void }) => payload[OFFLINE_CHECK](),
  } as unknown as IGovernor);
  const result = JSON.parse(await bash.execute({ command: 'npm run lint' }, { cwd }));
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('lint finished');
  expect(existsSync(path.join(cwd, 'scratch'))).toBe(false);
  expect(existsSync(path.join(cwd, '.bimax/worktrees/other'))).toBe(true);
}, 15000);

mac.each([true,false])('explicitly approved linked checks fail closed on an invalid link (background %s)', async background => {
  const approval = jest.fn(async () => undefined);
  const shell = createBashTool({approveTaskExecution:approval} as unknown as IGovernor);
  writeFileSync(path.join(cwd,'.bimax-desktop-link.json'),JSON.stringify({desktopRoot:owner}));
  const reportToolNotRun = jest.fn();
  await expect(shell.execute({command:'npm run check 2>&1 | tail -40',background},
    {cwd,reportToolNotRun})).rejects.toThrow(/No check ran/);
  expect(approval).toHaveBeenCalledTimes(1);
  expect(reportToolNotRun).toHaveBeenCalledTimes(1);
});
