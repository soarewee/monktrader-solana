import { describe, expect, it } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { HyperliquidAdapter } from "../src/rails/hyperliquid/adapter.js";
import type { HlAsset, HlBook, HlMarkets } from "../src/rails/hyperliquid/markets.js";
import { QuoteRejected } from "../src/rails/errors.js";

const NOW = 1_700_000_000_000;

function fakeMarkets(assetId: number, book: HlBook): HlMarkets {
  const asset: HlAsset = { coin: "BTC", dex: "", assetId, szDecimals: 2, maxLeverage: 20 };
  return {
    network: assetId === 0 ? "mainnet" : "testnet",
    resolve: async () => asset,
    l2Book: async () => book,
    mid: async () => (book.bids[0]!.px + book.asks[0]!.px) / 2,
  } as unknown as HlMarkets;
}

const book: HlBook = {
  bids: [{ px: 99, sz: 1 }],
  asks: [
    { px: 100, sz: 1 },
    { px: 101, sz: 1 },
  ],
  time: NOW,
};

const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg => ({
  id: "l1",
  entity: "Bitcoin",
  productId: "BTC",
  rail: "hyperliquid",
  assetClass: "crypto",
  side: "long",
  weight: 1,
  sources: [],
  notionalUsd: 150,
  ...o,
});

const adapter = (extra: Partial<ConstructorParameters<typeof HyperliquidAdapter>[0]> = {}) =>
  new HyperliquidAdapter({
    paperMarkets: fakeMarkets(0, book),
    liveMarkets: fakeMarkets(3, book),
    network: "testnet",
    now: () => NOW,
    ...extra,
  });

describe("HyperliquidAdapter.quote", () => {
  it("sizes from mid, walks asks for a long, computes slippage and taker fee", async () => {
    const q = await adapter().quote(leg());
    expect(q.expectedSize).toBe(1.5); // floor(150 / 99.5, 2 dp) = 1.50
    expect(q.expectedPrice).toBeGreaterThan(100);
    expect(q.expectedPrice).toBeLessThan(101);
    expect(q.slippageBps).toBeGreaterThan(0);
    expect(q.feeUsd).toBeCloseTo(q.expectedPrice * 1.5 * 0.00045, 8);
    expect(q.sponsored).toBe(false);
    expect(q.expiresAt).toBe(NOW + 10_000);
  });

  it("rejects orders below the $10 minimum", async () => {
    await expect(adapter().quote(leg({ notionalUsd: 5 }))).rejects.toThrow(QuoteRejected);
    await expect(adapter().quote(leg({ notionalUsd: 5 }))).rejects.toThrow(/minimum/);
  });

  it("bumps the size one lot when flooring drops a ≥$10 leg below the $10 minimum (BTC: $10.20 → 0.00016 = $9.72)", async () => {
    const btc = new HyperliquidAdapter({
      paperMarkets: { network: "mainnet", resolve: async () => ({ coin: "BTC", dex: "", assetId: 0, szDecimals: 5, maxLeverage: 40 }), l2Book: async () => ({ bids: [{ px: 60760, sz: 1 }], asks: [{ px: 60762, sz: 1 }], time: NOW }), mid: async () => 60761 } as any,
      liveMarkets: fakeMarkets(3, book),
      network: "testnet",
      now: () => NOW,
    });
    const q = await btc.quote(leg({ notionalUsd: 10.2 }));
    expect(q.expectedSize).toBe(0.00017);
    expect(q.expectedSize * 60761).toBeGreaterThanOrEqual(10);
    // genuinely below $10 is still rejected
    await expect(btc.quote(leg({ notionalUsd: 9.5 }))).rejects.toThrow(/minimum/);
    // never overshoots the request by more than 10% (one lot would be far bigger than asked)
    const coarse = new HyperliquidAdapter({
      paperMarkets: { network: "mainnet", resolve: async () => ({ coin: "X", dex: "", assetId: 0, szDecimals: 0, maxLeverage: 5 }), l2Book: async () => ({ bids: [{ px: 6.9, sz: 100 }], asks: [{ px: 7.1, sz: 100 }], time: NOW }), mid: async () => 7 } as any,
      liveMarkets: fakeMarkets(3, book), network: "testnet", now: () => NOW,
    });
    await expect(coarse.quote(leg({ notionalUsd: 10.5 }))).rejects.toThrow(/minimum/); // 1 lot=$7 (<$10), 2 lots=$14 (>+10%)
  });

  it("rejects when size rounds to zero", async () => {
    const tiny = new HyperliquidAdapter({
      paperMarkets: fakeMarkets(0, { ...book, bids: [{ px: 99_999, sz: 1 }], asks: [{ px: 100_001, sz: 1 }] }),
      liveMarkets: fakeMarkets(3, book),
      network: "testnet",
      now: () => NOW,
    });
    await expect(tiny.quote(leg({ notionalUsd: 50 }))).rejects.toThrow(/rounds to zero|minimum/);
  });

  it("rejects when the book is too thin", async () => {
    await expect(adapter().quote(leg({ notionalUsd: 1000 }))).rejects.toThrow(/insufficient depth/);
  });

  it("walks bids for a short", async () => {
    const q = await adapter().quote(leg({ side: "short", notionalUsd: 50 }));
    expect(q.expectedPrice).toBe(99);
  });

  it("adds builder fee when configured", async () => {
    const q = await adapter({ builder: { address: "0x0000000000000000000000000000000000000001", feeTenthsBp: 10 } }).quote(leg());
    const notional = q.expectedPrice * 1.5;
    expect(q.feeUsd).toBeCloseTo(notional * 0.00045 + notional * 0.0001, 8);
  });
});

