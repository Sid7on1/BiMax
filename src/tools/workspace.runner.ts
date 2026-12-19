import { lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ShellCheck } from './shell.checks';

// Node resolves the entry script from cwd, even if the runner has its
// own --root. Only stat paths named by this failed invocation. No search
// outside the project, package loading, rewritten commands or retries.
export function workspaceRunner(cwd: string, checks: readonly ShellCheck[] | undefined, output: string): string | undefined {
  if (!checks?.length || !output.includes('Cannot find module')) return undefined;
  for (const { command, exitCode } of checks) {
    if (!exitCode) continue;
    const entry = /^node (?:\.\/)?(node_modules\/[\w./-]+) /.exec(command)?.[1];
    if (!entry || entry.split('/').some(p => !p || p === '..' || p === '.')) continue;
    const root = / --root[ =](?:\.\/)?([\w./-]+)(?: |$)/.exec(command)?.[1] ??
      / --config[ =](?:\.\/)?([\w./-]+)\/[\w.-]+(?: |$)/.exec(command)?.[1];
    if (!root || root.length > 240 || !output.includes("Cannot find module '" + resolve(cwd, entry) + "'")) continue;
    const parts = root.replace(/\/$/, '').split('/');
    if (parts.length > 12 || parts.some(p => !p || p.startsWith('.') || p === 'node_modules')) continue;
    try {
      const base = realpathSync(cwd);
      const regular = (file: string) => {
        let current = base;
        for (const part of [...parts, ...file.split('/')]) {
          current = join(current, part);
          if (lstatSync(current).isSymbolicLink()) return false;
        }
        return lstatSync(current).isFile();
      };
      if (regular('package.json') && regular(entry))
        return 'Node failed to load ' + entry + ' from the working directory. Found ' +
          parts.join('/') + '/' + entry + ' in the target package. That copy was not run by this invocation.';
    } catch { /* unavailable or unconfirmed, leave the original error alone */ }
  }
  return undefined;
}
