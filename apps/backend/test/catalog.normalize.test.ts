import { describe, expect, it } from "vitest";
import { entityKey, jupiterPredictionMarkets, jupiterProducts, titleKey } from "../src/catalog/normalize.js";
import { assertAssetClassMatchesTags } from "../src/rails/jupiter/tokens.js";

describe("jupiterProducts", () => {
  const t = (symbol: string, tags: string[], liquidity = 1e7, isVerified = true) => ({ id: `mint-${symbol}`, name: `${symbol} name`, symbol, tags, liquidity, isVerified });
  const rows = jupiterProducts([
    t("NVDAx", ["stocks", "rwa", "xstocks", "verified"]),
    t("NVDAon", ["stocks", "rwa", "ondo", "verified"]),
    t("OPENAI", ["stocks", "rwa", "prestocks", "pre-ipo", "verified"]),
    t("JUP", ["verified"]),
    t("BACKPACKX", ["stocks", "rwa", "verified"]),
    t("FAKE", [], 1e9, false),
  ]);
  const by = (s: string) => rows.find((r) => r.symbol === s);

  it("classifies xStocks and Ondo as equity under one entity, PreStocks as private, plain tokens as crypto", () => {
    expect(by("NVDAx")).toMatchObject({ rail: "spot", venue: "jupiter", productId: "mint-NVDAx", assetClass: "equity", entityKey: "NVDA", kind: "spot", shortable: false, issuer: "xstocks" });
    expect(by("NVDAon")).toMatchObject({ assetClass: "equity", entityKey: "NVDA", issuer: "ondo" });
    expect(by("OPENAI")).toMatchObject({ assetClass: "private", entityKey: "OPENAI", issuer: "prestocks" });
    expect(by("JUP")).toMatchObject({ assetClass: "crypto", entityKey: "JUP" });
  });
  it("drops unverified tokens and stock tokens from issuers we don't allow", () => {
    expect(by("FAKE")).toBeUndefined();
    expect(by("BACKPACKX")).toBeUndefined();
  });
  it("only emits classes the swap rail will accept at quote time", () => {
    const tags: Record<string, string[]> = { NVDAx: ["stocks", "rwa", "xstocks"], NVDAon: ["stocks", "rwa", "ondo"], OPENAI: ["stocks", "rwa", "prestocks", "pre-ipo"], JUP: ["verified"] };
    for (const r of rows) expect(() => assertAssetClassMatchesTags(r.assetClass as never, tags[r.symbol]!, r.symbol)).not.toThrow();
  });
});

describe("entityKey", () => {
  it("normalizes tickers across venues", () => {
    expect(entityKey("NVDAx", "xstocks")).toBe("NVDA");
    expect(entityKey("SLVon", "ondo")).toBe("SLV");
    expect(entityKey("jup", "token")).toBe("JUP");
  });
});

describe("titleKey", () => {
  it("matches the same question across venues by normalized title", () => {
    expect(titleKey("Fed cuts rates in December?")).toBe(titleKey("fed  CUTS rates in december"));
  });
});

describe("Backpack-issued stock tokens", () => {
  const TSLA = "TSLAqBbv4CNCnzWFeB7LmydAyEiNMJtve7DYKLpdK4S"; // TSLA.US on Backpack's /api/v1/assets
  const tok = (id: string) => ({ id, name: "Tesla", symbol: "TSLA", isVerified: true, liquidity: 1e6, tags: ["verified", "stocks", "rwa", "backpack"] });
  it("backpack stock token is equity when its mint is on Backpack's list", () => {
    const [row] = jupiterProducts([tok(TSLA)], new Set([TSLA]));
    expect(row).toMatchObject({ rail: "spot", venue: "jupiter", productId: TSLA, assetClass: "equity", issuer: "backpack", entityKey: "TSLA" });
  });
  it("a token tagged backpack whose mint is not on Backpack's list is dropped", () => {
    expect(jupiterProducts([tok("FakeMint111")], new Set([TSLA]))).toEqual([]);
    expect(jupiterProducts([tok(TSLA)])).toEqual([]);
  });
  it("assertAssetClassMatchesTags accepts backpack equity", () => {
    expect(() => assertAssetClassMatchesTags("equity", ["stocks", "rwa", "backpack"], "TSLA")).not.toThrow();
  });
});

describe("jupiterPredictionMarkets", () => {
  const ev = (o: Record<string, unknown> = {}) => ({
    eventId: "POLY-1", category: "politics", tags: ["elections"], metadata: { title: "Democratic Nominee 2028", slug: "dem-2028", closeTime: "2028-11-07T00:00:00Z" },
    markets: [
      { provider: "polymarket", marketId: "POLY-11", status: "open", title: "Jon Ossoff", closeTime: "1857272340", rulesPrimary: "Resolves <b>Yes</b> if he wins", pricing: { volume: 15411110 } },
      { provider: "polymarket", marketId: "POLY-12", status: "closed", title: "Someone", pricing: {} },
      { provider: "kalshi", marketId: "K-1", status: "open", title: "Kalshi one", pricing: {} },
    ],
    ...o,
  });
  it("one executable row per open non-Kalshi market, titled with its event", () => {
    const rows = jupiterPredictionMarkets([ev()]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      venue: "jupiter", marketId: "POLY-11", eventTitle: "Democratic Nominee 2028", title: "Democratic Nominee 2028: Jon Ossoff",
      rules: "Resolves Yes if he wins", tags: ["politics", "elections"], volumeUsd: 15411110, executable: true,
      closesAt: new Date(1857272340 * 1000).toISOString(),
    });
    expect(rows[0]!.matchKeys).toContain(titleKey("Democratic Nominee 2028: Jon Ossoff"));
  });
});

describe("jupiterPredictionMarkets close times", () => {
  it("an empty or missing close time is null, never an empty string", () => {
    const rows = jupiterPredictionMarkets([{ eventId: "E", metadata: { title: "T", closeTime: "" }, markets: [{ provider: "polymarket", marketId: "M", status: "open", closeTime: null }] }]);
    expect(rows[0]!.closesAt).toBeNull();
  });
});
