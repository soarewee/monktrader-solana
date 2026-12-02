import {
  appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, pipe,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Address, type Blockhash, type Instruction,
} from "@solana/kit";
import { postJson } from "./http.js";

export interface LatestBlockhash {
  blockhash: string;
  lastValidBlockHeight: bigint;
}

/** Default compute budget for txs we build: unprioritized txs were seen sitting unlanded (2026-12-03). */
export const DEFAULT_COMPUTE_UNITS = 400_000;
export const DEFAULT_PRIORITY_MICROLAMPORTS = 100_000;

/**
 * An unsigned v0 transaction (base64 wire bytes) paid by `feePayer`, with a compute limit and priority fee in front
 * (400k CU × 0.1 lamport ≈ 0.00004 SOL).
 */
export function compileUnsigned(
  feePayer: string, latest: LatestBlockhash, ixs: readonly Instruction[],
  budget: { computeUnits?: number; microLamports?: number } = {},
  lookupTables?: AddressesByLookupTableAddress,
): string {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer as Address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: latest.blockhash as Blockhash, lastValidBlockHeight: latest.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions(
      [computeUnitLimitIx(budget.computeUnits ?? DEFAULT_COMPUTE_UNITS), computeUnitPriceIx(budget.microLamports ?? DEFAULT_PRIORITY_MICROLAMPORTS), ...ixs], m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(lookupTables ? compressTransactionMessageUsingAddressLookupTables(msg, lookupTables) : msg));
}

/**
 * Whether a prebuilt tx closes a token account at the top level (our signing policy refuses that). A tx that can't be
 * decoded counts as no: it keeps its normal path, and the pre-sign guard refuses it there anyway.
 */
export function hasTopLevelCloseAccount(txBase64: string): boolean {
  try {
    return closesAccount(txBase64);
  } catch {
    return false;
  }
}

function closesAccount(txBase64: string): boolean {
  const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(txBase64)).messageBytes) as unknown as {
    staticAccounts: readonly string[];
    instructions: readonly { programAddressIndex: number; data?: Uint8Array }[];
  };
  return m.instructions.some((i) => TOKEN_PROGRAMS.has(m.staticAccounts[i.programAddressIndex] ?? "") && i.data?.[0] === 9);
}

/** The fee payer (first static account) of a base64 transaction, or null if it can't be decoded. */
export function feePayerOf(txBase64: string): string | null {
  try {
    const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(txBase64)).messageBytes) as unknown as { staticAccounts: readonly string[] };
    return m.staticAccounts[0] ?? null;
  } catch {
    return null;
  }
}

/** Programs a base64 transaction invokes at the top level; empty if it can't be decoded. */
export function topLevelPrograms(txBase64: string): string[] {
  try {
    const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(txBase64)).messageBytes) as unknown as {
      staticAccounts: readonly string[];
      instructions: readonly { programAddressIndex: number }[];
    };
    return m.instructions.map((i) => m.staticAccounts[i.programAddressIndex] ?? "");
  } catch {
    return [];
  }
}

export async function latestBlockhash(rpcUrl: string): Promise<LatestBlockhash> {
  const r = await postJson<{ result?: { value: { blockhash: string; lastValidBlockHeight: number } } }>(rpcUrl, {
    jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [{ commitment: "confirmed" }],
  });
  if (!r.result) throw new Error("getLatestBlockhash returned nothing");
  return { blockhash: r.result.value.blockhash, lastValidBlockHeight: BigInt(r.result.value.lastValidBlockHeight) };
}

import {
  compressTransactionMessageUsingAddressLookupTables, createSolanaRpc, decompileTransactionMessage, fetchAddressesForLookupTables,
  getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, prependTransactionMessageInstructions,
  type AddressesByLookupTableAddress,
} from "@solana/kit";

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);

export const computeUnitLimitIx = (units: number): Instruction => {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: COMPUTE_BUDGET as Address, accounts: [], data };
};
export const computeUnitPriceIx = (microLamports: number): Instruction => {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, BigInt(microLamports), true);
  return { programAddress: COMPUTE_BUDGET as Address, accounts: [], data };
};

export interface RebuildOptions {
  latest: LatestBlockhash;
  /** Resolves the lookup tables the message uses (RPC in production). */
  lookupTables: (addresses: Address[]) => Promise<AddressesByLookupTableAddress>;
  microLamports: number;
  computeUnits: number;
  /** Drop top-level SPL Token CloseAccount (our signing policy refuses it). */
  dropCloseAccount?: boolean;
}

/**
 * Re-issues a venue's prebuilt transaction the way the venue's docs recommend (decompile, fresh blockhash): with our
 * priority fee and compute limit in front, any existing ComputeBudget instructions replaced, same lookup tables.
 */
export async function rebuildTransaction(txBase64: string, o: RebuildOptions): Promise<string> {
  const compiled = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(txBase64)).messageBytes);
  const altAddresses = ((compiled as { addressTableLookups?: { lookupTableAddress: Address }[] }).addressTableLookups ?? []).map((l) => l.lookupTableAddress);
  const tables = altAddresses.length ? await o.lookupTables(altAddresses) : {};
  const msg = decompileTransactionMessage(compiled, { addressesByLookupTableAddress: tables });
  const kept = msg.instructions.filter(
    (i) => i.programAddress !== COMPUTE_BUDGET && !(o.dropCloseAccount && TOKEN_PROGRAMS.has(i.programAddress) && i.data?.[0] === 9),
  );
  const feePayer = (msg as unknown as { feePayer: { address: Address } }).feePayer.address;
  const rebuilt = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: o.latest.blockhash as Blockhash, lastValidBlockHeight: o.latest.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions(kept, m),
    (m) => prependTransactionMessageInstructions([computeUnitLimitIx(o.computeUnits), computeUnitPriceIx(o.microLamports)], m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(compressTransactionMessageUsingAddressLookupTables(rebuilt, tables)));
}

export const rpcLookupTables = (rpcUrl: string) => (addresses: Address[]) => fetchAddressesForLookupTables(addresses, createSolanaRpc(rpcUrl));
