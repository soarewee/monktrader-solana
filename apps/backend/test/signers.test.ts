import { describe, expect, it, vi } from "vitest";
import { isSolanaTxSigner, type SolanaTxSigner } from "../src/rails/RailAdapter.js";
import { JupiterClient } from "../src/rails/jupiter/client.js";
import { TokenRegistry } from "../src/rails/jupiter/tokens.js";
import { JupiterSwapAdapter } from "../src/rails/jupiter/swap.js";

const NOW = 1_700_000_000_000;
const sol: SolanaTxSigner = { kind: "solana", address: "Sol", signBase64: async () => "SIGNED", sign: async () => "SIGNED" };

describe("signer guards", () => {
  it("recognise duck-typed Solana signers by capability", () => {
    expect(isSolanaTxSigner(sol)).toBe(true);
    expect(isSolanaTxSigner({ kind: "solana", address: "x", sign: async () => ({}) } as any)).toBe(false);
  });
});

describe("adapters accept any conforming signer (e.g. Privy)", () => {
  it("Jupiter submit uses a non-LocalSolanaSigner signer", async () => {
    const http = {
      get: async (url: string) =>
        url.includes("/tokens/")
          ? [{ id: "M", symbol: "TSLAx", decimals: 6, isVerified: true, tags: ["stocks", "xstocks"] }]
          : { requestId: "r", inAmount: "10000000", outAmount: "1000000", feeBps: 0, transaction: "TX" },
      post: async () => ({ status: "Success", signature: "s", totalInputAmount: "10000000", totalOutputAmount: "1000000" }),
    };
    const client = new JupiterClient("k", "https://api.jup.ag", http);
    const a = new JupiterSwapAdapter({ client, tokens: new TokenRegistry(client), owner: "Sol", quoteMint: "USDC", now: () => NOW });
    const leg = { id: "j", entity: "T", productId: "M", rail: "jupiter-swap" as const, assetClass: "equity" as const, side: "long" as const, weight: 1, sources: [], notionalUsd: 10 };
    const f = await a.submit(await a.buildTx(leg, await a.quote(leg)), sol);
    expect(f.status).toBe("filled");
  });
});
