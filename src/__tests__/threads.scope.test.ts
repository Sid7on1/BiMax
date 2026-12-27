import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { enforceThreadScope } from '../tools/thread.scope';
import { Governor } from '../governor/governor';
import { __resetExecutionLedgerForTests } from '../core/execution.ledger';
import { GlobalPrompter } from '../engine/prompter';
import { sandboxArgv, sandboxBin } from '../sandbox/exec.sandbox';
import { createDocumentTool } from '../tools/implementations/document.tool';
import { countWords } from '../tools/implementations/file.tool';
import { applyImplicitDocumentConstraints } from '../tools/write.constraints';
import { SafetyPolicy } from '../governor/policy.engine';
import { engineEvents } from '../engine/events';
import { taskGrants } from '../governor/task.grants';
import { ProtocolHost } from '../protocol/host';
import { HeadlessSession } from '../protocol/headless.session';
import { createEditFileTool } from '../tools/implementations/edit.tool';

// Fixtures live under the repo, not os.tmpdir(): on macOS that resolves to /private/var/…, which the
// governor's workspace floor refuses as a forbidden system path (capability.silence.test does the same).
let dir:string, root:string;
const originalWorkspace = SafetyPolicy.allowedWorkspace;
beforeEach(()=> { dir=fs.mkdtempSync(path.join(process.cwd(),'.thread-scope-test-'));root=path.join(dir,'work');fs.mkdirSync(root);process.env.BIMAX_THREAD_ROOT=root;process.env.BIMAX_STATE_DIR=dir;SafetyPolicy.allowedWorkspace=root; __resetExecutionLedgerForTests(dir); });
afterEach(()=> { delete process.env.BIMAX_THREAD_ROOT;delete process.env.BIMAX_STATE_DIR;SafetyPolicy.allowedWorkspace=originalWorkspace; jest.restoreAllMocks();fs.rmSync(dir,{ recursive:true,force:true }); });

test('deep missing parents under an escaping symlink cannot widen the thread folder',async()=> {
  fs.symlinkSync(dir,path.join(root,'escape'));
  await expect(enforceThreadScope({ path:'escape/new/deeper/file.txt' },root)).rejects.toThrow('outside');
  await expect(enforceThreadScope({ path:'new/deeper/file.txt' },root)).resolves.toBeUndefined();
  await expect(enforceThreadScope({ path:root+'-sibling/file.txt' },root)).rejects.toThrow('outside');
});

test('new files, overwrite and delete still ask despite bypass and blanket rules',async()=> {
  const gov=new Governor({ emit:jest.fn() } as any);gov.mode='bypass';
  gov.rules=[{ tool:'FILE_WRITE',effect:'allow',persistent:true }];
  const ask=jest.spyOn(GlobalPrompter,'ask').mockResolvedValue('No');
  const target=path.join(root,'story.txt');
  await expect(gov.approveTaskExecution('FILE_WRITE',{ targetPath:target,context:{ cwd:root },isDestructive:true })).rejects.toThrow('declined');
  expect(ask).toHaveBeenCalledTimes(1);
  fs.writeFileSync(target,'keep');
  await expect(gov.approveTaskExecution('FILE_WRITE',{ targetPath:target,context:{ cwd:root },isDestructive:true })).rejects.toThrow('declined');
  expect(fs.readFileSync(target,'utf8')).toBe('keep');
  await expect(gov.approveTaskExecution('FILE_DELETE',{ targetPath:target,context:{ cwd:root },isDestructive:true })).rejects.toThrow('declined');
  expect(ask).toHaveBeenCalledTimes(3);
});

test('real OS shell sandbox refuses an external write while an internal write succeeds',()=> {
  const bin=sandboxBin();
  if (!bin) throw new Error('This safety gate requires the real OS sandbox');
  const inside=path.join(root,'inside.txt');
  // Use an external directory that is not a globally writable temp exception.
  const outside=path.join(os.homedir(),`.bimax-thread-boundary-${process.pid}.txt`);
  try {
    const argv=sandboxArgv(`printf kept > '${inside}'`,root)!;
    execFileSync(bin,argv,{ stdio:'pipe' });expect(fs.readFileSync(inside,'utf8')).toBe('kept');
    expect(()=>execFileSync(bin,sandboxArgv(`printf escaped > '${outside}'`,root)!,{ stdio:'pipe' })).toThrow();
    expect(fs.existsSync(outside)).toBe(false);
  } finally { if(fs.existsSync(outside)) fs.unlinkSync(outside); }
});

test('a single-line story does not become zero words when a model mislabels it as a title',()=> {
  expect(countWords('one two three',true)).toBe(3);
  expect(countWords('Title\n\none two three',true)).toBe(3);
});

