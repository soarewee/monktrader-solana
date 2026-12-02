import { describe, expect, it, vi } from "vitest";
import type { ExecutableLeg, Fill, PreparedTx, Quote } from "../src/domain/types.js";
import { Executor, LiveTradingDisabledError } from "../src/engine/executor.js";
import { BasketValidationError, validateBasket } from "../src/engine/validate.js";
import type { RailAdapter, Signer } from "../src/rails/RailAdapter.js";
import { loadEnv } from "../src/config/env.js";

const NOW = 1_700_000_000_000;

function fakeAdapter(overrides: Partial<RailAdapter> = {}): RailAdapter & { calls: string[] } {
  const calls: string[] = [];
  const quote = (leg: ExecutableLeg): Quote => ({
    legId: leg.id,
    rail: leg.rail,
    productId: leg.productId,
    side: leg.side,
    notionalUsd: leg.notionalUsd,
    expectedPrice: 100,
    expectedSize: leg.notionalUsd / 100,
    feeUsd: 0.05,
    slippageBps: 3,
    sponsored: false,
    quotedAt: NOW,
    expiresAt: NOW + 30_000,
  });
  const fill = (p: PreparedTx, mode: Fill["mode"]): Fill => ({
    legId: p.legId,
    rail: p.rail,
    mode,
    status: "filled",
    filledSize: p.quote.expectedSize,
    avgPrice: p.quote.expectedPrice,
    feeUsd: p.quote.feeUsd,
    ref: `${mode}-${p.legId}`,
    at: NOW,
  });
  return {
    rail: "spot",
    calls,
    quote: vi.fn(async (l) => (calls.push("quote"), quote(l))),
    buildTx: vi.fn(async (l, q) => (calls.push("buildTx"), { legId: l.id, rail: l.rail, signer: "solana" as const, quote: q, payload: {} })),
    simulateFill: vi.fn(async (p) => (calls.push("simulateFill"), fill(p, "paper"))),
    submit: vi.fn(async (p) => (calls.push("submit"), fill(p, "live"))),
    status: vi.fn(async (f) => f),
    positions: vi.fn(async () => []),
    markPrice: vi.fn(async () => 100),
    ...overrides,
  };
}

const leg: ExecutableLeg = {
  id: "l1",
  entity: "Bitcoin",
  productId: "BTC",
  rail: "spot",
  assetClass: "crypto",
  side: "long",
  weight: 1,
  sources: [],
  notionalUsd: 50,
};

const signer: Signer = { kind: "solana", address: "0xabc", sign: vi.fn(async () => ({})) };

