import { useSignMessage, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { useCallback } from "react";
import { ApiError, backend } from "./api";
import { useAuth } from "./auth";

/**
 * Live orders are signed by the user, in their own wallet. Monktrader holds no key that can sign for them.
 *
 * POST /v1/baskets/execute (or /v1/positions/close) starts the run and answers with a signing session. While it runs,
 * the server asks for one signature per order; this hook fetches the requests, has the wallet sign them (all the
 * transactions that are waiting at once, in one prompt), posts the signatures back, and returns the run's result.
 */

type SignRequest = { id: string; kind: "transaction" | "message"; transaction?: string; message?: string };
type Session = { sessionId: string; status: "signing" | "done" | "failed"; requests?: SignRequest[]; result?: unknown; error?: string };
export type Started = Session & Record<string, unknown>;

const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Orders of one basket ask for their signatures a moment apart; wait this long so one prompt covers them all. */
const GATHER_MS = 500;
const POLL_MS = 800;

export function useWalletSigning() {
  const auth = useAuth();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const { signMessage } = useSignMessage();

  return useCallback(
    async <T,>(started: Started, onAsk?: (waiting: boolean) => void): Promise<T> => {
      // Nothing needed a signature (e.g. a local dev key on the server): the result came back right away.
      if (started.status === "done") return started as unknown as T;
      // Only the wallet the orders were built for can sign them (the server checks the fee payer).
      const wallet = wallets.find((w) => w.address === auth.solAddress);
      const answered = new Set<string>();
      const get = async () => backend<Session>(await auth.getToken(), `/v1/signing/${started.sessionId}`);
      let s: Session = started;
      for (;;) {
        if (s.status === "done") return s.result as T;
        if (s.status === "failed") throw new ApiError(502, "execution_failed", s.error ?? "The orders could not be placed.");
        let fresh = (s.requests ?? []).filter((r) => !answered.has(r.id));
        if (!fresh.length) {
          await sleep(POLL_MS);
          s = await get();
          continue;
        }
        await sleep(GATHER_MS);
        s = await get();
        fresh = (s.requests ?? []).filter((r) => !answered.has(r.id));
        for (const r of fresh) answered.add(r.id);
        if (!fresh.length) continue;

        const signatures: { id: string; signedTransaction?: string; signature?: string }[] = [];
        const declined: string[] = [];
        if (!wallet) {
          await backend(await auth.getToken(), `/v1/signing/${started.sessionId}`, { signatures: [], declined: fresh.map((r) => r.id) });
          const short = auth.solAddress ? `${auth.solAddress.slice(0, 4)}…${auth.solAddress.slice(-4)}` : "your wallet";
          throw new ApiError(409, "wallet_not_connected", `Connect ${short} in your wallet app to sign, then try again. Nothing was sent.`);
        } else {
          onAsk?.(true);
          try {
            const txs = fresh.filter((r) => r.kind === "transaction");
            if (txs.length) {
              try {
                const inputs = txs.map((r) => ({ transaction: fromBase64(r.transaction!), wallet }));
                const out = txs.length === 1 ? [await signTransaction(inputs[0]!)] : await (signTransaction as (...i: typeof inputs) => Promise<{ signedTransaction: Uint8Array }[]>)(...inputs);
                txs.forEach((r, i) => signatures.push({ id: r.id, signedTransaction: toBase64(out[i]!.signedTransaction) }));
              } catch {
                declined.push(...txs.map((r) => r.id));
              }
            }
            for (const r of fresh.filter((x) => x.kind === "message")) {
              try {
                const { signature } = await signMessage({ message: new TextEncoder().encode(r.message!), wallet });
                signatures.push({ id: r.id, signature: toBase64(signature) });
              } catch {
                declined.push(r.id);
              }
            }
          } finally {
            onAsk?.(false);
          }
        }
        await backend(await auth.getToken(), `/v1/signing/${started.sessionId}`, { signatures, declined });
        s = await get();
      }
    },
    [auth, wallets, signTransaction, signMessage],
  );
}