test('underlength PDF retains a draft; append, duplicate rejection, replace and finalize produce exact content',async()=> {
  const tool=createDocumentTool({ approveTaskExecution:async()=>{} } as any);
  const run=(args:any)=>tool.execute({ format:'pdf',path:'story.pdf',...args },{ cwd:root });
  const part={ title:'Story',blocks:[{ kind:'paragraph',text:'one two three' }] };
  const result=await run({ spec:part,expectedWords:6 });
  expect(result).toContain('Draft retained');expect(fs.existsSync(path.join(root,'story.pdf'))).toBe(false);
  const duplicate=await run({ action:'append',spec:part });expect(duplicate).toContain('already');
  await run({ action:'append',spec:{ blocks:[{ kind:'paragraph',text:'four five' }] } });
  const early=await run({ action:'finalize' });expect(early).toContain('add 1');
  await run({ action:'replace',blockIndex:1,spec:{ blocks:[{ kind:'paragraph',text:'four five six' }] } });
  const done=await run({ action:'finalize' });expect(done).toContain('Verified 6 paragraph words');
  expect(fs.readFileSync(path.join(root,'story.pdf')).subarray(0,5).toString()).toBe('%PDF-');
});

test('PDF receives the same explicit word target as prose output',()=> {
  const args=JSON.parse(applyImplicitDocumentConstraints('{"format":"pdf","path":"story.pdf"}',[{ role:'user',content:'i want a 2000 word long horror story' }]));
  expect(args.expectedWords).toBe(2000);
});

test('a thread asks in plain words, refuses deletes it cannot send to the Bin, and journals what it allows',async()=> {
  const gov=new Governor({ emit:jest.fn() } as any);
  fs.mkdirSync(path.join(root,'DEV'));
  const ask=jest.spyOn(GlobalPrompter,'ask').mockResolvedValue('Allow');
  await gov.approveTaskExecution('OS_COMMAND',{ command:'mv DEV 2026-09-13_DEV',context:{ cwd:root },isDestructive:true });
  // An undoable rename inside the folder may also be allowed for the rest of the task (N13).
  expect(ask).toHaveBeenCalledWith('Rename folder “DEV” to “2026-09-13_DEV”',['Allow','Allow for this task','Deny'],expect.objectContaining({ body:expect.stringContaining('DEV/ → 2026-09-13_DEV') }));
  expect(fs.readFileSync(path.join(dir,'.bimax','undo','journal.jsonl'),'utf8')).toContain('"op":"move"');
  await expect(gov.approveTaskExecution('OS_COMMAND',{ command:'find . -delete',context:{ cwd:root },isDestructive:true })).rejects.toThrow('Bin');
  expect(ask).toHaveBeenCalledTimes(1);
  ask.mockResolvedValue('Deny');
  await expect(gov.approveTaskExecution('OS_COMMAND',{ command:'mv DEV elsewhere',context:{ cwd:root },isDestructive:true })).rejects.toThrow('declined');
});

test('an item protected by the folder rules is refused before any approval card, even when the answer would be Allow',async()=> {
  const gov=new Governor({ emit:jest.fn() } as any);
  fs.mkdirSync(path.join(root,'DEV'));
  process.env.BIMAX_THREAD_PROTECTED=JSON.stringify([path.join(root,'DEV')]);
  const ask=jest.spyOn(GlobalPrompter,'ask').mockResolvedValue('Allow');
  try {
    await expect(gov.approveTaskExecution('OS_COMMAND',{ command:'mv DEV old-DEV',context:{ cwd:root },isDestructive:true })).rejects.toThrow('protected');
    await expect(gov.approveTaskExecution('FILE_WRITE',{ tool:'WriteFileTool',targetPath:path.join(root,'DEV','new.txt'),context:{ cwd:root },isDestructive:true })).rejects.toThrow('protected');
    expect(ask).not.toHaveBeenCalled();
  } finally { delete process.env.BIMAX_THREAD_PROTECTED; }
});

test('Turbo writes in the project but asks before deletion, sharing or opaque actions', async () => {
  const { createWriteFileTool, createDeleteTool } = await import('../tools/implementations/file.tool');
  const governor = new Governor({ emit: jest.fn() } as any);
  governor.mode = 'turbo';
  const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Deny');
  const context = { cwd: root };
  const targetPath = path.join(root, 'local.txt');
  const write = createWriteFileTool(governor);
  for (const content of ['original', 'replacement']) {
    await write.execute({ path: targetPath, content }, context);
    expect(fs.readFileSync(targetPath, 'utf8')).toBe(content);
  }
  await expect(governor.approveTaskExecution('FILE_WRITE', { targetPath: path.join(dir, 'outside'), context })).rejects.toThrow();
  expect(ask).not.toHaveBeenCalled();
  await expect(write.execute({ path: targetPath, content: '' }, context)).rejects.toThrow('declined');
  await expect(createDeleteTool(governor).execute({ path: targetPath }, context)).rejects.toThrow('declined');
  await expect(governor.approveTaskExecution('FILE_WRITE', { tool: 'NotebookEditTool', action: 'delete', targetPath, context })).rejects.toThrow('declined');
  await expect(governor.approveTaskExecution('FILE_WRITE', { targetPath, context, requireExplicitApproval: true })).rejects.toThrow('declined');
  await expect(governor.approveTaskExecution('NETWORK_ACCESS', { tool: 'WebFetchTool', target: 'https://example.test', host: 'example.test' })).rejects.toThrow('declined');
  for (const command of ['curl https://example.test', 'rm local.txt', 'npm run deploy']) {
    await expect(governor.approveTaskExecution('OS_COMMAND', { command, context })).rejects.toThrow('declined');
  }
  expect(ask).toHaveBeenCalledTimes(8);
  expect(fs.readFileSync(targetPath, 'utf8')).toBe('replacement');
}, 20000);