describe("Executor", () => {
  it("paper mode runs quote → buildTx → simulateFill and never submits", async () => {
    const a = fakeAdapter();
    const ex = new Executor([a], { mode: "paper", allowLive: false, now: () => NOW });
    const r = await ex.executeLeg(leg);
    expect(a.calls).toEqual(["quote", "buildTx", "simulateFill"]);
    expect(r.fill?.mode).toBe("paper");
    expect(a.submit).not.toHaveBeenCalled();
  });

  it("refuses to construct in live mode without the kill switch", () => {
    expect(() => new Executor([fakeAdapter()], { mode: "live", allowLive: false })).toThrow(LiveTradingDisabledError);
  });

  it("live mode with switch uses the same quote/build path then submits", async () => {
    const a = fakeAdapter();
    const ex = new Executor([a], { mode: "live", allowLive: true, signers: { solana: signer }, now: () => NOW });
    const r = await ex.executeLeg(leg);
    expect(a.calls).toEqual(["quote", "buildTx", "submit"]);
    expect(r.fill?.mode).toBe("live");
  });

  it("live mode without a matching signer errors instead of submitting", async () => {
    const a = fakeAdapter();
    const ex = new Executor([a], { mode: "live", allowLive: true, now: () => NOW });
    const r = await ex.executeLeg(leg);
    expect(r.error).toMatch(/no solana signer/);
    expect(a.submit).not.toHaveBeenCalled();
  });

  it("rejects an expired quote before building", async () => {
    const a = fakeAdapter();
    const ex = new Executor([a], { mode: "paper", allowLive: false, now: () => NOW + 60_000 });
    const r = await ex.executeLeg(leg);
    expect(r.error).toMatch(/expired/);
    expect(a.buildTx).not.toHaveBeenCalled();
  });

  it("one failing leg does not abort the basket", async () => {
    const bad = fakeAdapter({ rail: "prediction", quote: vi.fn(async () => { throw new Error("no route"); }) });
    const ex = new Executor([fakeAdapter(), bad], { mode: "paper", allowLive: false, now: () => NOW });
    const rs = await ex.executeBasket([leg, { ...leg, id: "l2", rail: "prediction", outcome: "yes" }]);
    expect(rs[0]?.fill?.status).toBe("filled");
    expect(rs[1]?.error).toBe("no route");
  });

  it("paper mode still fills from the quote when buildTx fails (unfunded wallet / region block), with a warning", async () => {
    const a = fakeAdapter({ buildTx: vi.fn(async () => { throw new Error("Insufficient funds"); }) });
    const ex = new Executor([a], { mode: "paper", allowLive: false, now: () => NOW });
    const r = await ex.executeLeg(leg);
    expect(r.fill?.status).toBe("filled");
    expect(r.fill?.mode).toBe("paper");
    expect(r.warning).toMatch(/tx not built: Insufficient funds/);
  });

  it("live mode does NOT fall back when buildTx fails", async () => {
    const a = fakeAdapter({ buildTx: vi.fn(async () => { throw new Error("Insufficient funds"); }) });
    const ex = new Executor([a], { mode: "live", allowLive: true, signers: { solana: signer }, now: () => NOW });
    const r = await ex.executeLeg(leg);
    expect(r.fill).toBeUndefined();
    expect(r.error).toMatch(/Insufficient funds/);
    expect(a.submit).not.toHaveBeenCalled();
  });

  it("missing adapter is reported per leg", async () => {
    const ex = new Executor([fakeAdapter()], { mode: "paper", allowLive: false });
    const r = await ex.executeLeg({ ...leg, rail: "prediction", outcome: "yes" });
    expect(r.error).toMatch(/no adapter/);
  });
});

const baseLeg = { entity: "X", productId: "BTC", rail: "spot", assetClass: "crypto", side: "long" } as const;

describe("validateBasket", () => {
  it("sizes legs from weights", () => {
    const v = validateBasket({
      id: "b",
      notionalUsd: 100,
      legs: [
        { ...baseLeg, id: "a", weight: 0.6 },
        { ...baseLeg, id: "b", weight: 0.4 },
      ],
    });
    expect(v.legs.map((l) => l.notionalUsd)).toEqual([60, 40]);
  });

  it("rejects shorts on Jupiter", () => {
    expect(() =>
      validateBasket({ id: "b", notionalUsd: 10, legs: [{ ...baseLeg, id: "a", rail: "spot", side: "short", weight: 1 }] }),
    ).toThrow(/cannot short/);
  });

  it("requires outcome on prediction legs", () => {
    expect(() =>
      validateBasket({ id: "b", notionalUsd: 10, legs: [{ ...baseLeg, id: "a", rail: "prediction", assetClass: "prediction", weight: 1 }] }),
    ).toThrow(/requires outcome/);
  });

  it("rejects weights not summing to 1 and oversized notional", () => {
    try {
      validateBasket({ id: "b", notionalUsd: 5_000, legs: [{ ...baseLeg, id: "a", weight: 0.5 }] });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(BasketValidationError);
      const issues = (e as BasketValidationError).issues.join(" ");
      expect(issues).toMatch(/weights sum/);
      expect(issues).toMatch(/exceeds max/);
    }
  });

  it("caps private legs and warns", () => {
    expect(() =>
      validateBasket({
        id: "b",
        notionalUsd: 100,
        legs: [
          { ...baseLeg, id: "a", weight: 0.7 },
          { ...baseLeg, id: "p", rail: "spot", assetClass: "private", weight: 0.3 },
        ],
      }),
    ).toThrow(/private leg p/);
    const ok = validateBasket({
      id: "b",
      notionalUsd: 100,
      legs: [
        { ...baseLeg, id: "a", weight: 0.95 },
        { ...baseLeg, id: "p", entity: "SpaceX", rail: "spot", assetClass: "private", weight: 0.05 },
      ],
    });
    expect(ok.warnings[0]).toMatch(/SpaceX/);
  });

  it("rejects duplicate leg ids", () => {
    expect(() =>
      validateBasket({ id: "b", notionalUsd: 10, legs: [{ ...baseLeg, id: "a", weight: 0.5 }, { ...baseLeg, id: "a", weight: 0.5 }] }),
    ).toThrow(/duplicate/);
  });
});

