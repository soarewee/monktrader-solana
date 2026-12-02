import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../src/lib/http.js";
import { JupiterClient } from "../src/rails/jupiter/client.js";

describe("JupiterClient retries", () => {
  const flaky = (failures: HttpError[]) => {
    let n = 0;
    return { get: vi.fn(async () => { if (n < failures.length) throw failures[n++]; return { ok: true }; }), post: vi.fn(async () => { throw failures[0]; }) };
  };
  const quotesFailed = new HttpError(400, { error: "Failed to get quotes" }, "u");
  const limited = new HttpError(429, { code: 429 }, "u");

  it("retries a GET that hit the rate limit or Jupiter's transient 'Failed to get quotes', then succeeds", async () => {
    const http = flaky([quotesFailed, limited]);
    const sleeps: number[] = [];
    const c = new JupiterClient("k", "https://api.jup.ag", http, async (ms) => void sleeps.push(ms));
    expect(await c.get("/swap/v2/order")).toEqual({ ok: true });
    expect(http.get).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([1_100, 2_200]);
  });

  it("gives up after the retries and surfaces the error; other 400s and POSTs are never retried", async () => {
    const c = new JupiterClient("k", "https://api.jup.ag", flaky([quotesFailed, quotesFailed, quotesFailed]), async () => {});
    await expect(c.get("/swap/v2/order")).rejects.toThrow(/Failed to get quotes|400/);
    const bad = flaky([new HttpError(400, { error: "Invalid mint" }, "u")]);
    await expect(new JupiterClient("k", "https://api.jup.ag", bad, async () => {}).get("/x")).rejects.toThrow();
    expect(bad.get).toHaveBeenCalledTimes(1);
    const post = flaky([limited]);
    await expect(new JupiterClient("k", "https://api.jup.ag", post, async () => {}).post("/swap/v2/execute", {})).rejects.toThrow();
    expect(post.post).toHaveBeenCalledTimes(1);
  });
});
