import { beforeEach, describe, expect, it } from "vitest";
import type { CatalogMarket, CatalogProduct } from "../src/catalog/normalize.js";
import type { CatalogStore } from "../src/catalog/store.js";

const p = (o: Partial<CatalogProduct> & Pick<CatalogProduct, "productId" | "entityKey" | "assetClass">): CatalogProduct => ({
  rail: "hyperliquid", venue: "xyz", symbol: o.entityKey, name: o.productId, kind: "perp", shortable: true, liquidityUsd: 1e7, volume24hUsd: 1e6, ...o,
});
const m = (o: Partial<CatalogMarket> & Pick<CatalogMarket, "marketId" | "title">): CatalogMarket => ({
  venue: "polymarket", eventTitle: o.title, rules: "r", url: "u", closesAt: "2027-06-01T00:00:00.000Z", tags: [], matchKeys: [], volumeUsd: 50_000, liquidityUsd: 1000, executable: true, ...o,
});

const T1 = new Date("2026-11-28T00:00:00Z");
const T2 = new Date("2026-11-29T00:00:00Z");
const NOW = Date.parse("2026-11-29T01:00:00Z");

const PRODUCTS: CatalogProduct[] = [
  p({ productId: "xyz:NVDA", entityKey: "NVDA", assetClass: "equity" }),
  p({ productId: "io:NVDA", venue: "io", entityKey: "NVDA", assetClass: "equity", liquidityUsd: 9e6 }),
  p({ productId: "BTC", venue: "hyperliquid", entityKey: "BTC", assetClass: "crypto" }),
  p({ productId: "xyz:GOLD", entityKey: "GOLD", assetClass: "commodity" }),
  p({ productId: "xyz:CL", entityKey: "CL", assetClass: "commodity" }),
  p({ productId: "mint-GLDx", rail: "jupiter-swap", venue: "jupiter", symbol: "GLDx", entityKey: "GLD", assetClass: "equity", kind: "spot", shortable: false, issuer: "xstocks", liquidityUsd: 400_000 }),
  p({ productId: "para:10Y", venue: "para", entityKey: "10Y", assetClass: "rates" }),
  p({ productId: "mint-NVDAx", rail: "jupiter-swap", venue: "jupiter", symbol: "NVDAx", entityKey: "NVDA", assetClass: "equity", kind: "spot", shortable: false, issuer: "xstocks", liquidityUsd: 300_000 }),
  p({ productId: "mint-thinNVDAon", rail: "jupiter-swap", venue: "jupiter", symbol: "NVDAon", entityKey: "NVDA", assetClass: "equity", kind: "spot", shortable: false, issuer: "ondo", liquidityUsd: 1_000 }),
  p({ productId: "mint-OPENAI", rail: "jupiter-swap", venue: "jupiter", symbol: "OPENAI", entityKey: "OPENAI", assetClass: "private", kind: "spot", shortable: false, issuer: "prestocks", liquidityUsd: 20_000 }),
  p({ productId: "mint-BTC", rail: "jupiter-swap", venue: "jupiter", symbol: "BTC", entityKey: "BTC", assetClass: "crypto", kind: "spot", shortable: false, liquidityUsd: 500_000 }),
];
const MARKETS: CatalogMarket[] = [
  m({ marketId: "0xfed", title: "Fed cuts rates in December?", tags: ["Economy"], matchKeys: ["pm:fed"] }),
  m({ marketId: "0xnba", title: "Lakers win the NBA Finals?", tags: ["Sports"], volumeUsd: 2_000_000 }),
  m({ marketId: "0xsoon", title: "Fed speaker says rates today?", closesAt: "2026-11-29T01:30:00.000Z" }),
  m({ marketId: "0xthin", title: "Fed tiny market", volumeUsd: 10 }),
  m({ marketId: "7", venue: "opinion", title: "Fed cuts rates in December?", executable: false }),
];

