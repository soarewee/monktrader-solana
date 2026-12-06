import { beforeEach, describe, expect, it } from "vitest";
import type { CatalogMarket, CatalogProduct } from "../src/catalog/normalize.js";
import type { CatalogStore } from "../src/catalog/store.js";

const p = (o: Partial<CatalogProduct> & Pick<CatalogProduct, "productId" | "entityKey" | "assetClass">): CatalogProduct => ({
  rail: "perp", venue: "phoenix", symbol: o.entityKey, name: `${o.entityKey} perp`, kind: "perp", shortable: true, liquidityUsd: 1e7, volume24hUsd: 1e6, ...o,
});
const m = (o: Partial<CatalogMarket> & Pick<CatalogMarket, "marketId" | "title">): CatalogMarket => ({
  venue: "jupiter", eventTitle: o.title, rules: "r", url: "u", closesAt: "2027-06-01T00:00:00.000Z", tags: [], matchKeys: [], volumeUsd: 50_000, liquidityUsd: 1000, executable: true, ...o,
});

const T1 = new Date("2026-11-28T00:00:00Z");
const T2 = new Date("2026-11-29T00:00:00Z");
const NOW = Date.parse("2026-11-29T01:00:00Z");

const PRODUCTS: CatalogProduct[] = [
  p({ productId: "NVDA", entityKey: "NVDA", assetClass: "equity" }),
  p({ productId: "NVDA", venue: "pacifica", entityKey: "NVDA", assetClass: "equity", liquidityUsd: 9e6 }),
  p({ productId: "BTC", entityKey: "BTC", assetClass: "crypto" }),
  p({ productId: "GOLD", entityKey: "GOLD", assetClass: "commodity" }),
  p({ productId: "CL", entityKey: "CL", assetClass: "commodity" }),
  p({ productId: "mint-GLDx", rail: "spot", venue: "jupiter", symbol: "GLDx", entityKey: "GLD", assetClass: "equity", kind: "spot", shortable: false, issuer: "xstocks", liquidityUsd: 400_000 }),
  p({ productId: "10Y", entityKey: "10Y", assetClass: "rates" }),
  p({ productId: "mint-NVDAx", rail: "spot", venue: "jupiter", symbol: "NVDAx", entityKey: "NVDA", assetClass: "equity", kind: "spot", shortable: false, issuer: "xstocks", liquidityUsd: 300_000 }),
  p({ productId: "mint-thinNVDAon", rail: "spot", venue: "jupiter", symbol: "NVDAon", entityKey: "NVDA", assetClass: "equity", kind: "spot", shortable: false, issuer: "ondo", liquidityUsd: 1_000 }),
  p({ productId: "mint-OPENAI", rail: "spot", venue: "jupiter", symbol: "OPENAI", entityKey: "OPENAI", assetClass: "private", kind: "spot", shortable: false, issuer: "prestocks", liquidityUsd: 20_000 }),
  p({ productId: "mint-BTC", rail: "spot", venue: "jupiter", symbol: "BTC", entityKey: "BTC", assetClass: "crypto", kind: "spot", shortable: false, liquidityUsd: 500_000 }),
];
const MARKETS: CatalogMarket[] = [
  m({ marketId: "0xfed", title: "Fed cuts rates in December?", tags: ["Economy"], matchKeys: ["pm:fed"] }),
  m({ marketId: "0xnba", title: "Lakers win the NBA Finals?", tags: ["Sports"], volumeUsd: 2_000_000 }),
  m({ marketId: "0xsoon", title: "Fed speaker says rates today?", closesAt: "2026-11-29T01:30:00.000Z" }),
  m({ marketId: "0xthin", title: "Fed tiny market", volumeUsd: 10 }),
  m({ marketId: "7", venue: "phoenix", title: "Fed cuts rates in December?", executable: false }),
];

