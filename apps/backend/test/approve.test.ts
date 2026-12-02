import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ExecutableLeg, Quote } from "../src/domain/types.js";
import { Executor } from "../src/engine/executor.js";
import { QuoteStore } from "../src/engine/quoteStore.js";
import type { RailAdapter, Signer } from "../src/rails/RailAdapter.js";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";

let NOW = 1_700_000_000_000;
const now = () => NOW;

function adapter(price: { v: number }): RailAdapter & { submit: ReturnType<typeof vi.fn> } {
  const q = (l: ExecutableLeg): Quote => ({
    legId: l.id, rail: l.rail, productId: l.productId, side: l.side, notionalUsd: l.notionalUsd,
    expectedPrice: price.v, expectedSize: l.notionalUsd / price.v, feeUsd: 0.01, slippageBps: 0, sponsored: false,
    quotedAt: NOW, expiresAt: NOW + 10_000,
  });
  return {
    rail: "hyperliquid",
    quote: async (l) => q(l),
    buildTx: async (l, qq) => ({ legId: l.id, rail: l.rail, signer: "evm", quote: qq, payload: {} }),
    simulateFill: async () => { throw new Error("not paper"); },
    submit: vi.fn(async (p) => ({ legId: p.legId, rail: p.rail, mode: "live" as const, status: "filled" as const, filledSize: p.quote.expectedSize, avgPrice: p.quote.expectedPrice, feeUsd: 0.01, ref: "oid", at: NOW })),
    status: async (f) => f,
    positions: async () => [],
    markPrice: async () => price.v,
  };
}

const leg = (side: "long" | "short", id = "l"): ExecutableLeg => ({
  id, entity: "BTC", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side, weight: 1, sources: [], notionalUsd: 50,
});
const signer: Signer = { kind: "evm", address: "0x1", sign: async () => ({}) };

describe("QuoteStore", () => {
  it("is bound to the user, single-use and expires", async () => {
    const s = new QuoteStore({ ttlMs: 60_000, now });
    const { approvalId } = await s.put("alice", { id: "b", notionalUsd: 50, legs: [] } as any, [leg("long")], new Map());
    expect(await s.take("bob", approvalId)).toBeUndefined();
    expect(await s.take("alice", approvalId)).toBeDefined();
    expect(await s.take("alice", approvalId)).toBeUndefined(); // single use
    const { approvalId: id2 } = await s.put("alice", { id: "b" } as any, [], new Map());
    NOW += 61_000;
    expect(await s.take("alice", id2)).toBeUndefined();
  });
});

describe("Executor.executeApproved drift guard", () => {
  const run = async (side: "long" | "short", approvedPx: number, livePx: number) => {
    const price = { v: livePx };
    const a = adapter(price);
    const ex = new Executor([a], { mode: "live", allowLive: true, signers: { evm: signer }, now });
    const l = leg(side);
    const approvedQuote = { expectedPrice: approvedPx } as Quote;
    const [r] = await ex.executeApproved([l], new Map([[l.id, approvedQuote]]), { maxDriftBps: 100 });
    return { r: r!, a };
  };

  it("long: price up beyond tolerance → refused price_moved, nothing submitted", async () => {
    const { r, a } = await run("long", 100, 101.5);
    expect(r.error).toMatch(/price_moved/);
    expect(a.submit).not.toHaveBeenCalled();
  });
  it("short: price down beyond tolerance → refused", async () => {
    const { r, a } = await run("short", 100, 98.5);
    expect(r.error).toMatch(/price_moved/);
    expect(a.submit).not.toHaveBeenCalled();
  });
  it("within tolerance (or better) → submitted", async () => {
    expect((await run("long", 100, 100.9)).r.fill?.status).toBe("filled");
    expect((await run("long", 100, 95)).r.fill?.status).toBe("filled");
    expect((await run("short", 100, 105)).r.fill?.status).toBe("filled");
  });
  it("leg without an approved quote is refused", async () => {
    const a = adapter({ v: 100 });
    const ex = new Executor([a], { mode: "live", allowLive: true, signers: { evm: signer }, now });
    const [r] = await ex.executeApproved([leg("long")], new Map(), { maxDriftBps: 100 });
    expect(r!.error).toMatch(/not approved/);
    expect(a.submit).not.toHaveBeenCalled();
  });
});

