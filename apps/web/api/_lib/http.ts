/** Small fetch helpers for the desk functions: a timeout, JSON, and a per-instance cache that drops failures. */

declare const process: { env: Record<string, string | undefined> };

export const env = (name: string): string | undefined => {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
};

export class UpstreamError extends Error {
  constructor(readonly source: string, readonly status: number, message: string) {
    super(`${source} ${status}: ${message}`);
  }
}

export async function fetchJson<T>(url: string, init: RequestInit & { source: string; timeoutMs?: number }): Promise<T> {
  const { source, timeoutMs = 12_000, ...rest } = init;
  const res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 200);
    throw new UpstreamError(source, res.status, body);
  }
  return (await res.json()) as T;
}

const cache = new Map<string, { at: number; ttl: number; value: Promise<unknown> }>();

/** One request per key per `ttlMs` on a warm instance. A failed request is forgotten so the next call retries. */
export function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), ttl: ttlMs, value });
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return value;
}

/** JSON reply with CDN caching: Vercel's edge serves it for `sMaxAge` seconds and refreshes it in the background. */
export function json(body: unknown, sMaxAge: number, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": status === 200 ? `public, max-age=0, s-maxage=${sMaxAge}, stale-while-revalidate=${sMaxAge * 5}` : "no-store",
    },
  });
}

export function fail(err: unknown): Response {
  const message = err instanceof Error ? err.message : String(err);
  const status = err instanceof UpstreamError && err.status === 400 ? 400 : 502;
  return json({ error: message.slice(0, 300) }, 0, status);
}

export const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
