import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { sendAndConfirm } from "../src/lib/solanaSend.js";
import { CategoryRouter } from "../src/rails/router/router.js";
import { associatedTokenAddress, RaydiumSpotVenue } from "../src/rails/spot/raydium.js";
import type { TokenRegistry } from "../src/rails/jupiter/tokens.js";
import { fakeVenue, NOW } from "./_venue.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const OWNER = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
const compute = JSON.parse(readFileSync(new URL("./fixtures/raydium/compute-usdc-jup.json", import.meta.url), "utf8"));
const tokens = { get: async (mint: string) => ({ mint, symbol: "JUP", decimals: 6, isVerified: true, tags: ["verified"] }) } as unknown as TokenRegistry;
const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg =>
  ({ id: "l1", entity: "Jupiter", productId: JUP, rail: "spot", assetClass: "crypto", side: "long", weight: 1, sources: [], notionalUsd: 2, ...o }) as ExecutableLeg;

function venue(o: { post?: (url: string, body: unknown) => Promise<unknown>; send?: typeof sendAndConfirm } = {}) {
  const get = vi.fn(async (_url: string) => compute);
  const post = vi.fn(o.post ?? (async () => ({ success: true, data: [{ transaction: "TX1" }, { transaction: "TX2" }] })));
  const send = vi.fn(o.send ?? (async (_rpc: string, signed: string) => ({ status: "confirmed" as const, signature: `sig-${signed}` })));
  const v = new RaydiumSpotVenue({ owner: OWNER, quoteMint: USDC, tokens, rpcUrl: "https://rpc", get, post, send, mark: async () => 0.24, now: () => NOW });
  return { v, get, post, send };
}

describe("RaydiumSpotVenue", () => {
  it("raydium quote maps outAmount to size and score", async () => {
    const { v, get } = venue();
    const q = await v.quote(leg());
    expect(q.venue).toBe("raydium");
    expect(q.expectedSize).toBeCloseTo(8.360222, 9);
    expect(q.score).toBeCloseTo(2 / 8.360222, 12);
    expect(q.expectedPrice * q.expectedSize + q.feeUsd).toBeCloseTo(2, 9);
    const url = new URL(get.mock.calls[0]![0]);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ inputMint: USDC, outputMint: JUP, amount: "2000000", slippageBps: "50", txVersion: "V0" });
  });

  it("rejects a short and a failed compute", async () => {
    await expect(venue().v.quote(leg({ side: "short" }))).rejects.toThrow(/long-only/);
    const bad = new RaydiumSpotVenue({ owner: OWNER, quoteMint: USDC, tokens, rpcUrl: "x", get: async () => ({ success: false, msg: "ROUTE_NOT_FOUND" }), mark: async () => 1 });
    await expect(bad.quote(leg())).rejects.toThrow(/ROUTE_NOT_FOUND/);
  });

  it("builds with the user's USDC account as input and returns every tx in order", async () => {
    const { v, post } = venue();
    const q = await v.quote(leg());
    expect(await v.buildTx(leg(), q)).toEqual({ transactions: ["TX1", "TX2"] });
    const body = post.mock.calls[0]![1] as Record<string, unknown>;
    expect(body).toMatchObject({ wallet: OWNER, txVersion: "V0", wrapSol: false, unwrapSol: false, inputAccount: await associatedTokenAddress(OWNER, USDC) });
    expect(body.swapResponse).toEqual(compute);
  });

  it("a build error comes back as success:false with msg", async () => {
    const { v } = venue({ post: async () => ({ success: false, msg: "REQ_OWNER_ACCOUNT_ERROR" }) });
    await expect(v.buildTx(leg(), await v.quote(leg()))).rejects.toThrow(/REQ_OWNER_ACCOUNT_ERROR/);
  });

  it("submit signs and lands each tx in order; the last signature is the ref", async () => {
    const { v, send } = venue();
    const signer = { kind: "solana" as const, address: OWNER, signBase64: vi.fn(async (b: string) => `S(${b})`), sign: async () => "" };
    const q = await v.quote(leg());
    const f = await v.submit({ transactions: ["TX1", "TX2"] }, q, { owner: OWNER, signer });
    expect(send.mock.calls.map((c) => c[1])).toEqual(["S(TX1)", "S(TX2)"]);
    expect(f).toMatchObject({ status: "filled", ref: "sig-S(TX2)", filledSize: q.expectedSize });
  });

  it("a tx that fails on chain rejects; one that never confirms is unknown", async () => {
    const signer = { kind: "solana" as const, address: OWNER, signBase64: async (b: string) => b, sign: async () => "" };
    const failed = venue({ send: async () => ({ status: "failed", signature: "s1", error: "custom program error" }) });
    expect(await failed.v.submit({ transactions: ["TX1"] }, await failed.v.quote(leg()), { owner: OWNER, signer })).toMatchObject({ status: "rejected", ref: "s1" });
    const lost = venue({ send: async () => ({ status: "unknown", signature: "s2" }) });
    expect(await lost.v.submit({ transactions: ["TX1"] }, await lost.v.quote(leg()), { owner: OWNER, signer })).toMatchObject({ status: "unknown", ref: "s2" });
  });

  it("reports no positions of its own: wallet holdings are reported once, by Jupiter", async () => {
    expect(await venue().v.positions(OWNER)).toEqual([]);
  });

  it("spot router prefers the cheaper of jupiter and raydium", async () => {
    const jupiter = fakeVenue("jupiter", 0.2400); // USD per JUP
    const router = new CategoryRouter({ rail: "spot", venues: [jupiter, venue().v], now: () => NOW });
    const q = await router.quote(leg());
    expect(q.venue).toBe("raydium"); // 2 / 8.360222 ≈ 0.23923 < 0.2400
    expect(q.alternatives).toEqual([expect.objectContaining({ venue: "jupiter", score: 0.24 })]);
  });
});

describe("sendAndConfirm", () => {
  const rpc = (statuses: unknown[]) => {
    let i = 0;
    return vi.fn(async (_url: string, body: { method: string }) => {
      if (body.method === "sendTransaction") return { result: "SIG" };
      return { result: { value: [statuses[Math.min(i++, statuses.length - 1)]] } };
    });
  };
  it("confirmed once the status reaches confirmed", async () => {
    const post = rpc([null, { confirmationStatus: "processed", err: null }, { confirmationStatus: "confirmed", err: null }]);
    expect(await sendAndConfirm("u", "B64", { post, sleep: async () => {}, timeoutMs: 1_000, now: (() => { let t = 0; return () => (t += 10); })() })).toEqual({ status: "confirmed", signature: "SIG" });
  });
  it("failed when the tx lands with an error", async () => {
    const post = rpc([{ confirmationStatus: "confirmed", err: { InstructionError: [0, "x"] } }]);
    expect(await sendAndConfirm("u", "B64", { post, sleep: async () => {} })).toMatchObject({ status: "failed", signature: "SIG" });
  });
  it("unknown when it never confirms in time", async () => {
    let t = 0;
    const post = rpc([null]);
    expect(await sendAndConfirm("u", "B64", { post, sleep: async () => {}, timeoutMs: 100, now: () => (t += 50) })).toEqual({ status: "unknown", signature: "SIG" });
  });
  it("rejected when the RPC refuses the tx (preflight): nothing was broadcast", async () => {
    const post = vi.fn(async () => ({ error: { message: "Transaction simulation failed" } }));
    expect(await sendAndConfirm("u", "B64", { post, sleep: async () => {} })).toMatchObject({ status: "rejected", error: expect.stringMatching(/simulation failed/) });
  });
});
