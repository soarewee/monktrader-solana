import { describe, expect, it } from "vitest";
import { type Catalog, type PredictionMarket, type Product } from "../src/catalog.js";
import { SOLANA_RAILS, railsFromEnv, restrictToRails } from "../src/solana.js";

const product = (rail: Product["rail"], symbol: string, over: Partial<Product> = {}): Product => ({
  rail,
  productId: `${rail}:${symbol}`,
  assetClass: "equity",
  symbol,
  name: symbol,
  kind: rail === "hyperliquid" ? "perp" : "spot",
  shortable: rail === "hyperliquid",
  ...over,
});

const market = (rail: PredictionMarket["rail"], marketId: string): PredictionMarket => ({
  marketId, rail, venue: "polymarket", title: marketId, rules: "", url: "", closesAt: "", yesPriceUsd: 0.5, noPriceUsd: 0.5, volumeUsd: 1,
});

/** NVDA is on both chains, MELI only on Hyperliquid, BONK only on Solana under its own casing. */
function everyVenue(): Catalog & { lookups: string[][] } {
  const byTicker: Record<string, Product[]> = {
    NVDA: [product("hyperliquid", "NVDA"), product("jupiter-swap", "NVDAx")],
    MELI: [product("hyperliquid", "MELI")],
    BONK: [product("hyperliquid", "BONK", { assetClass: "crypto" }), product("jupiter-swap", "Bonk", { assetClass: "crypto" })],
  };
  const lookups: string[][] = [];
  return {
    lookups,
    listed: async () => [
      { ticker: "NVDA", assetClass: "equity" },
      { ticker: "MELI", assetClass: "equity" },
      { ticker: "BONK", assetClass: "crypto" },
    ],
    products: async (tickers) => (lookups.push(tickers), tickers.flatMap((t) => byTicker[t.toUpperCase()] ?? [])),
    predictions: async () => [market("prediction", "0xabc"), market("jupiter-prediction", "POLY-1")],
  };
}

describe("restrictToRails", () => {
  it("keeps only products on the allowed rails, so a Hyperliquid perp is neither a leg nor an alternative", async () => {
    const out = await restrictToRails(everyVenue(), SOLANA_RAILS).products(["NVDA", "MELI"], "company");
    expect(out.map((p) => p.productId)).toEqual(["jupiter-swap:NVDAx"]);
  });

  it("puts a ticker on the menu only if an allowed rail lists it", async () => {
    const menu = await restrictToRails(everyVenue(), SOLANA_RAILS).listed();
    expect(menu).toEqual([
      { ticker: "NVDA", assetClass: "equity" },
      { ticker: "BONK", assetClass: "crypto" },
    ]);
  });

  it("builds the menu once and reuses it", async () => {
    const inner = everyVenue();
    const catalog = restrictToRails(inner, SOLANA_RAILS);
    await catalog.listed();
    const after = inner.lookups.length;
    await catalog.listed();
    expect(inner.lookups.length).toBe(after);
  });

  it("drops prediction markets that settle on another chain", async () => {
    const out = await restrictToRails(everyVenue(), SOLANA_RAILS).predictions("x");
    expect(out.map((m) => m.marketId)).toEqual(["POLY-1"]);
  });
});

describe("railsFromEnv", () => {
  it("is Solana only unless told otherwise", () => {
    expect(railsFromEnv({})).toEqual(SOLANA_RAILS);
    expect(railsFromEnv({ MONK_RAILS: "jupiter-swap, jupiter-perp" })).toEqual(["jupiter-swap", "jupiter-perp"]);
    expect(railsFromEnv({ MONK_RAILS: "all" })).toBeUndefined();
  });
});
