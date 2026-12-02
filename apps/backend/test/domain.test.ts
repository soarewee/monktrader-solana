import { describe, expect, it } from "vitest";
import { BasketLegSchema } from "../src/domain/types.js";

const leg = (o: Record<string, unknown>) => ({ id: "l", entity: "E", productId: "P", weight: 1, side: "long", assetClass: "crypto", ...o });
const ok = (o: Record<string, unknown>) => BasketLegSchema.safeParse(leg(o)).success;

describe("basket leg rules per category rail", () => {
  it("shorts only on perp", () => {
    expect(ok({ rail: "spot", side: "short" })).toBe(false);
    expect(ok({ rail: "perp", side: "short", productId: "SOL", assetClass: "crypto" })).toBe(true);
  });
  it("earn legs are cash, and cash is earn only", () => {
    expect(ok({ rail: "earn", assetClass: "crypto" })).toBe(false);
    expect(ok({ rail: "earn", assetClass: "cash" })).toBe(true);
    expect(ok({ rail: "spot", assetClass: "cash" })).toBe(false);
    expect(ok({ rail: "earn", assetClass: "cash", side: "short" })).toBe(false);
  });
  it("outcome is required on prediction and only allowed there", () => {
    expect(ok({ rail: "perp", outcome: "yes" })).toBe(false);
    expect(ok({ rail: "prediction", assetClass: "prediction" })).toBe(false);
    expect(ok({ rail: "prediction", assetClass: "prediction", outcome: "no" })).toBe(true);
  });
  it("a venue may pin any rail, but only a known venue", () => {
    expect(ok({ rail: "spot", venue: "raydium" })).toBe(true);
    expect(ok({ rail: "perp", venue: "phoenix" })).toBe(true);
    expect(ok({ rail: "spot", venue: "binance" })).toBe(false);
  });
});
