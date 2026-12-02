import { describe, expect, it } from "vitest";
import { entityKey, hlProducts, jupiterProducts, limitlessMarkets, opinionMarkets, polymarketMarkets } from "../src/catalog/normalize.js";
import { assertAssetClassMatchesTags } from "../src/rails/jupiter/tokens.js";
import { titleKey } from "../src/rails/prediction/book.js";

describe("hlProducts", () => {
  const categories: [string, string][] = [
    ["xyz:NVDA", "stocks"], ["xyz:SP500", "indices"], ["xyz:GOLD", "commodities"], ["xyz:EUR", "fx"],
    ["xyz:SPACEX", "preipo"], ["para:10Y", "rates"], ["para:TOTAL2", "crypto"], ["xyz:MYSTERY", "weird"],
  ];
  const metas = [
    { dex: "", universe: [{ name: "BTC" }, { name: "kPEPE" }, { name: "OLD", isDelisted: true }] },
    { dex: "xyz", universe: [{ name: "xyz:NVDA" }, { name: "xyz:SP500" }, { name: "xyz:GOLD" }, { name: "xyz:EUR" }, { name: "xyz:SPACEX" }, { name: "xyz:MYSTERY" }] },
    { dex: "para", universe: [{ name: "para:10Y" }, { name: "para:TOTAL2" }] },
  ];
  const ctxs = { "": [{ dayNtlVlm: "100" }, { dayNtlVlm: "5" }, {}], xyz: [{ dayNtlVlm: "7", openInterest: "2", markPx: "100" }], para: [] } as Record<string, { dayNtlVlm?: string; openInterest?: string; markPx?: string }[]>;
  const rows = hlProducts(categories, metas, ctxs);
  const by = (id: string) => rows.find((r) => r.productId === id);

  it("maps every HIP-3 category to a catalog asset class and keeps the exact product id", () => {
    expect(by("xyz:NVDA")).toMatchObject({ rail: "hyperliquid", venue: "xyz", assetClass: "equity", entityKey: "NVDA", kind: "perp", shortable: true, collateral: "USDC" });
    expect(by("xyz:SP500")?.assetClass).toBe("equity");
    expect(by("xyz:GOLD")?.assetClass).toBe("commodity");
    expect(by("xyz:EUR")?.assetClass).toBe("fx");
    expect(by("xyz:SPACEX")?.assetClass).toBe("private");
    expect(by("para:10Y")?.assetClass).toBe("rates");
    expect(by("para:TOTAL2")?.assetClass).toBe("crypto");
  });
  it("treats Hyperliquid's own perps as crypto, strips the k prefix, skips delisted and unknown categories", () => {
    expect(by("BTC")).toMatchObject({ venue: "hyperliquid", assetClass: "crypto", entityKey: "BTC", volume24hUsd: 100 });
    expect(by("kPEPE")).toMatchObject({ symbol: "PEPE", entityKey: "PEPE" });
    expect(by("OLD")).toBeUndefined();
    expect(by("xyz:MYSTERY")).toBeUndefined();
  });
  it("accepts the category spellings Hyperliquid actually serves (stock, FX)", () => {
    const r = hlProducts([["para:AAOI", "stock"], ["xyz:JPY", "FX"]], [{ dex: "para", universe: [{ name: "para:AAOI" }] }, { dex: "xyz", universe: [{ name: "xyz:JPY" }] }], {});
    expect(r.map((x) => [x.productId, x.assetClass])).toEqual([["para:AAOI", "equity"], ["xyz:JPY", "fx"]]);
  });
  it("records volume and open interest in USD from the asset contexts", () => {
    expect(by("xyz:NVDA")).toMatchObject({ volume24hUsd: 7, liquidityUsd: 200 });
  });
});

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
    expect(by("NVDAx")).toMatchObject({ rail: "jupiter-swap", venue: "jupiter", productId: "mint-NVDAx", assetClass: "equity", entityKey: "NVDA", kind: "spot", shortable: false, issuer: "xstocks" });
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
    expect(entityKey("kPEPE", "hyperliquid")).toBe("PEPE");
    expect(entityKey("xyz:NVDA", "hyperliquid")).toBe("NVDA");
    expect(entityKey("jup", "token")).toBe("JUP");
  });
});

