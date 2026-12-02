import { describe, expect, it, vi } from "vitest";
import { HlMarkets, type InfoFetcher } from "../src/rails/hyperliquid/markets.js";
import { QuoteRejected } from "../src/rails/errors.js";

const u = (name: string, szDecimals = 3) => ({ name, szDecimals, maxLeverage: 20 });

function fetcher(metaByDex: Record<string, string[]>, book?: unknown): InfoFetcher & { calls: unknown[] } {
  const calls: unknown[] = [];
  const f = vi.fn(async (body: any) => {
    calls.push(body);
    if (body.type === "perpDexs") return [null, { name: "xyz" }, { name: "flx" }];
    if (body.type === "meta") return { universe: (metaByDex[body.dex ?? ""] ?? []).map((n) => u(n)) };
    if (body.type === "l2Book") return book;
    throw new Error(`unexpected ${body.type}`);
  }) as unknown as InfoFetcher & { calls: unknown[] };
  f.calls = calls;
  return f;
}

describe("HlMarkets.resolve", () => {
  it("main dex asset id is the universe index (mainnet BTC = 0)", async () => {
    const m = new HlMarkets("mainnet", fetcher({ "": ["BTC", "ETH"] }));
    expect(await m.resolve("BTC")).toMatchObject({ coin: "BTC", dex: "", assetId: 0, szDecimals: 3 });
  });

  it("uses the network's own meta (testnet BTC at index 3)", async () => {
    const m = new HlMarkets("testnet", fetcher({ "": ["SOL", "APT", "ATOM", "BTC"] }));
    expect((await m.resolve("BTC")).assetId).toBe(3);
  });

  it("HIP-3 dex asset id = 100000 + dexIndex*10000 + index", async () => {
    const m = new HlMarkets("mainnet", fetcher({ xyz: ["xyz:XYZ100", "xyz:TSLA", "xyz:NVDA"] }));
    expect(await m.resolve("xyz:NVDA")).toMatchObject({ dex: "xyz", assetId: 110002 });
  });

  it("second HIP-3 dex index offsets correctly", async () => {
    const m = new HlMarkets("mainnet", fetcher({ flx: ["flx:OIL"] }));
    expect((await m.resolve("flx:OIL")).assetId).toBe(120000);
  });

  it("unknown coin rejects with QuoteRejected", async () => {
    const m = new HlMarkets("mainnet", fetcher({ "": ["BTC"] }));
    await expect(m.resolve("NOPE")).rejects.toBeInstanceOf(QuoteRejected);
    await expect(m.resolve("NOPE")).rejects.toThrow(/unknown HL asset/);
  });

  it("caches meta per dex", async () => {
    const f = fetcher({ "": ["BTC", "ETH"] });
    const m = new HlMarkets("mainnet", f);
    await m.resolve("BTC");
    await m.resolve("ETH");
    expect(f.calls.filter((c: any) => c.type === "meta")).toHaveLength(1);
  });
});

describe("HlMarkets.l2Book / mid", () => {
  const raw = {
    coin: "BTC",
    time: 123,
    levels: [
      [{ px: "99", sz: "2", n: 1 }, { px: "98", sz: "1", n: 1 }],
      [{ px: "101", sz: "1.5", n: 1 }, { px: "102", sz: "3", n: 1 }],
    ],
  };
  it("parses string levels into numbers, bids desc and asks asc", async () => {
    const m = new HlMarkets("mainnet", fetcher({}, raw));
    const b = await m.l2Book("BTC");
    expect(b.bids).toEqual([{ px: 99, sz: 2 }, { px: 98, sz: 1 }]);
    expect(b.asks).toEqual([{ px: 101, sz: 1.5 }, { px: 102, sz: 3 }]);
    expect(b.time).toBe(123);
  });
  it("mid is the average of best bid and ask", async () => {
    const m = new HlMarkets("mainnet", fetcher({}, raw));
    expect(await m.mid("BTC")).toBe(100);
  });
  it("empty side rejects", async () => {
    const m = new HlMarkets("mainnet", fetcher({}, { ...raw, levels: [[], raw.levels[1]] }));
    await expect(m.mid("BTC")).rejects.toBeInstanceOf(QuoteRejected);
  });
});
