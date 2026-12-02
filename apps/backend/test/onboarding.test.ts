import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { enableUnifiedAction, getAbstraction, getUserRole, isUnified, needsUnifiedAccount, onboardingStage, ONBOARDING_DEPOSIT_USD } from "../src/rails/hyperliquid/account.js";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import { QuoteStore } from "../src/engine/quoteStore.js";
import { MemoryDepositStore } from "../src/onboarding/depositStore.js";
import type { ExecutableLeg, Quote } from "../src/domain/types.js";
import type { RailAdapter } from "../src/rails/RailAdapter.js";

const leg = (productId: string, rail: ExecutableLeg["rail"] = "hyperliquid") =>
  ({ id: productId, entity: productId, productId, rail, assetClass: "equity", side: "long", weight: 1, sources: [], notionalUsd: 20 }) as ExecutableLeg;

describe("onboardingStage", () => {
  const ok = { signers: { evm: true, solana: true }, hlRole: "user", abstraction: "unifiedAccount" as const, solanaUsdc: 0, requiredSolanaUsdc: 10.35, solanaSol: 0, depositPending: false };
  it("deposit is $10", () => expect(ONBOARDING_DEPOSIT_USD).toBe(10));
  it("needs_signer first when either embedded wallet isn't delegated", () => {
    expect(onboardingStage({ ...ok, signers: { evm: false, solana: true } })).toBe("needs_signer");
    expect(onboardingStage({ ...ok, signers: { evm: true, solana: false }, hlRole: "missing" })).toBe("needs_signer");
  });
  it("no HL account + not enough Solana USDC → needs_funding; enough → needs_deposit", () => {
    expect(onboardingStage({ ...ok, hlRole: "missing", abstraction: "default", solanaUsdc: 3 })).toBe("needs_funding");
    expect(onboardingStage({ ...ok, hlRole: "missing", abstraction: "default", solanaUsdc: 10.35, solanaSol: 0.01 })).toBe("needs_deposit");
  });
  it("enough USDC but no SOL for fees → still needs_funding (the deposit tx would fail)", () => {
    expect(onboardingStage({ ...ok, hlRole: "missing", abstraction: "default", solanaUsdc: 50, solanaSol: 0 })).toBe("needs_funding");
  });
  it("a sent onboarding deposit blocks a second one until the HL account appears", () => {
    expect(onboardingStage({ ...ok, hlRole: "missing", abstraction: "default", solanaUsdc: 50, solanaSol: 1, depositPending: true })).toBe("deposit_pending");
  });
  it("special HL roles (agent/vault/subAccount) can't onboard → unsupported_account", () => {
    for (const hlRole of ["agent", "vault", "subAccount"]) expect(onboardingStage({ ...ok, hlRole })).toBe("unsupported_account");
  });
  it("never asks for the unified signature before the HL account exists (HL rejects it)", () => {
    for (const solanaUsdc of [0, 50]) expect(onboardingStage({ ...ok, hlRole: "missing", abstraction: "default", solanaUsdc })).not.toBe("needs_signature");
  });
  it("HL account exists but standard → needs_signature; unified → ready", () => {
    expect(onboardingStage({ ...ok, abstraction: "default" })).toBe("needs_signature");
    expect(onboardingStage(ok)).toBe("ready");
  });
  it("getUserRole reads userRole", async () => {
    expect(await getUserRole("0xa", async (b) => (expect(b).toEqual({ type: "userRole", user: "0xa" }), { role: "missing" }))).toBe("missing");
  });
  it("getUserRole throws on a malformed response instead of assuming 'missing' (which would trigger a deposit)", async () => {
    await expect(getUserRole("0xa", async () => ({}))).rejects.toThrow(/userRole/);
    await expect(getUserRole("0xa", async () => null)).rejects.toThrow(/userRole/);
  });
});

describe("HL account abstraction", () => {
  it("getAbstraction queries userAbstraction", async () => {
    const info = vi.fn(async () => "default");
    expect(await getAbstraction("0xabc", info)).toBe("default");
    expect(info).toHaveBeenCalledWith({ type: "userAbstraction", user: "0xabc" });
  });
  it("unified covers unifiedAccount and portfolioMargin only", () => {
    expect(isUnified("unifiedAccount")).toBe(true);
    expect(isUnified("portfolioMargin")).toBe(true);
    expect(isUnified("default")).toBe(false);
    expect(isUnified("disabled")).toBe(false);
  });
  it("needsUnifiedAccount: any HL leg on a HIP-3 dex", () => {
    expect(needsUnifiedAccount([leg("BTC"), leg("xyz:NVDA")])).toBe(true);
    expect(needsUnifiedAccount([leg("BTC"), leg("MINT", "jupiter-swap")])).toBe(false);
  });
  it("enableUnifiedAction describes the one user-signed action for the frontend", () => {
    expect(enableUnifiedAction("0xAbC")).toEqual({ method: "userSetAbstraction", params: { user: "0xAbC", abstraction: "unifiedAccount" } });
  });
});

