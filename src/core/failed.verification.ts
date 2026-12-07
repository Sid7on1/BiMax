import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { checkpointVerificationCommand } from './run.verification';

const git = promisify(execFile);

// Observe project files, including dirty and untracked inputs. Bound filesystem work on
// large checkouts. An incomplete observation leaves the check eligible to run again.
async function projectStamp(cwd: string): Promise<string | undefined> {
  try {
    const options = { cwd, timeout: 1500, maxBuffer: 256 * 1024 };
    const root = (await git('git', ['rev-parse', '--show-toplevel'], options)).stdout.trimEnd();
    const listing = await git('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard',
      '--exclude=/.bimax/', '--exclude=/.breakglass/'], { ...options, cwd: root });
    const files = listing.stdout.split('\0').filter(Boolean);
    if (!files.length || files.length > 4096) return undefined;
    const hash = createHash('sha256');
    for (let i = 0; i < files.length; i += 64) {
      const group = files.slice(i, i + 64);
      const stamps = await Promise.all(group.map(async file => {
        try {
          const stat = await lstat(path.join(root, file), { bigint: true });
          if (!stat.isFile()) throw new Error('Unobserved file type');
          return [file, stat.ino, stat.size, stat.ctimeNs].map(String);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [file, 'missing'];
          throw error;
        }
      }));
      hash.update(JSON.stringify(stamps));
    }
    return hash.digest('hex');
  } catch { return undefined; }
}

export class FailedVerificationCache {
  private readonly failures = new Map<string, { stamp: string; exitCode: number; output: string }>();

  async inspect(command: string, cwd: string) {
    if (!checkpointVerificationCommand(command)) return undefined;
    const stamp = await projectStamp(cwd);
    if (!stamp) return undefined;
    const key = JSON.stringify([cwd, command.trim()]);
    const previous = this.failures.get(key);
    return { key, stamp, failure: previous?.stamp === stamp ? previous : undefined };
  }

  record(check: Awaited<ReturnType<FailedVerificationCache['inspect']>>, exitCode: number | undefined, output: string) {
    if (!check) return;
    if (exitCode !== undefined && exitCode > 0) {
      this.failures.set(check.key, { stamp: check.stamp, exitCode, output: output.slice(-2048) });
    } else this.failures.delete(check.key);
  }
}