describe("loadEnv", () => {
  const min = { PRIVY_APP_ID: "x", PRIVY_APP_SECRET: "x", JUPITER_API_KEY: "x", HELIUS_RPC_URL: "https://h" };
  it("defaults to paper, live disabled", () => {
    const e = loadEnv(min);
    expect(e.EXECUTION_MODE).toBe("paper");
    expect(e.ALLOW_LIVE_TRADING).toBe(false);
  });
  it("strips inline comments", () => {
    expect(loadEnv({ ...min, EXECUTION_MODE: "live   # careful" }).EXECUTION_MODE).toBe("live");
  });
});

import { CategoryRouter } from "../src/rails/router/router.js";
import { fakeVenue } from "./_venue.js";

describe("executeApproved with a category router", () => {
  it("executeApproved re-quotes only the pinned venue", async () => {
    const a = fakeVenue("jupiter", 100);
    const b = fakeVenue("raydium", 99); // cheaper by execute time
    const router = new CategoryRouter({ rail: "spot", venues: [a, b], now: () => NOW });
    const spot = { ...leg, rail: "spot" as const };
    const ex = new Executor([router], { mode: "live", allowLive: true, signers: { solana: { kind: "solana", address: "Owner", sign: async () => null } }, now: () => NOW });
    const [r] = await ex.executeApproved([spot], new Map([[spot.id, { expectedPrice: 100, venue: "jupiter" as const }]]), { maxDriftBps: 100 });
    expect(b.quote).not.toHaveBeenCalled();
    expect(r!.fill?.ref).toBe("jupiter-sig");
    expect(r!.quote?.venue).toBe("jupiter");
  });
});

describe("executeApproved: build everything, then submit (no half-executed baskets)", () => {
  it("a leg that can't be built aborts the basket before anything is submitted", async () => {
    const ok = fakeAdapter();
    const broken = fakeAdapter({ rail: "prediction", buildTx: vi.fn(async () => { throw new Error("isolated-margin only"); }) });
    const ex = new Executor([ok, broken], { mode: "live", allowLive: true, signers: { solana: { kind: "solana", address: "Owner", sign: async () => null } }, now: () => NOW });
    const legs = [leg, { ...leg, id: "l2", rail: "prediction" as const, outcome: "yes" as const }];
    const rs = await ex.executeApproved(legs, new Map(legs.map((l) => [l.id, { expectedPrice: 100 }])), { maxDriftBps: 100 });
    expect(ok.submit).not.toHaveBeenCalled();
    expect(broken.submit).not.toHaveBeenCalled();
    expect(rs.every((r) => r.error)).toBe(true);
    expect(rs.find((r) => r.leg.id === "l1")!.error).toMatch(/basket aborted.*isolated-margin only/);
  });

  it("legs are built one after another, so a venue sees the margin earlier legs already claimed", async () => {
    const order: string[] = [];
    const a = fakeAdapter({ buildTx: vi.fn(async (l, q) => { order.push(`build-start:${l.id}`); await new Promise((r) => setTimeout(r, 5)); order.push(`build-end:${l.id}`); return { legId: l.id, rail: l.rail, signer: "solana" as const, quote: q, payload: {} }; }) });
    const ex = new Executor([a], { mode: "live", allowLive: true, signers: { solana: { kind: "solana", address: "Owner", sign: async () => null } }, now: () => NOW });
    const legs = [leg, { ...leg, id: "l2" }];
    await ex.executeApproved(legs, new Map(legs.map((l) => [l.id, { expectedPrice: 100 }])), { maxDriftBps: 100 });
    expect(order).toEqual(["build-start:l1", "build-end:l1", "build-start:l2", "build-end:l2"]);
  });
});