describe("HyperliquidAdapter.buildTx", () => {
  it("uses the LIVE network asset id and an IOC limit inside the slippage cap", async () => {
    const a = adapter();
    const l = leg();
    const tx = await a.buildTx(l, await a.quote(l));
    const p = tx.payload as any;
    expect(tx.signer).toBe("evm");
    expect(p.type).toBe("order");
    expect(p.grouping).toBe("na");
    expect(p.orders[0]).toMatchObject({ a: 3, b: true, s: "1.5", r: false, t: { limit: { tif: "Ioc" } } });
    const px = Number(p.orders[0].p);
    expect(px).toBeGreaterThan(101);
    expect(px).toBeLessThanOrEqual(101 * 1.005 + 0.01);
    expect("builder" in p).toBe(false);
  });

  it("short limit is below the worst bid", async () => {
    const a = adapter();
    const l = leg({ side: "short", notionalUsd: 50 });
    const p = (await a.buildTx(l, await a.quote(l))).payload as any;
    expect(p.orders[0].b).toBe(false);
    expect(Number(p.orders[0].p)).toBeLessThan(99);
  });

  it("includes the builder field when configured", async () => {
    const a = adapter({ builder: { address: "0x0000000000000000000000000000000000000001", feeTenthsBp: 10 } });
    const l = leg();
    const p = (await a.buildTx(l, await a.quote(l))).payload as any;
    expect(p.builder).toEqual({ b: "0x0000000000000000000000000000000000000001", f: 10 });
  });

  it("rejects builder fees above the 0.1% perp cap", () => {
    expect(() => adapter({ builder: { address: "0x0000000000000000000000000000000000000001", feeTenthsBp: 101 } })).toThrow(/cap/);
  });
});

describe("HyperliquidAdapter paper fill + mark", () => {
  it("simulateFill fills at the quote", async () => {
    const a = adapter();
    const l = leg();
    const q = await a.quote(l);
    const f = await a.simulateFill(await a.buildTx(l, q));
    expect(f).toMatchObject({ mode: "paper", status: "filled", filledSize: 1.5, avgPrice: q.expectedPrice, legId: "l1" });
    expect(f.ref).toMatch(/^paper-hl-l1-/);
  });

  it("markPrice is the paper (mainnet) mid", async () => {
    expect(await adapter().markPrice({ productId: "BTC" })).toBe(99.5);
  });
});

import { ApiRequestError, TransportError } from "@nktkas/hyperliquid";
import { vi } from "vitest";

describe("HyperliquidAdapter.submit outcome classification", () => {
  it("orders carry a deterministic 128-bit cloid for reconciliation", async () => {
    const a = adapter();
    const l = leg();
    const q = await a.quote(l);
    const p1 = (await a.buildTx(l, q)).payload as any;
    const p2 = (await a.buildTx(l, q)).payload as any;
    expect(p1.orders[0].c).toMatch(/^0x[0-9a-f]{32}$/);
    expect(p1.orders[0].c).toBe(p2.orders[0].c);
  });

  it("a leg's AdFi decision tag becomes the cloid, so the fill points back at the decision record", async () => {
    const a = adapter();
    const l = { ...leg(), decisionTag: "0x7c41d2a9e05b3f18a6d0c9e2b4f71a35" };
    const p = (await a.buildTx(l, await a.quote(l))).payload as any;
    expect(p.orders[0].c).toBe("0x7c41d2a9e05b3f18a6d0c9e2b4f71a35");
  });

  async function submitWith(err: unknown) {
    const { ExchangeClient } = await import("@nktkas/hyperliquid");
    const spy = vi.spyOn(ExchangeClient.prototype, "order").mockRejectedValue(err);
    const { LocalEvmSigner } = await import("../src/signers/localEvm.js");
    const a = adapter();
    const l = leg();
    const prepared = await a.buildTx(l, await a.quote(l));
    const f = await a.submit(prepared, new LocalEvmSigner(`0x${"11".repeat(32)}`));
    spy.mockRestore();
    return { f, cloid: (prepared.payload as any).orders[0].c };
  }

  it("venue rejection (ApiRequestError) → rejected", async () => {
    const { f } = await submitWith(Object.create(ApiRequestError.prototype, { message: { value: "Order must have minimum value of $10" } }));
    expect(f.status).toBe("rejected");
  });

  it("transport failure after send → unknown, ref = cloid (never 'rejected', to prevent double entry on retry)", async () => {
    const { f, cloid } = await submitWith(new TransportError("timeout"));
    expect(f.status).toBe("unknown");
    expect(f.ref).toBe(cloid);
  });

  it("generic errors (e.g. abort) → unknown", async () => {
    const { f } = await submitWith(new Error("The operation was aborted due to timeout"));
    expect(f.status).toBe("unknown");
  });
});

describe("HyperliquidAdapter HIP-3 dex allowlist", () => {
  it("quotes allowed dexes (xyz, io) and rejects other HIP-3 dexes before touching the market", async () => {
    const a = adapter({ allowedDexes: ["xyz", "io"] });
    await expect(a.quote(leg({ productId: "io:TCNT" }))).resolves.toBeTruthy();
    await expect(a.quote(leg({ productId: "xyz:NVDA" }))).resolves.toBeTruthy();
    await expect(a.quote(leg({ productId: "BTC" }))).resolves.toBeTruthy(); // main dex always allowed
    await expect(a.quote(leg({ productId: "para:ANSEM" }))).rejects.toThrow(/dex "para" is not enabled/);
  });

  it("no allowlist configured → every dex allowed (backwards compatible)", async () => {
    await expect(adapter().quote(leg({ productId: "para:ANSEM" }))).resolves.toBeTruthy();
  });
});
