import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WelcomeSample } from '../shared/welcome';

const run = promisify(execFile);
const source = 'invoice_total() { printf "%s\\n" "$(( $1 * $2 ))"; }\n';
const check = `set -eu
. ./invoice.sh
test "$(invoice_total 4 3)" = 12
test "$(invoice_total 8 0)" = 0
printf '2 checks passed\\n'
`;

export async function verifyWelcomeSample(userData: string): Promise<WelcomeSample> {
  const parent = path.join(await realpath(userData), 'welcome-samples');
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (await realpath(parent) !== parent) throw new Error('The sample folder must be inside Bimax’s app data.');
  const root = await mkdtemp(path.join(parent, 'invoice-'));
  await Promise.all([
    writeFile(path.join(root, 'invoice.sh'), source, { flag: 'wx', mode: 0o600 }),
    writeFile(path.join(root, 'verify.sh'), check, { flag: 'wx', mode: 0o600 }),
    writeFile(path.join(root, 'README.md'), '# Invoice sample\n\nRun `/bin/sh ./verify.sh` to test a regular invoice and a zero-quantity invoice.\n',
      { flag: 'wx', mode: 0o600 }),
  ]);
  const { stdout } = await run('/bin/sh', ['./verify.sh'], {
    cwd: root, timeout: 3000, maxBuffer: 4096, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
  });
  if (stdout !== '2 checks passed\n') throw new Error('The sample did not produce the expected verification result.');
  return { root, passedAt: Date.now(), checks: 2 };
}
