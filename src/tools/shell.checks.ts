import { checkpointVerificationCommand, javascriptRepairCheck } from '../core/run.verification';
import { isRepoWideEvidenceCommand } from '../mind/epistemic.ledger';
import { isApprovalReadOnlyShellCommand, isOfflineInspection } from './shell.readonly';

/** Context for a failed browser check only. Never change its exit code or
 * infer that another instance owns a disposable browser profile. */
export function offlineBrowserIssue(output: string): string | undefined {
  if (/Failed to create (?:a ProcessSingleton|socket directory)|browser is already running for [^\n]*puppeteer_dev_chrome_profile-/i.test(output))
    return 'Browser startup failed inside the offline sandbox. The browser checks remain unverified.';
  return undefined;
}

export type ShellCheck = { command: string; exitCode: number };

// Local package runners have the same exit semantics. Keep the original
// executable in the approved command and receipt, never promote it to a
// different runner or a durable checkpoint.
const scriptCheck = /^node scripts\/(?:test|check|verify)(?:[-.][\w-]+)*\.(?:js|cjs|mjs)$/;
export function isShellCheck(command: string): boolean {
  return scriptCheck.test(command) || checkpointVerificationCommand(command) || /^(?:npm|pnpm|yarn) run check$/.test(command) ||
    /^node (?:[\w.-]+\/)*tests?\/[\w./-]+\.(?:js|cjs|mjs)$/.test(command) ||
    /^(?:\.\/)?node_modules\/\.bin\/(?:tsc|jest|vitest|eslint)(?: +[\w./@+=:-]+)*$/.test(command);
}

// Recognize only simple check invocations and their display filters. Do not
// infer status from stdout, or split arbitrary shell programs into new calls.
function segments(command: string): string[] | undefined {
  if (command.length > 4096 || /[\r\n`]|\$(?!\?)/.test(command)) return undefined;
  const parts: string[] = [];
  let quote = '', start = 0;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"') i++;
    } else if (c === '"' || c === "'") quote = c;
    else if (command[i - 1] === ' ' && command.startsWith('2>&1', i) && !/\d/.test(command[i + 4] ?? '')) i += 3;
    else if (c === '>' && command[i - 1] === ' ') {
      if (command[i + 1] === '>') i++;
    } else if (c === ';' || c === '|' || command.startsWith('&&', i)) {
      const op = c !== ';' && command[i + 1] === c ? c + c : c;
      parts.push(command.slice(start, i).trim(), op);
      start = i + op.length;
      i = start - 1;
    } else if (/[&(){}#<>\\]/.test(c)) return undefined;
  }
  if (quote) return undefined;
  parts.push(command.slice(start).trim());
  return parts;
}

// Keep permission eligibility stricter than exit tracking. A recognized check
// does not authorize redirects, arbitrary arguments, other scripts or files.
function offlineProducer(text: string): boolean {
  return /^(?:npm|pnpm|yarn) run build$/.test(text) || scriptCheck.test(text) || !text.includes('build') && (isRepoWideEvidenceCommand(text) || !!javascriptRepairCheck(text) ||
    /^(?:npm|pnpm|yarn) run (?:check|lint|typecheck)$/.test(text));
}

// A timeout changes the deadline, not the producer. Never accept timeout
// options, shell expansions or another executable in place of a known check.
const deadline = /^timeout +[1-9]\d{0,5}[smh]? +/;
export function directProducer(command: string): string {
  return command.replace(deadline, '');
}
const heading = /^echo +(?:"[\w =:.-]*"|'[\w =:.-]*')$/;

// A chain of individually parenthesized pipelines is common in build logs.
// Permit only complete, non-nested groups separated by &&, with optional
// literal headings. Keep the subshell boundaries when tracing exit codes.
function checkParts(command: string) {
  const grouped = command.startsWith('(') && command.endsWith(')');
  const direct = segments(grouped ? command.slice(1, -1) : command);
  if (direct) return { parts: direct, grouped, ranges: [] as [number, number][] };
  if (command.length > 4096 || !grouped || !command.includes('&&')) return undefined;
  const parts: string[] = [];
  const ranges: [number, number][] = [];
  for (const group of command.split('&&')) {
    const item = group.trim();
    if (parts.length) parts.push('&&');
    if (heading.test(item)) { parts.push(item); continue; }
    if (!item.startsWith('(') || !item.endsWith(')')) return undefined;
    const pipeline = segments(item.slice(1, -1));
    if (!pipeline || pipeline.some((v, i) => i % 2 ? v !== '|' : !v)) return undefined;
    ranges.push([parts.length, parts.length + pipeline.length - 1]);
    parts.push(...pipeline);
  }
  return { parts, grouped: false, ranges };
}

export function offlineProjectCheck(command: string): boolean {
  if (offlineProducer(command.trim())) return true;
  const parts = checkParts(command)?.parts;
  if (!parts) return false;
  let checks = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const part = parts[i];
    if (parts[i - 1] === '|') {
      if (!/^(?:head|tail) +-(?:n +)?[1-9]\d{0,4}$/.test(part) &&
          !/^grep +-[ciEvF]+ +(?:"[^"$`\\]*"|'[^']*')$/.test(part)) return false;
    } else if (offlineProducer(directProducer(part).replace(/ +2>&1$/, ''))) checks++;
    else if (!heading.test(part) || (!checks && parts[i + 1] !== ';' && parts[i + 1] !== '&&')) return false;
  }
  return checks > 0 && !!traceShellChecks(command, true);
}

