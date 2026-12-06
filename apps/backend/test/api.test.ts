import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { QuoteStore } from "../src/engine/quoteStore.js";
import { createApp } from "../src/api/app.js";
import { authenticatorFromEnv, devAuthenticator, type Authenticator } from "../src/api/auth.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import type { ExecutableLeg, Quote } from "../src/domain/types.js";
import type { RailAdapter } from "../src/rails/RailAdapter.js";
import { loadEnv } from "../src/config/env.js";

const NOW = 1_700_000_000_000;

function fakeAdapter(rail: RailAdapter["rail"], fail = false): RailAdapter {
  const quote = (l: ExecutableLeg): Quote => ({
    legId: l.id, rail: l.rail, productId: l.productId, side: l.side, notionalUsd: l.notionalUsd,
    expectedPrice: 100, expectedSize: l.notionalUsd / 100, feeUsd: 0.05, slippageBps: 1, sponsored: false,
    quotedAt: NOW, expiresAt: NOW + 10_000,
  });
  return {
    rail,
    quote: async (l) => { if (fail) throw new Error("no route"); return quote(l); },
    buildTx: async (l, q) => ({ legId: l.id, rail: l.rail, signer: "solana", quote: q, payload: {} }),
    simulateFill: async (p) => ({ legId: p.legId, rail: p.rail, mode: "paper", status: "filled", filledSize: p.quote.expectedSize, avgPrice: 100, feeUsd: 0.05, ref: "r", at: NOW }),
    submit: async () => { throw new Error("no live"); },
    status: async (f) => f,
    positions: async () => [],
    markPrice: async () => 110,
  };
}

const tokenAuth: Authenticator = async (req) => {
  const h = req.headers.get("authorization");
  return h === "Bearer alice" ? { userId: "did:privy:alice" } : h === "Bearer bob" ? { userId: "did:privy:bob" } : null;
};

function app(opts: { failSwap?: boolean; auth?: Authenticator } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "api-"));
  return createApp({
    adapters: [fakeAdapter("prediction"), fakeAdapter("spot", opts.failSwap)],
    auth: opts.auth ?? tokenAuth,
    ledgerFor: (u) => new PaperLedger(join(dir, `${u.replace(/\W/g, "_")}.json`)),
    takes: new MemoryTakeStore(),
    now: () => NOW,
  });
}

const basket = {
  id: "b1",
  notionalUsd: 100,
  legs: [
    { id: "pm", entity: "Fed cut", productId: "MKT1", rail: "prediction", assetClass: "prediction", side: "long", outcome: "no", weight: 0.6 },
    { id: "jup", entity: "TSLA", productId: "MINT", rail: "spot", assetClass: "equity", side: "long", weight: 0.4 },
  ],
};

