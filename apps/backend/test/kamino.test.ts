import { readFileSync } from "node:fs";
import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { describe, expect, it, vi } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { KaminoEarnVenue } from "../src/rails/earn/kamino.js";
import { CategoryRouter } from "../src/rails/router/router.js";
import { SOLANA_BASE_PROGRAMS, TOKEN_PROGRAM } from "../src/signers/programs.js";
import { assertSolanaTxSafe } from "../src/signers/solanaGuard.js";
import { fakeVenue, NOW } from "./_venue.js";
import { tx } from "./_tx.js";

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/kamino/${n}`, import.meta.url), "utf8"));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const OWNER = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
const STEAK = "HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E";
const OTHER = "A1USdzqDHmw5oz97AkqAGLxEQZfFjASZFuy4T6Qdvnpo";
const metrics = fixture("metrics-steakhouse-usdc.json");
const vault = fixture("vault-steakhouse-usdc.json");
const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg =>
  ({ id: "k1", entity: "USDC savings", productId: USDC, rail: "earn", assetClass: "cash", side: "long", weight: 1, sources: [], notionalUsd: 5, ...o }) as ExecutableLeg;

function venue(o: { vaults?: string[]; apy?: Record<string, string>; positions?: unknown[] } = {}) {
  const get = vi.fn(async (path: string) => {
    const addr = path.split("/")[3]!;
    if (path.endsWith("/metrics")) return { ...metrics, apy: o.apy?.[addr] ?? metrics.apy };
    if (path.startsWith("/kvaults/vaults/")) return { ...vault, address: addr };
    if (path.startsWith("/kvaults/users/")) return o.positions ?? [];
    return [];
  });
  const post = vi.fn(async () => fixture("deposit-5usdc.json"));
  const rebuild = vi.fn(async (t: string, _o: { dropCloseAccount: boolean }) => t);
  const send = vi.fn(async () => ({ status: "confirmed" as const, signature: "wsig" }));
  return { v: new KaminoEarnVenue({ owner: OWNER, vaults: o.vaults ?? [STEAK], get, post, rebuild, send, now: () => NOW }), get, post, rebuild, send };
}

describe("KaminoEarnVenue", () => {
  it("lists assets one of its curated vaults takes", async () => {
    expect(await venue().v.lists(USDC)).toBe(true);
    expect(await venue().v.lists("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN")).toBe(false);
  });

  it("quotes at the vault's share price with an APY score (net of fees)", async () => {
    const q = await venue().v.quote(leg());
    expect(q.venue).toBe("kamino");
    expect(q.expectedPrice).toBeCloseTo(Number(metrics.sharePrice), 12);
    expect(q.expectedSize).toBeCloseTo(5 / Number(metrics.sharePrice), 12);
    expect(q.score).toBeCloseTo(-Number(metrics.apy) * 10_000, 9);
    expect(q.venueData).toMatchObject({ vault: STEAK });
  });

  it("picks the curated vault with the highest APY for the asset", async () => {
    const q = await venue({ vaults: [STEAK, OTHER], apy: { [STEAK]: "0.04", [OTHER]: "0.06" } }).v.quote(leg());
    expect((q.venueData as { vault: string }).vault).toBe(OTHER);
    expect(q.score).toBeCloseTo(-600, 9);
  });

  it("deposits with a UI-decimal amount and the user as wallet", async () => {
    const { v, post } = venue();
    await v.buildTx(leg(), await v.quote(leg()));
    expect(post).toHaveBeenCalledWith("/ktx/kvault/deposit", { wallet: OWNER, kvault: STEAK, amount: "5" });
  });

  it("the deposit tx passes the guard", () => {
    expect(() => assertSolanaTxSafe(fixture("deposit-5usdc.json").transaction, { owner: OWNER, allowedPrograms: SOLANA_BASE_PROGRAMS })).not.toThrow();
  });

});

describe("earn router", () => {
  it("earn router picks the higher net APY", async () => {
    const lend = fakeVenue("jupiter-lend", -389, { rail: "earn" });
    const router = new CategoryRouter({ rail: "earn", venues: [lend, venue({ apy: { [STEAK]: "0.05" } }).v], now: () => NOW });
    const q = await router.quote(leg());
    expect(q.venue).toBe("kamino");
    expect(q.alternatives).toEqual([expect.objectContaining({ venue: "jupiter-lend", score: -389 })]);
  });
});

import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { rebuildTransaction } from "../src/lib/solanaTx.js";

describe("rebuildTransaction (Kamino's prebuilt txs)", () => {
  const programsOf = (b64: string) => {
    const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(b64)).messageBytes) as unknown as {
      staticAccounts: string[]; instructions: { programAddressIndex: number; data?: Uint8Array }[]; lifetimeToken: string;
    };
    return { programs: m.instructions.map((i) => m.staticAccounts[i.programAddressIndex]), data: m.instructions.map((i) => [...(i.data ?? [])]), blockhash: m.lifetimeToken };
  };
  it("adds a priority fee, takes a fresh blockhash, and drops a top-level CloseAccount", async () => {
    const vaultIx: Instruction = { programAddress: "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd" as Address, accounts: [{ address: OWNER as Address, role: AccountRole.WRITABLE_SIGNER }], data: new Uint8Array([7]) };
    const closeIx: Instruction = { programAddress: TOKEN_PROGRAM as Address, accounts: [{ address: OWNER as Address, role: AccountRole.WRITABLE_SIGNER }], data: new Uint8Array([9]) };
    const fresh = "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM";
    const out = await rebuildTransaction(tx([vaultIx, closeIx], OWNER), {
      latest: { blockhash: fresh, lastValidBlockHeight: 9n }, lookupTables: async () => ({}), microLamports: 50_000, computeUnits: 400_000, dropCloseAccount: true,
    });
    const p = programsOf(out);
    expect(p.programs).toEqual(["ComputeBudget111111111111111111111111111111", "ComputeBudget111111111111111111111111111111", "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd"]);
    expect(p.data[0]![0]).toBe(2); // SetComputeUnitLimit
    expect(p.data[1]![0]).toBe(3); // SetComputeUnitPrice
    expect(p.blockhash).toBe(fresh);
    expect(() => assertSolanaTxSafe(out, { owner: OWNER, allowedPrograms: SOLANA_BASE_PROGRAMS })).not.toThrow();
  });
});

describe("Kamino positions and exit", () => {
  const holder = fixture("positions-holder.json");
  it("kamino positions count farm-staked shares", async () => {
    expect(await venue({ positions: holder }).v.positions(OWNER)).toEqual([
      { rail: "earn", productId: USDC, side: "long", size: 4.677424999772359, entryPrice: NaN, markPrice: Number(metrics.sharePrice), unrealizedPnlUsd: NaN },
    ]);
    expect(await venue({ positions: [{ vaultAddress: "NotCurated", totalShares: "3" }] }).v.positions(OWNER)).toEqual([]);
  });
  it("closeAll withdraws every share and drops the CloseAccount", async () => {
    const { v, post, rebuild, send } = venue({ positions: holder });
    const signer = { kind: "solana" as const, address: OWNER, signBase64: async (b: string) => b, sign: async () => "" };
    expect(await v.closeAll!({ owner: OWNER, signer })).toEqual([{ rail: "earn", productId: USDC, status: "closed", ref: "wsig" }]);
    expect(post).toHaveBeenCalledWith("/ktx/kvault/withdraw", { wallet: OWNER, kvault: STEAK, amount: "4.677424999772359" });
    expect(rebuild.mock.calls[0]![1]).toEqual({ dropCloseAccount: true });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
