import { describe, expect, it } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { JupiterClient, type JupiterHttp } from "../src/rails/jupiter/client.js";
import { predictionFeeUsd } from "../src/rails/prediction/jupiter.js";
import { jupiterPrediction } from "./_venue.js";
import { HttpError } from "../src/lib/http.js";
import { QuoteRejected, RegionBlockedError } from "../src/rails/errors.js";

const NOW = 1_700_000_000_000;
const OWNER = "OwnerPubkey";

const market = (status = "open") => ({
  marketId: "POLY-1",
  status,
  title: "BTC above 100k?",
  pricing: { buyYesPriceUsd: 650000, sellYesPriceUsd: 640000, buyNoPriceUsd: 360000, sellNoPriceUsd: 350000 },
});

// Bids, ascending (best last) — verified live 2026-11-22.
const book = {
  yes_dollars: [["0.6300", 100], ["0.6400", 10]],
  no_dollars: [["0.3400", 100], ["0.3500", 10]],
};

const regionBlocked = () => {
  throw new HttpError(400, { code: "unsupported_region", message: "Trading is not available in your region" }, "u");
};

const ordersOk = {
  transaction: "BASE64TX",
  execution: { endpoint: "/api/v1/execute", context: { type: "create_order" } },
  order: { orderPubkey: "ORDER1", positionPubkey: "POS1", contractsDecimal: "15.384615", orderCostUsd: "10000000", estimatedTotalFeeUsd: "250000", newAvgPriceUsd: "650000" },
};

function setup(opts: { status?: string; orders?: () => unknown; book?: unknown; execute?: (body: any) => unknown; orderStatus?: () => unknown } = {}) {
  const posts: unknown[] = [];
  const executed: any[] = [];
  const http: JupiterHttp = {
    get: async (url: string) => {
      if (url.includes("/prediction/v1/markets/")) return market(opts.status);
      if (url.includes("/prediction/v1/orderbook/")) return opts.book ?? book;
      if (url.includes("/prediction/v1/orders/status/")) return (opts.orderStatus ?? (() => ({ orderPubkey: "ORDER1", status: "filled", history: [] })))();
      if (url.includes("/prediction/v1/positions")) {
        return {
          data: [{ marketId: "POLY-1", isYes: true, contractsDecimal: "10", avgPriceUsd: "600000", markPriceUsd: "640000", pnlUsd: "400000" }],
        };
      }
      throw new Error(`unexpected ${url}`);
    },
    post: async (url: string, body: unknown) => {
      posts.push(body);
      if (url.includes("/prediction/v1/execute")) { executed.push(body); return (opts.execute ?? (() => ({ status: "Success", signature: "SIGP", error: null })))(body); }
      if (url.includes("/prediction/v1/orders")) return (opts.orders ?? regionBlocked)();
      throw new Error(`unexpected ${url}`);
    },
  };
  const client = new JupiterClient("k", "https://api.jup.ag", http);
  return { posts, executed, adapter: jupiterPrediction({ client, owner: OWNER, now: () => NOW, sleep: async () => {}, pollMs: 1, pollTimeoutMs: 10 }) };
}

const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg => ({
  id: "p1", entity: "BTC 100k", productId: "POLY-1", rail: "prediction", assetClass: "prediction",
  side: "long", outcome: "yes", weight: 1, sources: [], notionalUsd: 5,
  ...o,
});

describe("predictionFeeUsd", () => {
  it("matches the docs example (100 @ $0.25 → $1.32)", () => expect(predictionFeeUsd(100, 0.25)).toBe(1.32));
  it("rounds up to the cent", () => expect(predictionFeeUsd(10, 0.5)).toBe(0.18));
});