const post = (a: ReturnType<typeof app>, path: string, body: unknown, user = "alice") =>
  a.request(path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${user}` }, body: JSON.stringify(body) });
const get = (a: ReturnType<typeof app>, path: string, user = "alice") => a.request(path, { headers: { authorization: `Bearer ${user}` } });

describe("auth", () => {
  it("/health needs no auth", async () => {
    const r = await app().request("/health");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, db: "none" });
  });

  it("401 without a token, with an invalid token, and for x-dev-user under privy auth", async () => {
    const a = app();
    expect((await a.request("/v1/paper/positions")).status).toBe(401);
    expect((await get(a, "/v1/paper/positions", "mallory")).status).toBe(401);
    const dev = await a.request("/v1/paper/positions", { headers: { "x-dev-user": "alice" } });
    expect(dev.status).toBe(401);
    expect((await dev.json()).error.code).toBe("unauthorized");
  });

  it("devAuthenticator reads x-dev-user", async () => {
    expect(await devAuthenticator()(new Request("http://x", { headers: { "x-dev-user": "u1" } }))).toEqual({ userId: "dev:u1" });
    // The web app's VITE_DEV_USER sends it as a bearer token, so the browser needs no extra CORS header.
    expect(await devAuthenticator()(new Request("http://x", { headers: { authorization: "Bearer dev:u2" } }))).toEqual({ userId: "dev:u2" });
    expect(await devAuthenticator()(new Request("http://x", { headers: { authorization: "Bearer eyJhbGciOi" } }))).toBeNull();
    expect(await devAuthenticator()(new Request("http://x"))).toBeNull();
  });

  it("dev auth is refused in production", () => {
    const base = { PRIVY_APP_ID: "x", PRIVY_APP_SECRET: "x", JUPITER_API_KEY: "x", HELIUS_RPC_URL: "https://h" };
    expect(() => authenticatorFromEnv(loadEnv({ ...base, AUTH_MODE: "dev", NODE_ENV: "production" }))).toThrow(/production/);
    expect(() => authenticatorFromEnv(loadEnv({ ...base, AUTH_MODE: "dev" }))).not.toThrow();
  });
});

describe("baskets", () => {
  it("quote returns per-leg quotes, per-leg errors, and totals", async () => {
    const r = await post(app({ failSwap: true }), "/v1/baskets/quote", basket);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.basketId).toBe("b1");
    expect(j.legs[0]).toMatchObject({ legId: "pm", rail: "prediction", quote: { expectedPrice: 100 } });
    expect(j.legs[1]).toMatchObject({ legId: "jup", error: "no route" });
    expect(j.totals).toEqual({ notionalUsd: 60, feeUsd: 0.05 });
  });

  it("invalid basket → 400 basket_invalid with issues", async () => {
    const r = await post(app(), "/v1/baskets/quote", { ...basket, legs: [{ ...basket.legs[0], weight: 0.5 }] });
    expect(r.status).toBe(400);
    const j = await r.json();
    expect(j.error.code).toBe("basket_invalid");
    expect(j.error.details.join(" ")).toMatch(/weights sum/);
  });

  it("malformed JSON → 400", async () => {
    const r = await app().request("/v1/baskets/quote", { method: "POST", headers: { authorization: "Bearer alice", "content-type": "application/json" }, body: "{" });
    expect(r.status).toBe(400);
  });

  it("paper execute records positions visible only to the same user", async () => {
    const a = app();
    const r = await post(a, "/v1/baskets/paper", basket);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.recorded).toBe(2);
    expect(j.results.map((x: any) => x.status)).toEqual(["filled", "filled"]);

    const mine = await (await get(a, "/v1/paper/positions")).json();
    expect(mine.positions).toHaveLength(2);
    const theirs = await (await get(a, "/v1/paper/positions", "bob")).json();
    expect(theirs.positions).toHaveLength(0);
  });

  it("pnl marks positions with adapter markPrice", async () => {
    const a = app();
    await post(a, "/v1/baskets/paper", basket);
    const j = await (await get(a, "/v1/paper/pnl")).json();
    // both long: (110-100)*0.6 - 0.05 ; (110-100)*0.4 - 0.05
    expect(j.totalPnlUsd).toBeCloseTo(6 - 0.05 + 4 - 0.05, 8);
    expect(j.unmarked).toEqual([]);
  });

  it("stopping a practice take closes its positions at the mark, fixes the result, and is the user's own", async () => {
    const a = app();
    await post(a, "/v1/baskets/paper", basket);
    expect((await post(a, "/v1/paper/baskets/close", { basketId: basket.id }, "bob")).status).toBe(404);
    const r = await post(a, "/v1/paper/baskets/close", { basketId: basket.id });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.rows).toHaveLength(2);
    expect(j.rows[0]).toMatchObject({ exitPrice: 110, closedAt: expect.any(Number) });
    expect(j.totalPnlUsd).toBeCloseTo(6 - 0.05 + 4 - 0.05, 8);
    // Nothing is open any more, the result is kept, and a second press finds nothing to close.
    expect((await (await get(a, "/v1/paper/positions")).json()).positions).toEqual([]);
    expect((await (await get(a, "/v1/paper/pnl")).json()).rows).toEqual([]);
    expect((await (await get(a, "/v1/paper/closed")).json()).rows).toHaveLength(2);
    expect((await post(a, "/v1/paper/baskets/close", { basketId: basket.id })).status).toBe(404);
    expect((await post(a, "/v1/paper/baskets/close", {})).status).toBe(400);
  });

  it("a take with a position nobody prices is stopped only when asked to, and that position closes at what was paid", async () => {
    const dir = mkdtempSync(join(tmpdir(), "api-"));
    const a = createApp({
      adapters: [fakeAdapter("prediction"), { ...fakeAdapter("spot"), markPrice: async () => { throw new Error("delisted"); } }],
      auth: tokenAuth,
      ledgerFor: (u) => new PaperLedger(join(dir, `${u.replace(/\W/g, "_")}.json`)),
      now: () => NOW,
    });
    await post(a, "/v1/baskets/paper", basket);
    const refused = await post(a, "/v1/paper/baskets/close", { basketId: basket.id });
    expect(refused.status).toBe(503);
    expect((await refused.json()).error.code).toBe("no_price");
    expect((await (await get(a, "/v1/paper/positions")).json()).positions).toHaveLength(2);
    const j = await (await post(a, "/v1/paper/baskets/close", { basketId: basket.id, allowUnpriced: true })).json();
    expect(j.unpriced).toEqual(["jup"]);
    expect(j.rows.find((r: any) => r.legId === "jup")).toMatchObject({ exitPrice: 100 });
    // The priced leg still gets its gain; the unpriced one only loses its entry fee.
    expect(j.totalPnlUsd).toBeCloseTo(6 - 0.05 - 0.05, 8);
  });

  it("takes are kept per account, the newer write wins, and a delete is remembered", async () => {
    const a = app();
    const t = (updatedAt: number, title: string) => ({ id: "t1", updatedAt, data: { title } });
    expect((await post(a, "/v1/takes", { takes: [t(10, "first")] })).status).toBe(200);
    await post(a, "/v1/takes", { takes: [t(5, "older, from a device that was offline")] });
    const mine = await (await get(a, "/v1/takes")).json();
    expect(mine).toEqual({ owner: "did:privy:alice", takes: [{ id: "t1", updatedAt: 10, deleted: false, data: { title: "first" } }] });
    expect((await (await get(a, "/v1/takes", "bob")).json()).takes).toEqual([]);
    await post(a, "/v1/takes", { takes: [{ id: "t1", updatedAt: 11, deleted: true }] });
    expect((await (await get(a, "/v1/takes")).json()).takes).toEqual([{ id: "t1", updatedAt: 11, deleted: true, data: null }]);
    expect((await post(a, "/v1/takes", { takes: [{ id: "../x", updatedAt: 1, data: {} }] })).status).toBe(400);
    expect((await post(a, "/v1/takes", { takes: [{ id: "big", updatedAt: 1, data: { x: "y".repeat(400_001) } }] })).status).toBe(400);
  });

  it("markets/tokens routes return 501 when the dependency isn't wired", async () => {
    expect((await get(app(), "/v1/markets/prediction")).status).toBe(501);
    expect((await get(app(), "/v1/tokens/search?q=x")).status).toBe(501);
  });
});

import { privyAuthenticator } from "../src/api/auth.js";
import { MemoryTakeStore } from "../src/api/takeStore.js";

describe("privyAuthenticator", () => {
  const privy = { utils: () => ({ auth: () => ({ verifyAccessToken: async (t: string) => { if (t !== "good") throw new Error("bad"); return { user_id: "did:privy:abc" }; } }) }) } as any;
  it("maps a verified token to user_id; bearer or privy-token cookie", async () => {
    const auth = privyAuthenticator(privy);
    expect(await auth(new Request("http://x", { headers: { authorization: "Bearer good" } }))).toEqual({ userId: "did:privy:abc" });
    expect(await auth(new Request("http://x", { headers: { cookie: "a=1; privy-token=good" } }))).toEqual({ userId: "did:privy:abc" });
  });
  it("rejects invalid or missing tokens", async () => {
    const auth = privyAuthenticator(privy);
    expect(await auth(new Request("http://x", { headers: { authorization: "Bearer bad" } }))).toBeNull();
    expect(await auth(new Request("http://x"))).toBeNull();
  });
});

describe("POST /v1/funding/plan", () => {
  it("compares what the basket needs with the wallet's USDC (read-only)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "api-"));
    const a = createApp({
      adapters: [fakeAdapter("prediction"), fakeAdapter("spot")],
      auth: tokenAuth,
      ledgerFor: (u) => new PaperLedger(join(dir, `${u.replace(/\W/g, "_")}.json`)),
      now: () => NOW,
      funding: { addressesFor: async () => ({ sol: "Sol" }), walletUsdc: async () => 50 },
    });
    const r = await post(a, "/v1/funding/plan", basket);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.have.wallet).toBe(50);
    expect(j.need.wallet).toBeCloseTo((100 + 0.1) * 1.02, 6);
    expect(j.shortUsd).toBeCloseTo((100 + 0.1) * 1.02 - 50, 6);
  });

  it("501 when funding isn't configured", async () => {
    expect((await post(app(), "/v1/funding/plan", basket)).status).toBe(501);
  });
});

describe("CORS", () => {
  it("answers preflight for an allowed origin without auth, and tags responses", async () => {
    const a = app();
    const pre = await a.request("/v1/baskets/quote", { method: "OPTIONS", headers: { origin: "http://localhost:3000", "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    expect(pre.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
    const r = await a.request("/health", { headers: { origin: "http://localhost:5173" } });
    expect(r.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });
  it("does not echo a disallowed origin", async () => {
    const r = await app().request("/health", { headers: { origin: "https://evil.example" } });
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("/health db check", () => {
  const mk = (healthCheck?: () => Promise<boolean>) => createApp({ adapters: [], auth: tokenAuth, ledgerFor: () => ({ record: async () => [], all: async () => [], close: async () => [], closed: async () => [] }), healthCheck });
  it("reports db none / ok / down (503)", async () => {
    expect(await (await mk().request("/health")).json()).toEqual({ ok: true, db: "none" });
    expect(await (await mk(async () => true).request("/health")).json()).toEqual({ ok: true, db: "ok" });
    const down = await mk(async () => { throw new Error("conn refused"); }).request("/health");
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ ok: false, db: "down" });
  });
});

