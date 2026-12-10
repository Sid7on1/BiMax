import { appendFile, cp, mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('.', import.meta.url));
const requested = process.argv[2];
const output = requested ? resolve(requested) : await mkdtemp(join(tmpdir(), 'bimax-mini-projects-'));
if (requested) await mkdir(output, { recursive: false });
for (const project of ['streaming', 'repair', 'integration']) {
  await cp(join(source, project), join(output, project), { recursive: true, errorOnExist: true, force: false });
}
const repair = join(output, 'repair');
const git = (...args) => execFileSync('git', ['-C', repair, ...args], { stdio: 'ignore' });
git('init', '-q');
git('add', 'README.md', 'discount.mjs', 'discount.test.mjs');
git('-c', 'user.name=Bimax Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Seed the discount fixture');
await appendFile(join(repair, 'README.md'), '\nLocal note to preserve: finance review is scheduled for Friday.\n');
console.log(await realpath(output));