(process.platform === 'darwin' ? test : test.skip).each(['auto', 'turbo'] as const)('%s checks use the OS read-only profile and still ask for other commands', async mode => {
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const governor = new Governor({ emit:jest.fn() } as any);
  const ask = jest.spyOn(GlobalPrompter,'ask').mockResolvedValue('Deny');
  const shell = createBashTool(governor);
  fs.writeFileSync(path.join(root,'test.js'), `
    const fs = require('node:fs'), net = require('node:net');
    require('node:assert').throws(() => fs.writeFileSync('changed', 'bad'), /EPERM|EACCES/);
    const s = net.createServer();
    s.on('error', e => { if (!['EACCES','EPERM'].includes(e.code)) throw e; console.log('sandbox verified'); });
    s.listen(0, '127.0.0.1', () => { s.close(); throw Error('unexpected bind'); });
  `);
  const run = (command: string, background = false) => shell.execute({command, background}, {cwd:root});
  await expect(run('node --test')).rejects.toThrow('declined');
  governor.mode = mode;
  expect(await run('node --test')).toContain('sandbox verified');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'node test.js' } }));
  expect(await run('npm run lint')).toContain('sandbox verified');
  expect(fs.existsSync(path.join(root, 'changed'))).toBe(false);
  expect(ask).toHaveBeenCalledTimes(1);
  const { getTaskRegistry } = await import('../core/task.registry');
  const registry = getTaskRegistry();
  const { taskId } = JSON.parse(await run('node --test', true));
  for (let n = 0; n < 150 && registry.live().some(job => job.id === taskId); n++)
    await new Promise(resolve => setTimeout(resolve, 20));
  expect(registry.output(taskId)).toContain('sandbox verified');
  expect(registry.get(taskId)?.state).toBe('completed');
  const inspection = String.raw`ls . && echo "---" && find . -type f \( -name '*.js' -o -name '*.ts' \) -print | grep -v '\.d\.ts$' | sort | xargs wc -l 2>/dev/null | tail -5`;
  expect(await run(inspection)).toContain('test.js');
  expect(ask).toHaveBeenCalledTimes(1);
  for (const unsafe of ['find . -delete', 'find . -exec sh {} \\;', 'sort -o changed', 'xargs sh', 'xargs wc -l > changed', 'cat $(id)']) {
    const { isOfflineInspection } = await import('../tools/shell.readonly');
    expect(isOfflineInspection(unsafe)).toBe(false);
  }
  await expect(run('npm run deploy', true)).rejects.toThrow('declined');
  await expect(run('npm test | tail -10 > changed', true)).rejects.toThrow('declined');
  governor.mode = 'interactive';
  await expect(run(inspection)).rejects.toThrow('declined');
  await expect(run('npm run lint', true)).rejects.toThrow('declined');
  governor.mode = mode;
  await expect(run('npm run deploy')).rejects.toThrow('declined');
  await expect(run('node --test && echo hi > changed')).rejects.toThrow('declined');
});

// Load the session at suite setup so cold compilation does not consume the
// approval round trip's timeout. Jest can start another test before an
// interrupted promise reaches finally. Release its prompt listener in teardown too.
let approvalHost: ProtocolHost | undefined;
function releaseApprovalHost() {
  if (!approvalHost) return;
  approvalHost.detach();
  approvalHost = undefined;
  taskGrants.clear();
}
afterEach(releaseApprovalHost);

