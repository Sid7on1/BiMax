import path from 'node:path';
import type * as ts from 'typescript';
import { loadCompiler } from '../utils/compiler';
import { hashFileText } from '../memory/file-state-cache';
import type { EditEvidence } from '../tools/edit.evidence';
import { shieldEdit } from '../tools/syntax.check';
import { checkpointVerificationCommand } from './run.verification';
import { isShellCheck, offlineProjectCheck, singleReport } from '../tools/shell.checks';

// A model often asks the shell to truncate a compiler report. The foreground
// tool already bounds output without losing the producer's exit code. Only
// simplify unrequested display formatting before recording or approval.
export function directCheck(command: string, request: string, cwd?: string): string {
  if (request.includes(command)) return command;
  const proposed = withoutDisplayFilter(singleReport(command, request), request);
  // Keep one command identity for admission, approval, retries and receipts.
  // A literal change to the current directory is redundant. Preserve explicit
  // user commands, real directory changes and any additional shell syntax.
  if (!request || !cwd || request.includes(command) || !/^\/[\w./@+-]+$/.test(cwd)) return proposed;
  const prefix = 'cd ' + cwd + ' && ';
  if (!proposed.startsWith(prefix)) return proposed;
  const invocation = proposed.slice(prefix.length);
  return /^[\w./@+=: -]+$/.test(invocation) && checkpointVerificationCommand(invocation) ? invocation : proposed;
}

function withoutDisplayFilter(command: string, request: string): string {
  if (!request || command.length > 2048 || /2>&1|\b(?:head|tail)\b/i.test(request) || /[\r\n]/.test(command)) return command;
  // Foreground checks already collect both streams. A display-only merge
  // must not disconnect a retry from the original failed check.
  // Drop a display-only diagnostic filter when the model chose a final
  // preview. Keep requested pipelines, time limits, files and extra actions.
  // An appended echo of $? reports the display filter, and PIPESTATUS
  // isn't portable. Keep requested output and any non-display action.
  const display = /\becho\b|\$\?|PIPESTATUS/i.test(request) ? command :
    command.replace(/(?: *; *| +&& +(?=echo +"[\w .:-]+[=:]))echo +(?:"[\w =:.-]*(?:\$\?|\$\{PIPESTATUS\[0\]\})[\w =:.-]*"|\$\?) *$/, '');
  const preview = display.replace(/ *\| *(?:head|tail) +-(?:n +)?[1-9]\d{0,4} *$/, '');
  const unfiltered = !/\b(?:grep|filter)\b/i.test(request)
    ? preview.replace(/ +2>&1 *\| *grep +(?:-[inEvF]+ +)?(?:"[^"`$\\]*"|'[^']*') *$/, '')
    : preview;
  const producer = unfiltered.replace(/ +2>&1 *$/, '');
  if (producer === command) return command;
  const match = /^((?:cd +[\w./@+-]+ +&& +)?)([\w./@+=:-]+(?: +[\w./@+=:-]+)*)$/.exec(producer);
  if (!match) return command;
  const [, prefix, invocation] = match;
  const check = invocation.replace(/^timeout +\d+[smh]? +/, '');
  // A pipe in a data example or Markdown table doesn't ask for a shell
  // pipeline. Preserve pipes attached to the requested check itself.
  if (request.includes('|') && request.split('|').slice(0, -1).some(part => part.trimEnd().endsWith(check))) return command;
  // A project check routed through a display pipeline can lose its exit
  // status and cause another launch just to see a different part of the log.
  // Use the same restricted producer check as offline admission, never node -e.
  const script = check.startsWith('node ') && offlineProjectCheck(check);
  if (!script && !/^(?:(?:npx +|(?:\.\/)?node_modules\/\.bin\/)?(?:tsc|jest|vitest|eslint)|(?:npm|yarn|pnpm) +(?:run +)?(?:lint|test|typecheck|build)|node +--test|pytest|go +test|cargo +(?:test|check))(?: |$)/.test(check)) return command;
  if (!isShellCheck(check) || /(?:^| )(-w|--watch\S*|--ui|--interactive)(?: |$)/.test(check)) return command;
  return prefix + invocation;
}

// JSX quoted attributes are not JS string literals. Repair only one malformed
// quoted attribute in an otherwise clean, completely observed JSX revision.
// Never guess at the target, change an anchor, or repair arbitrary JS strings.
export function jsxReplacement(args: Record<string, unknown>, cwd: string, evidence: Iterable<EditEvidence[]>): string | undefined {
  const ts = loadCompiler();
  const { path: file, oldString, newString, replaceAll } = args;
  if (typeof file !== 'string' || !/\.[jt]sx$/i.test(file) || replaceAll ||
      typeof oldString !== 'string' || !oldString || typeof newString !== 'string' ||
      newString.length > 8192 || !newString.includes('\\"')) return undefined;
  const attrs = [...newString.matchAll(/\b[\w-]+\s*=\s*("(?:[^"\\\r\n]|\\")*")/g)]
    .filter(m => m[1].includes('\\"'));
  if (attrs.length !== 1) return undefined;
  const [attr] = attrs;
  const value = attr[1];
  const start = attr.index! + attr[0].length - value.length;
  const fixed = value.replaceAll('\\"', '&quot;');
  const replacement = newString.slice(0, start) + fixed + newString.slice(start + value.length);
  const absolute = path.resolve(cwd, file);
  let snapshot: string | undefined;
  for (const group of evidence) for (const e of group) {
    if (e.file === absolute && e.text.length <= 128 * 1024 && e.hash === hashFileText(e.text)) snapshot = e.text;
  }
  if (!snapshot) return undefined;
  const offset = snapshot.indexOf(oldString);
  if (offset < 0 || snapshot.indexOf(oldString, offset + 1) !== -1) return undefined;
  const proposed = (text: string) => snapshot.slice(0, offset) + text + snapshot.slice(offset + oldString.length);
  if (!shieldEdit(absolute, snapshot, proposed(newString))) return undefined;
  const corrected = proposed(replacement);
  if (shieldEdit(absolute, '', corrected)) return undefined;
  const source = ts.createSourceFile(absolute, corrected, ts.ScriptTarget.Latest);
  function matches(node: ts.Node): boolean {
    if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer) &&
        node.initializer.getStart(source) === offset + start && node.initializer.getText(source) === fixed) return true;
    return ts.forEachChild(node, matches) ?? false;
  }
  return matches(source) ? replacement : undefined;
}
