export const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8787";

export type ApiResult = { ok: boolean; status: number; body: any };

export async function api(token: string | null, path: string, body?: unknown): Promise<ApiResult> {
  const res = await fetch(`${API_URL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  return { ok: res.ok, status: res.status, body: parsed };
}
