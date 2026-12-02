import { describe, expect, it } from "vitest";
import type { CatalogMarket, CatalogProduct } from "../src/catalog/normalize.js";
import { MemoryCatalogStore } from "../src/catalog/store.js";
import { CatalogSyncer, syncCatalog, type CatalogSource } from "../src/catalog/sync.js";

const prod = (id: string): CatalogProduct => ({
  rail: "perp", productId: id, venue: "phoenix", symbol: id, name: id, assetClass: "crypto", kind: "perp", shortable: true, entityKey: id, liquidityUsd: 1, volume24hUsd: 1,
});
const mkt = (id: string): CatalogMarket => ({
  venue: "jupiter", marketId: id, eventTitle: id, title: `fed ${id}`, rules: "", url: "", closesAt: null, tags: [], matchKeys: [], volumeUsd: 1e6, liquidityUsd: 0, executable: true,
});
async function* pages<T>(...ps: T[][]) {
  for (const p of ps) yield p;
}

describe("syncCatalog", () => {
  it("upserts each source page by page and sweeps only sources that finished", async () => {
    const store = new MemoryCatalogStore();
    const t0 = new Date("2026-11-28T00:00:00Z");
    await store.upsertProducts("phoenix", [prod("BTC"), prod("OLD")], t0);
    await store.upsertMarkets("jupiter-prediction", [mkt("a"), mkt("gone")], t0);

    const sources: CatalogSource[] = [
      { kind: "products", name: "phoenix", pages: () => pages([prod("BTC")], [prod("ETH")]) },
      {
        kind: "markets", name: "jupiter-prediction",
        pages: async function* () {
          yield [mkt("a")];
          throw new Error("gamma 500");
        },
      },
    ];
    const report = await syncCatalog(store, sources, () => new Date("2026-11-29T00:00:00Z"));

    expect(report.sources).toEqual([
      { name: "phoenix", kind: "products", ok: true, count: 2 },
      { name: "jupiter-prediction", kind: "markets", ok: false, count: 1, error: "gamma 500" },
    ]);
    expect((await store.products(["BTC", "ETH", "OLD"], "token")).map((p) => p.productId).sort()).toEqual(["BTC", "ETH"]);
    // The failed source keeps its old rows: a partial page set must not close markets it simply didn't reach.
    expect((await store.predictions("fed", { now: 0 })).map((m) => m.marketId).sort()).toEqual(["a", "gone"]);
  });
});

describe("syncCatalog shrink guard", () => {
  it("an empty or collapsed listing is reported as a failure and nothing is closed", async () => {
    const store = new MemoryCatalogStore();
    const t0 = new Date("2026-11-28T00:00:00Z");
    await store.upsertMarkets("jupiter-prediction", Array.from({ length: 10 }, (_, i) => mkt(`m${i}`)), t0);
    const report = await syncCatalog(store, [{ kind: "markets", name: "jupiter-prediction", pages: () => pages([mkt("m0")]) }], () => new Date("2026-11-29T00:00:00Z"));
    expect(report.sources[0]).toMatchObject({ ok: false, count: 1, error: expect.stringMatching(/only 1 of 10/) });
    expect((await store.counts()).markets["jupiter-prediction"]).toBe(10);
    const empty = await syncCatalog(store, [{ kind: "markets", name: "jupiter-prediction", pages: () => pages<CatalogMarket>([]) }]);
    expect(empty.sources[0]).toMatchObject({ ok: false, count: 0 });
  });
});

describe("CatalogSyncer", () => {
  it("runs one sync at a time; a second trigger while running reports already_running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: CatalogSource = {
      kind: "products", name: "phoenix",
      pages: async function* () {
        await gate;
        yield [prod("BTC")];
      },
    };
    const syncer = new CatalogSyncer({ store: new MemoryCatalogStore(), sources: () => [slow] });
    const first = syncer.run();
    expect(await syncer.run()).toEqual({ status: "already_running" });
    release();
    expect(await first).toMatchObject({ status: "done", report: { sources: [{ ok: true, count: 1 }] } });
    expect(syncer.running).toBe(false);
  });
  it("uses the cross-instance lock when given one and skips when another instance holds it", async () => {
    const syncer = new CatalogSyncer({ store: new MemoryCatalogStore(), sources: () => [], lock: async () => null });
    expect(await syncer.run()).toEqual({ status: "already_running" });
  });
});