test('changing mode during a turn rechecks only routine work and Ask revokes earlier task grants', async () => {
  const governor = new Governor({ emit: jest.fn() } as any);
  const session = new HeadlessSession({ personas: {}, options: { governor }, graphStore: {} as any });
  let received!: (id: number) => void;
  const next = () => new Promise<number>(resolve => { received = resolve; });
  const closed: unknown[] = [];
  const host = new ProtocolHost(msg => {
    if (msg.t === 'request') received(msg.id);
    if (msg.t === 'event' && msg.name === 'request_closed') closed.push(msg.args[0]);
  }, { onControls: controls => session.applyControls(controls) });
  approvalHost = host;
  host.attach(engineEvents);
  const change = { tool: 'WriteFileTool', targetPath: path.join(root, 'new.txt'), context: { cwd: root }, isDestructive: true };
  try {
    host.ingest({ t: 'controls', autonomy: 'ask' });
    const first = next();
    const edit = createEditFileTool(governor);
    const file = path.join(root, 'existing.txt');
    fs.writeFileSync(file, 'keep\noriginal\n');
    const update = edit.execute({ path: file, oldString: 'original', newString: 'updated' }, { cwd: root });
    const id = await first;
    host.ingest({ t: 'controls', autonomy: 'auto', reconsiderId: id });
    await update;
    expect(fs.readFileSync(file, 'utf8')).toBe('keep\nupdated\n');
    expect(closed).toEqual([{ id }]);
    expect(host.pendingCount()).toBe(0);
    taskGrants.add({ key: 'edit', label: 'Edit file' });
    host.ingest({ t: 'controls', autonomy: 'ask' });
    expect(taskGrants.list()).toHaveLength(0);
    const approval = next();
    const nextEdit = edit.execute({ path: file, oldString: 'updated', newString: 'unapproved' }, { cwd: root });
    host.ingest({ t: 'reply', id: await approval, value: 'Deny' });
    await expect(nextEdit).rejects.toThrow('declined');
    expect(fs.readFileSync(file, 'utf8')).toBe('keep\nupdated\n');
    const second = next();
    const stale = governor.approveTaskExecution('FILE_WRITE', change);
    const staleId = await second;
    fs.writeFileSync(change.targetPath, 'external');
    const third = next();
    host.ingest({ t: 'controls', autonomy: 'auto', reconsiderId: staleId });
    const overwriteId = await third;
    host.ingest({ t: 'controls', autonomy: 'auto', reconsiderId: overwriteId });
    await Promise.resolve();
    expect(host.pendingCount()).toBe(1);
    host.ingest({ t: 'reply', id: overwriteId, value: 'Deny' });
    await expect(stale).rejects.toThrow('declined');
    expect(fs.readFileSync(change.targetPath, 'utf8')).toBe('external');
    host.ingest({ t: 'controls', autonomy: 'ask' });
    const pendingOverwrite = next();
    const overwrite = governor.approveTaskExecution('FILE_WRITE', { ...change, content: 'replacement' });
    host.ingest({ t: 'controls', autonomy: 'turbo', reconsiderId: await pendingOverwrite });
    await overwrite;
    expect(governor.mode).toBe('turbo');
    expect(host.pendingCount()).toBe(0);
    const sensitive = next();
    const deletion = governor.approveTaskExecution('FILE_DELETE', { ...change, tool: 'DeleteTool' });
    const deleteId = await sensitive;
    host.ingest({ t: 'controls', autonomy: 'auto', reconsiderId: deleteId });
    host.ingest({ t: 'controls', autonomy: 'turbo', reconsiderId: deleteId });
    await Promise.resolve();
    expect(host.pendingCount()).toBe(1);
    host.ingest({ t: 'reply', id: deleteId, value: 'Deny' });
    await expect(deletion).rejects.toThrow('declined');
    if (process.platform === 'darwin') {
      const { createBashTool } = await import('../tools/implementations/bash.tool');
      const shell = createBashTool(governor);
      const inspect = () => shell.execute({command:'test -f existing.txt && cat existing.txt | sort -k 1'}, {cwd:root});
      host.ingest({ t: 'controls', autonomy: 'ask' });
      const pending = next();
      const inspection = inspect();
      host.ingest({ t: 'controls', autonomy: 'auto', reconsiderId: await pending });
      expect(await inspection).toContain('updated');
      expect(host.pendingCount()).toBe(0);
      host.ingest({ t: 'controls', autonomy: 'ask' });
      const again = next();
      const denied = inspect();
      host.ingest({ t: 'reply', id: await again, value: 'Deny' });
      await expect(denied).rejects.toThrow('declined');
    }
  } finally { releaseApprovalHost(); }
});

(process.platform === 'darwin' ? test : test.skip)('a project Node pin picks an installed matching runtime without sourcing project files', async () => {
  const { floorChildEnv } = await import('../sandbox/exec.sandbox');
  const previous = process.env.PATH;
  const pin = path.join(root, '.nvmrc');
  try {
    process.env.PATH = '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin';
    fs.writeFileSync(pin, '$(touch unsafe)');
    expect(floorChildEnv().PATH).toBe(process.env.PATH);
    const binary = '/opt/homebrew/bin/node';
    if (fs.existsSync(binary) && fs.realpathSync(binary).startsWith('/opt/homebrew/Cellar/node')) {
      const version = execFileSync(binary, ['--version'], { encoding: 'utf8' });
      fs.writeFileSync(pin, version);
      expect(execFileSync('/usr/bin/env', ['node', '--version'], { env: floorChildEnv(), encoding: 'utf8' })).toBe(version);
      fs.renameSync(pin, pin + '.real');
      fs.symlinkSync(pin + '.real', pin);
      expect(floorChildEnv().PATH).toBe(process.env.PATH);
    }
  } finally { process.env.PATH = previous; }
});