describe("prediction markets", () => {
  it("Polymarket: one row per open market with the router's id, match keys, event tags and plain rules", () => {
    const rows = polymarketMarkets([
      {
        slug: "fed-dec", title: "Fed decision in December?", tags: [{ label: "Economy", slug: "economy" }, { label: "Fed", slug: "fed" }],
        markets: [
          { conditionId: "0xa", question: "Cut 25 bps?", slug: "fed-cut-25", description: "<p>Resolves YES if…</p>", endDate: "2026-12-10T00:00:00Z", volumeNum: 50000, liquidityNum: 9000, active: true, closed: false, clobTokenIds: '["1","2"]' },
          { conditionId: "0xb", question: "Hike?", slug: "fed-hike", active: true, closed: true, clobTokenIds: "[]" },
        ],
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      venue: "polymarket", marketId: "0xa", eventTitle: "Fed decision in December?", title: "Fed decision in December? — Cut 25 bps?",
      rules: "Resolves YES if…", closesAt: "2026-12-10T00:00:00Z", tags: ["Economy", "Fed"], volumeUsd: 50000, liquidityUsd: 9000,
      url: "https://polymarket.com/event/fed-dec", executable: true,
      matchKeys: ["pm:fed-cut-25", "pm:fed-dec", titleKey("Cut 25 bps?")],
    });
  });
  it("Polymarket: a market without order-book tokens is listed but not executable (the router can't quote it)", () => {
    const [row] = polymarketMarkets([{ slug: "e", title: "No book", markets: [{ conditionId: "0xd", question: "No book", active: true, closed: false }] }]);
    expect(row?.executable).toBe(false);
  });
  it("Polymarket: a single-market event uses the event title alone", () => {
    const [row] = polymarketMarkets([{ slug: "e", title: "Will X happen?", markets: [{ conditionId: "0xc", question: "Will X happen?", active: true, closed: false, clobTokenIds: '["1","2"]' }] }]);
    expect(row?.title).toBe("Will X happen?");
  });
  it("Limitless: only open order-book markets, with the Polymarket slug it mirrors as a match key", () => {
    const rows = limitlessMarkets([
      { slug: "btc-100k", title: "BTC above 100k?", tradeType: "clob", status: "FUNDED", tokens: { yes: "1", no: "2" }, venue: { exchange: "0xE", adapter: null }, categories: ["Crypto"], volumeFormatted: "1234.5", expirationTimestamp: 1798761600000, metadata: { externalProvider: "polymarket", externalSlug: "btc-100k-pm" } },
      { slug: "amm", title: "Old AMM", tradeType: "amm", tokens: { yes: "1", no: "2" }, venue: { exchange: "0xE", adapter: null } },
      { slug: "done", title: "Done", tradeType: "clob", expired: true, tokens: { yes: "1", no: "2" }, venue: { exchange: "0xE", adapter: null } },
    ]);
    expect(rows.map((r) => r.marketId)).toEqual(["btc-100k"]);
    expect(rows[0]).toMatchObject({ venue: "limitless", tags: ["Crypto"], volumeUsd: 1234.5, executable: true, matchKeys: ["pm:btc-100k-pm", titleKey("BTC above 100k?")], closesAt: new Date(1798761600000).toISOString() });
  });
  it("Opinion: search-only rows are flagged not executable", () => {
    const [row] = opinionMarkets([{ marketId: 7, marketTitle: "ETH flips BTC?", status: 2, marketType: 0, yesTokenId: "y", volume24h: "10", cutoffAt: 1798761600 }]);
    expect(row).toMatchObject({ venue: "opinion", marketId: "7", executable: false, url: "https://app.opinion.trade/detail?topicId=7" });
  });
});
