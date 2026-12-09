import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import type { ExecutableLeg, Quote } from "../src/domain/types.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import { QuoteStore } from "../src/engine/quoteStore.js";
import { isSolanaTxSigner, type RailAdapter } from "../src/rails/RailAdapter.js";
import { BrowserSolanaSigner, SigningSession } from "../src/signers/browser.js";
import { OWNER, tokenTransferIx, tx } from "./_tx.js";

const NOW = 1_700_000_000_000;
const UNSIGNED = tx([]);

/** What a wallet does: fill in the signature slot, leave the message alone. */
const walletSign = (b64: string) => {
  const bytes = Buffer.from(b64, "base64");
  bytes.fill(7, 1, 65);
  return bytes.toString("base64");
};

describe("SigningSession", () => {
  it("accepts only a signed copy of the exact transaction it asked for", async () => {
    const s = new SigningSession("alice", OWNER, 10_000);
    const signed = s.ask("transaction", UNSIGNED);
    const [req] = s.requests();
    expect(req).toMatchObject({ kind: "transaction", transaction: UNSIGNED });
    expect(s.answer(req!.id, walletSign(tx([tokenTransferIx()])))).toBe(false);
    expect(s.answer(req!.id, walletSign(UNSIGNED))).toBe(true);
    expect(await signed).toBe(walletSign(UNSIGNED));
    expect(s.requests()).toEqual([]);
  });

  it("a declined or unanswered request fails that order only", async () => {
    const s = new SigningSession("alice", OWNER, 20);
    const declined = s.ask("transaction", UNSIGNED);
    s.decline(s.requests()[0]!.id);
    await expect(declined).rejects.toThrow(/declined/);
    await expect(s.ask("transaction", UNSIGNED)).rejects.toThrow(/not signed in time/);
  });
});

describe("BrowserSolanaSigner", () => {
  it("refuses an unsafe transaction before the user is ever asked", async () => {
    const s = new SigningSession("alice", OWNER, 10_000);
    const signer = new BrowserSolanaSigner(s, []);
    await expect(signer.signBase64(tx([tokenTransferIx()]))).rejects.toThrow(/not allowlisted|refused/);
    await expect(signer.signBase64(tx([], "11111111111111111111111111111112"))).rejects.toThrow(/fee payer/);
    expect(s.requests()).toEqual([]);
  });
});

describe("live execution signed in the browser", () => {
  const leg: ExecutableLeg = { id: "l", entity: "BTC", productId: "BTC", rail: "spot", assetClass: "crypto", side: "long", weight: 1, sources: [], notionalUsd: 50 };
  const quote = (l: ExecutableLeg): Quote => ({
    legId: l.id, rail: l.rail, productId: l.productId, side: l.side, notionalUsd: l.notionalUsd, expectedPrice: 100,
    expectedSize: 0.5, feeUsd: 0.01, slippageBps: 0, sponsored: false, quotedAt: NOW, expiresAt: NOW + 10_000,
  });
  const sent: string[] = [];
  const adapter: RailAdapter = {
    rail: "spot",
    quote: async (l) => quote(l),
    buildTx: async (l, q) => ({ legId: l.id, rail: l.rail, signer: "solana", quote: q, payload: { transaction: UNSIGNED } }),
    simulateFill: async () => { throw new Error("not paper"); },
    submit: async (p, signer) => {
      if (!isSolanaTxSigner(signer)) throw new Error("no signer");
      sent.push(await signer.signBase64(UNSIGNED));
      return { legId: p.legId, rail: p.rail, mode: "live", status: "filled", filledSize: 0.5, avgPrice: 100, feeUsd: 0.01, ref: "sig", at: NOW };
    },
    status: async (f) => f,
    positions: async () => [],
    markPrice: async () => 100,
  };
  const app = createApp({
    adapters: [adapter],
    auth: async (req) => ({ userId: req.headers.get("x-user") ?? "alice" }),
    ledgerFor: () => new PaperLedger(join(mkdtempSync(join(tmpdir(), "bs-")), "l.json")),
    now: () => NOW,
    funding: { addressesFor: async () => ({ sol: OWNER }), walletUsdc: async () => 100 },
    live: { enabled: true, quoteStore: new QuoteStore({ now: () => NOW }), maxDriftBps: 100, allowedPrograms: [] },
  });
  const call = (path: string, body?: unknown, user = "alice") =>
    app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: "Bearer x", "x-user": user, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  it("asks the browser for the signature, sends only what the user signed, then reports the fills", async () => {
    const basket = { id: "b1", notionalUsd: 50, legs: [{ ...leg, weight: 1 }] };
    const ap = (await (await call("/v1/baskets/approve", basket)).json()) as { approvalId: string };
    const started = (await (await call("/v1/baskets/execute", { approvalId: ap.approvalId })).json()) as { sessionId: string; status: string; requests: { id: string; transaction: string }[] };
    expect(started.status).toBe("signing");
    expect(started.requests).toHaveLength(1);
    expect(sent).toEqual([]);

    // Another user can't see or answer the session.
    expect((await call(`/v1/signing/${started.sessionId}`, undefined, "mallory")).status).toBe(404);

    const req = started.requests[0]!;
    const ans = (await (await call(`/v1/signing/${started.sessionId}`, { signatures: [{ id: req.id, signedTransaction: walletSign(req.transaction) }] })).json()) as { accepted: number };
    expect(ans.accepted).toBe(1);

    let polled: { status: string; result?: { results: { status: string }[] } } = { status: "signing" };
    for (let i = 0; i < 20 && polled.status === "signing"; i++) {
      polled = (await (await call(`/v1/signing/${started.sessionId}`)).json()) as typeof polled;
      if (polled.status === "signing") await new Promise((r) => setTimeout(r, 5));
    }
    expect(polled.status).toBe("done");
    expect(polled.result!.results[0]!.status).toBe("filled");
    expect(sent).toEqual([walletSign(UNSIGNED)]);
  });
});
