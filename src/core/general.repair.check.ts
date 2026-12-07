import fs from 'node:fs';
import path from 'node:path';
import { redactForLedger } from './execution.ledger';

export interface GeneralRepairCheck {
  cwd: string;
  argv: string[];
  evidenceFile: string;
  successLine?: string;
}

const PROJECT_PATH = /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/;
const EXECUTABLE = /^(?:\.\/)?[a-z0-9_][\w.-]*(?:\/[\w.-]+)*$/i;
const ARGUMENT = /^[a-z0-9_./@%+=,:-]+$/i;

export function generalRepairCommand(check: GeneralRepairCheck): string {
  return (check.cwd === '.' ? '' : `cd ${check.cwd} && `) + check.argv.join(' ');
}

export function validGeneralRepairCheck(value: unknown): value is GeneralRepairCheck {
  const check = value as Partial<GeneralRepairCheck> | null;
  return !!check && typeof check.cwd === 'string' && check.cwd.length <= 180
    && (check.cwd === '.' || (PROJECT_PATH.test(check.cwd) && !check.cwd.startsWith('-')))
    && Array.isArray(check.argv) && check.argv.length >= 1 && check.argv.length <= 24
    && check.argv.every(arg => typeof arg === 'string' && ARGUMENT.test(arg))
    && EXECUTABLE.test(check.argv[0]) && !check.argv[0].split('/').includes('..')
    && typeof check.evidenceFile === 'string' && check.evidenceFile.length <= 240 && PROJECT_PATH.test(check.evidenceFile)
    && (check.successLine === undefined || (typeof check.successLine === 'string'
      && check.successLine.length >= 3 && check.successLine.length <= 180 && check.successLine === check.successLine.trim()
      // eslint-disable-next-line no-control-regex -- Approved output lines must exclude control characters.
      && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(check.successLine) && redactForLedger(check.successLine) === check.successLine));
}

export function generalRepairDirectory(root: string, check: GeneralRepairCheck): string | undefined {
  try {
    const canonicalRoot = fs.realpathSync(root);
    const cwd = path.resolve(canonicalRoot, check.cwd);
    if (fs.realpathSync(cwd) !== cwd || !fs.statSync(cwd).isDirectory()) return undefined;
    if (check.argv[0].includes('/')) {
      const executable = fs.realpathSync(path.resolve(cwd, check.argv[0]));
      if (!executable.startsWith(canonicalRoot + path.sep) || !fs.statSync(executable).isFile()) return undefined;
    }
    return cwd;
  } catch { /* A saved working directory or executable disappeared. */ }
  return undefined;
}

export function generalRepairOutputMatches(check: GeneralRepairCheck, output: { stdout?: unknown; stderr?: unknown }): boolean {
  if (!check.successLine) return true; // The approved contract uses the foreground exit status.
  return [output.stdout, output.stderr].some(stream => typeof stream === 'string' && !stream.includes('\n...[truncated]')
    && stream.split(/\r?\n/).some(line => line.trim() === check.successLine));
}
