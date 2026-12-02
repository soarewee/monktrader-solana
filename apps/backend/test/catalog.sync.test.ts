import { describe, expect, it } from "vitest";
import type { CatalogMarket, CatalogProduct } from "../src/catalog/normalize.js";
import { MemoryCatalogStore } from "../src/catalog/store.js";
import { CatalogSyncer, syncCatalog, type CatalogSource } from "../src/catalog/sync.js";

const prod = (id: string): CatalogProduct => ({
  rail: "perp", productId: id, venue: "hyperliquid", symbol: id, name: id, assetClass: "crypto", kind: "perp", shortable: true, entityKey: id, liquidityUsd: 1, volume24hUsd: 1,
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
