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
    buildTx: async (l, q) => ({ legId: l.id, rail: l.rail, signer: "evm", quote: q, payload: {} }),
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
    adapters: [fakeAdapter("hyperliquid"), fakeAdapter("jupiter-swap", opts.failSwap)],
    auth: opts.auth ?? tokenAuth,
    ledgerFor: (u) => new PaperLedger(join(dir, `${u.replace(/\W/g, "_")}.json`)),
    now: () => NOW,
  });
}

const basket = {
  id: "b1",
  notionalUsd: 100,
  legs: [
    { id: "hl", entity: "BTC", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side: "short", weight: 0.6 },
    { id: "jup", entity: "TSLA", productId: "MINT", rail: "jupiter-swap", assetClass: "equity", side: "long", weight: 0.4 },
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
    expect(await devAuthenticator()(new Request("http://x"))).toBeNull();
  });

  it("dev auth is refused in production", () => {
    const base = { PRIVY_APP_ID: "x", PRIVY_APP_SECRET: "x", JUPITER_API_KEY: "x", HELIUS_RPC_URL: "https://h", ALCHEMY_API_KEY: "x" };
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
    expect(j.legs[0]).toMatchObject({ legId: "hl", rail: "hyperliquid", quote: { expectedPrice: 100 } });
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
    // hl short: (100-110)*0.6 - 0.05 ; jup long: (110-100)*0.4 - 0.05
    expect(j.totalPnlUsd).toBeCloseTo(-6 - 0.05 + 4 - 0.05, 8);
    expect(j.unmarked).toEqual([]);
  });

  it("markets/tokens routes return 501 when the dependency isn't wired", async () => {
    expect((await get(app(), "/v1/markets/prediction")).status).toBe(501);
    expect((await get(app(), "/v1/tokens/search?q=x")).status).toBe(501);
  });
});

import { privyAuthenticator } from "../src/api/auth.js";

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
  it("returns need, balances and rebalance steps (read-only)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "api-"));
    const a = createApp({
      adapters: [fakeAdapter("hyperliquid"), fakeAdapter("jupiter-swap")],
      auth: tokenAuth,
      ledgerFor: (u) => new PaperLedger(join(dir, `${u.replace(/\W/g, "_")}.json`)),
      now: () => NOW,
      funding: {
        addressesFor: async () => ({ evm: "0xabc", sol: "Sol" }),
        balances: async () => ({ hypercore: 7, solana: 100 }),
        fees: async () => ({ toHyperCoreUsd: 0.25, toSolanaUsd: 0.5, minTransferUsd: 1 }),
      },
    });
    const r = await post(a, "/v1/funding/plan", basket);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.balances).toEqual({ hypercore: 7, solana: 100 });
    expect(j.need.hypercore).toBeGreaterThan(60); // 60 notional + fee, 1x margin, 2% buffer
    expect(j.steps[0]).toMatchObject({ direction: "solana->hypercore" });
    // Multi-chain view: Polygon/Base default to 0 when not wired; the HyperCore top-up comes from the Solana hub.
    expect(j.accounts.have).toEqual({ solana: 100, hypercore: 7, polygon: 0, base: 0 });
    expect(j.accounts.plan.steps[0]).toMatchObject({ from: "solana", to: "hypercore", via: "cctp", signer: "server" });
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

import { RebalanceExecutor } from "../src/funding/rebalance.js";
import { testSolanaSigner } from "./_solSigner.js";
const realSol = await testSolanaSigner();