function fakeAdapter(): RailAdapter {
  const q = (l: ExecutableLeg): Quote => ({ legId: l.id, rail: l.rail, productId: l.productId, side: l.side, notionalUsd: l.notionalUsd, expectedPrice: 100, expectedSize: 0.2, feeUsd: 0.01, slippageBps: 0, sponsored: false, quotedAt: 0, expiresAt: Date.now() + 60_000 });
  return { rail: "hyperliquid", quote: async (l) => q(l), buildTx: async (l, qq) => ({ legId: l.id, rail: l.rail, signer: "evm", quote: qq, payload: {} }), simulateFill: async () => { throw new Error(); }, submit: vi.fn(), status: async (f) => f, positions: async () => [], markPrice: async () => 100 };
}

describe("onboarding API", () => {
  const auth = async (req: Request) => (req.headers.get("authorization") === "Bearer alice" ? { userId: "alice" } : null);
  const EVM = "0x847eE52a4487d2248b6990dE331D9a9F220f2317";
  const SOL = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
  type St = { role: string; abstraction: string; usdc: number; sol?: number; evmSigner: boolean; solSigner: boolean; wallets?: boolean; live?: boolean; network?: "mainnet" | "testnet"; outcome?: any; failUsdc?: boolean; depositsEnabled?: boolean };
  const mk = (st: St, depositStore = new MemoryDepositStore(), polymarket?: any) => {
    const dir = mkdtempSync(join(tmpdir(), "ob-"));
    const sent: number[] = [];
    const rebalancer = { run: vi.fn(async (_u: string, step: any) => { sent.push(step.amountUsd); return st.outcome ?? { status: "done", direction: "solana->hypercore", signature: "SIG", credited: 10 }; }) };
    const calls = { usdc: 0, fees: 0 };
    const app = createApp({
      adapters: [fakeAdapter(), { ...fakeAdapter(), rail: "jupiter-swap" } as RailAdapter], auth,
      ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)),
      funding: {
        addressesFor: async () => (st.wallets === false ? null : { evm: EVM, sol: SOL }),
        balances: async () => ({ hypercore: 0, solana: st.usdc }),
        fees: async () => { calls.fees++; return { toHyperCoreUsd: 0.35, toSolanaUsd: 0.5, minTransferUsd: 1 }; },
        rebalancer: rebalancer as any,
      },
      onboarding: {
        role: async () => st.role,
        abstraction: async () => st.abstraction as any,
        solanaUsdc: async () => { calls.usdc++; if (st.failUsdc) throw new Error("helius down"); return st.usdc; },
        solanaSol: async () => st.sol ?? 1,
        hlNetwork: st.network ?? "mainnet",
        depositsEnabled: st.depositsEnabled ?? false,
        deposits: depositStore,
        signerInfo: { signerId: "q1", policyIds: { evm: "pe", solana: "ps" } },
      },
      ...(polymarket ? { polymarket } : {}),
      live: {
        enabled: st.live ?? true, quoteStore: new QuoteStore(), maxDriftBps: 100,
        signersFor: async () => ({
          ...(st.evmSigner ? { evm: { kind: "evm", address: EVM, wallet: {}, sign: async () => ({}) } } : {}),
          ...(st.solSigner ? { solana: { kind: "solana", address: SOL, signBase64: async () => "", sign: async () => "" } } : {}),
        }) as any,
      },
    });
    return { app, rebalancer, sent, calls, depositStore };
  };
  const get = (app: any, p: string) => app.request(p, { headers: { authorization: "Bearer alice" } });
  const post = (app: any, p: string, b: unknown) => app.request(p, { method: "POST", headers: { authorization: "Bearer alice", "content-type": "application/json" }, body: JSON.stringify(b) });
  const hlBasket = { id: "b", notionalUsd: 20, legs: [{ id: "l", entity: "x", productId: "BTC", rail: "hyperliquid", assetClass: "crypto", side: "long", weight: 1 }] };
  const jupBasket = { id: "j", notionalUsd: 20, legs: [{ id: "l", entity: "x", productId: "M", rail: "jupiter-swap", assetClass: "crypto", side: "long", weight: 1 }] };
  const fresh: St = { role: "missing", abstraction: "default", usdc: 0, evmSigner: false, solSigner: false };

  it("needs_signer → next carries signerId + policy ids", async () => {
    const j = await (await get(mk(fresh).app, "/v1/onboarding")).json();
    expect(j.stage).toBe("needs_signer");
    expect(j.next).toEqual({ signerId: "q1", policyIds: { evm: "pe", solana: "ps" } });
    expect(j.signers).toEqual({ evm: false, solana: false });
  });

  it("needs_funding → Solana address + minimum ($10 + fee, rounded up to the cent)", async () => {
    const j = await (await get(mk({ ...fresh, evmSigner: true, solSigner: true }).app, "/v1/onboarding")).json();
    expect(j.stage).toBe("needs_funding");
    expect(j.next).toEqual({ address: SOL, minUsd: 10.35, minSol: 0.01 });
  });

  it("needs_deposit → depositUsd 10; needs_signature → unified action; ready → null", async () => {
    const s = { ...fresh, evmSigner: true, solSigner: true };
    expect((await (await get(mk({ ...s, usdc: 20 }).app, "/v1/onboarding")).json()).next).toEqual({ depositUsd: 10 });
    const sig = await (await get(mk({ ...s, role: "user" }).app, "/v1/onboarding")).json();
    expect(sig.stage).toBe("needs_signature");
    expect(sig.next).toEqual({ method: "userSetAbstraction", params: { user: EVM, abstraction: "unifiedAccount" }, network: "mainnet" });
    const ready = await (await get(mk({ ...s, role: "user", abstraction: "unifiedAccount" }).app, "/v1/onboarding")).json();
    expect(ready).toMatchObject({ stage: "ready", next: null });
  });

  it("no wallets → 404 no_wallets", async () => {
    expect((await get(mk({ ...fresh, wallets: false }).app, "/v1/onboarding")).status).toBe(404);
  });

  it("deposit: live disabled → 409, nothing sent", async () => {
    const { app, rebalancer } = mk({ ...fresh, evmSigner: true, solSigner: true, usdc: 20, live: false });
    const r = await post(app, "/v1/onboarding/deposit", {});
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("live_disabled");
    expect(rebalancer.run).not.toHaveBeenCalled();
  });

  it("deposit: allowed with live trading off when the onboarding-deposit switch is on", async () => {
    const { app, sent } = mk({ ...fresh, evmSigner: true, solSigner: true, usdc: 20, live: false, depositsEnabled: true });
    const r = await post(app, "/v1/onboarding/deposit", {});
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("deposit: wrong stage → 409 wrong_stage, nothing sent", async () => {
    const { app, rebalancer } = mk({ ...fresh, evmSigner: true, solSigner: true, usdc: 3 });
    const r = await post(app, "/v1/onboarding/deposit", {});
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatchObject({ code: "wrong_stage", details: { stage: "needs_funding" } });
    expect(rebalancer.run).not.toHaveBeenCalled();
  });

  it("deposit: needs_deposit → moves $10 + fee Solana→HyperCore once", async () => {
    const { app, sent } = mk({ ...fresh, evmSigner: true, solSigner: true, usdc: 20 });
    const j = await (await post(app, "/v1/onboarding/deposit", {})).json();
    expect(j.outcome.status).toBe("done");
    expect(sent).toEqual([10.35]);
  });

  it("deposit twice while the HL account isn't visible yet → second refused, one send; stage deposit_pending", async () => {
    const st: St = { ...fresh, evmSigner: true, solSigner: true, usdc: 20 };
    const { app, sent } = mk(st);
    expect((await post(app, "/v1/onboarding/deposit", {})).status).toBe(200);
    const again = await post(app, "/v1/onboarding/deposit", {});
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe("wrong_stage");
    expect(sent).toHaveLength(1);
    expect((await (await get(app, "/v1/onboarding")).json()).stage).toBe("deposit_pending");
    st.role = "user"; // HL account appears → marker cleared, flow continues
    expect((await (await get(app, "/v1/onboarding")).json()).stage).toBe("needs_signature");
  });

  it("a failed (nothing moved) deposit clears the marker so the user can retry", async () => {
    const { app, sent } = mk({ ...fresh, evmSigner: true, solSigner: true, usdc: 20, outcome: { status: "failed", direction: "solana->hypercore", signature: "S", reason: "dropped" } });
    await post(app, "/v1/onboarding/deposit", {});
    expect((await (await get(app, "/v1/onboarding")).json()).stage).toBe("needs_deposit");
    await post(app, "/v1/onboarding/deposit", {});
    expect(sent).toHaveLength(2);
  });

  it("deposit refused when the server's HL network isn't mainnet (CCTP always credits mainnet)", async () => {
    const { app, rebalancer } = mk({ ...fresh, evmSigner: true, solSigner: true, usdc: 20, network: "testnet" });
    const r = await post(app, "/v1/onboarding/deposit", {});
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("wrong_network");
    expect(rebalancer.run).not.toHaveBeenCalled();
  });

  it("onboarded users don't hit balance/fee upstreams; upstream failure → 503", async () => {
    const ready = mk({ ...fresh, evmSigner: true, solSigner: true, role: "user", abstraction: "unifiedAccount", failUsdc: true });
    expect((await (await get(ready.app, "/v1/onboarding")).json()).stage).toBe("ready");
    expect(ready.calls).toEqual({ usdc: 0, fees: 0 });
    const r = await get(mk({ ...fresh, evmSigner: true, solSigner: true, failUsdc: true }).app, "/v1/onboarding");
    expect(r.status).toBe(503);
    expect((await r.json()).error.code).toBe("upstream_unavailable");
  });

  it("approve: HL basket requires ready (409 onboarding_required with stage + next)", async () => {
    const r = await post(mk({ ...fresh, evmSigner: true, solSigner: true, usdc: 20 }).app, "/v1/baskets/approve", hlBasket);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatchObject({ code: "onboarding_required", details: { stage: "needs_deposit", next: { depositUsd: 10 } } });
    const ok = mk({ ...fresh, evmSigner: true, solSigner: true, role: "user", abstraction: "unifiedAccount" });
    expect((await post(ok.app, "/v1/baskets/approve", hlBasket)).status).toBe(200);
  });

  it("approve: Jupiter-only basket isn't blocked by Hyperliquid onboarding", async () => {
    expect((await post(mk({ ...fresh, evmSigner: true, solSigner: true }).app, "/v1/baskets/approve", jupBasket)).status).toBe(200);
  });
});

