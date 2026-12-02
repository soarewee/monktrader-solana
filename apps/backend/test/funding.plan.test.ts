import { describe, expect, it } from "vitest";
import type { ExecutableLeg, Quote } from "../src/domain/types.js";
import { planFunding } from "../src/funding/plan.js";

const leg = (id: string, notionalUsd: number): ExecutableLeg => ({
  id, entity: id, productId: id, rail: "jupiter-swap", assetClass: "crypto", side: "long", weight: 0.5, sources: [], notionalUsd,
});
const q = (legId: string, feeUsd: number) => ({ legId, feeUsd }) as Quote;

describe("planFunding", () => {
  it("sums notional + fees with a 2% buffer against the wallet", () => {
    const quotes = new Map([["a", q("a", 0.1)], ["b", q("b", 0.1)]]);
    const p = planFunding([leg("a", 10), leg("b", 10)], quotes, 15);
    expect(p.need.wallet).toBeCloseTo(20.2 * 1.02, 6);
    expect(p.have.wallet).toBe(15);
    expect(p.shortUsd).toBeCloseTo(20.2 * 1.02 - 15, 6);
  });
  it("short is 0 when the wallet covers it", () => {
    expect(planFunding([leg("a", 5)], new Map(), 100).shortUsd).toBe(0);
  });
});
