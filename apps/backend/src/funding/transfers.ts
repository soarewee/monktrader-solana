import { createSolanaRpc, getBase58Decoder, getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import type { SolanaTxSigner } from "../rails/RailAdapter.js";
import { computeMaxFee, type CctpFees } from "./cctp/iris.js";
import { buildSolanaToHyperCoreTx } from "./cctp/solanaBurn.js";

export interface SolanaSender {
  latestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  /** Broadcasts a fully signed base64 tx; returns the signature. */
  send(signedTxBase64: string): Promise<string>;
  /** Landing status of a signature. */
  status(signature: string): Promise<"confirmed" | "failed" | "pending">;
  blockHeight(): Promise<bigint>;
}

export function solanaSenderFromRpc(url: string): SolanaSender {
  const rpc = createSolanaRpc(url);
  return {
    latestBlockhash: async () => (await rpc.getLatestBlockhash().send()).value,
    send: async (tx) => rpc.sendTransaction(tx as never, { encoding: "base64" }).send(),
    status: async (sig) => {
      const s = (await rpc.getSignatureStatuses([sig as never]).send()).value[0];
      if (!s) return "pending";
      if (s.err) return "failed";
      return s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized" ? "confirmed" : "pending";
    },
    blockHeight: async () => rpc.getBlockHeight().send(),
  };
}

/** CCTP fast burn on Solana that Circle forwards into the user's HyperCore balance. Sends exactly once. */
export async function sendSolanaToHyperCore(p: {
  signer: SolanaTxSigner;
  sender: SolanaSender;
  fees: CctpFees;
  amountUsd: number;
  hyperCoreRecipient: string;
  dex?: "perps" | "spot";
  /** Called with the tx signature after signing and BEFORE broadcasting (persist in-flight state here). */
  beforeBroadcast?: (signature: string, amount: bigint, maxFee: bigint) => Promise<void>;
}): Promise<{ signature: string; amount: bigint; maxFee: bigint; lastValidBlockHeight: bigint }> {
  const amount = BigInt(Math.round(p.amountUsd * 1e6));
  const maxFee = computeMaxFee(amount, p.fees);
  if (amount <= maxFee) throw new Error(`amount ${p.amountUsd} USDC does not exceed the CCTP max fee ${Number(maxFee) / 1e6}`);
  const bh = await p.sender.latestBlockhash();
  const { txBase64 } = await buildSolanaToHyperCoreTx(
    { owner: p.signer.address, amount, maxFee, hyperCoreRecipient: p.hyperCoreRecipient, dex: p.dex ?? "perps" },
    bh,
  );
  const signed = await p.signer.signBase64(txBase64);
  const expected = feePayerSignature(signed, p.signer.address);
  if (p.beforeBroadcast) await p.beforeBroadcast(expected, amount, maxFee);
  const signature = await p.sender.send(signed);
  return { signature, amount, maxFee, lastValidBlockHeight: bh.lastValidBlockHeight };
}

/** Polls `check` until it returns a value (non-undefined) or the timeout passes. Read errors are retried. */
export async function pollUntil<T>(
  check: () => Promise<T | undefined>,
  o: { timeoutMs: number; pollMs: number; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<T | undefined> {
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const start = now();
  while (now() - start <= o.timeoutMs) {
    try {
      const v = await check();
      if (v !== undefined) return v;
    } catch {
      /* transient RPC/API error — keep polling */
    }
    await sleep(o.pollMs);
  }
  return undefined;
}

/** The fee payer's signature = the Solana transaction id, known as soon as the tx is signed. */
export function feePayerSignature(signedTxBase64: string, feePayer: string): string {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(signedTxBase64));
  const sig = (tx.signatures as Record<string, Uint8Array | null>)[feePayer];
  if (!sig) throw new Error("transaction is not signed by the fee payer");
  return getBase58Decoder().decode(sig);
}

/**
 * True when a send error means the RPC rejected the tx before broadcasting it (simulation/preflight failure),
 * so nothing can land. Timeouts and network errors are ambiguous and return false.
 */
export function isPreBroadcastFailure(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return /simulation failed|preflight|insufficient (funds|lamports)|no record of a prior credit|blockhash not found|lamport balance below rent/i.test(m);
}
