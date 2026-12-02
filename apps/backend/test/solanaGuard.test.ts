import {
  AccountRole, appendTransactionMessageInstruction, compileTransaction, createTransactionMessage,
  getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  type Address, type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { assertSolanaTxSafe } from "../src/signers/solanaGuard.js";
import { SOLANA_BASE_PROGRAMS, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../src/privy/policies.js";

export const OWNER = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
const OTHER = "11111111111111111111111111111112";
const BH = { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 1n };

export const tx = (ixs: Instruction[], feePayer = OWNER) =>
  getBase64EncodedWireTransaction(
    compileTransaction(
      ixs.reduce(
        (m, ix) => appendTransactionMessageInstruction(ix, m) as unknown as typeof m,
        pipe(createTransactionMessage({ version: 0 }), (m) => setTransactionMessageFeePayer(feePayer as Address, m), (m) => setTransactionMessageLifetimeUsingBlockhash(BH, m)),
      ),
    ),
  );

export const tokenTransferIx = (): Instruction => ({
  programAddress: TOKEN_PROGRAM as Address,
  accounts: [{ address: OTHER as Address, role: AccountRole.WRITABLE }, { address: OWNER as Address, role: AccountRole.READONLY_SIGNER }],
  data: new Uint8Array([3, 1, 0, 0, 0, 0, 0, 0, 0]),
});

const jupiterIx = (): Instruction => ({ programAddress: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" as Address, accounts: [], data: new Uint8Array([1, 2, 3]) });

const policy = { owner: OWNER, allowedPrograms: SOLANA_BASE_PROGRAMS };

describe("assertSolanaTxSafe", () => {
  it("accepts an allowlisted venue instruction paid by the user", () => {
    expect(() => assertSolanaTxSafe(tx([jupiterIx()]), policy)).not.toThrow();
  });

  it("rejects a top-level System transfer", () => {
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    const ix: Instruction = { programAddress: SYSTEM_PROGRAM as Address, accounts: [{ address: OWNER as Address, role: AccountRole.WRITABLE_SIGNER }, { address: OTHER as Address, role: AccountRole.WRITABLE }], data };
    expect(() => assertSolanaTxSafe(tx([ix]), policy)).toThrow(/System Transfer/);
  });

  it("rejects a top-level SPL Transfer and Approve", () => {
    expect(() => assertSolanaTxSafe(tx([tokenTransferIx()]), policy)).toThrow(/Token Transfer/);
    const approve: Instruction = { ...tokenTransferIx(), data: new Uint8Array([4, 1, 0, 0, 0, 0, 0, 0, 0]) };
    expect(() => assertSolanaTxSafe(tx([approve]), policy)).toThrow(/Token Approve/);
  });

  it("rejects a foreign fee payer and non-allowlisted programs", () => {
    expect(() => assertSolanaTxSafe(tx([jupiterIx()], OTHER), policy)).toThrow(/fee payer/);
    const memo: Instruction = { programAddress: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" as Address, accounts: [], data: new Uint8Array([1]) };
    expect(() => assertSolanaTxSafe(tx([memo]), policy)).toThrow(/not allowlisted/);
  });
});
