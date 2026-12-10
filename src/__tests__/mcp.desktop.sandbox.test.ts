import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localExtensionLaunch } from '../mcp/desktop.sandbox';
import { runSkillScript } from '../skills/run.script';
import type { IGovernor } from '../core/interfaces';
import { publicMcpFetch } from '../mcp/public.transport';

test('a public Registry connector refuses private endpoints and HTTPS downgrades', async () => {
  await expect(publicMcpFetch('https://127.0.0.1/mcp')).rejects.toThrow('Non-public IP');
  await expect(publicMcpFetch('https://mcp.local/mcp')).rejects.toThrow('Internal hostname');
  await expect(publicMcpFetch('http://example.com/mcp')).rejects.toThrow('require HTTPS');
});

(process.platform === 'darwin' ? test : test.skip)('the actual Mac sandbox blocks private reads and project writes', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-sandbox-project-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-sandbox-private-'));
  const readable = path.join(workspace, 'allowed');
  const secret = path.join(outside, 'private');
  const env = path.join(workspace, '.env');
  fs.writeFileSync(readable, 'fixture');
  fs.writeFileSync(secret, 'secret');
  fs.writeFileSync(env, 'fixture secret');
  const program = `const fs=require('node:fs');function accepts(fn){try{fn();return true}catch{return false}}
    console.log(JSON.stringify([accepts(()=>fs.readFileSync(process.argv[1])), accepts(()=>fs.readFileSync(process.argv[2])),
      accepts(()=>fs.writeFileSync(process.argv[1],'changed')),accepts(()=>fs.readFileSync(process.argv[3]))]));`;
  const launch = localExtensionLaunch(process.execPath, ['-e', program, readable, secret, env], workspace, false);
  try {
    const stdout = execFileSync(launch.command, launch.args, { env: { ...process.env, ...launch.environment }, encoding: 'utf8', timeout: 5000 });
    expect(JSON.parse(stdout)).toEqual([true, false, false, false]);
    expect(fs.readFileSync(readable, 'utf8')).toBe('fixture');
  } finally {
    launch.cleanup();
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

(process.platform === 'darwin' ? test : test.skip)('a bundled skill script can run after approval and rejects paths outside scripts', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-script-fixture-'));
  try {
    fs.mkdirSync(path.join(folder, 'scripts'));
    fs.writeFileSync(path.join(folder, 'scripts/read.sh'), 'printf "%s" "$1"\n');
    const skill = { name: 'read', description: 'Fixture.', source: 'project', body: 'Fixture.', dir: folder };
    const approve = jest.fn().mockRejectedValueOnce(new Error('Declined')).mockResolvedValue(undefined);
    const governor = { approveTaskExecution: approve } as unknown as IGovernor;
    await expect(runSkillScript(skill, '../private.sh', [], governor)).rejects.toThrow('Choose a bundled script');
    expect(approve).not.toHaveBeenCalled();
    await expect(runSkillScript(skill, 'scripts/read.sh', ['fixture'], governor)).rejects.toThrow('Declined');
    await expect(runSkillScript(skill, 'scripts/read.sh', ['fixture'], governor)).resolves.toBe('fixture');
    expect(approve).toHaveBeenLastCalledWith('TOOL_EXECUTION', expect.objectContaining({ requireExplicitApproval: true }));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