describe("POST /v1/funding/rebalance", () => {
  const funding = (hc: { v: number }) => ({
    addressesFor: async () => ({ evm: "0x847eE52a4487d2248b6990dE331D9a9F220f2317", sol: "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf" }),
    balances: async () => ({ hypercore: hc.v, solana: 200 }),
    fees: async () => ({ toHyperCoreUsd: 0.35, toSolanaUsd: 0.5, minTransferUsd: 1 }),
  });
  const mk = (o: { liveEnabled?: boolean; solSigner?: boolean; hc?: { v: number } } = {}) => {
    const hc = o.hc ?? { v: 0 };
    const dir = mkdtempSync(join(tmpdir(), "rb-"));
    const send = vi.fn(async () => { hc.v += 70; return "SIG"; });
    const executor = new RebalanceExecutor({
      fees: async () => ({ fastMinimumFeeBps: 1, forwardFeeHigh: 247_677n }),
      sender: { latestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n }), send, status: async () => "confirmed", blockHeight: async () => 1n },
      transferStatus: async () => ({ complete: true, feeExecuted: 248_364n }),
      usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      pollMs: 1, timeoutMs: 1000,
    });
    const sol = realSol;
    const a = createApp({
      adapters: [fakeAdapter("hyperliquid"), fakeAdapter("jupiter-swap")], auth: tokenAuth,
      ledgerFor: (u) => new PaperLedger(join(dir, `${u.replace(/\W/g, "_")}.json`)), now: () => NOW,
      funding: { ...funding(hc), rebalancer: executor },
      live: { enabled: o.liveEnabled ?? true, quoteStore: new QuoteStore(), maxDriftBps: 100, signersFor: async () => (o.solSigner === false ? {} : { solana: sol }) },
    });
    return { a, send };
  };

  it("live disabled → 409 live_disabled, nothing sent", async () => {
    const { a, send } = mk({ liveEnabled: false });
    const r = await post(a, "/v1/funding/rebalance", basket);
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("live_disabled");
    expect(send).not.toHaveBeenCalled();
  });

  it("no Solana signer for a solana->hypercore step → 409 signer_not_set_up, nothing sent", async () => {
    const { a, send } = mk({ solSigner: false });
    const r = await post(a, "/v1/funding/rebalance", basket);
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("signer_not_set_up");
    expect(send).not.toHaveBeenCalled();
  });

  it("moves the shortfall to HyperCore and returns plan + done outcome", async () => {
    const { a, send } = mk();
    const r = await post(a, "/v1/funding/rebalance", basket);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.plan.steps[0]).toMatchObject({ direction: "solana->hypercore" });
    expect(j.outcome).toMatchObject({ status: "done", signature: "SIG" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("concurrent rebalance for the same user → 409 rebalance_in_progress", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { a, send } = mk();
    send.mockImplementationOnce(async () => { await gate; return "SIG"; });
    const first = post(a, "/v1/funding/rebalance", basket);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const second = await post(a, "/v1/funding/rebalance", basket);
    expect(second.status).toBe(409);
    expect((await second.json()).error.code).toBe("rebalance_in_progress");
    release();
    expect((await first).status).toBe(200);
  });

  it("already funded → nothing_to_do", async () => {
    const { a, send } = mk({ hc: { v: 1000 } });
    const j = await (await post(a, "/v1/funding/rebalance", basket)).json();
    expect(j.outcome.status).toBe("nothing_to_do");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("/health db check", () => {
  const mk = (healthCheck?: () => Promise<boolean>) => createApp({ adapters: [], auth: tokenAuth, ledgerFor: () => ({ record: async () => [], all: async () => [] }), healthCheck });
  it("reports db none / ok / down (503)", async () => {
    expect(await (await mk().request("/health")).json()).toEqual({ ok: true, db: "none" });
    expect(await (await mk(async () => true).request("/health")).json()).toEqual({ ok: true, db: "ok" });
    const down = await mk(async () => { throw new Error("conn refused"); }).request("/health");
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ ok: false, db: "down" });
  });
});

import { PredictionRouter } from "../src/rails/prediction/router.js";

describe("GET /v1/prediction/candidates", () => {
  const venue = (name: "polymarket" | "opinion") => ({
    venue: name, executable: name !== "opinion",
    search: async () => [{ venue: name, marketId: `${name}-1`, title: "Fed cuts?", rules: "", yesAsk: 0.4, noAsk: 0.61, liquidityUsd: 1, volume24hUsd: 1, closesAt: null, url: "u", matchKeys: ["t:fed cuts"], executable: name !== "opinion" }],
    quote: async () => { throw new Error("n/a"); }, markPrice: async () => 0.4,
  });
  const withRouter = () => {
    const dir = mkdtempSync(join(tmpdir(), "api-"));
    return createApp({
      adapters: [fakeAdapter("hyperliquid")], auth: tokenAuth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now: () => NOW,
      predictionRouter: new PredictionRouter({ venues: [venue("polymarket"), venue("opinion")] as any, now: () => NOW }),
    });
  };

  it("is public, merges venues, and hides search-only venues unless asked", async () => {
    const r = await withRouter().request("/v1/prediction/candidates?q=fed");
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.candidates.map((c: { venue: string }) => c.venue)).toEqual(["polymarket"]);
    const all = await (await withRouter().request("/v1/prediction/candidates?q=fed&includeSearchOnly=true")).json();
    expect(all.candidates.map((c: { venue: string }) => c.venue).sort()).toEqual(["opinion", "polymarket"]);
  });

  it("400 without q, 501 when the router is not configured", async () => {
    expect((await withRouter().request("/v1/prediction/candidates")).status).toBe(400);
    expect((await app().request("/v1/prediction/candidates?q=x")).status).toBe(501);
  });

  // Public and fans out to several venues per call: cache briefly and cap calls per client IP.
  it("serves a repeated query from a short cache instead of hitting the venues again", async () => {
    let searches = 0;
    const v = { ...venue("polymarket"), search: async (...a: unknown[]) => { searches++; return venue("polymarket").search(...(a as [])); } };
    const a = createApp({
      adapters: [fakeAdapter("hyperliquid")], auth: tokenAuth, ledgerFor: (u) => new PaperLedger(join(mkdtempSync(join(tmpdir(), "api-")), `${u}.json`)), now: () => NOW,
      predictionRouter: new PredictionRouter({ venues: [v] as any, now: () => NOW }),
    });
    for (let i = 0; i < 3; i++) expect((await a.request("/v1/prediction/candidates?q=Fed")).status).toBe(200);
    expect(searches).toBe(1);
    await a.request("/v1/prediction/candidates?q=other");
    expect(searches).toBe(2);
  });

  it("429s a client IP over its per-minute budget, other IPs unaffected", async () => {
    const a = withRouter();
    const from = (ip: string, q: string) => a.request(`/v1/prediction/candidates?q=${q}`, { headers: { "x-real-ip": ip, "x-forwarded-for": `9.9.9.9, ${ip}` } });
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) codes.push((await from("1.2.3.4", `q${i}`)).status);
    expect(codes.slice(0, 30).every((c) => c === 200)).toBe(true);
    const last = await from("1.2.3.4", "again");
    expect(last.status).toBe(429);
    expect(last.headers.get("retry-after")).toBeTruthy();
    expect((await last.json()).error.code).toBe("rate_limited");
    expect((await from("5.6.7.8", "x")).status).toBe(200);
  });
});

