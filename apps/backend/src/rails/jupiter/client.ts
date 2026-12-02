import { getJson, HttpError, postJson, type RequestInitLite } from "../../lib/http.js";
import { RegionBlockedError } from "../errors.js";

export interface JupiterHttp {
  get(url: string, init?: RequestInitLite): Promise<unknown>;
  post(url: string, body: unknown, init?: RequestInitLite): Promise<unknown>;
}

const defaultHttp: JupiterHttp = { get: getJson, post: postJson };

const GET_RETRIES = 2;
const transient = (e: unknown): boolean =>
  e instanceof HttpError && (e.status === 429 || (e.status === 400 && /Failed to get quotes/i.test(JSON.stringify(e.body ?? ""))));

/** Thin Jupiter API client: base URL, x-api-key, region-block mapping. */
export class JupiterClient {
  constructor(
    private readonly apiKey: string,
    private readonly base = "https://api.jup.ag",
    private readonly http: JupiterHttp = defaultHttp,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private init(): RequestInitLite {
    return { headers: { "x-api-key": this.apiKey }, timeoutMs: 20_000 };
  }

  private url(path: string, query?: Record<string, string | number | boolean | undefined>): string {
    const u = new URL(this.base + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    return u.toString();
  }

  /**
   * GETs are idempotent, so a rate limit (429) or Jupiter's transient 400 "Failed to get quotes" (seen live during
   * bursts on the free 1 RPS tier, 2026-12-03) is retried twice with backoff. POSTs (execute) are never retried.
   */
  async get<T>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.wrap(() => this.http.get(this.url(path, query), this.init()))) as T;
      } catch (e) {
        if (attempt >= GET_RETRIES || !transient(e)) throw e;
        await this.sleep(1_100 * 2 ** attempt);
      }
    }
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    return this.wrap(() => this.http.post(this.url(path), body, this.init())) as Promise<T>;
  }

  async delete<T>(path: string, body: unknown): Promise<T> {
    // Only used by prediction sells; fetch directly to keep JupiterHttp minimal.
    return this.wrap(async () => {
      const res = await fetch(this.url(path), {
        method: "DELETE",
        headers: { "content-type": "application/json", ...this.init().headers },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      const parsed = text ? JSON.parse(text) : null;
      if (!res.ok) throw new HttpError(res.status, parsed, path);
      return parsed;
    }) as Promise<T>;
  }

  private async wrap(fn: () => Promise<unknown>): Promise<unknown> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError && (e.body as { code?: string } | null)?.code === "unsupported_region") {
        throw new RegionBlockedError((e.body as { message?: string }).message);
      }
      throw e;
    }
  }
}