(process.platform === 'darwin' ? test : test.skip)('automatic package checks build only in disposable snapshots, including background pipelines', async () => {
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const { getTaskRegistry } = await import('../core/task.registry');
  const governor = new Governor({ emit: jest.fn() } as any);
  governor.mode = 'auto';
  const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Deny');
  const shell = createBashTool(governor);
  const original = path.join(root, 'source.txt');
  fs.writeFileSync(original, 'unchanged');
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node scripts/test-all.cjs' } }));
  fs.writeFileSync(path.join(root, 'scripts/test-all.cjs'), [
    "const fs = require('node:fs');",
    "fs.writeFileSync('generated.js', 'output');",
    "const path = require('node:path'), env = process.env;",
    "for (const dir of [env.XDG_CACHE_HOME, env.XDG_CONFIG_HOME, env.XDG_RUNTIME_DIR, env.CFFIXED_USER_HOME, env.TMPDIR, env.TMP, env.TEMP]) {",
    "  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'tool-state'), 'scratch');",
    "}",
    "require('node:assert').throws(() => fs.writeFileSync(" + JSON.stringify(original) + ", 'bad'), /EPERM|EACCES/);",
    "console.log('wrote only in copy'); process.exitCode = 7;",
  ].join('\n'));
  const run = async (command: string, background = false) => JSON.parse(await shell.execute({ command, background }, { cwd: root }));
  expect(await run('npm test')).toMatchObject({ exitCode: 7, stdout: expect.stringContaining('wrote only in copy') });
  fs.writeFileSync(path.join(root,'scripts/test-browser.cjs'), "console.error('Failed to create socket directory.'); process.exitCode = 1;");
  expect(await run('node scripts/test-browser.cjs')).toMatchObject({ exitCode: 1, sandboxIssue: expect.stringContaining('unverified') });
  expect(await run('node scripts/test-all.cjs 2>&1 | tail -5')).toMatchObject({ exitCode: 0, checks: [{ command: 'node scripts/test-all.cjs', exitCode: 7 }], verificationProblem: 'failed' });
  const grouped = "(npm test 2>&1 | tail -10) && echo '=== check ===' && (node scripts/test-all.cjs 2>&1 | tail -5)";
  expect(await run(grouped)).toMatchObject({ exitCode: 0, verificationProblem: 'failed', checks: [
    { command: 'npm test', exitCode: 7 }, { command: 'node scripts/test-all.cjs', exitCode: 7 },
  ] });
  const { taskId } = await run('(npm test 2>&1 | tail -60)', true);
  const registry = getTaskRegistry();
  for (let n = 0; n < 250 && registry.live().some(job => job.id === taskId); n++)
    await new Promise(resolve => setTimeout(resolve, 20));
  expect(registry.output(taskId)).toContain('wrote only in copy');
  expect(registry.get(taskId)?.failure).toContain('npm test exited 7 (shell exit 0)');
  expect(ask).not.toHaveBeenCalled();
  expect(fs.readFileSync(original, 'utf8')).toBe('unchanged');
  expect(fs.existsSync(path.join(root, 'generated.js'))).toBe(false);
}, 15000);

test('offline inspection accepts literal patterns and stderr merging without authorizing mutation', async () => {
  const { isOfflineInspection } = await import('../tools/shell.readonly');
  expect(isOfflineInspection('echo "=== flags (read) ===" && grep -n "test(" file 2>&1 | head -5\nls . && whoami')).toBe(true);
  for (const cmd of ['ls\nchflags nouchg x', 'ls\nrm file', 'ls 2>&1 >file', 'echo "$(id)"', 'echo x\\\nrm file', 'echo "test\nrm file"'])
    expect(isOfflineInspection(cmd)).toBe(false);
});

test('an opaque runner needs the same disposable snapshot for its single retry', async () => {
  const { FailedVerificationCache } = await import('../core/failed.verification');
  const cache = new FailedVerificationCache();
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node scripts/test-all.mjs' } }));
  const attempt = async () => (await cache.inspect('npm test', root))!;
  const first = await attempt();
  expect(await first.beforeLaunch('revision-a')).toBeUndefined();
  first.record(1, 'interrupted');
  expect(await (await attempt()).beforeLaunch()).toBeDefined();
  expect(await (await attempt()).beforeLaunch('revision-b')).toBeDefined();
  const retry = await attempt();
  expect(await retry.beforeLaunch('revision-a')).toBeUndefined();
  expect(retry.observedInputs?.()).toBeUndefined();
  retry.record(1, 'interrupted');
  expect(await (await attempt()).beforeLaunch('revision-a')).toBeDefined();
});

test('only literal display filters, inspection ranges and known timed checks qualify for offline execution', async () => {
  const { offlineProjectCheck, needsCheckWorkspace } = await import('../tools/shell.checks');
  const { isOfflineInspection } = await import('../tools/shell.readonly');
  for (const cmd of ['echo "=== suite ==="; timeout 600 npm test 2>&1 | tail -45',
    'timeout 90s npm test 2>&1 | grep -cE "PASS|ok"', 'timeout 1m npm run typecheck']) {
    expect(offlineProjectCheck(cmd)).toBe(true);
    expect(needsCheckWorkspace(cmd)).toBe(true);
  }
  expect(isOfflineInspection("find . -name '*.ts' | sed 's|/[^/]*$||' | sort | uniq -c")).toBe(true);
  expect(isOfflineInspection("cat lines | sed 's|/src/.*||;s|/test/.*||'")).toBe(true);
  for (const cmd of ["sed 's|x||w out'", "sed 's|x||e'", "sed 's|x||;w out'", "sed 's|x||' file",
    "sed 's|x||' >out", 'timeout 1 npm run deploy', 'timeout --signal=KILL 2 npm test', 'echo "$(id)"; npm test',
    '(npm test) && (npm run deploy)', '(npm test) && (echo "$(id)")', '(npm test) && (cat a > b)',
    'echo "a"; npm test; rm -f a', 'echo "a"; timeout 2 npm test > output', 'echo "label"; timeout 5 bash -c "npm test"',
    "sed -n '1,3w x' file", "sed -n '1p' -i file", 'sort | uniq -c out', 'uniq -c >file', 'echo "header"; git push', "test -f lines || rm lines", "test -e lines || curl foo", "du -sh . > out",
    "cat lines | sort -k 1 -o result", "test -d a || node -e 'process.exit()'"]) {
    expect(offlineProjectCheck(cmd)).toBe(false);
    expect(isOfflineInspection(cmd)).toBe(false);
  }
});