// Two independent display pipelines over the same check can use one full
// report. Only discard labels and display filters. Explicit commands, retry
// conditionals, different deadlines and mixed producers stay intact.
export function singleReport(command: string, request: string): string {
  if (!request || !command.includes(';') || !command.includes('|') ||
      /[|;]|\b(?:head|tail|grep|filter|echo|repeat|rerun|twice|retry)\b/i.test(request) ||
      !offlineProjectCheck(command)) return command;
  const parts = segments(command);
  if (!parts || parts.includes('||') || parts.includes('&&')) return command;
  let producer: string | undefined;
  let count = 0;
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i - 1] === '|' || heading.test(parts[i])) continue;
    const plain = parts[i].replace(/ +2>&1$/, '');
    if (parts[i + 1] !== '|' || (producer && producer !== plain)) return command;
    producer = plain;
    count++;
  }
  return producer && (count > 1 || heading.test(parts[0])) && !request.includes(directProducer(producer)) ? producer : command;
}

/** Only package checks and project scripts need writable build outputs. */
export function needsCheckWorkspace(command: string): boolean {
  return offlineProjectCheck(command) && !!traceShellChecks(command, true)?.commands.some(c =>
    scriptCheck.test(c) || /^(?:npm|pnpm|yarn) (?:run )?(?:test|check|typecheck|build)\b/.test(c));
}

// Only remove a literal, redundant directory change before approval. Leave
// arbitrary shell code, real directory changes and explicit user commands alone.
export function projectInvocation(command: string, cwd: string, request: string): string {
  if (!request || request.includes(command) || !/^\/[\w./@+ -]+$/.test(cwd)) return command;
  for (const literal of [`"${cwd}"`, `'${cwd}'`, ...(cwd.includes(' ') ? [] : [cwd])]) {
    const prefix = 'cd ' + literal + ' && ';
    if (!command.startsWith(prefix)) continue;
    const rest = command.slice(prefix.length);
    if (isApprovalReadOnlyShellCommand(rest) || isOfflineInspection(rest) || isShellCheck(rest) || traceShellChecks(rest)) return rest;
  }
  return command;
}

/** Preserve the original shell's pipeline, conditional execution, redirects
 * and final status. Only the supervising shell can write to descriptor 3.
 * Neither a skipped command nor a line printed by a tool creates a receipt. */
export function traceShellChecks(command: string, background = false) {
  return instrument(command, background, false);
}

// Extra producers for already authorized programs only. These names are
// never used to grant offline execution, strip a cd or satisfy a checkpoint.
export function traceExecutedChecks(command: string, background = false, offline = false) {
  // macOS does not consistently ship timeout. The existing detached
  // process group timer enforces the shortest deadline for the whole job.
  return instrument(command, background, true, offline && process.platform === 'darwin');
}

function checkInvocation(text: string): boolean {
  return /^(?:npm|pnpm|yarn) run (?:test|lint|check|typecheck|verify)(?::[\w.-]+)+(?: +[\w./@+=:-]+)*$/.test(text) ||
    /^node (?:\.\/)?node_modules\/(?:vitest\/vitest\.mjs|jest\/bin\/jest\.js|eslint\/bin\/eslint\.js|typescript\/bin\/tsc)(?: +[\w./@+=:-]+)*$/.test(text) ||
    /^node (?:[\w.-]+\/)*(?:[\w.]+-)*(?:tests?|regressions?|checks?)(?:[-.][\w-]+)*\.[cm]?js$/.test(text);
}

