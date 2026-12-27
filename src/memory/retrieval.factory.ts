import type { RetrievalWait } from './retrieval.credentials';
import { RemoteEmbeddingBackend, type EmbeddingCredentials } from './embeddings';
import { ChainedReranker, RemoteReranker } from './rerank';
import { LocalReranker } from './local.rerank';
import { resolveMemorySettings, rerankURLFor, type MemoryModelSettings } from './settings';
import { VectorStore, type VectorStoreOptions } from './vector.store';

export interface MemoryRetrievalOptions {
  /** Embedding and reranking destinations are separate policies, shared by host and workers. */
  resolveChat: () => Promise<EmbeddingCredentials | RetrievalWait | null>;
  settings?: MemoryModelSettings;
  localRerank?: boolean;
  store?: VectorStoreOptions;
}

/** No provider request or local model load occurs during construction. */
export function createMemoryRetrieval(options: MemoryRetrievalOptions) {
  const settings = options.settings ?? resolveMemorySettings();
  // Embeddings and reranking have no provider spend reservations. Keep
  // desktop shifts on lexical retrieval and optional on-device reranking.
  const shift = !!process.env.BIMAX_THREAD_ROOT && process.env.BIMAX_UNATTENDED === '1' && !!process.env.BIMAX_SHIFT_BRANCH;
  const embeddings = new RemoteEmbeddingBackend({
    resolve: async () => shift ? null : settings.embeddingBaseURL
      ? { apiKey: 'local', baseURL: settings.embeddingBaseURL }
      : options.resolveChat(),
    model: settings.embeddingModel,
    dimensions: settings.embeddingDimensions,
  });
  const remoteReranker = new RemoteReranker({
    statusId: 'reranking',
    resolve: async () => {
      if (shift) return null;
      const credentials = await options.resolveChat();
      if (!credentials || 'waitTimeSecs' in credentials) return credentials;
      return { ...credentials, rerankURL: rerankURLFor(credentials.baseURL) };
    },
    model: settings.rerankModel,
  });
  const localReranker = (options.localRerank ?? process.env.BIMAX_LOCAL_RERANK === '1') ? new LocalReranker() : null;
  const reranker = localReranker ? new ChainedReranker(remoteReranker, localReranker) : remoteReranker;
  // A chat key alone should never start background memory requests. Code
  // search has a separate consent gate, so it retains its own backends.
  const memoryEmbeddings = shift || settings.configured?.embeddings === false ? null : embeddings;
  const memoryReranker = shift || settings.configured?.rerank === false ? localReranker : reranker;
  return { embeddings, reranker, localReranker, memoryEmbeddings, memoryReranker,
    store: new VectorStore(memoryEmbeddings, memoryReranker, options.store) };
}