import { defaultSources } from "../src/catalog/sync.js";

describe("defaultSources", () => {
  const TSLA = "TSLAqBbv4CNCnzWFeB7LmydAyEiNMJtve7DYKLpdK4S";
  const get = async (url: string): Promise<unknown> => {
    if (url.includes("api.backpack.exchange/api/v1/assets")) return [{ symbol: "TSLA.US", tokens: [{ blockchain: "Solana", contractAddress: TSLA }] }];
    if (url.includes("/tokens/v2/tag?query=verified")) return [{ id: "So111", name: "Wrapped SOL", symbol: "SOL", isVerified: true, liquidity: 5e8, tags: ["verified"] }];
    if (url.includes("/tokens/v2/stocks/24h")) return [{ id: TSLA, name: "Tesla", symbol: "TSLA", isVerified: true, liquidity: 2e6, tags: ["verified", "stocks", "rwa", "backpack"] }];
    if (url.includes("perp-api.phoenix.trade/v1/view/exchange/markets")) return [{ symbol: "SOL", marketStatus: "active", metadata: { assetClass: "crypto" }, tickSize: 1, baseLotsDecimals: 2, takerFee: 0.00035, makerFee: 0 }];
    if (url.includes("api.pacifica.fi/api/v1/info")) return { success: true, data: [{ symbol: "SOL", lot_size: "0.01", tick_size: "0.01", min_order_size: "10", instrument_type: "perpetual" }] };
    if (url.includes("/lend/v1/earn/tokens")) return [{ address: "jlUSDC", symbol: "jlUSDC", decimals: 6, assetAddress: "USDCmint", asset: { address: "USDCmint", symbol: "USDC", decimals: 6, price: "1" }, convertToAssets: "1070000", supplyRate: "365", rewardsRate: "24", totalRate: "389", totalAssets: "1000000" }];
    if (url.includes("/prediction/v1/events")) {
      const start = Number(new URL(url).searchParams.get("start"));
      return start === 0
        ? { data: [{ eventId: "E1", metadata: { title: "Fed" }, markets: [{ provider: "polymarket", marketId: "POLY-1", status: "open", title: "Cut in Dec", pricing: { volume: 5e5 } }] }], pagination: { hasNext: false } }
        : { data: [], pagination: { hasNext: false } };
    }
    throw new Error(`unexpected ${url}`);
  };
  it("lists Jupiter tokens plus Backpack stocks verified against Backpack's mints, and Jupiter prediction markets", async () => {
    const store = new MemoryCatalogStore();
    const report = await syncCatalog(store, defaultSources({ get, jupiterApiKey: "k" }));
    expect(report.sources.map((s) => [s.name, s.ok, s.count])).toEqual([["jupiter", true, 2], ["phoenix", true, 1], ["pacifica", true, 1], ["jupiter-lend", true, 1], ["jupiter-prediction", true, 1]]);
    expect((await store.products(["TSLA"], "company")).map((p) => [p.productId, p.issuer])).toEqual([[TSLA, "backpack"]]);
    expect((await store.predictions("cut", { now: Date.parse("2026-12-01") })).map((m) => m.marketId)).toEqual(["POLY-1"]);
  });
});

import { HttpError } from "../src/lib/http.js";

describe("jupiter-prediction source pacing", () => {
  it("waits between pages and retries a 429 instead of failing the sync", async () => {
    const waits: number[] = [];
    let calls = 0;
    const get = async (url: string): Promise<unknown> => {
      if (!url.includes("/prediction/v1/events")) return [];
      calls++;
      if (calls === 2) throw new HttpError(429, { code: 429 }, url);
      const start = Number(new URL(url).searchParams.get("start"));
      const ev = { eventId: `E${start}`, metadata: { title: `Event ${start}` }, markets: [{ provider: "polymarket", marketId: `M${start}`, status: "open" }] };
      return { data: [ev], pagination: { hasNext: start === 0 } };
    };
    const src = defaultSources({ get, jupiterApiKey: "k", sleep: async (ms) => void waits.push(ms) }).find((s) => s.name === "jupiter-prediction")!;
    const rows: string[] = [];
    for await (const page of src.pages() as AsyncIterable<{ marketId: string }[]>) rows.push(...page.map((m) => m.marketId));
    expect(rows).toEqual(["M0", "M50"]);
    expect(waits.length).toBeGreaterThanOrEqual(2); // one pause between pages, one backoff after the 429
  });
});