describe("JupiterPredictionAdapter.quote", () => {
  it("uses POST /orders when available, mapping micro-USD fields", async () => {
    const { posts, adapter } = setup({ orders: () => ordersOk });
    const q = await adapter.quote(leg({ notionalUsd: 10 }));
    expect(q.expectedSize).toBeCloseTo(15.384615, 6);
    expect(q.expectedPrice).toBeCloseTo(0.65, 6);
    expect(q.feeUsd).toBeCloseTo(0.25, 10);
    expect((q.venueData as any).vq.venueData.source).toBe("orders");
    expect(posts[0]).toEqual({ ownerPubkey: OWNER, marketId: "POLY-1", isYes: true, isBuy: true, depositAmount: "10000000" });
  });

  it("falls back to an orderbook estimate when region-blocked (YES fills against NO bids)", async () => {
    const { adapter } = setup();
    const q = await adapter.quote(leg({ notionalUsd: 5 }));
    // 10 contracts @ 1-0.35=0.65 → $6.50 > $5, so all from the top level
    expect(q.expectedPrice).toBeCloseTo(0.65, 10);
    expect(q.expectedSize).toBeCloseTo(5 / 0.65, 8);
    expect(q.feeUsd).toBe(predictionFeeUsd(5 / 0.65, 0.65));
    expect((q.venueData as any).vq.venueData.source).toBe("estimate");
  });

  it("falls back to the orderbook estimate when the quoting wallet is unfunded (INSUFFICIENT_FUNDS)", async () => {
    const { adapter } = setup({ orders: () => { throw new HttpError(400, { type: "invalid_request_error", code: "INSUFFICIENT_FUNDS", message: "Insufficient funds" }, "u"); } });
    const q = await adapter.quote(leg({ notionalUsd: 5 }));
    expect((q.venueData as any).vq.venueData.source).toBe("estimate");
    expect(q.expectedPrice).toBeCloseTo(0.65, 10);
  });

  it("other order errors still surface", async () => {
    const { adapter } = setup({ orders: () => { throw new HttpError(400, { code: "MARKET_CLOSED", message: "closed" }, "u"); } });
    await expect(adapter.quote(leg({ notionalUsd: 5 }))).rejects.toThrow(/closed/);
  });

  it("NO outcome fills against YES bids", async () => {
    const { adapter } = setup();
    const q = await adapter.quote(leg({ outcome: "no", notionalUsd: 5 }));
    // YES bids 0.64×10, 0.63×100 → NO asks 0.36×10 ($3.60), then 0.37 for the remaining $1.40
    expect(q.expectedSize).toBeCloseTo(10 + 1.4 / 0.37, 8);
    expect(q.expectedPrice).toBeCloseTo(5 / (10 + 1.4 / 0.37), 8);
  });

  it("walks multiple levels", async () => {
    const { adapter } = setup();
    const q = await adapter.quote(leg({ notionalUsd: 20 }));
    // 10 @ 0.65 = 6.50; remaining 13.50 @ 0.66 = 20.4545 contracts
    expect(q.expectedSize).toBeCloseTo(10 + 13.5 / 0.66, 6);
  });

  it("rejects insufficient depth", async () => {
    const { adapter } = setup();
    await expect(adapter.quote(leg({ notionalUsd: 1000 }))).rejects.toThrow(/insufficient depth/);
  });

  it("rejects closed markets", async () => {
    const { adapter } = setup({ status: "closed" });
    await expect(adapter.quote(leg())).rejects.toBeInstanceOf(QuoteRejected);
  });

  it("rejects below the $5 minimum", async () => {
    const { adapter } = setup();
    await expect(adapter.quote(leg({ notionalUsd: 4 }))).rejects.toThrow(/minimum is \$5/);
  });

  it("requires an outcome", async () => {
    const { adapter } = setup();
    await expect(adapter.quote(leg({ outcome: undefined }))).rejects.toThrow(/outcome/);
  });
});

