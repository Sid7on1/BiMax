import { realpath } from 'node:fs/promises';

export interface EditEvidence {
  file: string;
  hash: string;
  text: string;
}

export interface EditEvidenceSink {
  reportEditEvidence?: (evidence: EditEvidence) => void;
}

export async function reportEditExcerpt(context: EditEvidenceSink | undefined, path: string, hash: string | undefined, text: string) {
  if (!context?.reportEditEvidence || !hash || !text || text.length > 128 * 1024) return;
  const file = await realpath(path).catch(() => undefined);
  if (file) context.reportEditEvidence({ file, hash, text });
}
