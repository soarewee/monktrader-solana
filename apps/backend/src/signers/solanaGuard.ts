import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../privy/policies.js";

export interface SolanaGuardPolicy {
  /** The wallet that must pay fees (the user's own wallet). */
  owner: string;
  allowedPrograms: readonly string[];
}

// Top-level instructions our flows never need; they move funds on their own.
const SYSTEM_DENY: Record<number, string> = { 1: "Assign", 2: "Transfer", 10: "AssignWithSeed", 11: "TransferWithSeed" };
const TOKEN_DENY: Record<number, string> = { 3: "Transfer", 4: "Approve", 6: "SetAuthority", 9: "CloseAccount", 12: "TransferChecked", 13: "ApproveChecked" };
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);

/**
 * Deterministic pre-sign check (defence in depth next to the Privy policy). Throws on anything outside what our
 * flows build: a fee payer other than the user, a program not on the allowlist, or a top-level instruction that
 * moves funds by itself.
 */
export function assertSolanaTxSafe(txBase64: string, p: SolanaGuardPolicy): void {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(txBase64));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
    staticAccounts: readonly string[];
    instructions?: readonly { programAddressIndex: number; data?: Uint8Array }[];
  };
  if (!msg.instructions) throw new Error("unsupported transaction message version");
  const keys = msg.staticAccounts;
  if (keys[0] !== p.owner) throw new Error(`fee payer ${keys[0]} is not the user's wallet`);

  for (const ix of msg.instructions) {
    const program = keys[ix.programAddressIndex];
    if (!program || !p.allowedPrograms.includes(program)) throw new Error(`program ${program} not allowlisted`);
    const data = ix.data ?? new Uint8Array();

    if (program === SYSTEM_PROGRAM && data.length >= 4) {
      const name = SYSTEM_DENY[new DataView(data.buffer, data.byteOffset).getUint32(0, true)];
      if (name) throw new Error(`top-level System ${name} refused`);
    }
    if (TOKEN_PROGRAMS.has(program) && data.length >= 1) {
      const name = TOKEN_DENY[data[0]!];
      if (name) throw new Error(`top-level Token ${name} refused`);
    }
  }
}