describe("Polymarket signatures ride along with the Hyperliquid onboarding", () => {
  const EVM2 = "0xowner";
  const auth = async () => ({ userId: "alice" });
  const pm = (calls: unknown[]) => ({
    ownerFor: async () => EVM2,
    onboarding: {
      state: async () => ({ stage: "sign_session" }),
      submitSignature: async () => ({ stage: "sign_approvals" }),
      bundle: async (u: string, o: string) => { calls.push(["bundle", u, o]); return { stage: "sign", depositWallet: "0xdw", deadline: 99, signatures: [{ kind: "session", nonce: "4", typedData: {} }, { kind: "approvals", nonce: "5", typedData: {} }] }; },
      submitBundle: async (u: string, o: string, b: unknown) => { calls.push(["submit", u, o, b]); return { stage: "ready", depositWallet: "0xdw" }; },
    },
  });
  it("GET /v1/onboarding carries the Polymarket bundle; POST /v1/onboarding/polymarket submits it in one go", async () => {
    const dir = mkdtempSync(join(tmpdir(), "obpm-"));
    const calls: unknown[] = [];
    const app = createApp({
      adapters: [], auth, ledgerFor: (u) => new PaperLedger(join(dir, `${u}.json`)),
      funding: { addressesFor: async () => ({ evm: EVM2, sol: "Sol" }), balances: async () => ({ hypercore: 0, solana: 0 }), fees: async () => ({ toHyperCoreUsd: 0.35, toSolanaUsd: 0.5, minTransferUsd: 1 }) },
      onboarding: {
        role: async () => "user", abstraction: async () => "default" as any, solanaUsdc: async () => 0, solanaSol: async () => 1, hlNetwork: "mainnet",
        deposits: new MemoryDepositStore(), signerInfo: { signerId: "q", policyIds: { evm: "e", solana: "s" } },
      },
      live: { enabled: true, quoteStore: new QuoteStore(), maxDriftBps: 100, signersFor: async () => ({ evm: { kind: "evm" }, solana: { kind: "solana" } }) as any },
      polymarket: pm(calls) as any,
    });
    const j = await (await app.request("/v1/onboarding", { headers: { authorization: "Bearer a" } })).json();
    expect(j.stage).toBe("needs_signature");
    expect(j.polymarket).toMatchObject({ stage: "sign", deadline: 99, signatures: [{ kind: "session" }, { kind: "approvals" }] });
    const body = { deadline: 99, signatures: [{ kind: "session", signature: "0xa1" }, { kind: "approvals", signature: "0xa2" }] };
    const r = await app.request("/v1/onboarding/polymarket", { method: "POST", headers: { authorization: "Bearer a", "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(r.status).toBe(200);
    expect((await r.json()).stage).toBe("ready");
    expect(calls[1]).toEqual(["submit", "alice", EVM2, body]);
  });
});
