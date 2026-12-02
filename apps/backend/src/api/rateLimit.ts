/**
 * Fixed-window request counter per key (client IP). In-process: each server instance counts on its own, which is
 * enough to keep one client from making us hammer the venues' public APIs (and getting our egress IP blocked).
 */
export class RateLimiter {
  private readonly hits = new Map<string, { start: number; n: number }>();

  constructor(private readonly opts: { max: number; windowMs: number; now: () => number }) {}

  /** Seconds until the key may call again, or 0 when this call is allowed (and counted). */
  take(key: string): number {
    const now = this.opts.now();
    const w = this.hits.get(key);
    if (!w || now - w.start >= this.opts.windowMs) {
      if (this.hits.size > 10_000) this.prune(now);
      this.hits.set(key, { start: now, n: 1 });
      return 0;
    }
    if (w.n >= this.opts.max) return Math.max(1, Math.ceil((w.start + this.opts.windowMs - now) / 1000));
    w.n++;
    return 0;
  }

  private prune(now: number): void {
    for (const [k, w] of this.hits) if (now - w.start >= this.opts.windowMs) this.hits.delete(k);
  }
}

/** Small TTL cache for public read endpoints whose answer doesn't change second to second. */
export class TtlCache<T> {
  private readonly items = new Map<string, { at: number; value: T }>();

  constructor(private readonly opts: { ttlMs: number; maxEntries: number; now: () => number }) {}

  async get(key: string, load: () => Promise<T>): Promise<T> {
    const now = this.opts.now();
    const hit = this.items.get(key);
    if (hit && now - hit.at < this.opts.ttlMs) return hit.value;
    const value = await load();
    if (this.items.size >= this.opts.maxEntries) this.items.delete(this.items.keys().next().value!);
    this.items.set(key, { at: now, value });
    return value;
  }
}

/** Client IP behind Railway's proxy: it sets X-Real-IP; otherwise the proxy-appended (last) X-Forwarded-For entry. */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const xff = headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean);
  return xff?.at(-1) ?? "unknown";
}
