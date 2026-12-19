import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const git = promisify(execFile);

// Path-only rows, line/word/byte counts, and short Git status rows.
// Anchor the entire row. Never salvage a relative suffix from an external
// path. Counts and status letters are navigation, not evidence of state.
export function listingPaths(text: string): string[] {
  const paths: string[] = [];
  for (const row of text.split('\n', 4096)) {
    if (row.length > 320) continue;
    const value = row
      .replace(/^\s*\d{1,15}(?:[ \t]+\d{1,15}){0,2}[ \t]+(?=\S)/, '')
      .replace(/^(?:[ MADTU][ MADTU]|\?\?) (?=\S)/, '');
    const file = value.replace(/^\.\//, '').trimEnd();
    if (
      file.length > 240 ||
      !/^(?:\.[\w-]+\/)?[\p{L}\p{N}_@][\p{L}\p{N}_@./[\] +()-]*\.[\w-]+$/u.test(file) ||
      file
        .split('/')
        .some(
          (part, index) =>
            !part ||
            part === 'node_modules' ||
            (part.startsWith('.') && (index !== 0 || part.toLowerCase() === '.git' || !/\.ya?ml$|\.toml$/i.test(file))),
        )
    )
      continue;
    paths.push(file);
    if (paths.length === 512) break;
  }
  return paths.length > 1 ? paths : [];
}

// Compare only names already returned by a tool. A directory entry, a
// missing index hit and a clean status are all insufficient tracking proof.
export async function gitInventory(cwd: string, files: ReadonlySet<string>, signal?: AbortSignal) {
  const names: string[] = [];
  let remaining = 24_000;
  for (const file of files) {
    remaining -= Buffer.byteLength(file) + 1;
    if (remaining < 0 || names.length === 512) break;
    names.push(file);
  }
  if (!names.length || signal?.aborted) return undefined;
  const read = async (...args: string[]) => {
    const { stdout } = await git(
      'git',
      [
        '--no-pager',
        '--literal-pathspecs',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        ...args,
        '--',
        ...names,
      ],
      {
        cwd,
        signal,
        timeout: 800,
        maxBuffer: 512 * 1024,
        windowsHide: true,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SystemRoot: process.env.SystemRoot,
          GIT_OPTIONAL_LOCKS: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '',
        },
      },
    );
    return new Set(stdout.split('\0').filter(Boolean));
  };
  try {
    const [status, ignored, head] = await Promise.all([
      read('ls-files', '-t', '--stage', '--cached', '--others', '--exclude-standard', '-z'),
      read('ls-files', '--others', '--ignored', '--exclude-standard', '-z'),
      read('ls-tree', '-r', '-z', 'HEAD').catch(() => undefined),
    ]);
    if (signal?.aborted) return undefined;
    const index = new Set<string>();
    const blobs = new Map<string, string>();
    for (const row of status) {
      const entry = /^. (\d+) ([a-f0-9]+) (\d)\t(.+)$/.exec(row);
      if (!entry) continue;
      index.add(entry[4]);
      if (entry[1].startsWith('100') && entry[3] === '0') blobs.set(entry[4], entry[2]);
    }
    const committed =
      head &&
      new Map(
        [...head].map((row) => {
          const [header, file] = row.split('\t');
          return [file, header.split(' ')[2]] as const;
        }),
      );
    const tracked = names.filter((file) => index.has(file));
    const outside = names.filter((file) => !index.has(file) && (ignored.has(file) || status.has('? ' + file)));
    const ignoredUntracked = outside.filter((file) => ignored.has(file));
    // Keep complete counts even when the list of example names is capped.
    const untracked = outside.filter((file) => !ignored.has(file));
    const indexOnly = committed && tracked.filter((file) => !committed.has(file));
    const headOnly = committed && outside.filter((file) => committed.has(file));
    let budget = 3200;
    const examples = (paths: string[]) =>
      paths.filter((file) => {
        if (file.length + 4 > budget) return false;
        budget -= file.length + 4;
        return true;
      });
    return {
      blobs,
      summary: {
        scope:
          'Partial path listing only. Repository totals and working tree cleanliness are unknown. Examples may be partial. Modified paths alone show neither the actual changes nor the cause of a diagnostic.',
        sharedBasenamesOnly: matchingPaths(tracked),
        pathsWithKnownGitStatus: tracked.length + outside.length,
        pathsWithUnknownGitStatus: names.length - tracked.length - outside.length,
        trackedInIndex: tracked.length,
        headAvailable: !!head,
        ignoredUntrackedCount: ignoredUntracked.length,
        otherUntrackedCount: untracked.length,
        trackedConfiguration: examples(tracked.filter((file) => /\.(ya?ml|toml)$/i.test(file)).slice(0, 12)),
        stagedContentChanges:
          committed &&
          examples(
            tracked.filter((file) => blobs.has(file) && committed.has(file) && blobs.get(file) !== committed.get(file)),
          ),
        indexOnly: indexOnly && examples(indexOnly),
        headOnly: headOnly && examples(headOnly),
        ignoredUntracked: examples(ignoredUntracked),
        untracked: examples(untracked),
      },
    };
  } catch {
    return undefined;
  } // Missing Git, limits or errors leave tracking unknown.
}

