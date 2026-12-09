import { describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import { QuoteStore } from "../src/engine/quoteStore.js";
import { MIN_SOL, MIN_USDC, solanaStage } from "../src/onboarding/solana.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("solanaStage", () => {
  it("needs_funding without enough USDC", () => {
    expect(solanaStage({ usdc: 0.5, sol: 1 })).toBe("needs_funding");
  });
  it("needs_funding without SOL for fees", () => {
    expect(solanaStage({ usdc: 5, sol: 0.005 })).toBe("needs_funding");
  });
  it("ready when funded (there is no signer to delegate)", () => {
    expect(solanaStage({ usdc: 5, sol: 0.02 })).toBe("ready");
  });
  it("thresholds", () => {
    expect(MIN_SOL).toBe(0.01);
    expect(MIN_USDC).toBe(1);
  });
});

describe("GET /v1/onboarding", () => {
  const SOL = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
  const app = () =>
    createApp({
      adapters: [],
      auth: async () => ({ userId: "alice" }),
      ledgerFor: () => new PaperLedger(join(mkdtempSync(join(tmpdir(), "ob-")), "l.json")),
      funding: { addressesFor: async () => ({ sol: SOL }), walletUsdc: async () => 5 },
      live: { enabled: false, quoteStore: new QuoteStore(), maxDriftBps: 100, allowedPrograms: [] },
      onboarding: { solanaSol: async () => 0.05 },
    });

  it("ready with a funded wallet", async () => {
    const r = await app().request("/v1/onboarding", { headers: { authorization: "Bearer x" } });
    expect(r.status).toBe(200);
    const b = (await r.json()) as { stage: string; address: string; usdc: number; sol: number; next: unknown };
    expect(b).toMatchObject({ stage: "ready", address: SOL, usdc: 5, sol: 0.05, next: null });
  });
  it("does not hand out any signer to delegate", async () => {
    const b = (await (await app().request("/v1/onboarding", { headers: { authorization: "Bearer x" } })).json()) as Record<string, unknown>;
    expect(b).not.toHaveProperty("signerInfo");
  });
});
