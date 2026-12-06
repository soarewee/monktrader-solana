import { describe, expect, it, vi } from "vitest";
import { MarkCache } from "../src/engine/paper/markCache.js";

describe("MarkCache", () => {
  it("serves a fresh price without calling the venue again, and shares one call between concurrent readers", async () => {
    let now = 1_000;
    const c = new MarkCache({ ttlMs: 2_000, now: () => now });
    const fetch = vi.fn(async () => 10);
    const [a, b] = await Promise.all([c.get("k", fetch), c.get("k", fetch)]);
    expect(a).toEqual({ price: 10, at: 1_000 });
    expect(b).toBe(a);
    now += 1_999;
    await c.get("k", fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
    now += 2;
    await c.get("k", fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps the last price, with its time, when the venue fails", async () => {
    let now = 0;
    const c = new MarkCache({ ttlMs: 2_000, staleMs: 60_000, now: () => now });
    await c.get("k", async () => 10);
    now = 30_000;
    const fail = async () => { throw new Error("HTTP 429"); };
    expect(await c.get("k", fail)).toEqual({ price: 10, at: 0 });
    now = 60_001;
    await expect(c.get("k", fail)).rejects.toThrow("HTTP 429");
  });

  it("has no price when the venue never answered", async () => {
    const c = new MarkCache();
    await expect(c.get("k", async () => { throw new Error("down"); })).rejects.toThrow("down");
    await expect(c.get("n", async () => NaN)).rejects.toThrow("no price");
  });
});
