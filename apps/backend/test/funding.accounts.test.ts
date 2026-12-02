import { describe, expect, it } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { accountForLeg, DEFAULT_ROUTES, planFunding, requiredByAccount, type AccountAmounts } from "../src/funding/accounts.js";

const leg = (o: Partial<ExecutableLeg>): ExecutableLeg => ({
  id: "l", entity: "e", productId: "p", rail: "hyperliquid", assetClass: "crypto", side: "long", weight: 1, sources: [], notionalUsd: 10, ...o,
});
const zero: AccountAmounts = { solana: 0, hypercore: 0, polygon: 0, base: 0 };
const routes = DEFAULT_ROUTES({ cctpToHyperCoreUsd: 0.25, cctpToEvmUsd: 0.05, hyperCoreToSolanaUsd: 0.5 });

describe("accountForLeg", () => {
  it("maps each rail/venue to the chain account that funds it", () => {
    expect(accountForLeg(leg({ rail: "hyperliquid" }))).toBe("hypercore");
    expect(accountForLeg(leg({ rail: "jupiter-swap" }))).toBe("solana");
    expect(accountForLeg(leg({ rail: "jupiter-prediction", outcome: "yes" }))).toBe("solana");
    expect(accountForLeg(leg({ rail: "prediction", venue: "polymarket", outcome: "yes" }))).toBe("polygon");
    expect(accountForLeg(leg({ rail: "prediction", venue: "limitless", outcome: "yes" }))).toBe("base");
  });
});

describe("requiredByAccount", () => {
  it("adds fees and the buffer per account; HL uses the margin ratio", () => {
    const legs = [leg({ id: "a", rail: "hyperliquid", notionalUsd: 20 }), leg({ id: "b", rail: "prediction", venue: "limitless", outcome: "yes", notionalUsd: 10 })];
    const need = requiredByAccount(legs, new Map([["b", { feeUsd: 0.2 }]]), { hlMarginRatio: 0.5, bufferPct: 0 });
    expect(need).toEqual({ solana: 0, hypercore: 10, polygon: 0, base: 10.2 });
  });
});

describe("planFunding (Solana is the hub)", () => {
  it("nothing to do when every account covers its need", () => {
    expect(planFunding({ ...zero, base: 5 }, { ...zero, base: 6 }, routes)).toEqual({ steps: [] });
  });

  it("tops up Polygon and Base from the Solana surplus, server-signed via CCTP", () => {
    const r = planFunding({ ...zero, polygon: 10, base: 5 }, { ...zero, solana: 30 }, routes);
    expect(r.unfunded).toBeUndefined();
    expect(r.steps.map((s) => [s.from, s.to, s.via, s.signer, s.amountUsd])).toEqual([
      ["solana", "polygon", "cctp", "server", 10.05],
      ["solana", "base", "cctp", "server", 5.05],
    ]);
  });

  it("pulls HyperCore surplus into Solana first when Solana alone can't cover (user-signed)", () => {
    const r = planFunding({ ...zero, hypercore: 5, base: 10 }, { ...zero, solana: 4, hypercore: 20 }, routes);
    expect(r.steps.map((s) => [s.from, s.to, s.signer])).toEqual([["hypercore", "solana", "user"], ["solana", "base", "server"]]);
    // Solana needs 10.05 out; has 4 → pull 6.05 + 0.5 forwarding fee.
    expect(r.steps[0]!.amountUsd).toBeCloseTo(6.55, 6);
  });

  it("reports unfunded instead of planning a partial top-up", () => {
    const r = planFunding({ ...zero, base: 50 }, { ...zero, solana: 10, hypercore: 5 }, routes);
    expect(r.steps).toEqual([]);
    expect(r.unfunded).toMatch(/insufficient/);
  });

  it("rounds a tiny shortfall up to the route minimum rather than skipping it", () => {
    const r = planFunding({ ...zero, base: 10.3 }, { ...zero, solana: 20, base: 10 }, routes);
    expect(r.steps[0]!.amountUsd).toBeGreaterThanOrEqual(1);
  });
});
