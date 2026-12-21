import { spawn, type SpawnOptions } from 'node:child_process';
import { desktopJobs } from '../engine/job.client';

// A detached process group survives Worker.terminate(). Keep a pipe open
// from that worker alone. EOF means the owner vanished, even if the whole
// app died. The helper can signal only its own group, never a supplied PID.
// Keep stdin private and pass stdout, stderr and the optional trace FD
// through unchanged. The approved sandbox binary still receives its argv.
const OWNER = `
const { spawn } = require('node:child_process');
const [trace, bin, ...args] = process.argv.slice(1);
delete process.env.ELECTRON_RUN_AS_NODE;
let closing = false;
function close() {
  if (closing) return;
  closing = true;
  process.kill(-process.pid, 'SIGTERM');
  setTimeout(() => process.kill(-process.pid, 'SIGKILL'), 1000);
}
process.on('SIGTERM', close);
process.stdin.once('end', close).once('error', close).resume();
const child = spawn(bin, args, { stdio: ['ignore', 1, 2, ...(trace === '1' ? [3] : [])] });
child.once('error', () => process.exit(126));
child.once('exit', (code, signal) => {
  if (closing) {
    process.kill(-process.pid, 'SIGKILL');
    return;
  }
  if (signal) process.kill(process.pid, 'SIGKILL');
  else process.exit(code);
});
`;

export function spawnCommand(bin: string, args: string[], options: SpawnOptions) {
  if (!desktopJobs || process.platform === 'win32') return spawn(bin, args, options);
  if (!options.detached || !Array.isArray(options.stdio)) throw new Error('Command requires a private process group.');
  const trace = options.stdio.length > 3;
  const env: NodeJS.ProcessEnv = { ...options.env, ELECTRON_RUN_AS_NODE: '1' };
  // No runtime customization before sandbox entry.
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  return spawn(process.execPath, ['-e', OWNER, '--', trace ? '1' : '0', bin, ...args], {
    ...options, env, stdio: ['pipe', 'pipe', 'pipe', ...(trace ? ['pipe' as const] : [])],
  });
}
