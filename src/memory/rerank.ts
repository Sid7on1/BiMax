/**
 * Cross-encoder reranking — the fourth stage, and the one that fixes what the first three cannot.
 *
 * ## Why fusion is not enough
 *
 * BM25 and the embedding model are both **bi-encoders** in effect: each scores a document without
 * ever seeing the query alongside it. The document's representation is computed once, in advance,
 * with no knowledge of what will be asked. That is what makes them fast enough to run over a whole
 * corpus, and it is also their ceiling — a bi-encoder cannot notice that a document contains the
 * query's words in an order that reverses the meaning, or that it answers a *neighbouring* question
 * rather than this one.
 *
 * A cross-encoder reads the query and the passage **together** and scores the pair. It is far more
 * accurate and far too slow to run over hundreds of documents, which is exactly why it goes last:
 * retrieve broadly and cheaply, then re-score only the survivors. Retrieval finds candidates;
 * reranking decides the order. That two-stage shape is the whole design.
 *
 * ## Where the quality actually comes from
 *
 * The fused list is already good at getting the right document *somewhere* in the top twenty. It is
 * mediocre at getting it into the top three — and the top three is all that fits in a prompt. So
 * reranking is not a marginal polish on an already-solved problem; it is the stage that converts
 * "the answer is in here somewhere" into "the answer is first", which is the only form the rest of
 * the system can use.
 *
 * ## Degradation, again
 *
 * Same contract as embeddings: `rerank()` returns null when the provider cannot answer, and the
 * caller keeps the fused order. A reranker that silently returned the input unchanged would be
 * indistinguishable from one that worked, which is the failure mode this codebase keeps producing.
 */

import type { RetrievalCredentials, RetrievalWait } from './retrieval.credentials';
import { LOCAL_PLACEHOLDER_KEY } from '../engine/provider';
import { meterRetrieval } from '../core/token.usage';
import { GovernorVetoError } from '../core/errors';
import { capabilityDeadline, capabilityEndpoint, reportCapability } from '../core/capability.status';
import { DEFAULT_RERANK_MODEL, rerankDialectFor } from './settings';

/** `rerankURL` overrides the endpoint when the reranker lives elsewhere than <base>/ranking —
 * on NVIDIA it does: the retrieval host, not the chat host (see settings.rerankURLFor). */
export interface RerankCredentials extends RetrievalCredentials {
  rerankURL?: string;
}

