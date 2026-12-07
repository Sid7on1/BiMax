import type { TokenDashboard } from '../../../src/engine/api';

export interface TokenUsageView {
  dashboard: TokenDashboard;
  chatNames: Record<string, string>;
}
