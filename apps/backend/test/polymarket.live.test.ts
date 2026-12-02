import { createHmac, randomBytes } from "node:crypto";
import { decodeFunctionData, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { builderHeaders } from "../src/rails/prediction/polymarket/auth.js";
import { POLYMARKET } from "../src/rails/prediction/polymarket/constants.js";
import { approvalsBatch, sessionAuthorizationBatch } from "../src/rails/prediction/polymarket/batches.js";
import { decryptSecret, encryptSecret, MemoryPolymarketAccounts } from "../src/rails/prediction/polymarket/accounts.js";
import { PolymarketOnboarding } from "../src/rails/prediction/polymarket/onboarding.js";
import { polymarketSubmit } from "../src/rails/prediction/polymarket/trade.js";

const WALLET = "0x2e234dae75c793f67a35089c9d99245e1c58470b";
const OWNER = "0x8f3cf7ad23cd3cadbd9735aff958023239c6a063";

describe("builderHeaders", () => {
  it("signs timestamp + method + path + body with the base64 secret (url-safe base64, padded)", () => {
    const secret = Buffer.from("s3cret-bytes").toString("base64");
    const h = builderHeaders({ key: "k", secret, passphrase: "p" }, "POST", "/submit", '{"a":1}', 1_700_000_000);
    const expected = createHmac("sha256", Buffer.from(secret, "base64")).update('1700000000POST/submit{"a":1}').digest("base64").replace(/\+/g, "-").replace(/\//g, "_");
    expect(h).toEqual({ POLY_BUILDER_API_KEY: "k", POLY_BUILDER_PASSPHRASE: "p", POLY_BUILDER_TIMESTAMP: "1700000000", POLY_BUILDER_SIGNATURE: expected });
  });
});

describe("owner batches (signed by the user in the app, never by the server)", () => {
  it("session authorization is a single authorizeSessionSigner call on the wallet itself, valid 180 days", () => {
    const b = sessionAuthorizationBatch({ depositWallet: WALLET, nonce: "7", deadline: 1_800_000_600, sessionSigner: OWNER, nowSec: 1_800_000_000 });
    expect(b.typedData.domain).toEqual({ name: "DepositWallet", version: "1", chainId: 137, verifyingContract: WALLET });
    expect(b.typedData.primaryType).toBe("Batch");
    const [call] = b.typedData.message.calls;
    expect(b.typedData.message.calls).toHaveLength(1);
    expect(call!.target.toLowerCase()).toBe(WALLET);
    const d = decodeFunctionData({ abi: parseAbi(["function authorizeSessionSigner(address sessionSigner, uint256 validUntil)"]), data: call!.data as `0x${string}` });
    expect((d.args[0] as string).toLowerCase()).toBe(OWNER);
    expect(d.args[1]).toBe(BigInt(1_800_000_000 + 180 * 86_400));
    expect(b.validUntil).toBe(1_800_000_000 + 180 * 86_400);
  });

  it("approvals batch only approves Polymarket's own exchanges/adapter — nothing that moves funds out", () => {
    const b = approvalsBatch({ depositWallet: WALLET, nonce: "8", deadline: 1_800_000_600 });
    const allowed = new Set([POLYMARKET.pUSD, POLYMARKET.positionManager, POLYMARKET.conditionalTokens].map((a) => a.toLowerCase()));
    const spenders = new Set([POLYMARKET.v2Exchange, POLYMARKET.standardExchange, POLYMARKET.negRiskExchange, POLYMARKET.negRiskAdapter].map((a) => a.toLowerCase()));
    const abi = parseAbi(["function approve(address spender, uint256 amount)", "function setApprovalForAll(address operator, bool approved)"]);
    expect(b.typedData.message.calls).toHaveLength(8);
    for (const c of b.typedData.message.calls) {
      expect(allowed.has(c.target.toLowerCase())).toBe(true);
      const d = decodeFunctionData({ abi, data: c.data as `0x${string}` });
      expect(["approve", "setApprovalForAll"]).toContain(d.functionName);
      expect(spenders.has((d.args[0] as string).toLowerCase())).toBe(true);
    }
  });
});

describe("session key encryption", () => {
  it("round-trips and fails on a wrong key", () => {
    const key = randomBytes(32).toString("base64");
    const enc = encryptSecret("0xabc", key);
    expect(enc).not.toContain("0xabc");
    expect(decryptSecret(enc, key)).toBe("0xabc");
    expect(() => decryptSecret(enc, randomBytes(32).toString("base64"))).toThrow();
  });
});

describe("PolymarketOnboarding", () => {
  const encKey = randomBytes(32).toString("base64");
  const relayer = () => {
    const calls: string[] = [];
    return {
      calls,
      deployWallet: async (owner: string) => { calls.push(`deploy:${owner}`); return { transactionId: "tx-deploy" }; },
      waitConfirmed: async (id: string) => { calls.push(`wait:${id}`); return { proxyAddress: WALLET }; },
      walletNonce: async () => "5",
      authorizeSession: async (body: Record<string, unknown>) => { calls.push(`auth:${body.sessionSignerAddress}`); return { transactionId: "tx-auth" }; },
      submitBatch: async () => { calls.push("batch"); return { transactionId: "tx-appr" }; },
    };
  };

  it("deploys the wallet server-side, then asks the user to sign the session batch, then approvals, then ready", async () => {
    const r = relayer();
    const accounts = new MemoryPolymarketAccounts();
    const ob = new PolymarketOnboarding({ relayer: r, accounts, encKey, nowSec: () => 1_800_000_000 });
    let s = await ob.state("u1", OWNER);
    expect(s.stage).toBe("sign_session");
    expect(r.calls).toEqual([`deploy:${OWNER}`, "wait:tx-deploy"]);
    expect(s.typedData?.primaryType).toBe("Batch");
    const rec = await accounts.get("u1");
    expect(rec?.depositWallet).toBe(WALLET);
    expect(rec?.sessionKeyEnc).toBeTruthy();

    s = await ob.submitSignature("u1", OWNER, { step: "sign_session", signature: "0xsig1", deadline: s.deadline!, nonce: s.nonce! });
    expect(s.stage).toBe("sign_approvals");
    expect(r.calls).toContain(`auth:${rec!.sessionAddress}`);

    s = await ob.submitSignature("u1", OWNER, { step: "sign_approvals", signature: "0xsig2", deadline: s.deadline!, nonce: s.nonce! });
    expect(s.stage).toBe("ready");
    expect((await ob.state("u1", OWNER)).stage).toBe("ready");
  });

  it("refuses a signature for the wrong step", async () => {
    const ob = new PolymarketOnboarding({ relayer: relayer(), accounts: new MemoryPolymarketAccounts(), encKey, nowSec: () => 1_800_000_000 });
    await ob.state("u2", OWNER);
    await expect(ob.submitSignature("u2", OWNER, { step: "sign_approvals", signature: "0x", deadline: 1, nonce: "1" })).rejects.toThrow(/expected sign_session/);
  });
});

describe("polymarketSubmit", () => {
  const quote = { venue: "polymarket" as const, marketId: "0xc", outcome: "yes" as const, usd: 10, avgPrice: 0.4, contracts: 24.9, feeUsd: 0.04, slippageBps: 5,
    venueData: { conditionId: "0xc", tokenId: "YES", negRisk: false, feeRate: 0.01, feeExponent: 1 } };

  it("places a FAK market buy with a max price guard and the builder code, reports the fill", async () => {
    const seen: unknown[] = [];
    const trader = { placeMarketOrder: async (req: unknown) => { seen.push(req); return { ok: true, status: "matched", orderId: "o1", makingAmount: "9.96", takingAmount: "24.9" } as any; } };
    const f = await polymarketSubmit(quote, { trader, builderCode: "0x00", maxSlippageBps: 100 });
    expect(seen[0]).toMatchObject({ assetId: "YES", side: "BUY", amount: "9.96", maxSpend: "10", orderType: "FAK", builderCode: "0x00" });
    expect(Number((seen[0] as { maxPrice: string }).maxPrice)).toBeCloseTo(0.404, 6);
    expect(f).toMatchObject({ status: "filled", ref: "o1", filledSize: 24.9 });
  });

  it("an unmatched order is rejected; a thrown transport error is unknown (reconcile before retry)", async () => {
    const no = { placeMarketOrder: async () => ({ ok: false, code: "fak_not_filled", message: "no match" }) as any };
    expect((await polymarketSubmit(quote, { trader: no, maxSlippageBps: 100 })).status).toBe("rejected");
    const boom = { placeMarketOrder: async () => { throw new Error("socket hang up"); } };
    expect((await polymarketSubmit(quote, { trader: boom, maxSlippageBps: 100 })).status).toBe("unknown");
  });
});

import { polymarketCloseAll, polymarketPositions } from "../src/rails/prediction/polymarket/live.js";

describe("Polymarket positions + close-all (session key, Data API v2)", () => {
  const rows = { data: [
    { condition_id: "0xc1", token_id: "T1", outcome: "Yes", current_size: 24.9, avg_price: 0.4, current_price: 0.45, unrealized_pnl: 1.24, redeemable: false },
    { condition_id: "0xc2", token_id: "T2", outcome: "No", current_size: 0, avg_price: 0.3, current_price: 0.2, unrealized_pnl: 0, redeemable: false },
    { condition_id: "0xc3", token_id: "T3", outcome: "Yes", current_size: 5, avg_price: 0.9, current_price: 1, unrealized_pnl: 0.5, redeemable: true },
  ] };
  const get = async (url: string) => { expect(url).toContain("/v2/positions?user=0xdw"); return rows; };

  it("maps open positions (size > 0) to the backend shape, productId = conditionId:outcome", async () => {
    const p = await polymarketPositions("0xdw", get);
    expect(p).toEqual([
      { rail: "prediction", productId: "0xc1:yes", side: "long", size: 24.9, entryPrice: 0.4, markPrice: 0.45, unrealizedPnlUsd: 1.24 },
      { rail: "prediction", productId: "0xc3:yes", side: "long", size: 5, entryPrice: 0.9, markPrice: 1, unrealizedPnlUsd: 0.5 },
    ]);
  });

  it("sells every open, unresolved position with a FAK floor; resolved winners are left for redemption", async () => {
    const sells: Record<string, unknown>[] = [];
    const trader = { placeMarketOrder: async (r: Record<string, unknown>) => { sells.push(r); return { ok: true, status: "matched", orderId: `o-${r.assetId}`, takingAmount: "11", makingAmount: "24.9" }; } };
    const res = await polymarketCloseAll("0xdw", { trader, get });
    expect(sells).toHaveLength(1);
    // Floor to the 0.01 grid (valid on 0.01 and 0.001 tick markets) and to whole cents of shares.
    expect(sells[0]).toMatchObject({ assetId: "T1", side: "SELL", shares: "24.9", orderType: "FAK", minPrice: "0.42" });
    expect(res).toEqual([
      { rail: "prediction", productId: "polymarket:0xc1:yes", status: "closed", ref: "o-T1" },
      { rail: "prediction", productId: "polymarket:0xc3:yes", status: "rejected", reason: "market resolved — redeem instead of selling" },
    ]);
  });
});

import { polymarketLiveFor } from "../src/rails/prediction/polymarket/wire.js";

describe("polymarketLiveFor (per-user live wiring)", () => {
  const quote = { venue: "polymarket" as const, marketId: "0xc", outcome: "yes" as const, usd: 10, avgPrice: 0.4, contracts: 24.9, feeUsd: 0.04, slippageBps: 5,
    venueData: { conditionId: "0xc", tokenId: "YES", negRisk: false, feeRate: 0.01, feeExponent: 1 } };
  const ctx = { owner: {}, signers: {} };

  it("rejects with onboarding_required until the session key is authorized — never signs as the owner", async () => {
    const accounts = new MemoryPolymarketAccounts();
    const live = polymarketLiveFor("u1", { accounts, encKey: randomBytes(32).toString("base64"), traderFor: async () => { throw new Error("must not build a trader"); } });
    expect(await live.submit(quote, ctx)).toMatchObject({ status: "rejected", reason: expect.stringMatching(/onboarding required/) });
    await accounts.put({ userId: "u1", owner: OWNER, depositWallet: WALLET, sessionAddress: OWNER, sessionKeyEnc: "x", validUntil: null, stage: "sign_approvals" });
    expect((await live.submit(quote, ctx)).status).toBe("rejected");
  });

  it("trades with the decrypted session key on the user's deposit wallet once ready", async () => {
    const encKey = randomBytes(32).toString("base64");
    const accounts = new MemoryPolymarketAccounts();
    await accounts.put({ userId: "u1", owner: OWNER, depositWallet: WALLET, sessionAddress: OWNER, sessionKeyEnc: encryptSecret("0xsk", encKey), validUntil: Math.floor(Date.now() / 1000) + 30 * 86_400, stage: "ready" });
    const seen: string[] = [];
    const live = polymarketLiveFor("u1", {
      accounts, encKey, builderCode: "0xbc",
      traderFor: async (sk, wallet) => { seen.push(`${sk}@${wallet}`); return { placeMarketOrder: async () => ({ ok: true, status: "matched", orderId: "o", takingAmount: "24.9", makingAmount: "10" }) }; },
    });
    expect((await live.submit(quote, ctx)).status).toBe("filled");
    expect(seen).toEqual([`0xsk@${WALLET}`]);
  });
});

describe("review fixes — session key lifecycle", () => {
  const encKey = randomBytes(32).toString("base64");
  const quote = { venue: "polymarket" as const, marketId: "0xc", outcome: "yes" as const, usd: 10, avgPrice: 0.4, contracts: 24.9, feeUsd: 0.04, slippageBps: 5,
    venueData: { conditionId: "0xc", tokenId: "YES", negRisk: false, feeRate: 0.01, feeExponent: 1 } };

  it("an expired (or nearly expired) session key never trades — it asks for onboarding", async () => {
    const accounts = new MemoryPolymarketAccounts();
    await accounts.put({ userId: "u1", owner: OWNER, depositWallet: WALLET, sessionAddress: OWNER, sessionKeyEnc: encryptSecret("0xsk", encKey), validUntil: 1_800_000_000 + 3600, stage: "ready" });
    const live = polymarketLiveFor("u1", { accounts, encKey, nowSec: () => 1_800_000_000, traderFor: async () => { throw new Error("must not trade with an expiring key"); } });
    expect(await live.submit(quote, { owner: {}, signers: {} })).toMatchObject({ status: "rejected", reason: expect.stringMatching(/onboarding required/) });
  });

  it("renewal: state() persists sign_session for an expiring key, and the signed validUntil is the one sent even if the user signs later", async () => {
    let now = 1_800_000_000;
    const bodies: Record<string, unknown>[] = [];
    const relayer = {
      deployWallet: async () => ({ transactionId: "t" }), waitConfirmed: async () => ({ proxyAddress: WALLET }), walletNonce: async () => "9",
      authorizeSession: async (b: Record<string, unknown>) => { bodies.push(b); return { transactionId: "a" }; }, submitBatch: async () => ({ transactionId: "b" }),
    };
    const accounts = new MemoryPolymarketAccounts();
    await accounts.put({ userId: "u1", owner: OWNER, depositWallet: WALLET, sessionAddress: OWNER, sessionKeyEnc: encryptSecret("0xsk", encKey), validUntil: now + 3600, stage: "ready" });
    const ob = new PolymarketOnboarding({ relayer, accounts, encKey, nowSec: () => now });
    const s = await ob.state("u1", OWNER);
    expect(s.stage).toBe("sign_session");
    expect((await accounts.get("u1"))!.stage).toBe("sign_session");
    now += 20; // the user takes 20 s to sign
    await ob.submitSignature("u1", OWNER, { step: "sign_session", signature: "0xs", nonce: s.nonce!, deadline: s.deadline! });
    expect(bodies[0]!.validUntil).toBe(String(1_800_000_000 + 180 * 86_400));
  });

  it("market buy spends the gross amount and caps the all-in spend at the budget (fees on top)", async () => {
    const seen: Record<string, unknown>[] = [];
    await polymarketSubmit(quote, { trader: { placeMarketOrder: async (r) => { seen.push(r); return { ok: true, status: "matched", takingAmount: "1", makingAmount: "1" }; } }, maxSlippageBps: 100 });
    expect(seen[0]).toMatchObject({ amount: "9.96", maxSpend: "10" });
  });
});

describe("bundled onboarding (signed together with the Hyperliquid unified signature)", () => {
  const encKey = randomBytes(32).toString("base64");
  const mkRelayer = () => {
    const calls: string[] = [];
    return { calls, r: {
      deployWallet: async () => ({ transactionId: "d" }), waitConfirmed: async () => ({ proxyAddress: WALLET }), walletNonce: async () => "4",
      authorizeSession: async (b: Record<string, unknown>) => { calls.push(`session@${b.nonce}`); return { transactionId: "s" }; },
      submitBatch: async (b: Record<string, unknown>) => { calls.push(`approvals@${b.nonce}`); return { transactionId: "a" }; },
    } };
  };

  it("hands out both batches at once (session at nonce n, approvals at n+1) and submits them in order", async () => {
    const { calls, r } = mkRelayer();
    const ob = new PolymarketOnboarding({ relayer: r, accounts: new MemoryPolymarketAccounts(), encKey, nowSec: () => 1_800_000_000 });
    const b = await ob.bundle("u1", OWNER);
    expect(b.stage).toBe("sign");
    expect(b.signatures.map((s) => [s.kind, s.nonce])).toEqual([["session", "4"], ["approvals", "5"]]);
    const done = await ob.submitBundle("u1", OWNER, { deadline: b.deadline!, signatures: [{ kind: "session", signature: "0xa1" }, { kind: "approvals", signature: "0xa2" }] });
    expect(calls).toEqual(["session@4", "approvals@5"]);
    expect(done.stage).toBe("ready");
  });

  it("after the session is authorized, only the approvals batch remains", async () => {
    const { r } = mkRelayer();
    const accounts = new MemoryPolymarketAccounts();
    const ob = new PolymarketOnboarding({ relayer: r, accounts, encKey, nowSec: () => 1_800_000_000 });
    await ob.bundle("u1", OWNER);
    const a = (await accounts.get("u1"))!;
    await accounts.put({ ...a, stage: "sign_approvals", validUntil: 1_800_000_000 + 180 * 86_400 });
    expect((await ob.bundle("u1", OWNER)).signatures.map((s) => s.kind)).toEqual(["approvals"]);
  });
});

import { PolymarketRelayer } from "../src/rails/prediction/polymarket/relayer.js";

describe("PolymarketRelayer request shapes (docs: trading/wallets-auth)", () => {
  it("WALLET-CREATE targets the Deposit Wallet Factory", async () => {
    const bodies: unknown[] = [];
    const fetchFn = async (_u: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ transactionID: "t1", state: "STATE_NEW" })); };
    const r = new PolymarketRelayer({ key: "k", secret: Buffer.from("s").toString("base64"), passphrase: "p" }, { fetch: fetchFn });
    expect(await r.deployWallet(OWNER)).toEqual({ transactionId: "t1" });
    expect(bodies[0]).toEqual({ type: "WALLET-CREATE", from: OWNER, to: POLYMARKET.depositWalletFactory, metadata: "Deploy Deposit Wallet" });
  });
});