describe("approve / execute routes", () => {
  const basket = { id: "b1", notionalUsd: 50, legs: [{ id: "l", entity: "BTC", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side: "long", weight: 1 }] };
  const auth = async (req: Request) => {
    const h = req.headers.get("authorization");
    return h === "Bearer alice" ? { userId: "alice" } : h === "Bearer bob" ? { userId: "bob" } : null;
  };
  const mk = (liveEnabled: boolean, price = { v: 100 }) => {
    const a = adapter(price);
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    const app = createApp({
      adapters: [a],
      auth,
      ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)),
      now,
      live: { enabled: liveEnabled, quoteStore: new QuoteStore({ ttlMs: 60_000, now }), signersFor: async () => ({ evm: signer }), maxDriftBps: 100 },
    });
    return { app, a, price };
  };
  const post = (app: any, path: string, body: unknown, user = "alice") =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${user}` }, body: JSON.stringify(body) });

  it("approve returns quotes + approvalId; execute submits once", async () => {
    const { app, a } = mk(true);
    const ap = await (await post(app, "/v1/baskets/approve", basket)).json();
    expect(ap.approvalId).toMatch(/.+/);
    expect(ap.legs[0].quote.expectedPrice).toBe(100);
    const r = await post(app, "/v1/baskets/execute", { approvalId: ap.approvalId });
    expect(r.status).toBe(200);
    expect((await r.json()).results[0].status).toBe("filled");
    expect(a.submit).toHaveBeenCalledTimes(1);
    const again = await post(app, "/v1/baskets/execute", { approvalId: ap.approvalId });
    expect(again.status).toBe(404); // single use
  });

  it("unknown approval or another user's approval → 404, nothing submitted", async () => {
    const { app, a } = mk(true);
    expect((await post(app, "/v1/baskets/execute", { approvalId: "nope" })).status).toBe(404);
    const ap = await (await post(app, "/v1/baskets/approve", basket)).json();
    expect((await post(app, "/v1/baskets/execute", { approvalId: ap.approvalId }, "bob")).status).toBe(404);
    expect(a.submit).not.toHaveBeenCalled();
  });

  it("execute when live is disabled → 409 live_disabled", async () => {
    const { app } = mk(false);
    const ap = await (await post(app, "/v1/baskets/approve", basket)).json();
    const r = await post(app, "/v1/baskets/execute", { approvalId: ap.approvalId });
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("live_disabled");
  });

  it("price moved after approval → leg refused, nothing submitted", async () => {
    const { app, a, price } = mk(true);
    const ap = await (await post(app, "/v1/baskets/approve", basket)).json();
    price.v = 105;
    const j = await (await post(app, "/v1/baskets/execute", { approvalId: ap.approvalId })).json();
    expect(j.results[0].error).toMatch(/price_moved/);
    expect(a.submit).not.toHaveBeenCalled();
  });

  it("I5: approve refuses a basket where any leg failed to quote (no silent partial hedge)", async () => {
    const a = adapter({ v: 100 });
    const bad: RailAdapter = { ...adapter({ v: 100 }), rail: "jupiter-swap", quote: async () => { throw new Error("no route"); } };
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    const app = createApp({ adapters: [a, bad], auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now,
      live: { enabled: true, quoteStore: new QuoteStore({ now }), signersFor: async () => ({ evm: signer }), maxDriftBps: 100 } });
    const two = { ...basket, legs: [{ ...basket.legs[0], weight: 0.5 }, { id: "j", entity: "T", productId: "M", rail: "jupiter-swap", assetClass: "crypto", side: "long", weight: 0.5 }] };
    const r = await post(app, "/v1/baskets/approve", two);
    expect(r.status).toBe(409);
    const j = await r.json();
    expect(j.error.code).toBe("basket_partial");
    expect(j.error.details).toEqual([{ legId: "j", error: "no route" }]);
  });

  it("I3: execute uses per-user adapters (user's own Solana taker) when provided", async () => {
    const shared = adapter({ v: 100 });
    const perUser = adapter({ v: 100 });
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    const adaptersFor = vi.fn(async () => [perUser]);
    const app = createApp({ adapters: [shared], auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now,
      live: { enabled: true, quoteStore: new QuoteStore({ now }), signersFor: async () => ({ evm: signer }), maxDriftBps: 100, adaptersFor } });
    const ap = await (await post(app, "/v1/baskets/approve", basket)).json();
    await post(app, "/v1/baskets/execute", { approvalId: ap.approvalId });
    expect(adaptersFor).toHaveBeenCalledWith("alice");
    expect(perUser.submit).toHaveBeenCalledTimes(1);
    expect(shared.submit).not.toHaveBeenCalled();
  });

  it("I8: missing signer does not consume the approval", async () => {
    const a = adapter({ v: 100 });
    let signers: any = null;
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    const app = createApp({ adapters: [a], auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now,
      live: { enabled: true, quoteStore: new QuoteStore({ now }), signersFor: async () => signers, maxDriftBps: 100 } });
    const ap = await (await post(app, "/v1/baskets/approve", basket)).json();
    const r1 = await post(app, "/v1/baskets/execute", { approvalId: ap.approvalId });
    expect(r1.status).toBe(409);
    signers = { evm: signer };
    const r2 = await post(app, "/v1/baskets/execute", { approvalId: ap.approvalId });
    expect(r2.status).toBe(200);
  });
});

describe("I5: executeApproved is all-or-nothing on re-quote", () => {
  it("one leg drifting refuses every leg; nothing submitted", async () => {
    const pa = { v: 100 };
    const a = adapter(pa);
    const b: any = { ...adapter({ v: 200 }), rail: "jupiter-swap" };
    b.submit = vi.fn();
    const ex = new Executor([a, b], { mode: "live", allowLive: true, signers: { evm: signer }, now });
    const l1 = leg("long", "a");
    const l2 = { ...leg("long", "b"), rail: "jupiter-swap" as const };
    const rs = await ex.executeApproved([l1, l2], new Map([["a", { expectedPrice: 100 } as Quote], ["b", { expectedPrice: 150 } as Quote]]), { maxDriftBps: 100 });
    expect(rs.every((r) => r.error)).toBe(true);
    expect(rs.find((r) => r.leg.id === "a")!.error).toMatch(/basket aborted/);
    expect(a.submit).not.toHaveBeenCalled();
    expect(b.submit).not.toHaveBeenCalled();
  });
});

describe("approve — prediction venues must be set up before approval (no partial live baskets)", () => {
  const auth = async () => ({ userId: "alice" });
  const predBasket = { id: "b2", notionalUsd: 20, legs: [{ id: "p", entity: "Fed", productId: "0xc", rail: "prediction", venue: "polymarket", assetClass: "prediction", side: "long", outcome: "yes", weight: 1 }] };
  const mk = (ready: (u: string, v: string) => Promise<string | null>, evm = true) => {
    const a = adapter({ v: 0.4 });
    (a as any).rail = "prediction";
    const dir = mkdtempSync(join(tmpdir(), "ap-"));
    return { a, app: createApp({
      adapters: [a], auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now,
      live: { enabled: true, quoteStore: new QuoteStore({ ttlMs: 60_000, now }), signersFor: async () => (evm ? { evm: signer } : null), maxDriftBps: 100 },
      predictionReady: ready,
    }) };
  };
  const post = (app: any, body: unknown) => app.request("/v1/baskets/approve", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer alice" }, body: JSON.stringify(body) });

  it("409 onboarding_required when the venue isn't onboarded, before quoting anything", async () => {
    const { app, a } = mk(async () => "polymarket onboarding required");
    const r = await post(app, predBasket);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatchObject({ code: "onboarding_required", details: { venue: "polymarket" } });
    expect(a.submit).not.toHaveBeenCalled();
  });

  it("409 when the user has no EVM server signer; approves when ready", async () => {
    expect((await post(mk(async () => null, false).app, predBasket)).status).toBe(409);
    expect((await post(mk(async () => null).app, predBasket)).status).toBe(200);
  });
});
