import { realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * Is one shell command safe to run CONCURRENTLY with its sibling tool calls in the same turn?
 *
 * deepseek-harness classifies concurrency per CALL rather than per tool
 * (`isConcurrencySafe(args)` in `packages/core/tools/src/schema.ts`), and BashTool is the tool that
 * proves why: as a whole it is a barrier, but a turn of `git status`, `rg TODO`, `wc -l src/*.ts`
 * is three read-only lookups that have no reason to run one after another.
 *
 * The bar here is deliberately much higher than "probably harmless". Getting this wrong does not
 * mean a slow turn, it means two mutations racing, so every ambiguity resolves to EXCLUSIVE:
 * an unrecognized binary, any redirect, any command substitution, any separator that could chain a
 * second command, any flag that turns a reader into a writer. A false "exclusive" costs a few
 * hundred milliseconds; a false "parallel" corrupts the workspace.
 */

/** Binaries that only read. Anything absent from this set makes the command exclusive. */
const READ_ONLY_BINARIES = new Set<string>([
  'ls', 'cat', 'head', 'tail', 'wc', 'nl', 'file', 'stat', 'du', 'df', 'pwd',
  'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack',
  'sort', 'uniq', 'cut', 'tr', 'column', 'rev', 'fold', 'comm', 'diff', 'cmp',
  'basename', 'dirname', 'realpath', 'readlink', 'which', 'type', 'command',
  'echo', 'printf', 'date', 'env', 'printenv', 'uname', 'hostname', 'whoami', 'id',
  'jq', 'yq', 'true', 'false', 'seq', 'expr', 'tee',
  'find', 'sed', 'git', 'node', 'python3', 'npm', 'npx', 'pnpm', 'yarn',
]);

/**
 * Binaries in the set above that are read-only ONLY for some arguments. Each entry returns whether
 * THIS invocation is read-only; the guard treats a missing entry as unconditionally read-only and
 * anything not in {@link READ_ONLY_BINARIES} as exclusive regardless.
 */
const CONDITIONAL: Record<string, (args: string[]) => boolean> = {
  // `-i` edits in place; `w`/`W` commands write files from inside the script.
  sed: args => !args.some(a => a === '-i' || a.startsWith('-i') || /(^|;)\s*[wW]\s/.test(a)),
  // Allow literal predicates only. Quoting fragments, escapes and expansion
  // can change a flag after tokenization, including into a mutating action.
  find: args => args.every(a => a.startsWith('-')
    ? /^-(?:type|name|iname|path|ipath|prune|o|or|a|and|not|print0?|depth|maxdepth|mindepth)$/.test(a)
    : a === '\\(' || a === '\\)' || !/['"\\$`]/.test(a)),
  // `tee` writes by definition; it is only in the list so `| tee` reads as a known binary, and it
  // is never read-only.
  tee: () => false,
  // Only the reporting subcommands. Everything else (commit, checkout, fetch, gc, …) mutates the
  // repository or the index, and two of those racing is exactly the corruption to avoid.
  git: args => {
    const sub = args.find(a => !a.startsWith('-'));
    return sub !== undefined && ['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files',
      'ls-tree', 'blame', 'describe', 'shortlog', 'cat-file', 'symbolic-ref'].includes(sub);
  },
  // Only the version/inspection verbs; anything that resolves or installs touches node_modules.
  node: args => args.every(a => a === '--version' || a === '-v'),
  python3: args => args.every(a => a === '--version' || a === '-V'),
  npm: args => args.length > 0 && ['ls', 'list', 'view', 'info', 'outdated', 'config', 'root', 'bin', 'why'].includes(args[0]),
  pnpm: args => args.length > 0 && ['ls', 'list', 'view', 'info', 'outdated', 'why', 'root'].includes(args[0]),
  yarn: args => args.length > 0 && ['list', 'info', 'why'].includes(args[0]),
  // `npx` runs an arbitrary package. There is no read-only form worth guessing at.
  npx: () => false,
};

/** Shell metacharacters that can chain, redirect, background, or substitute another command. */
const UNSAFE_SHELL = /[;&<>`\n\r]|\$\(|\$\{|\|\||&&|>>/;

/**
 * Split a pipeline on `|`, ignoring `|` inside single or double quotes. Returns null when the
 * quoting is unbalanced, which is itself a reason to refuse.
 */
function splitPipeline(command: string, inspectList = false, offline = false): string[] | null {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === '\\' && quote === '"') { current += c + (command[++i] ?? ''); continue; }
      if (c === quote) quote = null;
      current += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; current += c; continue; }
    if (inspectList && c === '\\') {
      if (!offline || !['(', ')'].includes(command[i + 1])) return null;
      current += c + command[++i];
      continue;
    }
    if (c === '|' || (inspectList && (c === ';' || (c === '&' && command[i + 1] === '&')))) {
      if (c === '&' || (offline && c === '|' && command[i + 1] === '|')) i++;
      segments.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  if (quote) return null;
  segments.push(current);
  return segments;
}

/** A pipeline (or || fallback) can report success even if the check itself failed. */
export function hasUncertainPipelineExit(command: string): boolean {
  return command.includes('|') && splitPipeline(command)?.length !== 1;
}

/** Naive whitespace tokenization, with surrounding quotes stripped from each token. */
function tokenize(segment: string): string[] {
  const tokens = segment.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  return tokens.map(t => t.replace(/^["']|["']$/g, ''));
}

/**
 * Whether `command` may overlap with sibling tool calls. Fail-closed on every ambiguity.
 *
 * Note this is a CONCURRENCY question, not a permission one: the Governor, the sandbox, and the
 * task guard all still run for the call. Answering `true` only means the call does not need to
 * hold the turn's barrier.
 */
export function isReadOnlyShellCommand(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  const trimmed = command.trim();
  // An empty command does nothing, but it also has nothing to gain from overlapping.
  if (!trimmed || trimmed.length > 2000) return false;
  // One `|`-only pipeline of readers. Redirects, chains, substitutions and backgrounding are out:
  // `echo x > f` and `a && rm -rf b` both begin with a binary from the read-only set.
  if (UNSAFE_SHELL.test(trimmed)) return false;

  const segments = splitPipeline(trimmed);
  if (!segments || segments.length === 0) return false;

  for (const segment of segments) {
    const tokens = tokenize(segment);
    // An unquoted glob may expand to an action flag from a project filename.
    if (tokens[0]?.split('/').pop() === 'find' && /[*?[{]/.test(segment.replace(/'[^']*'|"[^"]*"/g, ''))) return false;
    if (tokens.length === 0) return false;
    // `VAR=x cmd` assigns into the command's environment; the assignment itself is harmless, but
    // it is not worth the parse, so it stays exclusive.
    let binary = tokens[0];
    if (binary.includes('=')) return false;
    // A path-qualified binary (`/bin/ls`, `./script.sh`) is judged by its basename only when it is
    // an absolute system path; a relative one is a project script we know nothing about.
    if (binary.startsWith('./') || binary.startsWith('../')) return false;
    if (binary.includes('/')) binary = binary.slice(binary.lastIndexOf('/') + 1);
    if (!READ_ONLY_BINARIES.has(binary)) return false;
    const check = CONDITIONAL[binary];
    if (check && !check(tokens.slice(1))) return false;
  }
  return true;
}


/** Stricter permission question: concurrency classification alone cannot waive an approval. */
export function isApprovalReadOnlyShellCommand(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  if (!isReadOnlyShellCommand(command)) return isInspectionList(command);
  return splitPipeline(command)!.every(segment => {
    const [program, ...args] = tokenize(segment);
    // A project can put an arbitrary executable at /tmp/ls; never approve it by basename.
    if (program.includes('/') && !/^\/(?:usr\/)?bin\/[^/]+$/.test(program)) return false;
    const binary = program.split('/').pop()!;
    if (['env', 'hostname'].includes(binary)) return args.length === 0;
    if (binary === 'command') return args.length > 1 && ['-v', '-V'].includes(args[0]);
    if (binary === 'date') return args.every(a => a.startsWith('+') || ['-u', '--utc', '--version', '--help'].includes(a));
    if (binary === 'sed') return args[0] === '-n' && /^\d+(?:,\d+|,\$)?p$/.test(args[1] || '') && args.slice(2).every(a => !a.startsWith('-'));
    if (binary === 'git') {
      const rest = args[0] === '--no-pager' ? args.slice(1) : args;
      return ['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'blame', 'describe', 'shortlog', 'cat-file'].includes(rest[0])
        && !rest.some(a => /^--(?:output|ext-diff|textconv|exec-path)(?:=|$)/.test(a));
    }
    if (binary === 'npm') return ['ls', 'list', 'root', 'bin', 'why'].includes(args[0]);
    if (binary === 'pnpm') return ['ls', 'list', 'why', 'root'].includes(args[0]);
    if (binary === 'yarn') return ['list', 'why'].includes(args[0]);
    if (binary === 'rg') return !args.some(a => /^--(?:pre|hostname-bin|pre-glob)(?:=|$)/.test(a));
    if (binary === 'file') return !args.some(a => a === '--compile' || /^-[^-]*C/.test(a));
    if (['sort', 'yq', 'uniq'].includes(binary)) return false; // output files/in-place forms need approval
    return true;
  });
}

// Keep compound auto-approval narrower than the single-command rules. In particular no Git,
// interpreters, hooks, cwd changes, expansions, or arbitrary redirections enter this path.
const LIST_READERS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'nl', 'pwd', 'grep', 'fgrep', 'egrep', 'echo']);

// A find action invokes a second program. Accept only a final, fixed argv
// over literal project paths and predicates. No shell glob can inject
// another action. The offline launcher pins both executables to system bins.
function countsOrPrintsFiles(simple: string): boolean {
  const match = /^find +(.+?) +-exec +(?:wc +-[clmw]+|cat) +\{\} +\+$/.exec(simple);
  if (!match) return false;
  const words = match[1].split(/ +/);
  let i = 0;
  while (i < words.length && /^(?:\.|[\w.][\w.@+-]*)(?:\/[\w.@+-]+)*\/?$/.test(words[i]) &&
         !words[i].split('/').includes('..')) i++;
  if (!i) return false;
  while (i < words.length) {
    const arg = words[i++];
    if (/^(?:\\[()]|-(?:o|or|a|and|not|prune))$/.test(arg)) continue;
    const value = words[i++];
    if (!value) return false;
    if (arg === '-type' && /^[fd]$/.test(value)) continue;
    if (/^-(?:maxdepth|mindepth)$/.test(arg) && /^\d+$/.test(value)) continue;
    if (/^-(?:i?name|i?path)$/.test(arg) &&
        /^(?:'[\w.*?/@+-]+'|"[\w.*?/@+-]+"|[\w./@+-]+)$/.test(value)) continue;
    return false;
  }
  return true;
}

// Bound literal file-list loops to the same offline readers as a pipeline.
// No glob expansion, computed command names, shell substitutions or writes.
// Validate every expanded body, but only ever launch the original command.
function offlineFileLoop(command: string): boolean {
  const loop = /^for +([a-z][a-z0-9_]*) +in +([^;\n]+)(?:;|\n)\s*do\s+([\s\S]+?)(?:;|\n)\s*done;?$/.exec(command);
  if (!loop || /[\\`]/.test(command)) return false;
  const [, name, list, body] = loop;
  const paths = list.trim().split(/ +/);
  if (paths.length > 32 || paths.some(file => !/^[\w.][\w./@+-]*$/.test(file) || file.split('/').includes('..'))) return false;
  const variable = new RegExp('\\$' + name + '(?![A-Za-z0-9_])', 'g');
  if (!body.includes('$') || /\$/.test(body.replace(variable, ''))) return false;
  // Keep the variable out of the program position, even when its current
  // values happen to be allowed program names.
  if (!/^(?:echo|find|ls|wc|grep|head|tail|cat|du|stat) /.test(body)
    || /[;|&\n]\s*["']?\$/.test(body) || /\bfor\b/.test(body)) return false;
  return paths.every(file => isOfflineInspection(body.replace(variable, file)));
}

/** Compound inspections only eligible for the OS-enforced offline sandbox.
 * Keep the unconfined approval and parallel execution classifiers unchanged. */
export function isOfflineInspection(command: string): boolean {
  // eslint-disable-next-line no-control-regex -- Reject ASCII controls except the line separators parsed below.
  if (command.length > 4096 || /[\x00-\x09\x0b-\x1f\x7f]|\\\n/.test(command)) return false;
  if (command.trim().startsWith('for ')) return offlineFileLoop(command.trim());
  const parts: string[] = [];
  for (const line of command.trim().split('\n')) {
    if (!line.trim()) continue;
    // A single trailing terminator does not add a command. An unmatched
    // quote, a doubled separator or an empty pipeline still fails closed.
    const segments = splitPipeline(line.trimEnd().replace(/;$/, ''), true, true);
    if (!segments || parts.length + segments.length > 32) return false;
    parts.push(...segments);
  }
  return parts.length > 0 && parts.every(segment => {
    const simple = segment.trim().replace(/ +2>(?: *\/dev\/null|&1)$/, '');
    // Only literal patterns may contain shell punctuation. Double quotes
    // still evaluate substitutions. Never rewrite the command we execute.
    const outside = simple.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, token => token.startsWith("'") ? "'literal'" : token);
    if (/[$\x60]/.test(outside) || /[#()]/.test(outside.replace(/"(?:[^"\\]|\\.)*"/g, '').replace(/\\[()]/g, ''))) return false;
    if (simple === 'whoami' || /^sleep +(?:[1-9]|[1-5]\d|60)$/.test(simple)) return true;
    // Literal repository reports only. No configuration arguments, aliases,
    // pathspecs, external diff programs or arbitrary revision expressions.
    if (/^git +(?:ls-files|log +--oneline(?: +-\d{1,3})?|branch +(?:-a|--show-current)|status +--short)$/.test(simple)) return true;
    if (/^echo +(?:"[\w =:.&-]*"|'[\w =:.&-]*')$/.test(simple)) return true;
    if (/^awk +'\{ *print *\}'$/.test(simple)) return true;
    if (countsOrPrintsFiles(simple)) return true;
    // Literal reporting and existence checks only, under the pinned offline
    // system PATH. No interpreter, config file, output argument or expansion.
    if (/^(?:test +-[efd] +[\w.][\w./@+-]*|(?:true|false))$/.test(simple)) return true;
    if (/^(?:du +(?:-[shkd]+ +)*[\w.][\w./@+-]*(?: +[\w.][\w./@+-]*)*|(?:basename|dirname) +[\w.][\w./@+-]*)$/.test(simple)) return true;
    if (/^sort(?: +-[fnru]+)* +-k *[1-9]\d?(?:,[1-9]\d?)?[nr]*(?: +-[fnru]+)*$/.test(simple)) return true;
    if (/^tr +-d +(?:' +'|" +")$/.test(simple)) return true;
    // Only literal, stdin-only removals. No flags, replacements, escapes,
    // file operands or additional sed actions (including e and w).
    if (/^sed +'s\|[a-zA-Z0-9_./*^$[\]-]+\|\|(?:;s\|[a-zA-Z0-9_./*^$[\]-]+\|\|)*'$/.test(simple)) return true;
    if (/^cut +-[cb] *[1-9]\d{0,5}-[1-9]\d{0,5}$/.test(simple)) return true;
    if (/^sed +'s\/[|,:._ -]\/\/g?'$/.test(simple)) return true;
    if (/^sort(?: +-[fnru]+)*$/.test(simple) || /^uniq(?: +-[cdu]+)*$/.test(simple)) return true;
    if (/^sed +-n +(?:'\d+(?:,\d+)?p(?:;\d+(?:,\d+)?p)*'|"\d+(?:,\d+)?p(?:;\d+(?:,\d+)?p)*"|\d+(?:,\d+)?p)(?: +[\w./][\w./@+-]*)*$/.test(simple)) return true;
    if (/^xargs +(?:-0 +)?wc +-[clmw]+$/.test(simple)) return true;
    // A literal arrow or comparison in a quoted search pattern is data.
    // Match the entire simple command after the expansion checks above.
    // No shell escapes outside the pattern, file options or redirections.
    if (/^grep(?: +-[hnriEFvclw]+)* +(?:'[^']*'|"(?:[^"\\]|\\.)*")(?: +--include=(?:"[\w.*?-]+"|'[\w.*?-]+'))*(?: +[\w./][\w./@+-]*)*$/.test(simple)) return true;
    if (!isReadOnlyShellCommand(simple)) return false;
    const [program, ...args] = tokenize(simple);
    if (program === 'find') {
      // Positive list: no execution, file output, deletion or unknown actions.
      return args.every(a => a.startsWith('-')
        ? /^-(?:type|name|iname|path|ipath|prune|o|or|a|and|not|print0?|depth|maxdepth|mindepth)$/.test(a)
        : !/['"]/.test(a));
    }
    return LIST_READERS.has(program);
  });
}

// A model may prefix a read with a change into a project package. Resolve
// only a literal physical directory, never a symlink or a computed path.
// Keep this separate from the general approval and scheduling classifiers.
export function scopedInspection(command: string): { dir: string; body: string } | undefined {
  const root = process.env.BIMAX_THREAD_ROOT;
  if (!root || command.length > 4096) return undefined;
  const cd = /^cd +(?:'([\w./@+ -]+)'|"([\w./@+ -]+)"|([\w./@+-]+)) +&& +([\s\S]+)$/.exec(command);
  if (!cd) return undefined;
  const folder = cd[1] || cd[2] || cd[3];
  if (folder.startsWith('-') || folder.split('/').includes('..') || !isOfflineInspection(cd[4]) ||
      /(?:^|[\s'"])(?:~|\/|\.\.\/)|\/\.\.(?:\/|$)/.test(cd[4])) return undefined;
  const dir = path.resolve(root, folder);
  if (!/^\/[\w./@+ -]+$/.test(dir) || (dir !== root && !dir.startsWith(root + path.sep))) return undefined;
  try {
    if (realpathSync(dir) === dir) return { dir, body: cd[4] };
  } catch { /* Unavailable directories require the normal decision. */ }
  return undefined;
}

function isInspectionList(command: string): boolean {
  // Exclude shell variables, substitutions, comments, control characters and line continuations.
  if (command.length > 2000 || /[$`#\p{Cc}]/u.test(command)) return false;
  const segments = splitPipeline(command, true);
  if (!segments || segments.length > 12) return false;
  return segments.every(segment => {
    const simple = segment.trim().replace(/ +2> *\/dev\/null$/, '');
    // Every segment must independently satisfy the original single-command rules. In this
    // branch a bare literal stderr sink is the only redirection removed before validation.
    if (!isReadOnlyShellCommand(simple)) return false;
    const [program] = tokenize(simple);
    return /^(?:\/(?:usr\/)?bin\/)?[a-z]+$/.test(program)
      && LIST_READERS.has(program.split('/').pop()!);
  });
}