// Compare names only within each observed pair. Omitting a name here
// says nothing about unlisted files or the contents of either implementation.
export function matchingPaths(files: string[]) {
  const byDir = new Map<string, Set<string>>();
  for (const file of files) {
    const i = file.lastIndexOf('/');
    if (i < 0 || !/\.[\w]+$/.test(file)) continue;
    const dir = file.slice(0, i);
    const names = byDir.get(dir) ?? new Set<string>();
    names.add(file.slice(i + 1));
    byDir.set(dir, names);
  }
  const groups = [...byDir].filter(([,names]) => names.size > 1);
  if (groups.length > 128) return [];
  const pairs: { directories: string[]; sharedNames: string[] }[] = [];
  for (const [i, [a, names]] of groups.entries()) {
    for (let j = i + 1; j < groups.length; j++) {
      const [b, other] = groups[j];
      const sharedNames = [...names].filter(name => other.has(name));
      if (sharedNames.length > 1 && sharedNames.length <= 32)
        pairs.push({directories: [a,b], sharedNames});
    }
  }
  let room = 1800;
  return pairs.sort((a,b) => b.sharedNames.length - a.sharedNames.length).filter(pair => {
    const cost = JSON.stringify(pair).length;
    if (cost > room) return false;
    room -= cost;
    return true;
  });
}

// Preserve the exact order of a path-only listing, including duplicates.
// Only factor adjacent directory prefixes. Never invent cross-directory
// siblings, trim status fields, or parse arbitrary output as a tree.
export function groupedListing(stdout: string): string | undefined {
  if (stdout.length < 1200 || stdout.length > 128_000) return undefined;
  if (!stdout.includes('/')) return undefined;
  const rows = stdout.replace(/\n$/, '').split('\n');
  if (rows.length > 2048) return undefined;
  const groups: [string, string[]][] = [];
  for (const row of rows) {
    if (row.length > 320 || !/^(?:\.\/)?[\p{L}\p{N}_.@+[\]-]+(?:\/[\p{L}\p{N}_.@+[\]-]+)*$/u.test(row) ||
        row.split('/').includes('..')) return undefined;
    const offset = row.lastIndexOf('/') + 1;
    const dir = row.slice(0, offset);
    const prior = groups.at(-1);
    if (prior && prior[0] === dir) prior[1].push(row.slice(offset));
    else groups.push([dir, [row.slice(offset)]]);
  }
  const packed = '[Observed paths grouped by directory. Names belong only to the directory on their row.]\n' +
    groups.map(([dir, files]) => dir + '  ' + files.join(' ')).join('\n');
  return packed.length < stdout.length * 0.85 ? packed : undefined;
}