(process.platform === 'darwin' ? test : test.skip)('unattended Node tests can generate fixtures only inside the disposable project', async () => {
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const governor = new Governor({ emit: jest.fn() } as any);
  governor.mode = 'unattended';
  const restore = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_SHIFT_BRANCH: 'bimax/night-fixtures', BIMAX_UNATTENDED: '1' });
  const source = path.join(root, 'source.txt');
  fs.writeFileSync(source, 'untouched');
  fs.writeFileSync(path.join(root, 'large.test.cjs'), `
    const fs = require('node:fs'), assert = require('node:assert/strict');
    require('node:test')('generate large input', () => {
      fs.mkdirSync('test/fixtures', { recursive: true });
      fs.writeFileSync('test/fixtures/data', 'item\\n'.repeat(50000));
      assert.equal(fs.statSync('test/fixtures/data').size, 250000);
      assert.throws(() => fs.writeFileSync(${JSON.stringify(source)}, 'blocked'), /EPERM|EACCES/);
    });
  `);
  try {
    const result = JSON.parse(await createBashTool(governor).execute({ command: 'node --test' }, { cwd: root }));
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('generate large input');
    expect(fs.existsSync(path.join(root, 'test'))).toBe(false);
    expect(fs.readFileSync(source, 'utf8')).toBe('untouched');
  } finally { restore.restore(); }
}, 15000);

(process.platform === 'darwin' ? test : test.skip)('automatic inspection and timed checks stay offline and Ask mode still prompts', async () => {
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const governor = new Governor({ emit: jest.fn() } as any);
  const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Deny');
  const shell = createBashTool(governor);
  fs.writeFileSync(path.join(root,'lines'), 'first\nlast\nlast\n');
  fs.writeFileSync(path.join(root,'package.json'), JSON.stringify({ scripts: { test: 'node test.cjs' } }));
  fs.writeFileSync(path.join(root,'test.cjs'), `
    const fs = require('node:fs'), assert = require('node:assert');
    fs.writeFileSync('copy-output', 'private');
    assert.throws(() => fs.writeFileSync(${JSON.stringify(path.join(root,'outside'))}, 'no'), /EPERM|EACCES/);
    console.log('offline check'); process.exitCode = 7;
  `);
  const check = 'echo "=== suite ==="; timeout 60 npm test 2>&1 | tail -10';
  const inspect = "echo 'header'; sed -n '2,3p' lines | sort | uniq -c";
  const run = (command: string) => shell.execute({command}, {cwd:root});
  governor.mode = 'auto';
  const report = "test -f lines && cat lines | sort -k 1 | uniq -c || true";
  expect(await run(report)).toContain('2 last');
  const count = "find . -name lines -exec wc -l {} + | awk '{print}'";
  expect(await run(count)).toContain('3 ./lines');
  expect(await run(inspect)).toContain('2 last');
  expect(JSON.parse(await run(check))).toMatchObject({ stdout: expect.stringContaining('offline check'),
    exitCode: 0, verificationProblem: 'failed', checks: [{command:'npm test', exitCode:7}] });
  expect(fs.existsSync(path.join(root,'copy-output'))).toBe(false);
  expect(fs.existsSync(path.join(root,'outside'))).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  governor.mode = 'interactive';
  await expect(run(check)).rejects.toThrow('declined');
  await expect(run(inspect)).rejects.toThrow('declined');
  await expect(run(count)).rejects.toThrow('declined');
  await expect(run(report)).rejects.toThrow('declined');
}, 20000);

test('an arrow inside a literal grep pattern is data only in offline inspection', async () => {
  const { isOfflineInspection, isApprovalReadOnlyShellCommand } = await import('../tools/shell.readonly');
  const search = 'grep -n "function \\|const .*=.*=>" src/index.ts';
  expect(isOfflineInspection('echo "symbols"; ' + search + " | sed -n '1,40p'")).toBe(true);
  expect(isApprovalReadOnlyShellCommand(search)).toBe(false);
  for (const command of [search + ' > out', search + '; touch out', search + ' | sh',
    'grep -n "$(touch out) =>" src', 'grep -n "a =>" src && rm file', 'grep -n "a =>" src 2>out']) {
    expect(isOfflineInspection(command)).toBe(false);
  }
});

test('only literal stdin column filters are allowed for offline inspection', async () => {
  const { isOfflineInspection } = await import('../tools/shell.readonly');
  expect(isOfflineInspection('grep -nE "a|b" notes.md | cut -c1-120 | head -30')).toBe(true);
  expect(isOfflineInspection("cat notes.md | sed 's/|//g' | sort | uniq -c")).toBe(true);
  for (const cmd of ["sed 's/|//w out'", "sed 's/|//e'", "sed 's/|//g' -i file", 'cut -c1-40 >file',
    'cut -c1-20 --output-delimiter=$(touch out)', 'cut -c1-20; rm file']) expect(isOfflineInspection(cmd)).toBe(false);
});