describe("live smoke fixes — tick size and pre-send rejections", () => {
  const quote = (tick?: number) => ({ venue: "polymarket" as const, marketId: "0xc", outcome: "yes" as const, usd: 3, avgPrice: 0.43, contracts: 6.93, feeUsd: 0.02, slippageBps: 0,
    venueData: { conditionId: "0xc", tokenId: "YES", negRisk: false, feeRate: 0.01, feeExponent: 1, ...(tick ? { tickSize: tick } : {}) } });

  it("rounds the max price UP to the market tick (0.4343 → 0.44) and the spend down to cents", async () => {
    const seen: Record<string, unknown>[] = [];
    await polymarketSubmit(quote(0.01), { trader: { placeMarketOrder: async (r) => { seen.push(r); return { ok: true, status: "matched", takingAmount: "1", makingAmount: "1" }; } }, maxSlippageBps: 100 });
    expect(seen[0]).toMatchObject({ maxPrice: "0.44", amount: "2.98", maxSpend: "3" });
  });

  it("an SDK input-validation error (nothing sent) is rejected, not unknown", async () => {
    const err = Object.assign(new Error("maxPrice must be a multiple of tick size"), { name: "UserInputError" });
    const f = await polymarketSubmit(quote(0.01), { trader: { placeMarketOrder: async () => { throw err; } }, maxSlippageBps: 100 });
    expect(f.status).toBe("rejected");
  });
});

