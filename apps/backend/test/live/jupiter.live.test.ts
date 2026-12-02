import { existsSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { JupiterClient } from "../../src/rails/jupiter/client.js";
import { TokenRegistry } from "../../src/rails/jupiter/tokens.js";
import { JupiterSwapAdapter } from "../../src/rails/jupiter/swap.js";
import { LocalSolanaSigner } from "../../src/signers/localSolana.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

beforeAll(() => {
  for (const f of [".env", ".env.devwallets"]) if (existsSync(f)) process.loadEnvFile(f);
});

describe("Jupiter swap (live, read-only)", () => {
  const client = () => new JupiterClient(process.env.JUPITER_API_KEY!);

  it("resolves the verified TSLAx and quotes $20 within 5% of Price V3", async () => {
    const tokens = new TokenRegistry(client());
    const matches = (await tokens.searchVerified("TSLAx")).filter((t) => t.symbol === "TSLAx");
    expect(matches).toHaveLength(1); // look-alike pump tokens filtered out
    const mint = matches[0]!.mint;

    const adapter = new JupiterSwapAdapter({ client: client(), tokens, owner: process.env.DEV_SOL_ADDRESS!, quoteMint: USDC });
    const q = await adapter.quote({
      id: "t", entity: "Tesla", productId: mint, rail: "jupiter-swap", assetClass: "equity", side: "long", weight: 1, sources: [], notionalUsd: 20,
    });
    const mark = await adapter.markPrice({ productId: mint });
    console.log("TSLAx", { px: q.expectedPrice, mark, size: q.expectedSize, feeUsd: q.feeUsd, router: (q.venueData as any).router, err: (q.venueData as any).errorMessage });
    expect(Math.abs(q.expectedPrice - mark) / mark).toBeLessThan(0.05);
  });

  it("dev Solana key loads to the expected address", async () => {
    const s = await LocalSolanaSigner.fromBase58(process.env.DEV_SOL_PRIVATE_KEY!);
    expect(s.address).toBe(process.env.DEV_SOL_ADDRESS);
  });
});

import { JupiterPredictionAdapter } from "../../src/rails/jupiter/prediction.js";

describe("Jupiter prediction (live, read-only)", () => {
  it("lists open markets and paper-quotes $10 YES; orderbook bid convention holds", async () => {
    const client = new JupiterClient(process.env.JUPITER_API_KEY!);
    const a = new JupiterPredictionAdapter({ client, owner: process.env.DEV_SOL_ADDRESS! });
    const markets = await a.listOpenMarkets("crypto");
    expect(markets.length).toBeGreaterThan(0);
    const m = markets[0]!;

    const book: any = await client.get(`/prediction/v1/orderbook/${m.marketId}`);
    const bestNoBid = Math.max(...book.no_dollars.map((l: [string, number]) => Number(l[0])));
    expect(Math.abs(1 - bestNoBid - Number(m.pricing.buyYesPriceUsd) / 1e6)).toBeLessThan(0.02);

    const q = await a.quote({
      id: "p", entity: m.title ?? m.marketId, productId: m.marketId, rail: "jupiter-prediction", assetClass: "prediction",
      side: "long", outcome: "yes", weight: 1, sources: [], notionalUsd: 10,
    });
    console.log("prediction", m.title, { source: (q.venueData as any).source, px: q.expectedPrice, contracts: q.expectedSize, fee: q.feeUsd });
    expect(q.expectedPrice).toBeGreaterThan(0);
    expect(q.expectedPrice).toBeLessThan(1);
    expect(["orders", "estimate"]).toContain((q.venueData as any).source);
  });
});
