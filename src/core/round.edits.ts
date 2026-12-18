import { hashFileText } from '../memory/file-state-cache';
import type { EditEvidence } from '../tools/edit.evidence';

// A single assistant response may propose several independent writes. Preserve
// only unmodified spans of an already visible file through those exact patches.
// This state never enters the next request or represents a read from disk.
interface Revision {
  original: string;
  text: string;
  hash: string;
  untouched: string[];
}

export class RoundEdits {
  private files = new Map<string, Revision>();

  clear(): void { this.files.clear(); }

  extend(evidence: EditEvidence[], target: string): void {
    for (const [file, revision] of this.files) {
      const { original, untouched, hash } = revision;
      if (original.indexOf(target) !== original.lastIndexOf(target)) continue;
      if (untouched.some(part => part.includes(target))) evidence.push({ file, hash, text: target });
    }
  }

  advance(evidence: EditEvidence[], edit: { path: string; hash: string }, from: string, to: string): void {
    const file = edit.path;
    let revision = this.files.get(file);
    this.files.delete(file);
    if (!revision) {
      const base = evidence.find(e => e.file === file && e.lineage?.length && e.text.length <= 65536 &&
        e.text.includes(from) && hashFileText(e.text) === e.hash &&
        hashFileText(e.text.replace(from, () => to)) === edit.hash);
      if (!base) return;
      revision = { original: base.text, text: base.text, hash: base.hash, untouched: [base.text] };
    }
    const { text, untouched } = revision;
    const index = untouched.findIndex(part => part.includes(from));
    if (index < 0 || text.indexOf(from) !== text.lastIndexOf(from)) return;
    const next = text.replace(from, () => to);
    if (next.length > 65536 || hashFileText(next) !== edit.hash) return;
    const part = untouched[index];
    const offset = part.indexOf(from);
    untouched.splice(index, 1, part.slice(0, offset), part.slice(offset + from.length));
    this.files.set(file, { ...revision, text: next, hash: edit.hash });
  }
}