describe("Polymarket onboarding API", () => {
  const mk = () => {
    const dir = mkdtempSync(join(tmpdir(), "api-"));
    const calls: unknown[] = [];
    const a = createApp({
      adapters: [fakeAdapter("hyperliquid")], auth: tokenAuth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now: () => NOW,
      polymarket: {
        ownerFor: async (userId) => (userId === "did:privy:alice" ? "0xowner" : null),
        onboarding: {
          state: async (userId, owner) => { calls.push(["state", userId, owner]); return { stage: "sign_session", depositWallet: "0xdw", typedData: { primaryType: "Batch" } as any, nonce: "1", deadline: 99 }; },
          submitSignature: async (userId, owner, s) => { calls.push(["sign", userId, owner, s]); return { stage: "sign_approvals", depositWallet: "0xdw" }; },
        },
      },
    });
    return { a, calls };
  };

  it("GET returns the next owner batch to sign for the caller's own EVM wallet", async () => {
    const { a, calls } = mk();
    const r = await get(a, "/v1/polymarket/onboarding");
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ stage: "sign_session", depositWallet: "0xdw", nonce: "1", deadline: 99 });
    expect(calls[0]).toEqual(["state", "did:privy:alice", "0xowner"]);
  });

  it("POST forwards the user's signature for the named step", async () => {
    const { a, calls } = mk();
    const r = await post(a, "/v1/polymarket/onboarding", { step: "sign_session", signature: "0xabcd", nonce: "1", deadline: 99 });
    expect(r.status).toBe(200);
    expect((await r.json()).stage).toBe("sign_approvals");
    expect(calls[0]).toEqual(["sign", "did:privy:alice", "0xowner", { step: "sign_session", signature: "0xabcd", nonce: "1", deadline: 99 }]);
  });

  it("404 without an EVM wallet, 400 on a malformed body, 501 when not configured", async () => {
    expect((await get(mk().a, "/v1/polymarket/onboarding", "bob")).status).toBe(404);
    expect((await post(mk().a, "/v1/polymarket/onboarding", { step: "nope" })).status).toBe(400);
    expect((await get(app(), "/v1/polymarket/onboarding")).status).toBe(501);
  });
});

