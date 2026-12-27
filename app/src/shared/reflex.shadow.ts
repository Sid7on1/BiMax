/** Fixed Bimax navigation labels only. Never expose DOM text, prompts, paths or pixels. */
export const SHADOW_NAV = ['General', 'Models & usage', 'Agent defaults', 'Extensions', 'Account & devices', 'Support'];
export const SHADOW_PAGES = ['General', 'Keyboard shortcuts', 'Chat model', 'Providers', 'Usage & limits',
  'Agent safety', 'Agent behavior', 'MCP Servers', 'Skills', 'Installed', 'Extension updates',
  'Account', 'Phone connection', 'Voice', 'Support', 'Environment', 'ML Alchemist'];
export type FeedbackRequest = { action: 'status' | 'discard' }
  | { action: 'observe'; query: string }
  | { action: 'save'; id: string; target: number | 'none' | 'ambiguous'; consent: true }
  | { action: 'clear'; confirmed: true };
export interface ShadowReply {
  enabled: boolean; count?: number; id?: string; labels?: string[]; message?: string;
  elapsed?: number; outcome?: 'agreed' | 'corrected' | 'missed' | 'withheld';
}