function instrument(command: string, background: boolean, authorized: boolean, parentTimer = false) {
  if (process.platform === 'win32' || (!background && checkpointVerificationCommand(command))) return undefined;
  // A literal diagnostic can mask the producer's status. Trace the producer
  // on fd 3, never trust the printed value. Keep this outside permission parsing.
  const diagnostic = /; *(echo +"[\w =:.-]*\$\{PIPESTATUS\[0\]\}[\w =:.-]*")$/.exec(command);
  // Only after approval, allow a literal diagnostic (including line breaks) as the
  // final argument. Parse the prefix separately so unquoted newlines,
  // interpolation and redirects cannot become receipt-bearing commands.
  const tail = authorized && command.length <= 4096
    ? / && (node -e (?:"(?:[^"$`\\\r]|\\[^\r\n])*"|'[^'\r]*'))$/.exec(command) : null;
  const parsed = checkParts(tail ? command.slice(0, tail.index) : diagnostic ? command.slice(0, diagnostic.index) : command);
  if (tail && parsed) {
    if (parsed.grouped || parsed.ranges.length) return undefined;
    parsed.parts.push('&&', tail[1]);
  }
  if (diagnostic && parsed) {
    if (parsed.grouped || parsed.ranges.length || command.length > 4096) return undefined;
    parsed.parts.push(';', diagnostic[1]);
  }
  if (!parsed || parsed.parts.length > 127) return undefined;
  const { parts, grouped, ranges } = parsed;
  let deadlineMs: number | undefined;
  const checks: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const part = parts[i];
    const invocation = part.replace(/^timeout +\d+[smh]? +/, '')
      .replace(/ +2>&1$/, '').replace(/ +> *[\w./+-]+$/, '');
    if (part.endsWith('>')) return undefined;
    if ((isShellCheck(invocation) || (authorized && checkInvocation(invocation))) && !invocation.startsWith('cd ') && parts[i - 1] !== '|') {
      const index = checks.push(invocation) - 1;
      const timed = parentTimer && deadline.exec(part);
      if (timed) {
        const duration = timed[0].trim().split(/ +/)[1];
        const unit = duration.endsWith('h') ? 3600 : duration.endsWith('m') ? 60 : 1;
        deadlineMs = Math.min(deadlineMs ?? 2_147_483_647, parseInt(duration, 10) * unit * 1000);
      }
      parts[i] = "( " + (timed ? directProducer(part) : part) + " 3>&-; rc=$?; printf '" + index + ":%s\\n' \"$rc\" >&3; exit \"$rc\" )";
    } else if (/^(?:echo|printf|grep|rg|head|tail|wc|cat|ls|true|false)(?: |$)/.test(part) ||
        /^(?:node|npm|yarn|pnpm|bun) +(?:--version|-v)$/.test(part) ||
        // A trailing diagnostic script still requires approval. Its exit
        // cannot verify the preceding check and it cannot write to fd 3.
        (checks.length && i === parts.length - 1 && (tail?.[1] === part || /^node (?:[\w./-]+\.[cm]?js|-e (?:"[^"$`\\]*"|'[^']*'))$/.test(part)))) {
      parts[i] = part + ' 3>&-';
    } else return undefined;
  }
  if (!checks.length) return undefined;
  for (const [first, last] of ranges) {
    parts[first] = '( ' + parts[first];
    parts[last] += ' )';
  }
  const receipts: ShellCheck[] = [];
  let data = '';
  const script = grouped ? '( ' + parts.join(' ') + ' )' : parts.join(' ');
  // PIPESTATUS is a Bash array. Dash aborts on the expansion, even
  // after an otherwise successful pipeline. Preserve the independent fd 3 result.
  return {
    commands: checks,
    deadlineMs,
    script: diagnostic ? "/bin/bash --noprofile --norc -c '" + script.replaceAll("'", "'\\''") + "'" : script,
    receipts,
    attach(child: import('node:child_process').ChildProcess) {
      child.stdio[3]?.on('data', chunk => { if (data.length < 4096) data += String(chunk); });
    },
    collect() {
      if (data.length > 4096) return;
      const seen = new Set<number>();
      for (const line of data.trimEnd().split('\n')) {
        const match = /^(\d+):(\d+)$/.exec(line);
        if (!match) return;
        const index = Number(match[1]), exitCode = Number(match[2]);
        if (!checks[index] || seen.has(index) || exitCode > 255) return;
        seen.add(index);
        receipts.push({ command: checks[index], exitCode });
      }
    },
  };
}
