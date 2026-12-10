import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyWelcomeSample } from '../main/welcome.sample';

let profile: string;

beforeEach(async () => { profile = await mkdtemp(path.join(os.tmpdir(), 'bimax-welcome-')); });
afterEach(async () => { await rm(profile, { recursive: true, force: true }); });

test('the saved sample proof comes from two real checks in app-owned data', async () => {
  const receipt = await verifyWelcomeSample(profile);
  expect(path.dirname(receipt.root)).toMatch(/\/welcome-samples$/);
  expect(receipt.checks).toBe(2);
  expect(execFileSync('/bin/sh', ['./verify.sh'], { cwd: receipt.root, encoding: 'utf8' })).toBe('2 checks passed\n');
  await writeFile(path.join(receipt.root, 'invoice.sh'), 'invoice_total() { printf "1\\n"; }\n');
  expect(() => execFileSync('/bin/sh', ['./verify.sh'], { cwd: receipt.root, stdio: 'pipe' })).toThrow();
});

test('the sample will not write through a redirected project directory', async () => {
  const other = path.join(profile, 'other');
  await mkdir(other);
  await symlink(other, path.join(profile, 'welcome-samples'));
  await expect(verifyWelcomeSample(profile)).rejects.toThrow('inside Bimax');
});
