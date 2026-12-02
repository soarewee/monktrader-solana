import { describe, expect, it } from "vitest";
import type { ExecutableLeg, Quote } from "../src/domain/types.js";
import { planRebalance, railFunding, requiredByVenue } from "../src/funding/plan.js";

const leg = (id: string, rail: ExecutableLeg["rail"], notionalUsd: number): ExecutableLeg => ({
  id, entity: id, productId: id, rail, assetClass: "crypto", side: "long", weight: 0.5, sources: [], notionalUsd,
});
const q = (legId: string, feeUsd: number) => ({ legId, feeUsd }) as Quote;
const fees = { toHyperCoreUsd: 0.25, toSolanaUsd: 0.5, minTransferUsd: 1 };

describe("railFunding / requiredByVenue", () => {
  it("maps rails to venues", () => {
    expect(railFunding("hyperliquid")).toBe("hypercore");
    expect(railFunding("jupiter-swap")).toBe("solana");
    expect(railFunding("jupiter-prediction")).toBe("solana");
  });

  it("sums notional·margin + fee per venue with a buffer", () => {
    const legs = [leg("a", "hyperliquid", 50), leg("b", "jupiter-swap", 30)];
    const quotes = new Map([["a", q("a", 0.02)], ["b", q("b", 0.1)]]);
    const r = requiredByVenue(legs, quotes, { hlMarginRatio: 1, bufferPct: 0.02 });
    expect(r.hypercore).toBeCloseTo((50 + 0.02) * 1.02, 8);
    expect(r.solana).toBeCloseTo((30 + 0.1) * 1.02, 8);
  });

  it("HL margin ratio below 1 reduces HyperCore need", () => {
    const r = requiredByVenue([leg("a", "hyperliquid", 50)], new Map(), { hlMarginRatio: 0.2, bufferPct: 0 });
    expect(r.hypercore).toBeCloseTo(10, 8);
  });
});

describe("planRebalance", () => {
  it("no shortfall → no steps", () => {
    expect(planRebalance({ hypercore: 10, solana: 10 }, { hypercore: 20, solana: 20 }, fees)).toEqual([]);
  });

  it("HyperCore short $30 with Solana surplus → one solana->hypercore step incl. fee", () => {
    const steps = planRebalance({ hypercore: 40, solana: 10 }, { hypercore: 10, solana: 100 }, fees);
    expect(steps).toEqual([{ direction: "solana->hypercore", amountUsd: 30.25, feeUsd: 0.25, reason: expect.stringMatching(/hypercore short/) }]);
  });

  it("Solana short with HyperCore surplus → hypercore->solana incl. 0.5 fee", () => {
    const steps = planRebalance({ hypercore: 5, solana: 20 }, { hypercore: 50, solana: 0 }, fees);
    expect(steps).toEqual([{ direction: "hypercore->solana", amountUsd: 20.5, feeUsd: 0.5, reason: expect.any(String) }]);
  });

  it("shortfall below the minimum transfer is skipped, never a net-≤0 transfer", () => {
    const steps = planRebalance({ hypercore: 10.4, solana: 0 }, { hypercore: 10, solana: 100 }, fees);
    expect(steps).toEqual([{ skip: true, reason: expect.stringMatching(/below minimum/) }]);
  });

  it("surplus can't cover shortfall + fee → skip insufficient total funds", () => {
    const steps = planRebalance({ hypercore: 40, solana: 10 }, { hypercore: 10, solana: 25 }, fees);
    expect(steps).toEqual([{ skip: true, reason: expect.stringMatching(/insufficient total funds/) }]);
  });

  it("both sides short → skip insufficient", () => {
    const steps = planRebalance({ hypercore: 40, solana: 40 }, { hypercore: 10, solana: 10 }, fees);
    expect(steps[0]).toMatchObject({ skip: true });
  });
});
