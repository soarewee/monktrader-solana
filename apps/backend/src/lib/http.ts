/** Strips query strings and key-bearing path segments (Alchemy /v2/<key>) so secrets never reach logs. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/v2\/[^/]+/, "/v2/[redacted]");
    return `${u.origin}${path}${u.search ? "?[redacted]" : ""}`;
  } catch {
    return url.replace(/\?.*$/, "?[redacted]");
  }
}

export class HttpError extends Error {
  constructor(public readonly status: number, public readonly body: unknown, url: string) {
    super(`HTTP ${status} from ${redactUrl(url)}: ${typeof body === "string" ? body.slice(0, 200) : JSON.stringify(body).slice(0, 200)}`);
    this.name = "HttpError";
  }
}

export interface RequestInitLite {
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Some venue responses (Jupiter Prediction) contain raw control characters inside strings,
 * which strict JSON.parse rejects. Replace them with spaces before parsing.
 */
export function parseJsonTolerant(text: string): unknown {
  // eslint-disable-next-line no-control-regex
  return JSON.parse(text.replace(/[\u0000-\u001F]/g, " "));
}

async function request<T>(method: string, url: string, body: unknown, init: RequestInitLite = {}): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? parseJsonTolerant(text) : null;
  } catch {
    /* keep raw text */
  }
  if (!res.ok) throw new HttpError(res.status, parsed, url);
  return parsed as T;
}

export const getJson = <T>(url: string, init?: RequestInitLite) => request<T>("GET", url, undefined, init);
export const postJson = <T>(url: string, body: unknown, init?: RequestInitLite) => request<T>("POST", url, body, init);
