import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";
import { buildSweepRound, formatUnits, type SweepChain, type TokenAccount } from "../src/funding/sweep.js";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../src/signers/programs.js";
import { OWNER, tokenTransferIx, tx } from "./_tx.js";

const TO = "HdDYPCbQGoCdHxuj15L8j3sZaVp66GGpCs8eDcK7MWQC";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const latest = async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n });

const decode = (b64: string) => {
  const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(b64)).messageBytes) as unknown as {
    staticAccounts: string[]; instructions: { programAddressIndex: number; data: Uint8Array }[];
  };
  return { payer: m.staticAccounts[0], ixs: m.instructions.map((i) => ({ program: m.staticAccounts[i.programAddressIndex], op: i.data[0], data: i.data })) };
};

const chainWith = (tokens: TokenAccount[], lamports: bigint): SweepChain => ({ tokenAccounts: async () => tokens, lamports: async () => lamports, latest });

describe("buildSweepRound", () => {
  it("moves every token and closes its account first; the payer is the wallet being emptied", async () => {
    const r = await buildSweepRound(chainWith([
      { account: "11111111111111111111111111111112", mint: USDC, program: TOKEN_PROGRAM, raw: 1_653_943n, decimals: 6 },
      { account: "11111111111111111111111111111113", mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", program: TOKEN_2022_PROGRAM, raw: 0n, decimals: 8 },
    ], 50_000_000n), OWNER, TO);
    expect(r.step).toBe("tokens");
    expect(r.moves).toEqual([{ mint: USDC, amount: "1.653943" }]);
    const t = decode(r.transactions[0]!);
    expect(t.payer).toBe(OWNER);
    // compute budget ×2, then create receiving account (1) + TransferChecked (12) + close (9), and only close for the empty one
    const ops = t.ixs.slice(2).map((i) => `${i.program === TOKEN_PROGRAM ? "tok" : i.program === TOKEN_2022_PROGRAM ? "t22" : "ata"}:${i.op}`);
    expect(ops).toEqual(["ata:1", "tok:12", "tok:9", "t22:9"]);
  });

  it("when no token account is left, sends all the SOL to the lamport, fee included", async () => {
    const r = await buildSweepRound(chainWith([], 22_218_685n), OWNER, TO);
    expect(r.step).toBe("sol");
    expect(r.lamports).toBe(String(22_218_685 - 5_000 - 100));
    const ix = decode(r.transactions[0]!).ixs.at(-1)!;
    expect(new DataView(ix.data.buffer, ix.data.byteOffset).getBigUint64(4, true)).toBe(BigInt(22_218_685 - 5_100));
  });

  it("done when only dust below the fee is left", async () => {
    expect((await buildSweepRound(chainWith([], 3_000n), OWNER, TO)).step).toBe("done");
  });

  it("formatUnits", () => {
    expect(formatUnits(1_653_943n, 6)).toBe("1.653943");
    expect(formatUnits(5n, 6)).toBe("0.000005");
    expect(formatUnits(2_000_000n, 6)).toBe("2");
  });
});

describe("sweep routes", () => {
  const sent: string[] = [];
  const app = createApp({
    adapters: [],
    auth: async () => ({ userId: "alice" }),
    ledgerFor: () => new PaperLedger(join(mkdtempSync(join(tmpdir(), "sw-")), "l.json")),
    sweep: { privyWalletOf: async () => OWNER, chain: chainWith([], 1_000_000n), send: async (t) => { sent.push(t); return { status: "confirmed", signature: "sig" }; } },
  });
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: JSON.stringify(body) });

  it("builds a round to another Solana address only", async () => {
    expect((await post("/v1/wallet/sweep", { to: "nope" })).status).toBe(400);
    expect((await post("/v1/wallet/sweep", { to: OWNER })).status).toBe(400);
    const r = (await (await post("/v1/wallet/sweep", { to: TO })).json()) as { from: string; step: string };
    expect(r).toMatchObject({ from: OWNER, step: "sol" });
  });

  it("relays only token and system transfers the Privy wallet pays for", async () => {
    expect((await post("/v1/wallet/sweep/submit", { transaction: tx([tokenTransferIx()], "11111111111111111111111111111112") })).status).toBe(400);
    const ok = tx([tokenTransferIx()]);
    expect((await post("/v1/wallet/sweep/submit", { transaction: ok })).status).toBe(200);
    expect(sent).toEqual([ok]);
  });
});
