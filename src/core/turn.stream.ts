// A transport can ignore AbortSignal while waiting for headers or another
// chunk. Stop consuming immediately. Cleanup may itself be behind that read,
// so never wait on it after cancellation. Only use for provider reads.
export async function* turnStream<T>(source: AsyncGenerator<T>, signal?: AbortSignal): AsyncGenerator<T> {
  if (!signal) { yield* source; return; }
  let ended = false;
  try {
    while (!signal.aborted) {
      let abort!: () => void;
      const item = await new Promise<IteratorResult<T>>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        source.next().then(resolve, reject);
      }).finally(() => signal.removeEventListener('abort', abort));
      signal.throwIfAborted();
      if (item.done) { ended = true; return; }
      yield item.value;
    }
  } finally {
    if (!ended) {
      const close = source.return(undefined);
      if (signal.aborted) void close.catch(() => {});
      else await close;
    }
  }
}