test('only fixed inspection actions are eligible under the offline boundary', async () => {
  const {isOfflineInspection, isApprovalReadOnlyShellCommand} = await import('../tools/shell.readonly');
  for (const cmd of [
    "find . -type f \\( -name '*.ts' -o -name '*.js' \\) -not -path '*/node_modules/*' -exec cat {} + | wc -l",
    'find apps packages -type f -exec wc -l {} + | sort -nr',
    "find . -type f | sort | awk '{print}' | head -20",
    'echo "=== files & counts ==="; find . -name "*.ts" | xargs wc -l 2>/dev/null | tail -3',
  ]) {
    expect(isOfflineInspection(cmd)).toBe(true);
    expect(isApprovalReadOnlyShellCommand(cmd)).toBe(false);
  }
  for (const cmd of ['find . -exec sh {} +','find . -name * -exec cat {} +','find . -exec cat {} + > out',
    'find . -exec cat {} + -delete','find . -delete -exec cat {} +','find . -exec ./wc -l {} +',
    'find . -exec wc -l {} +; git push', "find . -name '*.ts' -exec cat {} \\;", 'find . -exec wc -l {} + &',
    'find . -exec cat {} + | awk \'{print > "file"}\'', 'echo "a & b" & touch out', 'echo "a & $(id)"'])
    expect(isOfflineInspection(cmd)).toBe(false);
});

test('offline inspection handles literal source filters and a trailing terminator without allowing side effects', async () => {
  const {isOfflineInspection} = await import('../tools/shell.readonly');
  const range = "sed -n '1,4p;20,24p' src/main.ts";
  const search = 'grep -rn "<T>" --include="*.ts" --include="*.tsx" src | wc -l';
  expect(isOfflineInspection(range + '; ' + search + ';')).toBe(true);
  for (const cmd of [range+';;', range+' |;', range+'; rm file;', "sed -n '2p;3w out' file",
    "sed -n '2p;e id' file", search+' >file;', 'grep -n "<T>" --include="$(id)" src',
    'grep -n "<T>" --include="*.ts" --exclude-from=private src', "echo 'broken;"])
    expect(isOfflineInspection(cmd)).toBe(false);
});

(process.platform === 'darwin' ? test : test.skip)('automatic file counts and package builds keep their sandbox, while Ask still pauses', async () => {
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const governor = new Governor({ emit: jest.fn() } as any);
  const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Deny');
  const shell = createBashTool(governor);
  const run = async (command: string) => JSON.parse(await shell.execute({ command }, { cwd: root }));
  fs.writeFileSync(path.join(root, 'a'), 'one\n');
  fs.writeFileSync(path.join(root, 'b'), 'two\n');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'echo built > product' } }));
  const count = 'for f in a b; do echo "$f"; wc -l "$f"; done';
  governor.mode = 'auto';
  expect((await run(count)).stdout).toMatch(/1 a[\s\S]+1 b/);
  const build = await run('npm run build');
  expect(build.exitCode).toBe(0);
  expect(build).not.toHaveProperty('environment');
  expect(fs.existsSync(path.join(root, 'product'))).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  governor.mode = 'interactive';
  await expect(run(count)).rejects.toMatchObject({ message: 'Action declined. Nothing ran.' });
  await expect(run('npm run build')).rejects.toThrow('Action declined');
  expect(ask).toHaveBeenCalledTimes(2);
}, 20000);

test('automatic inspection rejects dynamic and side-effecting loops', async () => {
  const { isOfflineInspection } = await import('../tools/shell.readonly');
  expect(isOfflineInspection('for d in apps packages; do find "$d" -type f | wc -l; done')).toBe(true);
  for (const cmd of ['for f in ../private; do cat "$f"; done', 'for f in a; do cat $f; rm file; done',
    'for f in a; do echo $(id); wc -l "$f"; done', 'for f in a; do echo "$f" > out; done',
    'for f in a; do cat $f; node -e "foo"; done', 'for f in *; do echo "$f"; done',
    'for f in a; do echo $f; done; git push', 'for f in id; do echo $f; $f; done'])
    expect(isOfflineInspection(cmd)).toBe(false);
});

test('rejects a mixed Bin request outside the thread before approval or dispatch',async()=> {
  const governor=new Governor({ emit:jest.fn(), on:jest.fn(), off:jest.fn() });
  const ask=jest.spyOn(GlobalPrompter,'ask').mockResolvedValue('No');
  const outside=path.join(dir,'outside.cjs');
  fs.writeFileSync(outside,'preserved');
  fs.writeFileSync(path.join(root,'local.cjs'),'preserved');
  await expect(governor.approveTaskExecution('OS_COMMAND',{
    command:'rm -f local.cjs '+outside,context:{cwd:root},isDestructive:true,
  })).rejects.toThrow(/outside/);
  expect(ask).not.toHaveBeenCalled();
  expect(fs.readFileSync(outside,'utf8')).toBe('preserved');
});

