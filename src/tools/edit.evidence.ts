import { realpath } from 'node:fs/promises';

export interface EditEvidence {
  file: string;
  hash: string;
  text: string;
  /** Hash of the actual tool result, including numbering and untrusted-data fences. */
  resultHash?: string;
  /** One-based origin for a contiguous file excerpt, including unnumbered previews. */
  firstLine?: number;
  /** For a write, the full text is visible in the original call, not the result diff. */
  writtenPath?: string;
  /** A post-edit excerpt is usable only while its source diff remains visible. */
  visibleDiff?: string;
  /** Full read or write and subsequent patches needed to reconstruct this revision.
   * For writes the original arguments must also remain in the request. */
  lineage?: ReadonlyArray<{ id: string; hash: string; writeArgsHash?: string }>;
}

export interface EditEvidenceSink {
  reportEditEvidence?: (evidence: EditEvidence) => void;
}

export async function reportEditExcerpt(context: EditEvidenceSink | undefined, path: string, hash: string | undefined, text: string, firstLine?: number) {
  if (!context?.reportEditEvidence || !hash || !text || text.length > 128 * 1024) return;
  const file = await realpath(path).catch(() => undefined);
  if (file) context.reportEditEvidence({ file, hash, text, ...(firstLine && { firstLine }) });
}