describe("Limitless onboarding API", () => {
  const mk = (registered = false) => {
    const dir = mkdtempSync(join(tmpdir(), "api-"));
    const regs: unknown[] = [];
    const a = createApp({
      adapters: [fakeAdapter("hyperliquid")], auth: tokenAuth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now: () => NOW,
      limitless: {
        ownerFor: async () => "0xowner",
        account: async () => (registered ? { profileId: 77 } : undefined),
        signingMessage: async () => "Sign me",
        register: async (userId, eoa, message, signature) => { regs.push([userId, eoa, message, signature]); return { profileId: 77 }; },
        approvals: async () => [{ chainId: 8453, to: "0xUSDC", value: "0", data: "0x" }],
      },
    });
    return { a, regs };
  };

  it("unregistered: returns the message to personal_sign; POST registers the sub-account", async () => {
    const { a, regs } = mk();
    expect(await (await get(a, "/v1/limitless/onboarding")).json()).toEqual({ stage: "sign_message", message: "Sign me" });
    const r = await post(a, "/v1/limitless/onboarding", { message: "Sign me", signature: "0xabcd" });
    expect(r.status).toBe(200);
    expect(regs).toEqual([["did:privy:alice", "0xowner", "Sign me", "0xabcd"]]);
  });

  it("registered: ready, with the approval transactions the user sends from their wallet on Base", async () => {
    const j = await (await get(mk(true).a, "/v1/limitless/onboarding")).json();
    expect(j).toMatchObject({ stage: "ready", profileId: 77, approvals: [{ chainId: 8453, to: "0xUSDC" }] });
  });
});

describe("POST /v1/funding/polymarket", () => {
  const mk = (enabled: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), "api-"));
    const calls: unknown[] = [];
    const a = createApp({
      adapters: [fakeAdapter("hyperliquid")], auth: tokenAuth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)), now: () => NOW,
      live: { enabled, quoteStore: new QuoteStore(), maxDriftBps: 100, signersFor: async () => null },
      fundPolymarket: async (userId, amountUsd) => { calls.push([userId, amountUsd]); return { status: "done", signature: "S", bridgeAddress: "0xb", expectedUsd: 4.94 }; },
    });
    return { a, calls };
  };
  it("server-signs the Solana→Polygon top-up for the caller", async () => {
    const { a, calls } = mk(true);
    const r = await post(a, "/v1/funding/polymarket", { amountUsd: 5 });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ status: "done", expectedUsd: 4.94 });
    expect(calls).toEqual([["did:privy:alice", 5]]);
  });
  it("409 when live trading is off; 400 on a bad amount", async () => {
    expect((await post(mk(false).a, "/v1/funding/polymarket", { amountUsd: 5 })).status).toBe(409);
    expect((await post(mk(true).a, "/v1/funding/polymarket", { amountUsd: -1 })).status).toBe(400);
  });
});
