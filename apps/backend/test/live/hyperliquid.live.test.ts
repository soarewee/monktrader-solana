import { describe, expect, it } from "vitest";
import { HttpTransport } from "@nktkas/hyperliquid";
import { SymbolConverter } from "@nktkas/hyperliquid/utils";
import { HlMarkets } from "../../src/rails/hyperliquid/markets.js";

describe("HlMarkets (live, read-only)", () => {
  const main = new HlMarkets("mainnet");
  const test = new HlMarkets("testnet");

  it("mainnet BTC is asset 0; testnet BTC is not", async () => {
    expect((await main.resolve("BTC")).assetId).toBe(0);
    expect((await test.resolve("BTC")).assetId).not.toBe(0);
  });

  it("HIP-3 ids match the SDK's SymbolConverter", async () => {
    const conv = await SymbolConverter.create({ transport: new HttpTransport(), dexs: ["xyz"] });
    for (const coin of ["xyz:NVDA", "xyz:GOLD", "xyz:TSLA"]) {
      const a = await main.resolve(coin);
      expect(a.assetId).toBeGreaterThanOrEqual(100_000);
      expect(a.assetId).toBe(conv.getAssetId(coin));
    }
  });

  it("mid and two-sided book for BTC and xyz:NVDA", async () => {
    for (const coin of ["BTC", "xyz:NVDA"]) {
      expect(await main.mid(coin)).toBeGreaterThan(0);
      const b = await main.l2Book(coin);
      expect(b.bids.length).toBeGreaterThan(0);
      expect(b.asks.length).toBeGreaterThan(0);
      expect(b.bids[0]!.px).toBeLessThan(b.asks[0]!.px);
    }
  });
});

import { HyperliquidAdapter } from "../../src/rails/hyperliquid/adapter.js";

describe("HyperliquidAdapter (live, paper quotes on mainnet)", () => {
  const paper = new HlMarkets("mainnet");
  const live = new HlMarkets("testnet");
  const a = new HyperliquidAdapter({ paperMarkets: paper, liveMarkets: live, network: "testnet" });
  const leg = (productId: string, side: "long" | "short") => ({
    id: productId, entity: productId, productId, rail: "hyperliquid" as const, assetClass: "crypto" as const,
    side, weight: 1, sources: [], notionalUsd: 50,
  });

  it.each([["BTC", "long"], ["BTC", "short"], ["xyz:NVDA", "short"], ["xyz:GOLD", "long"]] as const)(
    "%s %s $50 quote within 1%% of mid",
    async (coin, side) => {
      const q = await a.quote(leg(coin, side));
      const mid = await paper.mid(coin);
      expect(Math.abs(q.expectedPrice - mid) / mid).toBeLessThan(0.01);
      expect(q.expectedSize * q.expectedPrice).toBeGreaterThan(10);
      console.log(coin, side, { px: q.expectedPrice, size: q.expectedSize, fee: q.feeUsd.toFixed(4), slipBps: q.slippageBps.toFixed(2) });
    },
  );
});
