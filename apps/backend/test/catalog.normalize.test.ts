import { describe, expect, it } from "vitest";
import { entityKey, jupiterProducts, titleKey } from "../src/catalog/normalize.js";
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
    expect(entityKey("jup", "token")).toBe("JUP");
  });
});

describe("titleKey", () => {
  it("matches the same question across venues by normalized title", () => {
    expect(titleKey("Fed cuts rates in December?")).toBe(titleKey("fed  CUTS rates in december"));
  });
});