/** Shared behaviour both catalog stores must have (memory in the unit suite, Postgres in test:pg). */
export function catalogStoreContract(name: string, make: () => Promise<CatalogStore>) {
  describe(`${name} catalog store`, () => {
    let s: CatalogStore;
    beforeEach(async () => {
      s = await make();
      await s.upsertProducts("hyperliquid", PRODUCTS.filter((x) => x.rail === "hyperliquid"), T1);
      await s.upsertProducts("jupiter", PRODUCTS.filter((x) => x.rail === "jupiter-swap"), T1);
      await s.upsertMarkets("polymarket", MARKETS.filter((x) => x.venue === "polymarket"), T1);
      await s.upsertMarkets("opinion", MARKETS.filter((x) => x.venue === "opinion"), T1);
    });

    it("listed: every perp ticker once per asset class (the model's menu)", async () => {
      const menu = await s.listed();
      expect(menu).toContainEqual({ ticker: "NVDA", assetClass: "equity" });
      expect(menu).toContainEqual({ ticker: "10Y", assetClass: "rates" });
      expect(menu.filter((l) => l.ticker === "NVDA")).toHaveLength(1);
      expect(menu.find((l) => l.ticker === "OPENAI")).toBeUndefined(); // spot-only is not on the both-ways menu
    });

    it("products: a company ticker gets stock perps and liquid stock tokens, never crypto; input is normalized", async () => {
      const ids = (await s.products([" $nvda ", "drop;table"], "company")).map((x) => x.productId);
      expect(ids).toEqual(["xyz:NVDA", "io:NVDA", "mint-NVDAx"]); // deepest first: the agent takes the first perp
    });
    it("products: company means stocks, commodity means commodities (crude CL is not Colgate) plus stock-wrapped funds", async () => {
      expect(await s.products(["CL"], "company")).toEqual([]);
      expect((await s.products(["CL", "GLD"], "commodity")).map((x) => x.productId).sort()).toEqual(["mint-GLDx", "xyz:CL"]);
      expect((await s.products(["10Y"], "company")).map((x) => x.productId)).toEqual([]);
      // A yield or a currency is its own kind: it answers to "macro" and to nothing else.
      expect((await s.products(["10Y"], "macro")).map((x) => x.productId)).toEqual(["para:10Y"]);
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
      expect(rows.map((r) => `${r.venue}:${r.marketId}`)).toEqual(["polymarket:0xfed", "opinion:7"]);
      expect((await s.predictions("fed rates", { now: NOW, executableOnly: true })).map((r) => r.marketId)).toEqual(["0xfed"]);
    });
    it("predictions: tag filter and empty query browse a topic", async () => {
      expect((await s.predictions("", { now: NOW, tags: ["sports"] })).map((r) => r.marketId)).toEqual(["0xnba"]);
    });

    it("upsert tolerates the same id twice in one batch (last one wins)", async () => {
      await s.upsertMarkets("polymarket", [m({ marketId: "0xdup", title: "dup one" }), m({ marketId: "0xdup", title: "dup two" })], T2);
      expect((await s.predictions("dup", { now: NOW })).map((r) => r.title)).toEqual(["dup two"]);
    });

    it("sweep: rows a successful sync didn't see are closed; other sources untouched; a row that returns reopens", async () => {
      await s.upsertProducts("hyperliquid", PRODUCTS.filter((x) => x.rail === "hyperliquid" && x.productId !== "io:NVDA"), T2);
      await s.sweep("products", "hyperliquid", T2);
      await s.upsertMarkets("polymarket", MARKETS.filter((x) => x.venue === "polymarket" && x.marketId !== "0xfed"), T2);
      await s.sweep("markets", "polymarket", T2);
      expect((await s.products(["NVDA"], "company")).map((x) => x.productId).sort()).toEqual(["mint-NVDAx", "xyz:NVDA"]);
      expect((await s.predictions("fed rates", { now: NOW })).map((r) => r.marketId)).toEqual(["7"]);
      expect((await s.counts()).products.jupiter).toBe(5);

      await s.upsertProducts("hyperliquid", PRODUCTS.filter((x) => x.rail === "hyperliquid"), new Date("2026-11-30T00:00:00Z"));
      expect((await s.products(["NVDA"], "company")).map((x) => x.productId)).toContain("io:NVDA");
    });

    it("snapshot: what was live at a moment, for building fine-tuning sets", async () => {
      await s.upsertProducts("hyperliquid", PRODUCTS.filter((x) => x.rail === "hyperliquid" && x.productId !== "io:NVDA"), T2);
      await s.sweep("products", "hyperliquid", T2);
      const before = await s.snapshot(new Date("2026-11-28T12:00:00Z"));
      const after = await s.snapshot(new Date("2026-11-29T12:00:00Z"));
      expect(before.products.map((x) => x.productId)).toContain("io:NVDA");
      expect(after.products.map((x) => x.productId)).not.toContain("io:NVDA");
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
