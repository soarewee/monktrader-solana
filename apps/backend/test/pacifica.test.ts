import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { assertPacificaMessageSafe, PACIFICA_ALLOWED_TYPES } from "../src/signers/messageGuard.js";
import { PacificaPerpVenue, pacificaMessage, pacificaProducts, PACIFICA_WITHDRAW_FEE_USD, type PacificaMarket } from "../src/rails/perp/pacifica.js";
import { CategoryRouter } from "../src/rails/router/router.js";
import { buildSolanaServerPolicy } from "../src/privy/policies.js";
import { fakeVenue, NOW } from "./_venue.js";

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/pacifica/${n}`, import.meta.url), "utf8"));
const info = fixture("info.json").data as PacificaMarket[];
const OWNER = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
const book = { success: true, data: { s: "SOL", l: [[{ p: "100", a: "1", n: 1 }, { p: "99", a: "10", n: 1 }], [{ p: "101", a: "1", n: 1 }, { p: "102", a: "10", n: 1 }]] } };
const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg =>
  ({ id: "p1", entity: "Solana", productId: "SOL", rail: "perp", assetClass: "crypto", side: "long", weight: 1, sources: [], notionalUsd: 202, ...o }) as ExecutableLeg;

describe("Pacifica message guard", () => {
  const msg = (type: string, data: unknown = { symbol: "SOL" }) => pacificaMessage({ type, timestamp: 1, expiry_window: 5000 }, data);
  it("message guard allows create_market_order", () => {
    expect(() => assertPacificaMessageSafe(msg("create_market_order"))).not.toThrow();
  });
  it("message guard refuses withdraw and account-control types", () => {
    for (const t of ["withdraw", "bind_agent_wallet", "transfer_funds", "create_api_key", "subaccount_transfer"]) {
      expect(() => assertPacificaMessageSafe(msg(t))).toThrow(/not allowed/);
    }
  });
  it("refuses anything that isn't a canonical Pacifica message (no smuggling a type in the data)", () => {
    expect(() => assertPacificaMessageSafe("not json")).toThrow();
    expect(() => assertPacificaMessageSafe(JSON.stringify({ type: "create_market_order", data: {}, timestamp: 1, expiry_window: 1 }))).toThrow(/canonical/);
    expect(() => assertPacificaMessageSafe(msg("withdraw", { type: "create_market_order" }))).toThrow(/not allowed/);
  });
  it("only market orders are signable messages (no builder-code approvals or other account actions)", () => {
    expect([...PACIFICA_ALLOWED_TYPES]).toEqual(["create_market_order"]);
  });

  it("the Privy signMessage rule pins both ends: a Pacifica JSON message that is an allowed order", () => {
    const rules = buildSolanaServerPolicy([]).rules.filter((r) => r.method === "signMessage");
    expect(rules).toHaveLength(1);
    const conds = rules[0]!.conditions as { field_source: string; field: string; operator: string; value: string }[];
    // A message must START with the canonical Pacifica prefix, so its bytes can never be a Solana transaction message
    // (legacy would need 123 signers; v0 starts with 0x80) — ends_with alone let a Memo-suffixed tx through.
    expect(conds).toContainEqual({ field_source: "message", field: "content", operator: "starts_with", value: '{"data":{' });
    expect(conds).toContainEqual({ field_source: "message", field: "content", operator: "ends_with", value: '"type":"create_market_order"}' });
  });
});

describe("pacificaMessage", () => {
  it("sorts keys recursively and serializes compactly (the Python SDK's prepare_message)", () => {
    expect(pacificaMessage({ type: "create_market_order", timestamp: 1748970123456, expiry_window: 5000 }, { symbol: "BTC", side: "bid", amount: "0.1", reduce_only: false })).toBe(
      '{"data":{"amount":"0.1","reduce_only":false,"side":"bid","symbol":"BTC"},"expiry_window":5000,"timestamp":1748970123456,"type":"create_market_order"}',
    );
  });
});

function venue(o: { idle?: number; send?: (s: string) => Promise<unknown>; post?: (path: string, body: unknown) => Promise<unknown>; positions?: unknown; history?: unknown } = {}) {
  const get = vi.fn(async (path: string) => {
    if (path.startsWith("/api/v1/info")) return { success: true, data: info };
    if (path.startsWith("/api/v1/book")) return book;
    if (path.startsWith("/api/v1/positions")) return { success: true, data: o.positions ?? [] };
    if (path.startsWith("/api/v1/account")) return o.idle === undefined ? { success: false, code: 404 } : { success: true, data: { available_to_spend: String(o.idle) } };
    if (path.startsWith("/api/v1/orders/history_by_id")) return o.history ?? { success: true, data: [
      { history_id: 2, order_status: "filled", filled_amount: "0.16", initial_amount: "0.16", price: "72.22" },
      { history_id: 1, order_status: "open", filled_amount: "0", initial_amount: "0.16", price: "72.58" },
    ] };
    throw new Error(path);
  });
  const post = vi.fn(o.post ?? (async () => ({ success: true, data: { order_id: 42 } })));
  const send = vi.fn(o.send ?? (async () => ({ status: "confirmed" as const, signature: "depsig" })));
  const v = new PacificaPerpVenue({
    owner: OWNER, get, post, send: send as never, now: () => NOW, sleep: async () => {},
    blockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n }),
  });
  return { v, get, post, send };
}
const signer = {
  kind: "solana" as const, address: OWNER, sign: async () => "",
  signBase64: vi.fn(async (b: string) => `S(${b.slice(0, 6)})`),
  signMessage: vi.fn(async (_b: Uint8Array) => new Uint8Array(64).fill(7)),
};

describe("PacificaPerpVenue", () => {
  it("lists canonical products (XAU → GOLD, CL → WTI, SKHYNIX → SKHY)", async () => {
    const { v } = venue();
    for (const p of ["SOL", "GOLD", "WTI", "SKHY", "kBONK"]) expect(await v.lists(p)).toBe(true);
    expect(await v.lists("SOL-USDC")).toBe(false); // the one spot instrument
  });

  it("pacifica quote walks the book, floors to lots, and refuses below its $10 minimum", async () => {
    const { v } = venue({ idle: 1_000 });
    const q = await v.quote(leg({ notionalUsd: 202 }));
    expect(q.venue).toBe("pacifica");
    expect(q.expectedSize).toBeCloseTo(1.99, 9);
    expect(q.score).toBeCloseTo(q.expectedPrice * (1 + 0.0004), 9);
    await expect(v.quote(leg({ notionalUsd: 9 }))).rejects.toThrow(/minimum/);
  });

  it("counts the $1 withdrawal fee only without idle margin at Pacifica", async () => {
    const fresh = await venue().v.quote(leg());
    const funded = await venue({ idle: 1_000 }).v.quote(leg());
    expect((fresh.venueData as { oneOffUsd: number }).oneOffUsd).toBe(PACIFICA_WITHDRAW_FEE_USD);
    expect((funded.venueData as { oneOffUsd: number }).oneOffUsd).toBe(0);
  });

  it("perp router compares phoenix and pacifica for SOL", async () => {
    const phoenix = fakeVenue("phoenix", 102.5, { rail: "perp" });
    const router = new CategoryRouter({ rail: "perp", venues: [phoenix, venue({ idle: 1_000 }).v], now: () => NOW });
    const q = await router.quote(leg());
    expect(q.venue).toBe("pacifica");
    expect(q.alternatives).toEqual([expect.objectContaining({ venue: "phoenix" })]);
  });

  it("deposits at least $10 when margin is short, then signs and posts the market order", async () => {
    const { v, post, send } = venue();
    const l = leg({ notionalUsd: 12 });
    const q = await v.quote(l);
    const payload = (await v.buildTx(l, q)) as { deposit?: string; order: { symbol: string; amount: string; side: string } };
    expect(payload.deposit).toBeTypeOf("string");
    expect(payload.order).toMatchObject({ symbol: "SOL", side: "bid", amount: q.expectedSize.toFixed(2) });
    const f = await v.submit(payload, q, { owner: OWNER, signer });
    expect(send).toHaveBeenCalledTimes(1);
    const [path, body] = post.mock.calls[0]! as [string, Record<string, unknown>];
    expect(path).toBe("/api/v1/orders/create_market");
    expect(body).toMatchObject({ account: OWNER, symbol: "SOL", side: "bid", reduce_only: false, expiry_window: 30_000 });
    expect(typeof body.signature).toBe("string");
    expect(f).toMatchObject({ status: "filled", ref: "42" });
  });

  it("reads Pacifica's newest-first order history: the fill is the latest event, at its own price and size", async () => {
    const { v } = venue({ idle: 1_000 });
    const q = await v.quote(leg());
    expect(await v.submit(await v.buildTx(leg(), q), q, { owner: OWNER, signer })).toMatchObject({ status: "filled", filledSize: 0.16, avgPrice: 72.22 });
  });

  it("an order Pacifica refuses is rejected (the deposit stays as margin)", async () => {
    const { v } = venue({ idle: 1_000, post: async () => ({ success: false, error: "insufficient margin", code: 400 }) });
    const q = await v.quote(leg());
    expect(await v.submit(await v.buildTx(leg(), q), q, { owner: OWNER, signer })).toMatchObject({ status: "rejected", reason: expect.stringMatching(/insufficient margin/) });
  });

  it("closeAll sends reduce-only orders against each position", async () => {
    const { v, post } = venue({ idle: 5, positions: [{ symbol: "SOL", side: "bid", amount: "0.14", entry_price: "72.1" }] });
    expect(await v.closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "perp", productId: "SOL", status: "closed", ref: "42" }]);
    expect(post.mock.calls[0]![1]).toMatchObject({ symbol: "SOL", side: "ask", amount: "0.14", reduce_only: true });
  });

  it("catalog rows classify the non-crypto markets", () => {
    const rows = pacificaProducts(info);
    const by = (id: string) => rows.find((r) => r.productId === id);
    expect(by("SOL")).toMatchObject({ venue: "pacifica", rail: "perp", assetClass: "crypto", shortable: true });
    expect(by("GOLD")).toMatchObject({ assetClass: "commodity", symbol: "XAU" });
    expect(by("NVDA")).toMatchObject({ assetClass: "equity" });
    expect(by("EURUSD")).toMatchObject({ assetClass: "fx" });
    expect(rows.find((r) => r.symbol === "SOL-USDC")).toBeUndefined();
  });
});

import { verifySignature } from "@solana/kit";
import { assertSolanaTxSafe } from "../src/signers/solanaGuard.js";
import { SOLANA_BASE_PROGRAMS } from "../src/privy/policies.js";
import { GuardedSolanaSigner } from "../src/signers/guarded.js";
import { LocalSolanaSigner } from "../src/signers/localSolana.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";

describe("Pacifica signing path", () => {
  it("the deposit tx passes the guard", async () => {
    const { v } = venue();
    const l = leg({ notionalUsd: 12 });
    const p = (await v.buildTx(l, await v.quote(l))) as { deposit: string };
    expect(() => assertSolanaTxSafe(p.deposit, { owner: OWNER, allowedPrograms: SOLANA_BASE_PROGRAMS })).not.toThrow();
  });

  it("the guarded local signer signs only allowed Pacifica messages, with a valid Ed25519 signature", async () => {
    const pair = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as CryptoKeyPair;
    const pub = new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey));
    const pkcs8 = new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey));
    const file = join(mkdtempSync(join(tmpdir(), "kp-")), "k.json");
    writeFileSync(file, JSON.stringify([...pkcs8.slice(-32), ...pub]));
    const local = await LocalSolanaSigner.fromKeypairFile(file);
    const g = new GuardedSolanaSigner(local, SOLANA_BASE_PROGRAMS);
    const order = new TextEncoder().encode(pacificaMessage({ type: "create_market_order", timestamp: 1, expiry_window: 30_000 }, { symbol: "SOL" }));
    const sig = await g.signMessage(order);
    expect(await verifySignature(pair.publicKey, sig as never, order)).toBe(true);
    const withdraw = new TextEncoder().encode(pacificaMessage({ type: "withdraw", timestamp: 1, expiry_window: 30_000 }, { amount: "5" }));
    await expect(g.signMessage(withdraw)).rejects.toThrow(/not allowed/);
  });
});

describe("idle margin claimed within one execution", () => {
  it("two Pacifica legs don't both count the same idle margin", async () => {
    const { v } = venue({ idle: 15 });
    const l1 = leg({ id: "a", notionalUsd: 12 });
    const l2 = leg({ id: "b", notionalUsd: 12 });
    const p1 = (await v.buildTx(l1, await v.quote(l1))) as { deposit?: string };
    const p2 = (await v.buildTx(l2, await v.quote(l2))) as { deposit?: string; depositUsd?: number };
    expect(p1.deposit).toBeUndefined(); // $15 idle covers the first ~$12 margin
    expect(p2.deposit).toBeTypeOf("string"); // only ~$3 left for the second
    expect(p2.depositUsd).toBe(10); // Pacifica minimum
  });
});

describe("Pacifica minimum after lot rounding", () => {
  it("refuses a leg whose lot-rounded size falls under the $10 minimum", async () => {
    const { v } = venue({ idle: 1_000 });
    // $10.05 at $101: 0.0995 SOL floors to 0.09 lots → $9.09 < $10
    await expect(v.quote(leg({ notionalUsd: 10.05 }))).rejects.toThrow(/minimum/);
  });
});

describe("Pacifica fills are confirmed, not assumed", () => {
  const hist = (status: string, filled: string) => ({ success: true, data: [{ history_id: 9, order_status: status, filled_amount: filled, initial_amount: "0.16", price: "72.2" }] });
  it("a partly filled then cancelled order reports the part that filled", async () => {
    const { v } = venue({ idle: 1_000, history: hist("cancelled", "0.08") });
    const q = await v.quote(leg());
    expect(await v.submit(await v.buildTx(leg(), q), q, { owner: OWNER, signer })).toMatchObject({ status: "partial", filledSize: 0.08, avgPrice: 72.2 });
  });
  it("close-all waits for the reduce-only fill: cancelled with nothing filled is rejected, not closed", async () => {
    const { v } = venue({ idle: 5, positions: [{ symbol: "SOL", side: "bid", amount: "0.14", entry_price: "72.1" }], history: hist("cancelled", "0") });
    expect(await v.closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "perp", productId: "SOL", status: "rejected", ref: "42", reason: expect.stringMatching(/cancelled/) }]);
  });
  it("close-all reports partial when only part of the position closed", async () => {
    const { v } = venue({ idle: 5, positions: [{ symbol: "SOL", side: "bid", amount: "0.14", entry_price: "72.1" }], history: hist("cancelled", "0.05") });
    expect(await v.closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "perp", productId: "SOL", status: "partial", ref: "42", reason: expect.stringMatching(/0\.05/) }]);
  });
});

describe("Pacifica idle margin row", () => {
  it("shows idle margin, but not the micro-USDC a withdrawal leaves behind", async () => {
    expect((await venue({ idle: 5 }).v.positions(OWNER)).map((p) => p.productId)).toEqual(["collateral"]);
    expect(await venue({ idle: 0.000001 }).v.positions(OWNER)).toEqual([]);
  });
});

describe("Pacifica history lag on close-all", () => {
  // Seen live 2026-12-03: an order filled, but history_by_id showed nothing for over 10 s.
  const lagging = (closes: boolean) => {
    let positionReads = 0;
    const get = async (path: string) => {
      if (path.startsWith("/api/v1/info")) return { success: true, data: info };
      if (path.startsWith("/api/v1/book")) return book;
      if (path.startsWith("/api/v1/positions")) {
        positionReads++;
        const open = positionReads === 1 || !closes;
        return { success: true, data: open ? [{ symbol: "SOL", side: "bid", amount: "0.15", entry_price: "72.41" }] : [] };
      }
      if (path.startsWith("/api/v1/orders/history_by_id")) return { success: true, data: [] };
      throw new Error(path);
    };
    return new PacificaPerpVenue({ owner: OWNER, get, post: async () => ({ success: true, data: { order_id: 42 } }), now: () => NOW, sleep: async () => {} });
  };

  it("counts the position as closed when history is silent but the position is gone", async () => {
    expect(await lagging(true).closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "perp", productId: "SOL", status: "closed", ref: "42" }]);
  });

  it("stays unknown when history is silent and the position is still open", async () => {
    expect(await lagging(false).closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "perp", productId: "SOL", status: "unknown", ref: "42", reason: "close accepted; fill not confirmed yet" }]);
  });
});

describe("Pacifica withdrawal (signed by the user in the browser, never by the server)", () => {
  const withAccount = (withdrawable: string | undefined, post?: (path: string, body: unknown) => Promise<unknown>) => {
    const get = async (path: string) =>
      withdrawable === undefined ? { success: false, code: 404 } : { success: true, data: { available_to_withdraw: withdrawable, available_to_spend: withdrawable } };
    const postFn = vi.fn(post ?? (async () => ({ success: true, data: { batch_nonce: 79621, requested_amount: "11.776843", fee_amount: "1" } })));
    return { v: new PacificaPerpVenue({ owner: OWNER, get, post: postFn, now: () => NOW }), post: postFn };
  };

  it("prepares the exact message for all withdrawable USDC; Pacifica takes $1 of it", async () => {
    const w = await withAccount("11.776843").v.withdrawRequest();
    expect(w).toEqual({
      amount: "11.776842", amountUsd: 11.776842, feeUsd: 1, timestamp: NOW, expiryWindow: 60_000,
      message: `{"data":{"amount":"11.776842"},"expiry_window":60000,"timestamp":${NOW},"type":"withdraw"}`,
    });
  });

  it("asks for one micro-USDC less than shown: Pacifica rounds the withdrawable amount up (seen live: 11.04586 shown, 11.0458598 held)", async () => {
    expect((await withAccount("11.04586").v.withdrawRequest())?.amount).toBe("11.045859");
  });

  it("has nothing to withdraw without an account or when the fee would eat it all", async () => {
    expect(await withAccount(undefined).v.withdrawRequest()).toBeNull();
    expect(await withAccount("1.000000").v.withdrawRequest()).toBeNull();
  });

  it("forwards the user's signature with the fields it signed", async () => {
    const { v, post } = withAccount("11.776843");
    const r = await v.submitWithdraw({ amount: "11.776843", timestamp: NOW, expiryWindow: 60_000, signature: "sig58" });
    expect(post).toHaveBeenCalledWith("/api/v1/account/withdraw", { account: OWNER, signature: "sig58", timestamp: NOW, expiry_window: 60_000, amount: "11.776843" });
    expect(r).toEqual({ status: "submitted", requestedUsd: 11.776843, feeUsd: 1 });
  });

  it("reports Pacifica's refusal", async () => {
    const { v } = withAccount("11", async () => ({ success: false, error: "Verification failed" }));
    expect(await v.submitWithdraw({ amount: "11", timestamp: NOW, expiryWindow: 60_000, signature: "x" })).toEqual({ status: "rejected", error: "Verification failed" });
  });

  it("the server signer still refuses to sign a withdraw message", () => {
    expect(() => assertPacificaMessageSafe(pacificaMessage({ type: "withdraw", timestamp: NOW, expiry_window: 60_000 }, { amount: "1" }))).toThrow();
  });
});
