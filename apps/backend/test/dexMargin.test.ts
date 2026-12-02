import { describe, expect, it } from "vitest";
import { buildDexTransferParams, dexOf } from "../src/rails/hyperliquid/dexMargin.js";

const spotMeta = { tokens: [{ name: "PURR", index: 1, tokenId: "0xaaa" }, { name: "USDC", index: 0, tokenId: "0x6d1e7cde53ba9467b783cb7c530ce054" }] };

describe("HIP-3 dex margin", () => {
  it("dexOf extracts the HIP-3 dex name ('' = main dex)", () => {
    expect(dexOf("xyz:NVDA")).toBe("xyz");
    expect(dexOf("BTC")).toBe("");
  });
  it("builds a sendAsset to move USDC between own dexes, token resolved from spotMeta", () => {
    expect(buildDexTransferParams(spotMeta, { owner: "0x847eE52a4487d2248b6990dE331D9a9F220f2317", fromDex: "", toDex: "xyz", amountUsd: 3 })).toEqual({
      destination: "0x847eE52a4487d2248b6990dE331D9a9F220f2317",
      sourceDex: "",
      destinationDex: "xyz",
      token: "USDC:0x6d1e7cde53ba9467b783cb7c530ce054",
      amount: "3",
    });
  });
  it("rejects same-dex and non-positive transfers", () => {
    expect(() => buildDexTransferParams(spotMeta, { owner: "0x1", fromDex: "xyz", toDex: "xyz", amountUsd: 1 })).toThrow();
    expect(() => buildDexTransferParams(spotMeta, { owner: "0x1", fromDex: "", toDex: "xyz", amountUsd: 0 })).toThrow();
  });
});
