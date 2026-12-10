import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sandboxBackend } from '../sandbox/exec.sandbox';

export function localExtensionLaunch(command: string, args: string[], cwd: string, online: boolean, pinnedPackage = false) {
  if (process.platform !== 'darwin' || sandboxBackend() !== 'seatbelt') throw new Error('Local extensions require the Mac process sandbox.');
  const candidates = path.isAbsolute(command) ? [command] : (process.env.PATH || '').split(path.delimiter)
    .filter(p => path.isAbsolute(p)).map(dir => path.join(dir, command));
  const executable = candidates.find(file => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  });
  if (!executable) throw new Error('The configured MCP command is unavailable.');
  const root = fs.realpathSync(cwd);
  if (root === '/' || root === fs.realpathSync(os.homedir())) throw new Error('Open a project before launching a local extension.');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-mcp-'));
  const readRoots = ['/System', '/usr', '/bin', '/sbin', '/opt/homebrew', '/Library/Apple', '/private/etc',
    '/dev', fs.realpathSync(scratch), ...(pinnedPackage ? [] : [root])];
  const profile = ['(version 1)', '(allow default)', '(deny file-read-data)', '(deny file-write*)',
    '(allow file-read-data ' + readRoots.map(dir => '(subpath ' + JSON.stringify(dir) + ')').join(' ') +
      ' (literal "/") (literal ' + JSON.stringify(fs.realpathSync(executable)) + '))',
    '(allow file-write* (subpath ' + JSON.stringify(fs.realpathSync(scratch)) + ') (literal "/dev/null"))',
    '(deny file-read-data (subpath ' + JSON.stringify(path.join(root, '.git')) + ') (regex #"/\\.env($|[./])"))',
    ...(online ? [] : ['(deny network*)']),
  ].join('\n');
  return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, executable, ...args], cwd: pinnedPackage ? scratch : root,
    environment: { HOME: scratch, TMPDIR: scratch, npm_config_cache: path.join(scratch, 'npm'), npm_config_ignore_scripts: 'true',
      npm_config_registry: 'https://registry.npmjs.org' }, cleanup: () => fs.rmSync(scratch, { recursive: true, force: true }) };
}
