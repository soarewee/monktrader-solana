import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { JupiterLendVenue, jupiterLendProducts, type LendToken } from "../src/rails/earn/jupiterLend.js";
import { SOLANA_BASE_PROGRAMS } from "../src/signers/programs.js";
import { assertSolanaTxSafe } from "../src/signers/solanaGuard.js";
import { NOW } from "./_venue.js";

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/jupiter-lend/${n}`, import.meta.url), "utf8"));
const tokens = fixture("tokens.json") as LendToken[];
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const OWNER = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg =>
  ({ id: "e1", entity: "USDC savings", productId: USDC, rail: "earn", assetClass: "cash", side: "long", weight: 1, sources: [], notionalUsd: 5, ...o }) as ExecutableLeg;

function venue(o: { positions?: unknown[]; send?: (s: string) => Promise<unknown> } = {}) {
  const get = vi.fn(async (path: string) => (path.startsWith("/lend/v1/earn/tokens") ? tokens : o.positions ?? fixture("positions-empty.json")));
  const post = vi.fn(async (path: string, body: unknown) =>
    path.endsWith("/deposit-instructions") ? fixture("deposit-instructions-5usdc.json") : { transaction: `${path}:${JSON.stringify(body)}` });
  const send = vi.fn(o.send ?? (async () => ({ status: "confirmed" as const, signature: "sig" })));
  const blockhash = async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n });
  return { v: new JupiterLendVenue({ owner: OWNER, get, post, send: send as never, blockhash, now: () => NOW }), get, post, send };
}
const usdc = tokens.find((t) => t.assetAddress === USDC)!;
const sharePrice = (Number(usdc.convertToAssets) / 1e6) * Number(usdc.asset.price);

describe("JupiterLendVenue", () => {
  it("lists assets it has an earn market for", async () => {
    expect(await venue().v.lists(USDC)).toBe(true);
    expect(await venue().v.lists("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN")).toBe(false);
  });

  it("jupiter lend quote uses share price and apy score", async () => {
    const q = await venue().v.quote(leg());
    expect(q.venue).toBe("jupiter-lend");
    expect(q.expectedPrice).toBeCloseTo(sharePrice, 12);
    expect(q.expectedSize).toBeCloseTo(5 / sharePrice, 12);
    expect(q.feeUsd).toBe(0);
    expect(q.score).toBe(-389); // −(supply 365 + rewards 24) bps
    expect(q.venueData).toMatchObject({ apyBps: 389, supplyBps: 365, rewardsBps: 24, shareMint: usdc.address });
  });

  it("refuses a non-cash leg and an unknown asset", async () => {
    await expect(venue().v.quote(leg({ assetClass: "crypto" }))).rejects.toThrow(/cash/);
    await expect(venue().v.quote(leg({ productId: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" }))).rejects.toThrow(/no earn market/);
  });

  it("builds the deposit with the asset, raw amount and the user as signer", async () => {
    const { v, post } = venue();
    await v.buildTx(leg(), await v.quote(leg()));
    expect(post).toHaveBeenCalledWith("/lend/v1/earn/deposit-instructions", { asset: USDC, amount: "5000000", signer: OWNER });
  });

  it("deposit creates the user's share token account first (idempotent), and passes the guard", async () => {
    const { v } = venue();
    const { transaction } = await v.buildTx(leg(), await v.quote(leg()));
    const { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } = await import("@solana/kit");
    const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(transaction)).messageBytes) as unknown as {
      staticAccounts: string[]; instructions: { programAddressIndex: number; data?: Uint8Array }[];
    };
    const programs = msg.instructions.map((i) => msg.staticAccounts[i.programAddressIndex]);
    expect(programs).toEqual(["ComputeBudget111111111111111111111111111111", "ComputeBudget111111111111111111111111111111", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9"]);
    expect([...msg.instructions[2]!.data!]).toEqual([1]); // CreateIdempotent
    expect(() => assertSolanaTxSafe(transaction, { owner: OWNER, allowedPrograms: SOLANA_BASE_PROGRAMS })).not.toThrow();
  });

  it("jupiter lend deposit tx passes the guard", () => {
    const { transaction } = fixture("deposit-1usdc.json") as { transaction: string };
    expect(() => assertSolanaTxSafe(transaction, { owner: OWNER, allowedPrograms: SOLANA_BASE_PROGRAMS })).not.toThrow();
  });

  it("positions report shares at the share price; empty ones are skipped", async () => {
    const pos = [{ ...fixture("positions-empty.json")[0], token: usdc, shares: "4664673", underlyingAssets: "5000000" }];
    expect(await venue({ positions: pos }).v.positions(OWNER)).toEqual([
      { rail: "earn", productId: USDC, side: "long", size: 4.664673, entryPrice: NaN, markPrice: sharePrice, unrealizedPnlUsd: NaN },
    ]);
    expect(await venue().v.positions(OWNER)).toEqual([]);
  });

  it("closeAll redeems every share it holds", async () => {
    const pos = [{ ...fixture("positions-empty.json")[0], token: usdc, shares: "4664673", underlyingAssets: "5000000" }];
    const { v, post, send } = venue({ positions: pos });
    const signer = { kind: "solana" as const, address: OWNER, signBase64: async (b: string) => `S(${b})`, sign: async () => "" };
    expect(await v.closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "earn", productId: USDC, status: "closed", ref: "sig" }]);
    expect(post).toHaveBeenCalledWith("/lend/v1/earn/redeem", { asset: USDC, signer: OWNER, shares: "4664673" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("catalog earn row for USDC", () => {
    const rows = jupiterLendProducts(tokens);
    expect(rows.find((r) => r.productId === USDC)).toMatchObject({ rail: "earn", venue: "jupiter-lend", kind: "earn", assetClass: "cash", entityKey: "USDC", shortable: false });
  });
});

describe("earn is stablecoins only", () => {
  const WSOL = tokens.find((t) => t.asset.symbol === "WSOL")!.assetAddress;
  it("the SOL market is not a cash product", async () => {
    expect(jupiterLendProducts(tokens).map((r) => r.symbol)).not.toContain("WSOL");
    expect(await venue().v.lists(WSOL)).toBe(false);
  });
});
