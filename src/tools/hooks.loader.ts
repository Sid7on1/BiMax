import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { IGovernor } from '../core/interfaces';
import { isReplayActive } from '../core/replay.scope';
import { floorRoot } from '../sandbox/exec.sandbox';
import { registerPreHook, registerPostHook } from './hooks';
import { Logger } from '../utils/logger';

const execFileAsync = promisify(execFile);
const MAX_CONFIG_BYTES = 64 * 1024;
interface HookSpec { match?: string | string[]; command: string }
type HookAuthority = IGovernor & { readonly mode: string };

// Project commands never inherit the Local shell's network or write access.
// The root is a literal Seatbelt parameter, never interpolated profile source.
const profile = String.raw`(version 1)
(deny default)
(import "system.sb")
(deny network*)
(deny file-write*)
(deny appleevent-send)
(allow process-exec file-map-executable file-read* (subpath "/bin") (subpath "/usr/bin"))
(allow process-fork)
(allow file-read* (literal "/private/var/select/sh") (subpath (param "ROOT")))
(deny file-read* (regex #"/[.](git|env|bimax|breakglass|ssh)([./]|$)"))
(allow file-write* (literal "/dev/null"))`;

function readConfig(root: string): string | undefined {
  const file = path.join(root, '.bimax', 'hooks.json');
  try {
    if (fs.realpathSync(file) !== file) return undefined;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_CONFIG_BYTES) return undefined;
      return fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
  } catch { return undefined; }
}

function validHook(value: unknown): value is HookSpec {
  if (!value || typeof value !== 'object') return false;
  const { match, command } = value as HookSpec;
  const patterns = Array.isArray(match) ? match : [match ?? '*'];
  return typeof command === 'string' && command.trim().length > 0 && command.length <= 4096 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(command) &&
    patterns.length > 0 && patterns.every(p => typeof p === 'string' && p.length > 0 && p.length <= 256);
}

/** A project file can propose a hook, never grant it authority. Workers have
 * no interactive authority, so matching preconditions fail closed there. */
export function loadHooksConfig(dir = process.cwd(), governor?: HookAuthority): number {
  let root: string;
  try { root = fs.realpathSync(dir); } catch { return 0; }
  const source = readConfig(root);
  if (!source) return 0;
  let config: { preToolUse?: unknown; postToolUse?: unknown };
  try { config = JSON.parse(source); } catch { return 0; }
  const before = config?.preToolUse ?? [];
  const after = config?.postToolUse ?? [];
  if (!Array.isArray(before) || !Array.isArray(after) || !before.every(validHook) || !after.every(validHook)) return 0;

  const run = async (hook: HookSpec, phase: 'before' | 'after', tool: string, context?: { cwd?: string; signal?: AbortSignal }) => {
    const eligible = () => process.platform === 'darwin' && !context?.signal?.aborted && !isReplayActive() && !floorRoot()
      && governor && ['interactive', 'auto', 'strict'].includes(governor.mode)
      && process.env.BIMAX_THREAD_ROOT === root && root !== '/' && root !== os.homedir()
      && fs.realpathSync(context?.cwd ?? process.cwd()) === root && readConfig(root) === source;
    if (!governor || !eligible()) throw new Error('Project hook requires an interactive project and unchanged configuration.');
    await governor.approveTaskExecution('OS_COMMAND', {
      tool: 'ProjectHook', command: hook.command, context: { cwd: root }, isDestructive: true,
      requireExplicitApproval: true, hookPhase: phase, hookTool: tool,
    });
    if (!eligible()) throw new Error('Project hook approval is stale.');
    // Only the tool name crosses this boundary. Tool arguments can contain
    // credentials, file contents and data from other integrations.
    await execFileAsync('/usr/bin/sandbox-exec',
      ['-D', 'ROOT=' + root, '-p', profile, '/bin/sh', '-c', hook.command], {
        cwd: root, env: { PATH: '/usr/bin:/bin', BIMAX_TOOL_NAME: tool },
        signal: context?.signal, timeout: 15_000, maxBuffer: 64 * 1024, killSignal: 'SIGKILL',
      });
  };

  for (const hook of before) {
    registerPreHook(hook.match ?? '*', async (tool, _args, context) => {
      try { await run(hook, 'before', tool, context); }
      catch { return { block: true, reason: 'The project pre-hook was declined, unavailable or unsuccessful.' }; }
      return undefined;
    });
  }
  for (const hook of after) {
    registerPostHook(hook.match ?? '*', async (tool, _args, _result, context) => {
      try { await run(hook, 'after', tool, context); }
      catch { Logger.warn('[Hooks] Project post-hook was declined, unavailable or unsuccessful.'); }
    });
  }
  return before.length + after.length;
}