/** Shared behaviour both catalog stores must have (memory in the unit suite, Postgres in test:pg). */
export function catalogStoreContract(name: string, make: () => Promise<CatalogStore>) {
  describe(`${name} catalog store`, () => {
    let s: CatalogStore;
    beforeEach(async () => {
      s = await make();
      await s.upsertProducts("phoenix", PRODUCTS.filter((x) => x.venue === "phoenix"), T1);
      await s.upsertProducts("pacifica", PRODUCTS.filter((x) => x.venue === "pacifica"), T1);
      await s.upsertProducts("jupiter", PRODUCTS.filter((x) => x.rail === "spot"), T1);
      await s.upsertMarkets("jupiter-prediction", MARKETS.filter((x) => x.venue === "jupiter"), T1);
      await s.upsertMarkets("second-source", MARKETS.filter((x) => x.venue === "phoenix"), T1);
    });

    it("listed: every product the menu can trade, once per ticker and asset class, with its kinds", async () => {
      const menu = await s.listed();
      expect(menu).toContainEqual({ ticker: "NVDA", assetClass: "equity", kinds: ["perp", "spot"] });
      expect(menu).toContainEqual({ ticker: "10Y", assetClass: "rates", kinds: ["perp"] });
      expect(menu.filter((l) => l.ticker === "NVDA")).toHaveLength(1);
      expect(menu).toContainEqual({ ticker: "OPENAI", assetClass: "private", kinds: ["spot"] }); // PreStocks: no liquidity bar
    });
    it("listed includes spot-only tokens above the liquidity bar, not thin ones", async () => {
      await s.upsertProducts("jupiter", [
        p({ productId: "mint-SOL", rail: "spot", venue: "jupiter", symbol: "SOL", entityKey: "SOL", assetClass: "crypto", kind: "spot", shortable: false, liquidityUsd: 2_000_000 }),
        p({ productId: "mint-THIN", rail: "spot", venue: "jupiter", symbol: "THIN", entityKey: "THIN", assetClass: "crypto", kind: "spot", shortable: false, liquidityUsd: 10 }),
      ], T1);
      const menu = await s.listed();
      expect(menu).toContainEqual({ ticker: "SOL", assetClass: "crypto", kinds: ["spot"] });
      expect(menu.find((l) => l.ticker === "THIN")).toBeUndefined();
    });
    it("listed gives the venue's name for a ticker, so two things under one ticker can be told apart", async () => {
      await s.upsertProducts("pacifica", [p({ productId: "BP", rail: "perp", venue: "pacifica", entityKey: "BP", assetClass: "equity", name: "BP perp (Pacifica)" })], T1);
      await s.upsertProducts("phoenix", [p({ productId: "BP", rail: "perp", venue: "phoenix", entityKey: "BP", assetClass: "crypto", name: "Backpack perp (Phoenix)" })], T1);
      const menu = await s.listed();
      expect(menu).toContainEqual({ ticker: "BP", assetClass: "crypto", kinds: ["perp"], name: "Backpack" });
      // The name is found on any venue's row, not only on the deepest one.
      await s.upsertProducts("pacifica", [p({ productId: "ADA", rail: "perp", venue: "pacifica", entityKey: "ADA", assetClass: "crypto", name: "ADA perp (Pacifica)", liquidityUsd: 9e9 })], T1);
      await s.upsertProducts("phoenix", [p({ productId: "ADA", rail: "perp", venue: "phoenix", entityKey: "ADA", assetClass: "crypto", name: "Cardano perp (Phoenix)" })], T1);
      expect(await s.listed()).toContainEqual({ ticker: "ADA", assetClass: "crypto", kinds: ["perp"], name: "Cardano" });
      expect(menu).toContainEqual({ ticker: "BP", assetClass: "equity", kinds: ["perp"] });
    });
    it("two venues same perp product coexist", async () => {
      await s.upsertProducts("pacifica", [p({ productId: "NVDA", rail: "perp", venue: "pacifica", entityKey: "NVDA", assetClass: "equity" })], T1);
      await s.upsertProducts("phoenix", [p({ productId: "NVDA", rail: "perp", venue: "phoenix", entityKey: "NVDA", assetClass: "equity", liquidityUsd: 5e6 })], T1);
      const nvda = (await s.products(["NVDA"], "company")).filter((x) => x.productId === "NVDA").map((x) => x.venue).sort();
      expect(nvda).toEqual(["pacifica", "phoenix"]);
    });
    it("earn assets are cash on the menu", async () => {
      await s.upsertProducts("jupiter-lend", [p({ productId: "mint-USDC", rail: "earn", venue: "jupiter-lend", symbol: "USDC", entityKey: "USDC", assetClass: "cash", kind: "earn", shortable: false, liquidityUsd: 4e8 })], T1);
      expect(await s.listed()).toContainEqual({ ticker: "USDC", assetClass: "cash", kinds: ["earn"] });
      expect((await s.products(["USDC"], "cash")).map((x) => x.venue)).toEqual(["jupiter-lend"]);
    });

    it("products: a company ticker gets stock perps and liquid stock tokens, never crypto; input is normalized", async () => {
      const ids = (await s.products([" $nvda ", "drop;table"], "company")).map((x) => `${x.venue}:${x.productId}`);
      expect(ids).toEqual(["phoenix:NVDA", "pacifica:NVDA", "jupiter:mint-NVDAx"]); // deepest first
    });
    it("products: company means stocks, commodity means commodities (crude CL is not Colgate) plus stock-wrapped funds", async () => {
      expect(await s.products(["CL"], "company")).toEqual([]);
      expect((await s.products(["CL", "GLD"], "commodity")).map((x) => x.productId).sort()).toEqual(["CL", "mint-GLDx"]);
      expect((await s.products(["10Y"], "company")).map((x) => x.productId)).toEqual([]);
      // A yield or a currency is its own kind: it answers to "macro" and to nothing else.
      expect((await s.products(["10Y"], "macro")).map((x) => x.productId)).toEqual(["10Y"]);
      expect((await s.products(["10Y"], "commodity")).map((x) => x.productId)).toEqual([]);
    });
    it("products: a token ticker gets crypto only, with the crypto liquidity bar", async () => {
      expect((await s.products(["BTC"], "token")).map((x) => x.productId)).toEqual(["BTC"]);
      expect((await s.products(["BTC"], "token", { minCryptoLiquidityUsd: 100_000 })).map((x) => x.productId).sort()).toEqual(["BTC", "mint-BTC"]);
    });
    it("products: PreStocks have no liquidity bar (they are the only route to that exposure)", async () => {
      expect((await s.products(["OPENAI"], "company")).map((x) => x.productId)).toEqual(["mint-OPENAI"]);
    });

    it("predictions: every word must match, liquid, open for at least an hour, most traded first", async () => {
      const rows = await s.predictions("fed rates", { now: NOW });
      expect(rows.map((r) => `${r.venue}:${r.marketId}`)).toEqual(["jupiter:0xfed", "phoenix:7"]);
      expect((await s.predictions("fed rates", { now: NOW, executableOnly: true })).map((r) => r.marketId)).toEqual(["0xfed"]);
    });
    it("predictions: tag filter and empty query browse a topic", async () => {
      expect((await s.predictions("", { now: NOW, tags: ["sports"] })).map((r) => r.marketId)).toEqual(["0xnba"]);
    });

    it("upsert tolerates the same id twice in one batch (last one wins)", async () => {
      await s.upsertMarkets("jupiter-prediction", [m({ marketId: "0xdup", title: "dup one" }), m({ marketId: "0xdup", title: "dup two" })], T2);
      expect((await s.predictions("dup", { now: NOW })).map((r) => r.title)).toEqual(["dup two"]);
    });

    it("sweep: rows a successful sync didn't see are closed; other sources untouched; a row that returns reopens", async () => {
      await s.upsertProducts("pacifica", [], T2);
      await s.sweep("products", "pacifica", T2);
      await s.upsertMarkets("jupiter-prediction", MARKETS.filter((x) => x.venue === "jupiter" && x.marketId !== "0xfed"), T2);
      await s.sweep("markets", "jupiter-prediction", T2);
      expect((await s.products(["NVDA"], "company")).map((x) => `${x.venue}:${x.productId}`).sort()).toEqual(["jupiter:mint-NVDAx", "phoenix:NVDA"]);
      expect((await s.predictions("fed rates", { now: NOW })).map((r) => r.marketId)).toEqual(["7"]);
      expect((await s.counts()).products.jupiter).toBe(5);

      await s.upsertProducts("pacifica", PRODUCTS.filter((x) => x.venue === "pacifica"), new Date("2026-11-30T00:00:00Z"));
      expect((await s.products(["NVDA"], "company")).map((x) => x.venue)).toContain("pacifica");
    });

    it("snapshot: what was live at a moment, for building fine-tuning sets", async () => {
      await s.upsertProducts("pacifica", [], T2);
      await s.sweep("products", "pacifica", T2);
      const before = await s.snapshot(new Date("2026-11-28T12:00:00Z"));
      const after = await s.snapshot(new Date("2026-11-29T12:00:00Z"));
      expect(before.products.map((x) => x.venue)).toContain("pacifica");
      expect(after.products.map((x) => x.venue)).not.toContain("pacifica");
      expect(before.markets).toHaveLength(MARKETS.length);
      expect(before.markets[0]).not.toHaveProperty("rules", "r"); // rules only when asked
      const page1 = await s.snapshot(new Date("2026-11-28T12:00:00Z"), { limit: 2 });
      expect(page1.markets).toHaveLength(2);
      const page2 = await s.snapshot(new Date("2026-11-28T12:00:00Z"), { limit: 2, after: page1.nextCursor! });
      expect(page2.products).toEqual([]); // products come with the first page only
      expect(page2.markets.map((x) => x.marketId)).not.toContain(page1.markets[0]!.marketId);
      expect((await s.snapshot(new Date("2026-11-28T12:00:00Z"), { includeRules: true })).markets[0]!.rules).toBe("r");
      expect((await s.snapshot(new Date("2026-01-01T00:00:00Z"))).products).toHaveLength(0);
    });
  });
}
