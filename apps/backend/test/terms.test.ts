import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import { QuoteStore } from "../src/engine/quoteStore.js";
import { solanaStage } from "../src/onboarding/solana.js";
import { MemoryTermsStore, TERMS_TEXT, TERMS_VERSION } from "../src/onboarding/terms.js";
import type { Signer } from "../src/rails/RailAdapter.js";

const SOL = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
const signer = { kind: "solana", address: SOL, sign: async () => null } as Signer;
const auth = { authorization: "Bearer x", "content-type": "application/json" };

function app(terms = new MemoryTermsStore()) {
  return createApp({
    adapters: [],
    auth: async () => ({ userId: "alice" }),
    ledgerFor: () => new PaperLedger(join(mkdtempSync(join(tmpdir(), "terms-")), "l.json")),
    funding: { addressesFor: async () => ({ sol: SOL }), walletUsdc: async () => 5 },
    live: { enabled: true, quoteStore: new QuoteStore(), maxDriftBps: 100, signersFor: async () => ({ solana: signer }) },
    onboarding: { solanaSol: async () => 0.05, signerInfo: { signerId: "sid", policyId: "pid" } },
    terms,
  });
}
const stage = async (a: ReturnType<typeof app>) => ((await (await a.request("/v1/onboarding", { headers: auth })).json()) as { stage: string }).stage;

describe("terms of service in onboarding", () => {
  it("needs_terms comes before everything else", () => {
    expect(solanaStage({ terms: false, delegated: true, usdc: 5, sol: 1 })).toBe("needs_terms");
    expect(solanaStage({ terms: true, delegated: false, usdc: 5, sol: 1 })).toBe("needs_signer");
  });

  it("the terms name the venues we sign for and that the server can't withdraw", () => {
    for (const venue of ["Pacifica", "Phoenix", "Jupiter", "Raydium", "Kamino"]) expect(TERMS_TEXT).toContain(venue);
    expect(TERMS_TEXT).toMatch(/on your behalf/);
    expect(TERMS_TEXT).toMatch(/cannot withdraw/i);
  });

  it("GET /v1/terms returns the current version and text", async () => {
    const b = (await (await app().request("/v1/terms", { headers: auth })).json()) as { version: string; text: string };
    expect(b).toEqual({ version: TERMS_VERSION, text: TERMS_TEXT });
  });

  it("a user who hasn't accepted is at needs_terms; accepting the current version moves them on", async () => {
    const a = app();
    expect(await stage(a)).toBe("needs_terms");
    const r = await a.request("/v1/onboarding/terms", { method: "POST", headers: auth, body: JSON.stringify({ version: TERMS_VERSION }) });
    expect(r.status).toBe(200);
    expect(await stage(a)).toBe("ready");
  });

  it("accepting an outdated version is refused, and a new version asks again", async () => {
    const store = new MemoryTermsStore();
    await store.accept("alice", "2020-01-01");
    const a = app(store);
    expect(await stage(a)).toBe("needs_terms");
    const r = await a.request("/v1/onboarding/terms", { method: "POST", headers: auth, body: JSON.stringify({ version: "2020-01-01" }) });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("terms_outdated");
  });

  it("live execution is refused until the terms are accepted", async () => {
    const r = await app().request("/v1/baskets/execute", { method: "POST", headers: auth, body: JSON.stringify({ approvalId: "x" }) });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("terms_not_accepted");
  });
});
