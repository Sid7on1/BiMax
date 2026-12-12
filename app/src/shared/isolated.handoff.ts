export interface HandoffFile {
  path: string;
  action: 'Add' | 'Modify' | 'Delete';
  diff: string;
  mode: string;
}

export interface HandoffPreview {
  id: string;
  source: string;
  branch: string;
  files: HandoffFile[];
}

export type HandoffResult<T> = { ok: true; value: T } | { ok: false; error: string };
