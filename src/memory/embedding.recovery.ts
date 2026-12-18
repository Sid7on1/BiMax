/** One small repair per store after a successful query. A failed passage
 * request must not stall every subsequent search or disable lexical ranking. */
export class EmbeddingRecovery {
  private active?: Promise<void>;
  private retryAt = 0;

  async run(repair: (batch: number) => Promise<{ embedded: number; pending: number }>): Promise<void> {
    if (!this.active && Date.now() >= this.retryAt) {
      this.active = repair(8).then(({ embedded, pending }) => {
        if (!embedded && pending) this.retryAt = Date.now() + 30_000;
      }).catch(() => {
        this.retryAt = Date.now() + 30_000;
      }).finally(() => { this.active = undefined; });
    }
    if (!this.active) return;
    // Slow recovery can finish in the background. Other calls share it.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.active, new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
    } finally {
      clearTimeout(timer);
    }
  }
}
