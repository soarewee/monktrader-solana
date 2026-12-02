import { postJson } from "./http.js";

export type SendOutcome =
  /** Landed and confirmed without error. */
  | { status: "confirmed"; signature: string }
  /** Landed with an error: nothing changed hands. */
  | { status: "failed"; signature: string; error: string }
  /** The RPC refused it before broadcasting (preflight). */
  | { status: "rejected"; error: string }
  /** Sent, but not seen confirmed in time: must be reconciled by signature before any retry. */
  | { status: "unknown"; signature: string };

type Post = (url: string, body: { jsonrpc: "2.0"; id: number; method: string; params: unknown[] }) => Promise<unknown>;

export interface SendOptions {
  post?: Post;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How long to wait for confirmation (a blockhash lives ~60–90 s). */
  timeoutMs?: number;
  pollMs?: number;
}

/** Sends a signed base64 transaction through our RPC and waits for `confirmed`. */
export async function sendAndConfirm(rpcUrl: string, signedBase64: string, o: SendOptions = {}): Promise<SendOutcome> {
  const post: Post = o.post ?? ((url, body) => postJson(url, body));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const sent = (await post(rpcUrl, {
    jsonrpc: "2.0", id: 1, method: "sendTransaction",
    params: [signedBase64, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 5 }],
  })) as { result?: string; error?: { message?: string } };
  if (!sent.result) return { status: "rejected", error: sent.error?.message ?? "sendTransaction returned no signature" };
  return waitForConfirmation(rpcUrl, sent.result, o);
}

/** Polls a sent signature until `confirmed`, an on-chain error, or the timeout. */
export async function waitForConfirmation(rpcUrl: string, signature: string, o: SendOptions = {}): Promise<Exclude<SendOutcome, { status: "rejected" }>> {
  const post: Post = o.post ?? ((url, body) => postJson(url, body));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const deadline = now() + (o.timeoutMs ?? 75_000);
  while (now() <= deadline) {
    const r = (await post(rpcUrl, {
      jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[signature], { searchTransactionHistory: false }],
    }).catch(() => null)) as { result?: { value?: ({ confirmationStatus?: string; err?: unknown } | null)[] } } | null;
    const s = r?.result?.value?.[0];
    if (s?.err) return { status: "failed", signature, error: JSON.stringify(s.err) };
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return { status: "confirmed", signature };
    await sleep(o.pollMs ?? 1_500);
  }
  return { status: "unknown", signature };
}
