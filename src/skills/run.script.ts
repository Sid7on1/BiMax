import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { localExtensionLaunch } from '../mcp/desktop.sandbox';
import type { IGovernor } from '../core/interfaces';
import { redactSecrets } from '../security/secret.scan';
import type { Skill } from './skill.service';

const run = promisify(execFile);
const interpreters: Record<string, string> = { '.js': 'node', '.cjs': 'node', '.mjs': 'node', '.py': 'python3', '.sh': '/bin/sh' };

export async function runSkillScript(skill: Skill, script: string, args: string[], governor: IGovernor, signal?: AbortSignal) {
  if (typeof script !== 'string' || script.length > 160 || !/^scripts\/(?:[\w-]+\/)*[\w-]+\.(?:js|cjs|mjs|py|sh)$/.test(script)
    || !Array.isArray(args) || args.length > 16 || args.some(item => typeof item !== 'string' || item.length > 1024 || /\0/.test(item))) {
    throw new Error('Choose a bundled script and plain arguments.');
  }
  const root = fs.realpathSync(skill.dir);
  const file = path.join(root, script);
  const read = () => {
    if (fs.realpathSync(file) !== file) throw new Error('Skill scripts must be regular files inside the skill folder.');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.size > 256 * 1024) throw new Error('Skill scripts must be regular files up to 256 KB.');
      return fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
  };
  const bytes = read();
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (process.env.BIMAX_UNATTENDED === '1') throw new Error('Running a skill script requires interactive approval.');
  await governor.approveTaskExecution('TOOL_EXECUTION', {
    tool: 'Run skill ' + skill.name, script, scriptSha256: hash, isDestructive: true, requireExplicitApproval: true,
  });
  signal?.throwIfAborted();
  if (!read().equals(bytes)) throw new Error('The skill script changed. Review the new version before running it.');
  const launch = localExtensionLaunch(interpreters[path.extname(script)], [], root, false);
  try {
    const staged = path.join(launch.environment.TMPDIR, path.basename(file));
    fs.writeFileSync(staged, bytes, { flag: 'wx', mode: 0o600 });
    const output = await run(launch.command, [...launch.args, staged, ...args], {
      cwd: root, env: { PATH: process.env.PATH, ...launch.environment },
      encoding: 'utf8', timeout: 15_000, maxBuffer: 128 * 1024, signal,
    });
    return redactSecrets(output.stdout);
  } catch (error) {
    throw new Error('The skill script failed in its read-only, offline sandbox.', { cause: error });
  } finally { launch.cleanup(); }
}
