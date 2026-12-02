import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import { compileUnsigned } from "../src/lib/solanaTx.js";
import { PHOENIX_PROGRAM } from "../src/rails/perp/phoenix.js";

const SOL = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
const OTHER = "EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z";
const BH = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n };
const ixTo = (program: string, payer: string): Instruction => ({
  programAddress: program as Address,
  accounts: [{ address: payer as Address, role: AccountRole.WRITABLE_SIGNER }],
  data: new Uint8Array([241]),
});
const phoenixTx = (payer = SOL) => compileUnsigned(payer, BH, [ixTo(PHOENIX_PROGRAM, payer)]);
const headers = { authorization: "Bearer x", "content-type": "application/json" };

const PAC_REQ = { message: '{"data":{"amount":"11.5"},"expiry_window":60000,"timestamp":1,"type":"withdraw"}', amount: "11.5", amountUsd: 11.5, feeUsd: 1, timestamp: 1, expiryWindow: 60_000 };

function app(built: { transaction: string; amountUsd: number } | null = { transaction: phoenixTx(), amountUsd: 9.53 }) {
  const send = vi.fn(async () => ({ status: "confirmed" as const, signature: "wsig" }));
  const pac = {
    withdrawRequest: vi.fn(async () => (built ? PAC_REQ : null)),
    submitWithdraw: vi.fn(async () => ({ status: "submitted" as const, requestedUsd: 11.5, feeUsd: 1 })),
  };
  const a = createApp({
    adapters: [],
    auth: async () => ({ userId: "alice" }),
    ledgerFor: () => new PaperLedger(join(mkdtempSync(join(tmpdir(), "wd-")), "l.json")),
    funding: { addressesFor: async () => ({ sol: SOL }), walletUsdc: async () => 5 },
    withdrawals: { phoenix: vi.fn(async () => built), send, pacifica: () => pac },
  });
  return { a, send, pac };
}
const post = (a: ReturnType<typeof app>["a"], path: string, body: unknown = {}) => a.request(path, { method: "POST", headers, body: JSON.stringify(body) });

describe("Phoenix withdrawal routes", () => {
  it("hands back an unsigned withdrawal for the user's wallet to sign", async () => {
    const { a } = app();
    const r = await post(a, "/v1/withdrawals/phoenix");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ venue: "phoenix", transaction: phoenixTx(), amountUsd: 9.53 });
  });

  it("says so when there is nothing at Phoenix", async () => {
    const r = await post(app(null).a, "/v1/withdrawals/phoenix");
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("nothing_to_withdraw");
  });

  it("relays the user's signed withdrawal", async () => {
    const { a, send } = app();
    const r = await post(a, "/v1/withdrawals/phoenix/submit", { transaction: phoenixTx() });
    expect(r.status).toBe(200);
    expect(send).toHaveBeenCalledWith(phoenixTx());
    expect(await r.json()).toEqual({ status: "confirmed", signature: "wsig" });
  });

  it("relays only Phoenix transactions paid for by the user's own wallet", async () => {
    const { a, send } = app();
    expect((await post(a, "/v1/withdrawals/phoenix/submit", { transaction: phoenixTx(OTHER) })).status).toBe(400);
    const notPhoenix = compileUnsigned(SOL, BH, [ixTo("11111111111111111111111111111111", SOL)]);
    expect((await post(a, "/v1/withdrawals/phoenix/submit", { transaction: notPhoenix })).status).toBe(400);
    expect((await post(a, "/v1/withdrawals/phoenix/submit", {})).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("Pacifica withdrawal routes", () => {
  it("hands back the message for the user to sign", async () => {
    const r = await post(app().a, "/v1/withdrawals/pacifica");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ venue: "pacifica", ...PAC_REQ });
  });

  it("says so when there is nothing at Pacifica", async () => {
    const r = await post(app(null).a, "/v1/withdrawals/pacifica");
    expect(r.status).toBe(404);
  });

  it("forwards the signed withdrawal", async () => {
    const { a, pac } = app();
    const body = { amount: "11.5", timestamp: 1, expiryWindow: 60_000, signature: "5j1Vy9Uq" };
    const r = await post(a, "/v1/withdrawals/pacifica/submit", body);
    expect(r.status).toBe(200);
    expect(pac.submitWithdraw).toHaveBeenCalledWith(body);
    expect(await r.json()).toEqual({ status: "submitted", requestedUsd: 11.5, feeUsd: 1 });
  });

  it("refuses malformed fields", async () => {
    const { a, pac } = app();
    for (const bad of [{}, { amount: "1e9", timestamp: 1, expiryWindow: 1, signature: "s" }, { amount: "1", timestamp: "1", expiryWindow: 1, signature: "s" }]) {
      expect((await post(a, "/v1/withdrawals/pacifica/submit", bad)).status).toBe(400);
    }
    expect(pac.submitWithdraw).not.toHaveBeenCalled();
  });
});
