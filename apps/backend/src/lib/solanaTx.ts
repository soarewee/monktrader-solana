import {
  appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, pipe,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Address, type Blockhash, type Instruction,
} from "@solana/kit";
import { postJson } from "./http.js";

export interface LatestBlockhash {
  blockhash: string;
  lastValidBlockHeight: bigint;
}

/** An unsigned v0 transaction (base64 wire bytes) paid by `feePayer`. */
export function compileUnsigned(feePayer: string, latest: LatestBlockhash, ixs: readonly Instruction[]): string {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer as Address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: latest.blockhash as Blockhash, lastValidBlockHeight: latest.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}

export async function latestBlockhash(rpcUrl: string): Promise<LatestBlockhash> {
  const r = await postJson<{ result?: { value: { blockhash: string; lastValidBlockHeight: number } } }>(rpcUrl, {
    jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [{ commitment: "confirmed" }],
  });
  if (!r.result) throw new Error("getLatestBlockhash returned nothing");
  return { blockhash: r.result.value.blockhash, lastValidBlockHeight: BigInt(r.result.value.lastValidBlockHeight) };
}
