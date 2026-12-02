import { describe, expect, it } from "vitest";
import { type Catalog, type PredictionMarket, type Product } from "../src/catalog.js";
import { SOLANA_RAILS, railsFromEnv, restrictToRails } from "../src/solana.js";

const product = (rail: Product["rail"], symbol: string, over: Partial<Product> = {}): Product => ({
  rail,
  productId: `${rail}:${symbol}`,
  assetClass: "equity",
  symbol,
  name: symbol,
  kind: rail === "perp" ? "perp" : "spot",
  shortable: rail === "perp",
  ...over,
});

const market = (marketId: string): PredictionMarket => ({
  marketId, rail: "prediction", venue: "jupiter", title: marketId, rules: "", url: "", closesAt: "", yesPriceUsd: 0.5, noPriceUsd: 0.5, volumeUsd: 1,
});

/** NVDA is a perp and a token, MELI only a perp, BONK only a token under its own casing. */
function everyVenue(): Catalog & { lookups: string[][] } {
  const byTicker: Record<string, Product[]> = {
    NVDA: [product("perp", "NVDA"), product("spot", "NVDAx")],
    MELI: [product("perp", "MELI")],
    BONK: [product("spot", "Bonk", { assetClass: "crypto" })],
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
    predictions: async () => [market("POLY-1")],
  };
}

describe("restrictToRails", () => {
  it("every category rail is a Solana rail", () => {
    expect(SOLANA_RAILS).toEqual(["perp", "spot", "earn", "prediction"]);
  });

  it("keeps only products on the allowed rails (MONK_RAILS can narrow the build, e.g. spot only)", async () => {
    const out = await restrictToRails(everyVenue(), ["spot"]).products(["NVDA", "MELI"], "company");
    expect(out.map((p) => p.productId)).toEqual(["spot:NVDAx"]);
  });

  it("puts a ticker on the menu only if an allowed rail lists it", async () => {
    const menu = await restrictToRails(everyVenue(), ["spot"]).listed();
    expect(menu).toEqual([
      { ticker: "NVDA", assetClass: "equity" },
      { ticker: "BONK", assetClass: "crypto" },
    ]);
    expect((await restrictToRails(everyVenue(), SOLANA_RAILS).listed()).map((l) => l.ticker)).toEqual(["NVDA", "MELI", "BONK"]);
  });

  it("builds the menu once and reuses it", async () => {
    const inner = everyVenue();
    const catalog = restrictToRails(inner, SOLANA_RAILS);
    await catalog.listed();
    const after = inner.lookups.length;
    await catalog.listed();
    expect(inner.lookups.length).toBe(after);
  });

  it("keeps prediction markets only when the prediction rail is allowed", async () => {
    expect((await restrictToRails(everyVenue(), SOLANA_RAILS).predictions("x")).map((m) => m.marketId)).toEqual(["POLY-1"]);
    expect(await restrictToRails(everyVenue(), ["spot"]).predictions("x")).toEqual([]);
  });
});

describe("railsFromEnv", () => {
  it("is every Solana rail unless told otherwise", () => {
    expect(railsFromEnv({})).toEqual(SOLANA_RAILS);
    expect(railsFromEnv({ MONK_RAILS: "spot, perp" })).toEqual(["spot", "perp"]);
    expect(railsFromEnv({ MONK_RAILS: "all" })).toBeUndefined();
  });
});
