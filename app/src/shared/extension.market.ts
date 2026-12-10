export type ExtensionKind = 'mcp' | 'skill';

export interface MarketEntry {
  id: string;
  kind: ExtensionKind;
  name: string;
  description: string;
  publisher: string;
  version: string;
  permissions: string[];
  transport?: 'local' | 'remote';
  available: boolean;
  source?: string;
  installedVersion?: string;
  hasIcon?: boolean;
}

export interface MarketPage {
  entries: MarketEntry[];
  cursor?: string;
  stale: boolean;
}

export interface MarketQuery {
  kind: ExtensionKind;
  search: string;
  cursor?: string;
  refresh?: boolean;
}

export type MarketAction =
  | { action: 'list'; query: MarketQuery }
  | { action: 'repository'; url: string }
  | { action: 'previewSkill'; id: string }
  | { action: 'icon'; id: string }
  | { action: 'localSkill' | 'importMcp' }
  | { action: 'updates'; refresh?: boolean }
  | { action: 'installMcp'; id: string; version: string; replace?: string }
  | { action: 'installSkill'; scope: 'home' | 'project'; token: string; replace?: boolean }
  | { action: 'removeSkill' | 'rollbackSkill'; scope: 'home' | 'project'; name: string }
  | { action: 'createSkill'; scope: 'home' | 'project'; name: string; description: string; body: string }
  | { action: 'credential'; name: string; key: string; value: string };

export interface ExtensionUpdate {
  entry: MarketEntry;
  installedVersion: string;
  name: string;
  scope?: 'home' | 'project';
}
