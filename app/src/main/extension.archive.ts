import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { entriesSync } from 'tar-v8';

const exec = promisify(execFile);
const sha = /^[a-f0-9]{40}$/;
const allowedRepo = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const limit = 16 * 1024 * 1024;

export async function publicSkillRevision(repo: string): Promise<string> {
  if (!allowedRepo.test(repo)) throw new Error('Invalid public skill repository.');
  const git = ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git'].find(existsSync);
  if (!git) throw new Error('Install Git or retry the GitHub API later.');
  const response = await exec(git, ['-c', 'http.followRedirects=false', '-c', 'credential.helper=',
    'ls-remote', '--', 'https://github.com/' + repo + '.git', 'HEAD'], {
    env: { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8', timeout: 12_000, maxBuffer: 8192,
  });
  const revision = response.stdout.trim().split(/\s+/)[0];
  if (!sha.test(revision)) throw new Error('Could not verify the public skill revision.');
  return revision;
}

export async function skillArchive(repo: string, revision: string, fetcher: typeof fetch): Promise<Buffer> {
  if (!allowedRepo.test(repo) || !sha.test(revision)) throw new Error('Invalid public skill source.');
  const signal = AbortSignal.timeout(15_000);
  const archiveUrl = 'https://github.com/' + repo + '/archive/' + revision + '.tar.gz';
  let response = await fetcher(archiveUrl, { signal, redirect: 'manual' });
  if (response.status === 302 || response.status === 307) {
    const destination = new URL(response.headers.get('location') ?? '', archiveUrl);
    if (destination.origin !== 'https://codeload.github.com' || destination.username || destination.password) {
      throw new Error('GitHub returned an unsupported archive destination.');
    }
    await response.body?.cancel();
    response = await fetcher(destination.href, { signal, redirect: 'error' });
  }
  if (!response.ok || !response.body) throw new Error('Could not download the pinned GitHub archive.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('The skill archive exceeds the download limit.');
      chunks.push(value);
    }
    return gunzipSync(Buffer.concat(chunks), { maxOutputLength: 32 * 1024 * 1024 });
  } finally { await reader.cancel().catch(() => {}); }
}

export function archiveSkillFiles(archive: Buffer, selected?: string): Map<string, Buffer> {
  const output = new Map<string, Buffer>();
  const prefix = selected?.slice(0, -'SKILL.md'.length) ?? '';
  let total = 0;
  for (const entry of entriesSync(archive, { strict: true })) {
    const relative = entry.path.slice(entry.path.indexOf('/') + 1);
    if (entry.type === 'Directory' || !relative.startsWith(prefix)) continue;
    const key = relative.slice(prefix.length);
    if (!selected && !/(?:^|\/)SKILL\.md$/.test(key)) continue;
    if (key.length > 240 || key.split('/').some(part => !/^[\w @()+,.-]+$/.test(part) || part.startsWith('.'))) {
      if (!selected) continue;
      throw new Error('The skill archive contains an unsupported path.');
    }
    if (entry.type !== 'File' || output.has(key) || output.size >= (selected ? 80 : 320)
      || entry.size > 512 * 1024 || total + entry.size > 3 * 1024 * 1024) {
      throw new Error('The skill archive contains unsupported links or file sizes.');
    }
    total += entry.size;
    output.set(key, Buffer.from(entry.bytes()));
  }
  return output;
}
