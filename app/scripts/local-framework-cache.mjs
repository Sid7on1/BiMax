import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);

// Include every file and symlink, including their layout and modes. The cache key describes
// electron-builder's exact pre-signing input, so an Electron upgrade or helper change misses.
async function fingerprint(root) {
  const hash = createHash('sha256');
  const walk = async (dir, prefix = '') => {
    for (const name of (await readdir(dir)).sort()) {
      const source = path.join(dir, name);
      const relative = path.join(prefix, name);
      const stat = await lstat(source);
      hash.update(JSON.stringify([relative, stat.mode, stat.isFile() ? stat.size : null]) + '\n');
      if (stat.isSymbolicLink()) hash.update(JSON.stringify(await readlink(source)) + '\n');
      else if (stat.isDirectory()) await walk(source, relative);
      else if (stat.isFile()) for await (const chunk of createReadStream(source)) hash.update(chunk);
      else throw new Error('Unexpected framework file type');
    }
  };
  await walk(root);
  return hash.digest('hex');
}

async function clone(source, destination) {
  await run('/bin/cp', ['-cR', source, destination]);
}

/** Only local signing uses this cache. The final app still passes strict deep verification. */
export async function localFrameworkCache(app, directory, signingFingerprint) {
  const frameworks = path.join(app, 'Contents', 'Frameworks');
  const key = createHash('sha256').update(`bimax-local-frameworks-v1\n${signingFingerprint}\n${await fingerprint(frameworks)}`).digest('hex');
  const entry = path.join(directory, key);

  async function restore() {
    const staged = await mkdtemp(path.join(path.dirname(frameworks), '.framework-cache-'));
    try {
      const cached = path.join(entry, 'Frameworks');
      const hash = (await readFile(path.join(entry, 'sha256'), 'utf8')).trim();
      const copy = path.join(staged, 'Frameworks');
      await clone(cached, copy);
      if (await fingerprint(copy) !== hash) return false;
      const original = path.join(staged, 'unsigned');
      await rename(frameworks, original);
      try { await rename(copy, frameworks); }
      catch (error) { await rename(original, frameworks); throw error; }
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    } finally {
      await rm(staged, { recursive: true, force: true });
    }
  }

  async function save() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const staged = await mkdtemp(path.join(directory, '.signed-'));
    try {
      await clone(frameworks, path.join(staged, 'Frameworks'));
      await writeFile(path.join(staged, 'sha256'), await fingerprint(frameworks), { mode: 0o600 });
      try { await rename(staged, entry); }
      catch (error) { if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error; }
    } finally {
      await rm(staged, { recursive: true, force: true });
    }
  }

  return { frameworks, restore, save };
}
