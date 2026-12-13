import type { ApiKeyManager } from '../credits/api.key.manager';
import { retryAfterSecs } from '../core/llm.errors';
import { rerankURLFor } from './settings';

export interface RetrievalWait { waitTimeSecs: number }
export interface RetrievalCredentials {
  apiKey: string;
  baseURL: string;
  onRateLimit?: (headers?: Headers) => void;
}

/** Optional retrieval yields to foreground work. Never return a credential on a wait estimate. */
export async function reserveRetrieval(manager: ApiKeyManager) {
  const key = await manager.getNextKey();
  if (!key.keyStr || key.idx === null) return null;
  if (key.waitTimeSecs > 0) return { waitTimeSecs: key.waitTimeSecs };
  const baseURL = key.baseURL || 'https://integrate.api.nvidia.com/v1';
  const idx = key.idx;
  return {
    apiKey: key.keyStr, baseURL, rerankURL: rerankURLFor(baseURL),
    onRateLimit: (headers?: Headers) => manager.reportKeyResult(idx, 429, retryAfterSecs({ headers })),
  };
}
