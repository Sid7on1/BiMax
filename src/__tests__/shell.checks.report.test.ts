import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { offlineProjectCheck, traceExecutedChecks, traceShellChecks } from '../tools/shell.checks';
import { workspaceRunner } from '../tools/workspace.runner';

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'receipt-'))); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const posix = process.platform === 'win32' ? test.skip : test;
posix('track mixed pipelines, preserve shell status and omit skipped producers', async () => {
  const command = 'echo "suite (local)" && npm run check:client 2>&1 | tail -1 && echo && ls . | head && npm run typecheck | tail -1 && echo "EXIT=$?" && npm run lint | tail -1 && false && npm test';
  expect(offlineProjectCheck(command)).toBe(false);
  expect(traceShellChecks(command, true)).toBeUndefined();
  const trace = traceExecutedChecks(command)!;
  writeFileSync(join(root, 'npm'), '#!/bin/sh\ncase "$2" in check:client) exit 7;; lint) exit 3;; esac\n', { mode: 0o700 });
  const child = spawn('/bin/sh', ['-c', trace.script], {
    cwd: root, env: { PATH: root + ':/usr/bin:/bin' }, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
  });
  trace.attach(child);
  expect((await once(child, 'close'))[0]).toBe(1);
  trace.collect();
  expect(trace.receipts).toEqual([
    { command: 'npm run check:client', exitCode: 7 },
    { command: 'npm run typecheck', exitCode: 0 },
    { command: 'npm run lint', exitCode: 3 },
  ]);
});

posix('a root runner miss is distinct from a missing package, even with a successful filter', async () => {
  const command = 'node node_modules/vitest/vitest.mjs run --root services/web 2>&1 | tail -50';
  expect(offlineProjectCheck(command)).toBe(false);
  const trace = traceExecutedChecks(command)!;
  const child = spawn('/bin/sh', ['-c', trace.script], { cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  trace.attach(child);
  let output = '';
  child.stdout?.on('data', value => { output += value; });
  expect((await once(child, 'close'))[0]).toBe(0);
  trace.collect();
  expect(trace.receipts[0].exitCode).toBe(1);
  const location = () => workspaceRunner(root, trace.receipts, output);
  expect(location()).toBeUndefined();
  const folder = join(root, 'services/web');
  mkdirSync(join(folder, 'node_modules/vitest'), { recursive: true });
  writeFileSync(join(folder, 'package.json'), '{}');
  writeFileSync(join(folder, 'node_modules/vitest/vitest.mjs'), 'throw Error()');
  expect(location()).toContain('services/web/node_modules/vitest/vitest.mjs');
  expect(workspaceRunner(root, trace.receipts, "Cannot find module 'other'")).toBeUndefined();
  expect(workspaceRunner(root, [{command: trace.commands[0], exitCode: 0}], output)).toBeUndefined();
  rmSync(join(folder, 'node_modules/vitest/vitest.mjs'));
  symlinkSync(join(folder, 'package.json'), join(folder, 'node_modules/vitest/vitest.mjs'));
  expect(location()).toBeUndefined();
});

posix('receipt support does not authorize extra commands or change the permission parser', () => {
  const command = 'node qa/http-regressions-3.cjs';
  expect(traceExecutedChecks(command + ' | tail -5')?.commands).toEqual([command]);
  expect(traceShellChecks(command + ' | tail -5')).toBeUndefined();
  expect(offlineProjectCheck(command)).toBe(false);
  for (const unsafe of ['npm run check:ui && npm run deploy', 'npm run check:ui >&3', 'node arbitrary.js', 'node qa/test.js $(id)'])
    expect(traceExecutedChecks(unsafe)).toBeUndefined();
});

posix('a multiline diagnostic following a check preserves the exact producer exit after approval', async () => {
  for (const exit of [0, 2]) {
    writeFileSync(join(root, 'regression.cjs'), 'process.exit(' + exit + ')');
    const cmd = 'node regression.cjs && node -e "\nconsole.log(\'a\\nb\');\nprocess.exit(7)\n"';
    expect(offlineProjectCheck(cmd)).toBe(false);
    expect(traceShellChecks(cmd, true)).toBeUndefined();
    const trace = traceExecutedChecks(cmd)!;
    expect(trace).toBeDefined();
    const child = spawn('/bin/sh', ['-c', trace.script], {
      cwd: root, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    });
    trace.attach(child);
    expect((await once(child, 'close'))[0]).toBe(exit || 7);
    trace.collect();
    expect(trace.receipts).toEqual([{command: 'node regression.cjs', exitCode: exit}]);
  }
  for (const suffix of ['node -e "hello"\ntrue', 'node -e "\n$HOME\n"', 'node -e "\n1" >&3', 'node -e "\n1\n" && echo skipped'])
    expect(traceExecutedChecks('node regression.cjs && ' + suffix)).toBeUndefined();
});
