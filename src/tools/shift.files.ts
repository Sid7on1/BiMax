import path from 'node:path';
import { isMainShift } from '../core/shift.tools';

// A main worker can refine an API it just created. Never infer ownership
// from the filename, Git status or an assertion made by the model. This
// memory is intentionally discarded if the worker is replaced.
const authored = new Map<string, string>();
function key(file: string): string | undefined {
  if (process.env.BIMAX_SHIFT_REVIEW !== '1' || !isMainShift()) return undefined;
  const root = process.env.BIMAX_THREAD_ROOT!;
  if (!path.isAbsolute(file) || !path.resolve(file).startsWith(root + path.sep)) return undefined;
  return JSON.stringify([process.env.BIMAX_SHIFT_BRANCH, root, file]);
}
export function createdInShift(file: string, hash: string): boolean {
  const id = key(file);
  return !!id && authored.get(id) === hash;
}
export function noteShiftWrite(file: string, hash: string, prior: string | null): void {
  const id = key(file);
  if (!id) return;
  if (prior === null || authored.get(id) === prior) authored.set(id, hash);
  else authored.delete(id);
}
