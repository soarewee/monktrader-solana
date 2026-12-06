export interface Marked {
  price: number;
  /** When this price was read from the venue (ms). */
  at: number;
}

export interface MarkCacheOptions {
  /** A price this fresh is served as is, with no venue call. */
  ttlMs?: number;
  /** When the venue fails, the last price is served if it is no older than this. */
  staleMs?: number;
  now?: () => number;
}

/**
 * Mark prices shared by every request. The same product held in several baskets, by several users, or asked for by
 * someone pressing Refresh again costs one venue call per `ttlMs`, and a venue that fails (rate limit, timeout)
 * shows its last price with its time instead of no price at all.
 */
export class MarkCache {
  private readonly seen = new Map<string, Marked>();
  private readonly inflight = new Map<string, Promise<Marked>>();
  private readonly ttlMs: number;
  private readonly staleMs: number;
  private readonly now: () => number;

  constructor(opts: MarkCacheOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 2_000;
    this.staleMs = opts.staleMs ?? 10 * 60_000;
    this.now = opts.now ?? Date.now;
  }

  get(key: string, fetch: () => Promise<number>): Promise<Marked> {
    const last = this.seen.get(key);
    if (last && this.now() - last.at < this.ttlMs) return Promise.resolve(last);
    const running = this.inflight.get(key);
    if (running) return running;
    const p = (async (): Promise<Marked> => {
      try {
        const price = await fetch();
        if (!Number.isFinite(price)) throw new Error("no price");
        const m = { price, at: this.now() };
        this.seen.set(key, m);
        return m;
      } catch (e) {
        if (last && this.now() - last.at <= this.staleMs) return last;
        throw e;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, p);
    return p;
  }
}