describe("live smoke fixes — the SDK's real OrderResponse shape (@polymarket/bindings)", () => {
  const quote = { venue: "polymarket" as const, marketId: "0xc", outcome: "yes" as const, usd: 3, avgPrice: 0.43, contracts: 6.93, feeUsd: 0.02, slippageBps: 0,
    venueData: { conditionId: "0xc", tokenId: "YES", negRisk: false, feeRate: 0.01, feeExponent: 1, tickSize: 0.01 } };

  it("ok:true + matched → filled with the venue's amounts (as on the first live order: 6.9302 @ 0.43)", async () => {
    const trader = { placeMarketOrder: async () => ({ ok: true, orderId: "0xord", status: "matched", makingAmount: "2.98", takingAmount: "6.9302", tradeIds: ["t"], transactionsHashes: [] }) as any };
    const f = await polymarketSubmit(quote, { trader, maxSlippageBps: 100 });
    expect(f).toMatchObject({ status: "filled", ref: "0xord", filledSize: 6.9302 });
    expect(f.avgPrice).toBeCloseTo(2.98 / 6.9302, 6);
  });

  it("ok:false → rejected with the venue code/message", async () => {
    const trader = { placeMarketOrder: async () => ({ ok: false, code: "fak_not_filled", message: "no liquidity" }) as any };
    expect(await polymarketSubmit(quote, { trader, maxSlippageBps: 100 })).toMatchObject({ status: "rejected", reason: "fak_not_filled: no liquidity" });
  });

  it("ok:true but delayed/unmatched status → pending, not filled", async () => {
    const trader = { placeMarketOrder: async () => ({ ok: true, orderId: "0xo", status: "delayed", makingAmount: "0", takingAmount: "0", tradeIds: [], transactionsHashes: [] }) as any };
    expect((await polymarketSubmit(quote, { trader, maxSlippageBps: 100 })).status).toBe("pending");
  });
});
