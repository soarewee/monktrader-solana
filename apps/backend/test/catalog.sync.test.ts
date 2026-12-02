import { describe, expect, it } from "vitest";
import type { CatalogMarket, CatalogProduct } from "../src/catalog/normalize.js";
import { MemoryCatalogStore } from "../src/catalog/store.js";
import { CatalogSyncer, polymarketPages, syncCatalog, type CatalogSource } from "../src/catalog/sync.js";

const prod = (id: string): CatalogProduct => ({
  rail: "hyperliquid", productId: id, venue: "hyperliquid", symbol: id, name: id, assetClass: "crypto", kind: "perp", shortable: true, entityKey: id, liquidityUsd: 1, volume24hUsd: 1,
});
const mkt = (id: string): CatalogMarket => ({
  venue: "polymarket", marketId: id, eventTitle: id, title: `fed ${id}`, rules: "", url: "", closesAt: null, tags: [], matchKeys: [], volumeUsd: 1e6, liquidityUsd: 0, executable: true,
});
async function* pages<T>(...ps: T[][]) {
  for (const p of ps) yield p;
}

describe("syncCatalog", () => {
  it("upserts each source page by page and sweeps only sources that finished", async () => {
    const store = new MemoryCatalogStore();
    const t0 = new Date("2026-11-28T00:00:00Z");
    await store.upsertProducts("hyperliquid", [prod("BTC"), prod("OLD")], t0);
    await store.upsertMarkets("polymarket", [mkt("a"), mkt("gone")], t0);

    const sources: CatalogSource[] = [
      { kind: "products", name: "hyperliquid", pages: () => pages([prod("BTC")], [prod("ETH")]) },
      {
        kind: "markets", name: "polymarket",
        pages: async function* () {
          yield [mkt("a")];
          throw new Error("gamma 500");
        },
      },
    ];
    const report = await syncCatalog(store, sources, () => new Date("2026-11-29T00:00:00Z"));

    expect(report.sources).toEqual([
      { name: "hyperliquid", kind: "products", ok: true, count: 2 },
      { name: "polymarket", kind: "markets", ok: false, count: 1, error: "gamma 500" },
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
    await store.upsertMarkets("polymarket", Array.from({ length: 10 }, (_, i) => mkt(`m${i}`)), t0);
    const report = await syncCatalog(store, [{ kind: "markets", name: "polymarket", pages: () => pages([mkt("m0")]) }], () => new Date("2026-11-29T00:00:00Z"));
    expect(report.sources[0]).toMatchObject({ ok: false, count: 1, error: expect.stringMatching(/only 1 of 10/) });
    expect((await store.counts()).markets.polymarket).toBe(10);
    const empty = await syncCatalog(store, [{ kind: "markets", name: "polymarket", pages: () => pages<CatalogMarket>([]) }]);
    expect(empty.sources[0]).toMatchObject({ ok: false, count: 0 });
  });
});

describe("polymarketPages", () => {
  const event = (slug: string) => ({ slug, title: slug, markets: [{ conditionId: `0x${slug}`, question: slug, active: true, closed: false }] });

  it("follows the keyset cursor until a page has no next cursor", async () => {
    const urls: string[] = [];
    const get = async (u: string) => {
      urls.push(u);
      return u.includes("after_cursor=c1") ? { events: [event("b")], next_cursor: null } : { events: [event("a")], next_cursor: "c1" };
    };
    const ids: string[] = [];
    for await (const page of polymarketPages(get)) ids.push(...page.map((m) => m.marketId));
    expect(ids).toEqual(["0xa", "0xb"]);
    expect(urls[0]).toContain("/events/keyset?active=true&closed=false&limit=100");
  });
  it("stops on an empty page, and at the page cap even if the cursor keeps coming", async () => {
    let calls = 0;
    const endless = async () => ({ events: [event(`e${calls++}`)], next_cursor: "again" });
    let n = 0;
    for await (const _ of polymarketPages(endless, { maxPages: 3 })) n++;
    expect(n).toBe(3);
    const empty = async () => ({ events: [], next_cursor: "again" });
    let m = 0;
    for await (const _ of polymarketPages(empty)) m++;
    expect(m).toBe(0);
  });
  it("a cap hit is an error, so the sync doesn't sweep markets past the cap", async () => {
    const endless = async () => ({ events: [event("x")], next_cursor: "again" });
    const store = new MemoryCatalogStore();
    const report = await syncCatalog(store, [{ kind: "markets", name: "polymarket", pages: () => polymarketPages(endless, { maxPages: 2, failOnCap: true }) }]);
    expect(report.sources[0]).toMatchObject({ ok: false, error: expect.stringMatching(/page cap/) });
  });
});

describe("CatalogSyncer", () => {
  it("runs one sync at a time; a second trigger while running reports already_running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: CatalogSource = {
      kind: "products", name: "hyperliquid",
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