export type RerankTransport = (
  url: string,
  init: { headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; headers?: Headers; json: () => Promise<unknown> }>;

export interface RerankOptions {
  resolve: () => Promise<RerankCredentials | RetrievalWait | null>;
  statusId?: string;
  model?: string;
  /**
   * How many candidates to re-score.
   *
   * The cost is linear in this and the accuracy gain is not — almost all of the benefit is in
   * reordering the top twenty or so, because a document the retrievers ranked 80th is very rarely
   * the right answer. Sending 200 candidates costs ten times as much for a fraction of a percent.
   */
  maxCandidates?: number;
  timeoutMs?: number;
  transport?: RerankTransport;
}

export interface RerankCandidate {
  id: string;
  text: string;
}

export interface RerankedHit {
  id: string;
  /** Raw cross-encoder logit. Comparable WITHIN one response, meaningless across queries. */
  logit: number;
}

/** What a store needs from a reranker: the remote one, the on-device one (local.rerank.ts), or the two chained. */
export interface Reranker {
  readonly model: string;
  /** Candidates re-scored against the query, best first; null — never a guessed order — when it cannot answer. */
  rerank(query: string, candidates: RerankCandidate[]): Promise<RerankedHit[] | null>;
  unavailableReason(): string | null;
}

const DEFAULT_MAX_CANDIDATES = 24;
const DEFAULT_TIMEOUT_MS = 20_000;

export class RemoteReranker implements Reranker {
  readonly model: string;
  private readonly resolve: () => Promise<RerankCredentials | RetrievalWait | null>;
  private readonly maxCandidates: number;
  private readonly timeoutMs: number;
  private readonly transport: RerankTransport;
  private unavailable: string | null = null;
  private retryAt = 0;
  private readonly statusId: string;
  private fail(reason: string, permanent = false): null {
    this.unavailable = permanent ? reason : null;
    this.retryAt = Date.now() + (permanent ? 30_000 : 0);
    reportCapability({ id: this.statusId, label: 'Search reranking', state: 'degraded', reason,
      impact: 'Results keep the first-stage order; reranking was not applied.',
      action: 'Check reranking service access and settings. A later use retries automatically.' });
    return null;
  }

  constructor(options: RerankOptions) {
    this.statusId = options.statusId ?? 'reranking';
    this.resolve = options.resolve;
    this.model = options.model ?? DEFAULT_RERANK_MODEL;
    this.maxCandidates = Math.max(1, options.maxCandidates ?? DEFAULT_MAX_CANDIDATES);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.transport = options.transport ?? defaultTransport;
  }

  unavailableReason(): string | null {
    return this.unavailable;
  }

  /**
   * Re-score candidates against the query, best first.
   *
   * Returns null — never a reordering it did not compute — when the provider cannot answer.
   */
  async rerank(query: string, candidates: RerankCandidate[]): Promise<RerankedHit[] | null> {
    if (!candidates.length) return [];
    if (Date.now() < this.retryAt || !query.trim()) return null;

    const credentials = await capabilityDeadline(() => this.resolve(), this.timeoutMs).catch(() => null);
    if (credentials && 'waitTimeSecs' in credentials) {
      this.retryAt = Date.now() + credentials.waitTimeSecs * 1000;
      this.unavailable = null;
      reportCapability({ id: this.statusId, label: 'Search reranking', state: 'degraded',
        reason: 'Waiting for provider capacity.', impact: 'Results keep their initial order.',
        action: 'A later search will retry automatically.' });
      return null;
    }
    if (!credentials?.apiKey) {
      // Same reason as embeddings: /retrieval prints this line, so it names the missing thing.
      return this.fail('no API key for reranking — set one for the configured provider.', true);
    }

    if (credentials.apiKey === LOCAL_PLACEHOLDER_KEY && this.model === DEFAULT_RERANK_MODEL) {
      return this.fail('No local reranking model configured for this chat runtime.', true);
    }

    const window = candidates.slice(0, this.maxCandidates);
    try {
      const url = credentials.rerankURL ?? `${trimSlash(credentials.baseURL)}/v1/rerank`;
      const dialect = rerankDialectFor(url);
      // Two incompatible dialects exist. NVIDIA's `/ranking` takes {query:{text}, passages:[{text}]}
      // and answers {rankings:[{index, logit}]}; everyone else (vLLM, Infinity, TEI, Cohere, Jina)
      // takes {query, documents:[string]} and answers {results:[{index, relevance_score}]}. Sending
      // the wrong one returns a 422 that reads like a bad model name, which is how this stayed
      // broken: the error blamed the model rather than the shape.
      const body = dialect === 'nvidia'
        ? {
            model: this.model,
            query: { text: query },
            passages: window.map((c) => ({ text: c.text || ' ' })),
            // Default is NONE, which errors on an over-length passage rather than trimming it —
            // and chunks are exactly the thing most likely to sit near the limit.
            truncate: 'END',
          }
        : {
            model: this.model,
            query,
            documents: window.map((c) => c.text || ' '),
            top_n: window.length,
          };

      const serialized = JSON.stringify(body);
      const response = await meterRetrieval('rerank', dialect, this.model, serialized, () => capabilityDeadline(async (signal) => {
        const response = await this.transport(url, {
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${credentials.apiKey}`,
        },
        body: serialized,
        signal,
      });
        if (response.status === 429) credentials.onRateLimit?.(response.headers);
        return { ok: response.ok, status: response.status, payload: response.ok ? await response.json() : null };
      }, this.timeoutMs));

      if (!response.ok) {
        return this.fail(`Reranking service ${capabilityEndpoint(url)} returned HTTP ${response.status}.`, [400, 401, 403, 404, 410, 422].includes(response.status));
      }

      const payload = response.payload as {
        rankings?: { index?: number; logit?: number }[];
        results?: { index?: number; relevance_score?: number }[];
      };
      const rows: { index?: number; score?: number }[] = dialect === 'nvidia'
        ? (payload?.rankings ?? []).map((r) => ({ index: r.index, score: r.logit }))
        : (payload?.results ?? []).map((r) => ({ index: r.index, score: r.relevance_score }));
      if (!Array.isArray(rows) || !rows.length) return this.fail('Reranking response is empty.');
      const indices = new Set<number>();

      const out: RerankedHit[] = [];
      for (const row of rows) {
        // `index` points into the passage array we sent. A row whose index is out of range means we
        // are misreading the response; dropping it silently would reorder by accident.
        const candidate = typeof row.index === 'number' ? window[row.index] : undefined;
        if (!candidate || !Number.isInteger(row.index) || indices.has(row.index!) || typeof row.score !== 'number' || !Number.isFinite(row.score))
          return this.fail('Reranking response contains invalid scores or duplicate indices.');
        indices.add(row.index!);
        out.push({ id: candidate.id, logit: row.score });
      }
      // Both APIs document descending order, but sorting locally costs nothing and makes this
      // correct even if that ever changes — a silently mis-ordered rerank is worse than none.
      out.sort((a, b) => b.logit - a.logit);
      if (rows.length !== window.length) {
        this.fail('Reranking response covers only some candidates; the remaining order is unverified.');
        return out;
      }
      this.unavailable = null;
      this.retryAt = 0;
      reportCapability({ id: this.statusId, label: 'Search reranking', state: 'ready',
        reason: 'The service returned a complete valid ranking.', impact: '', action: '' });
      return out;
    } catch (error) {
      if (error instanceof GovernorVetoError) return this.fail(error.message);
      return this.fail('Reranking request failed, timed out, or returned unreadable data.');
    }
  }
}

const defaultTransport: RerankTransport = async (url, init) => {
  const response = await fetch(url, { method: 'POST', ...init });
  return { ok: response.ok, status: response.status, headers: response.headers, json: () => response.json() };
};

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

/**
 * The configured remote reranker first, the on-device one when it cannot answer.
 *
 * Remote stays first because it is the one the user configured and, when provisioned, the larger model. But it fails
 * for whole classes of install — no key, a local server without a rerank route, and (measured 2026-09-12) the live
 * account, whose rerank function answers 404 — and each of those used to mean no reranking at all. A remote failure
 * that the on-device model covered is not a degradation the user needs to act on, so it is reported as covered.
 */
export class ChainedReranker implements Reranker {
  private lastModel: string;

  constructor(
    private readonly remote: Reranker | null,
    private readonly local: Reranker | null,
    private readonly statusId = 'reranking',
  ) {
    this.lastModel = remote?.model ?? local?.model ?? 'none';
  }

  /** The model that produced the most recent ranking. */
  get model(): string {
    return this.lastModel;
  }

  unavailableReason(): string | null {
    const reasons = [this.remote?.unavailableReason(), this.local?.unavailableReason()].filter(Boolean);
    return reasons.length ? reasons.join('; ') : null;
  }

  async rerank(query: string, candidates: RerankCandidate[]): Promise<RerankedHit[] | null> {
    const fromRemote = this.remote ? await this.remote.rerank(query, candidates).catch(() => null) : null;
    if (fromRemote) {
      this.lastModel = this.remote!.model;
      return fromRemote;
    }
    const fromLocal = this.local ? await this.local.rerank(query, candidates).catch(() => null) : null;
    if (fromLocal) {
      this.lastModel = this.local!.model;
      if (this.remote) {
        reportCapability({ id: this.statusId, label: 'Search reranking', state: 'ready',
          reason: `Reranked on this Mac (${this.local!.model}); the remote reranker did not answer: ${this.remote.unavailableReason() ?? 'transient failure'}.`,
          impact: '', action: '' });
      }
    }
    return fromLocal;
  }
}