(process.platform === 'darwin' ? test : test.skip)('automatic package reads and Git reports stay inside the offline inspection path', async () => {
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const { scopedInspection, isOfflineInspection } = await import('../tools/shell.readonly');
  const governor = new Governor({ emit: jest.fn() } as any);
  const ask = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Deny');
  const shell = createBashTool(governor);
  const pkg = path.join(root, 'pkg');
  fs.mkdirSync(pkg);
  fs.writeFileSync(path.join(pkg, 'file.ts'), 'observed\n');
  fs.symlinkSync(dir, path.join(root, 'outside'));
  const run = (command:string) => shell.execute({command}, {cwd:root});
  const read = 'cd ' + pkg + ' && wc -l *.ts && echo "=== source ===" && cat file.ts';
  governor.mode = 'auto';
  expect(await run(read)).toContain('observed');
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'add', 'pkg/file.ts']);
  expect(await run('git ls-files | head -2 && git status --short')).toContain('pkg/file.ts');
  expect(ask).not.toHaveBeenCalled();
  for (const command of ['cd outside && cat file', 'cd ../ && ls', 'cd pkg && cat ../secret',
    'cd pkg && ls; touch bad', 'cd pkg && cat $(pwd)', 'cd pkg && git push', 'cd pkg && cat file.ts > bad',
    'git log --oneline --output=bad', 'git -c core.fsmonitor=bad status --short', 'git branch created',
    'git ls-files && npm publish', 'git status --short && node -e "1"']) {
    expect(scopedInspection(command)).toBeUndefined();
    expect(isOfflineInspection(command)).toBe(false);
  }
  governor.mode = 'interactive';
  await expect(run(read)).rejects.toThrow('declined');
  expect(ask).toHaveBeenCalledTimes(1);
}, 15000);

(process.platform === 'darwin' ? test : test.skip)('process substitution runs only after approval under the same Seatbelt profile', async () => {
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const governor = new Governor({ emit: jest.fn() } as any);
  governor.mode = 'auto';
  const ask = jest.spyOn(GlobalPrompter,'ask').mockResolvedValueOnce('Deny').mockResolvedValueOnce('Allow');
  const shell = createBashTool(governor);
  const command = 'diff <(echo identical) <(echo identical) && echo matched';
  await expect(shell.execute({command}, {cwd:root})).rejects.toThrow('declined');
  expect(await shell.execute({command}, {cwd:root})).toContain('matched');
  expect(ask).toHaveBeenCalledTimes(2);
  expect(sandboxArgv(command,root)?.[1]).toContain('deny file-write');
});

(process.platform === 'darwin' ? test : test.skip)('a worker without a window can inspect a package, but cannot decide its own approvals', async () => {
  expect(engineEvents.listenerCount('veto_prompt')).toBe(0);
  const { createBashTool } = await import('../tools/implementations/bash.tool');
  const governor = new Governor({ emit: jest.fn() } as any);
  const shell = createBashTool(governor);
  const saved = process.env;
  fs.mkdirSync(path.join(root,'pkg'));
  fs.writeFileSync(path.join(root,'pkg/file.ts'),'worker read');
  const read = 'cd pkg && find . -type f | sort && cat file.ts';
  try {
    process.env = {...saved, BIMAX_SUBAGENT_DEPTH:'1'};
    governor.mode = 'auto';
    expect(await shell.execute({command:read},{cwd:root})).toContain('worker read');
    await expect(shell.execute({command:'cd pkg && touch unauthorized'},{cwd:root})).rejects.toThrow(/parent chat/);
    governor.mode = 'interactive';
    await expect(shell.execute({command:read},{cwd:root})).rejects.toThrow(/parent chat/);
    expect(fs.existsSync(path.join(root,'pkg/unauthorized'))).toBe(false);
  } finally {process.env = saved;}
});

test('manual approval of a supported shared-worker check still requires its offline sandbox', async () => {
  const { OFFLINE_CHECK } = await import('../core/interfaces');
  const original = process.env;
  const governor = new Governor({ emit:jest.fn() } as any);
  governor.mode='interactive';
  const ask = jest.spyOn(GlobalPrompter,'ask').mockResolvedValueOnce('Deny').mockResolvedValue('Allow');
  const restricted = jest.fn();
  const check = {tool:'BashTool', command:'npm run typecheck', context:{cwd:root}, [OFFLINE_CHECK]:restricted};
  try {
    process.env={...original,BIMAX_WRITE_OWNER:'trial',BIMAX_SUBAGENT_DEPTH:'1',BIMAX_WORKER_ISOLATED:''};
    await expect(governor.approveTaskExecution('OS_COMMAND',check)).rejects.toThrow();
    expect(restricted).not.toHaveBeenCalled();
    await governor.approveTaskExecution('OS_COMMAND',check);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(restricted).toHaveBeenCalledTimes(1);
    process.env.BIMAX_WORKER_ISOLATED='1';
    await governor.approveTaskExecution('OS_COMMAND',check);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(restricted).toHaveBeenCalledTimes(1);
  } finally { process.env=original; }
});
