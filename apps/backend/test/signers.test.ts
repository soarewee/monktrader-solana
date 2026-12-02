import { describe, expect, it, vi } from "vitest";
import { ExchangeClient } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";
import { isEvmWalletSigner, isSolanaTxSigner, type EvmWalletSigner, type SolanaTxSigner } from "../src/rails/RailAdapter.js";
import { HyperliquidAdapter } from "../src/rails/hyperliquid/adapter.js";
import type { HlBook, HlMarkets } from "../src/rails/hyperliquid/markets.js";
import { JupiterClient } from "../src/rails/jupiter/client.js";
import { TokenRegistry } from "../src/rails/jupiter/tokens.js";
import { JupiterSwapAdapter } from "../src/rails/jupiter/swap.js";

const NOW = 1_700_000_000_000;
const book: HlBook = { bids: [{ px: 99, sz: 5 }], asks: [{ px: 100, sz: 5 }], time: NOW };
const markets = { network: "testnet", resolve: async () => ({ coin: "BTC", dex: "", assetId: 3, szDecimals: 2, maxLeverage: 20 }), l2Book: async () => book, mid: async () => 99.5 } as unknown as HlMarkets;

const account = privateKeyToAccount(`0x${"22".repeat(32)}`);
const evm: EvmWalletSigner = { kind: "evm", address: account.address, wallet: account, sign: async () => ({}) };
const sol: SolanaTxSigner = { kind: "solana", address: "Sol", signBase64: async () => "SIGNED", sign: async () => "SIGNED" };

describe("signer guards", () => {
  it("recognise duck-typed signers by kind and capability", () => {
    expect(isEvmWalletSigner(evm)).toBe(true);
    expect(isSolanaTxSigner(sol)).toBe(true);
    expect(isEvmWalletSigner(sol)).toBe(false);
    expect(isSolanaTxSigner(evm)).toBe(false);
    expect(isEvmWalletSigner({ kind: "evm", address: "x", sign: async () => ({}) } as any)).toBe(false);
  });
});

describe("adapters accept any conforming signer (e.g. Privy)", () => {
  it("HL submit uses a non-LocalEvmSigner wallet", async () => {
    const spy = vi.spyOn(ExchangeClient.prototype, "order").mockResolvedValue({
      status: "ok",
      response: { type: "order", data: { statuses: [{ filled: { totalSz: "0.5", avgPx: "100", oid: 1 } }] } },
    } as any);
    const a = new HyperliquidAdapter({ paperMarkets: markets, liveMarkets: markets, network: "testnet", now: () => NOW });
    const leg = { id: "l", entity: "B", productId: "BTC", rail: "hyperliquid" as const, assetClass: "crypto" as const, side: "long" as const, weight: 1, sources: [], notionalUsd: 50 };
    const f = await a.submit(await a.buildTx(leg, await a.quote(leg)), evm);
    spy.mockRestore();
    expect(f.status).toBe("filled");
  });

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
