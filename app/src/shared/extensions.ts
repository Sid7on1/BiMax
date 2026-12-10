export type SkillScope = 'project' | 'home' | 'builtin';
export interface SkillProvenance { repository: string; revision: string; file: string }
export interface SkillDetails {
  name: string;
  description: string;
  body: string;
  tools: string[];
  files: string[];
}
export interface SkillEntry {
  name: string;
  description: string;
  folder: string;
  scope: SkillScope;
  shared?: boolean;
  provenance?: SkillProvenance;
  canRollback?: boolean;
  enabled: boolean;
  active: boolean;
}
export interface SkillCatalogView {
  hasProject: boolean;
  skills: SkillEntry[];
}
export interface SkillImportView extends SkillDetails {
  token: string;
}
export type ExtensionResult<T> = { ok: true; value: T } | { ok: false; error: string; cancelled?: boolean };
export const unavailableExtensions = { ok: false, error: 'Extensions are unavailable in this window.' } as const;
