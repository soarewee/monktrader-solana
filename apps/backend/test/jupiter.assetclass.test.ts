import { describe, expect, it } from "vitest";
import { assertAssetClassMatchesTags } from "../src/rails/jupiter/tokens.js";
import { QuoteRejected } from "../src/rails/errors.js";

// Tags observed live 2026-11-22
const xstock = ["stocks", "rwa", "equities", "verified", "xstocks"];
const ondo = ["verified", "stocks", "rwa", "ondo"];
const backpack = ["verified", "stocks", "rwa", "backpack"];
const prestock = ["prestocks", "verified", "stocks", "rwa", "pre-ipo"];
const lookalike = ["verified", "token-2022"]; // pbSPYx
const meme = ["verified", "community"];

describe("assertAssetClassMatchesTags", () => {
  it("equity accepts xStocks and Ondo", () => {
    expect(() => assertAssetClassMatchesTags("equity", xstock, "TSLAx")).not.toThrow();
    expect(() => assertAssetClassMatchesTags("equity", ondo, "TSLAon")).not.toThrow();
  });
  it("equity accepts xStocks, Ondo and Backpack; rejects look-alikes and memecoins", () => {
    for (const t of [lookalike, meme]) expect(() => assertAssetClassMatchesTags("equity", t, "X")).toThrow(QuoteRejected);
    expect(() => assertAssetClassMatchesTags("equity", backpack, "X")).not.toThrow(); // Backpack Securities is an allowed issuer
  });
  it("pre-IPO token cannot be labelled equity or crypto (would dodge private caps)", () => {
    expect(() => assertAssetClassMatchesTags("equity", prestock, "OPENAI")).toThrow(/pre-IPO/);
    expect(() => assertAssetClassMatchesTags("crypto", prestock, "OPENAI")).toThrow(QuoteRejected);
  });
  it("private requires PreStocks", () => {
    expect(() => assertAssetClassMatchesTags("private", prestock, "OPENAI")).not.toThrow();
    expect(() => assertAssetClassMatchesTags("private", xstock, "TSLAx")).toThrow(QuoteRejected);
  });
  it("crypto rejects stock/RWA tokens and accepts ordinary tokens", () => {
    expect(() => assertAssetClassMatchesTags("crypto", xstock, "TSLAx")).toThrow(QuoteRejected);
    expect(() => assertAssetClassMatchesTags("crypto", meme, "BONK")).not.toThrow();
  });
  it("commodity and prediction are not Jupiter swap asset classes", () => {
    expect(() => assertAssetClassMatchesTags("commodity", meme, "X")).toThrow(QuoteRejected);
    expect(() => assertAssetClassMatchesTags("prediction", meme, "X")).toThrow(QuoteRejected);
  });
});