describe("JupiterPredictionAdapter build / paper / submit / positions / mark", () => {
  it("buildTx on an estimate quote re-POSTs and surfaces RegionBlockedError", async () => {
    const { adapter } = setup();
    const l = leg();
    const q = await adapter.quote(l);
    await expect(adapter.buildTx(l, q)).rejects.toBeInstanceOf(RegionBlockedError);
  });

  it("buildTx on an orders quote returns tx + execution context", async () => {
    const { adapter } = setup({ orders: () => ordersOk });
    const l = leg({ notionalUsd: 10 });
    const tx = await adapter.buildTx(l, await adapter.quote(l));
    expect(tx.signer).toBe("solana");
    expect((tx.payload as any).tx).toEqual({ transaction: "BASE64TX", execution: ordersOk.execution, orderPubkey: "ORDER1" });
  });

  it("simulateFill fills at the quote", async () => {
    const { adapter } = setup({ orders: () => ordersOk });
    const l = leg({ notionalUsd: 10 });
    const q = await adapter.quote(l);
    const f = await adapter.simulateFill(await adapter.buildTx(l, q));
    expect(f).toMatchObject({ mode: "paper", status: "filled", filledSize: q.expectedSize });
  });

  it("paper fill works from an estimate quote without building a tx", async () => {
    const { adapter } = setup();
    const l = leg();
    const q = await adapter.quote(l);
    const f = await adapter.simulateFill({ legId: l.id, rail: "prediction", signer: "solana", quote: q, payload: null });
    expect(f.status).toBe("filled");
  });

  const sol = { kind: "solana" as const, address: OWNER, signBase64: async (b: string) => `SIGNED(${b})`, sign: async () => "" };
  const built = async (setupOpts = {}) => {
    const s = setup({ orders: () => ordersOk, ...setupOpts });
    const l = leg({ notionalUsd: 10 });
    return { ...s, prepared: await s.adapter.buildTx(l, await s.adapter.quote(l)) };
  };

  it("submit signs, posts to /execute with the build's context unchanged, then confirms the keeper fill", async () => {
    const { adapter, executed, prepared } = await built();
    const f = await adapter.submit(prepared, sol);
    expect(executed).toEqual([{ signedTransaction: "SIGNED(BASE64TX)", context: { type: "create_order" } }]);
    expect(f).toMatchObject({ mode: "live", status: "filled", ref: "SIGP", filledSize: 15.384615 });
  });

  it("keeper hasn't filled within the poll window → pending (order placed, not failed)", async () => {
    const { adapter, prepared } = await built({ orderStatus: () => ({ status: "created", history: [] }) });
    expect((await adapter.submit(prepared, sol)).status).toBe("pending");
  });

  it("keeper reports failed → rejected", async () => {
    const { adapter, prepared } = await built({ orderStatus: () => ({ status: "failed", history: [] }) });
    expect((await adapter.submit(prepared, sol)).status).toBe("rejected");
  });

  it("/execute says Failed → rejected; ambiguous execute error → unknown (never retried blindly)", async () => {
    const failed = await built({ execute: () => ({ status: "Failed", signature: null, error: "blockhash expired" }) });
    expect(await failed.adapter.submit(failed.prepared, sol)).toMatchObject({ status: "rejected", reason: expect.stringMatching(/blockhash/) });
    const timeout = await built({ execute: () => { throw new Error("The operation was aborted due to timeout"); } });
    expect((await timeout.adapter.submit(timeout.prepared, sol)).status).toBe("unknown");
    const bad = await built({ execute: () => { throw new HttpError(400, { type: "invalid_request_error", message: "bad tx" }, "u"); } });
    expect((await bad.adapter.submit(bad.prepared, sol)).status).toBe("rejected");
  });

  it("/execute 200 without an explicit Success/Failed (beta shape change) → unknown with orderPubkey ref, not rejected", async () => {
    const odd = await built({ execute: () => ({ status: "success", signature: "SIGX" }) });
    const f = await odd.adapter.submit(odd.prepared, sol);
    expect(f.status).toBe("unknown");
    expect(f.ref).toBeTruthy();
  });

  it("positions map micro-USD to dollars", async () => {
    const { adapter } = setup();
    expect(await adapter.positions(OWNER)).toEqual([
      { rail: "prediction", venue: "jupiter", productId: "POLY-1:yes", side: "long", size: 10, entryPrice: 0.6, markPrice: 0.64, unrealizedPnlUsd: 0.4 },
    ]);
  });

  it("markPrice is the sell price for the held outcome", async () => {
    const { adapter } = setup();
    expect(await adapter.markPrice({ productId: "POLY-1", outcome: "yes" })).toBe(0.64);
    expect(await adapter.markPrice({ productId: "POLY-1", outcome: "no" })).toBe(0.35);
  });
});
