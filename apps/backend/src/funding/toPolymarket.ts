import type { SolanaTxSigner } from "../rails/RailAdapter.js";
import { CCTP } from "./cctp/constants.js";
import { computeMaxFee, type CctpFees } from "./cctp/iris.js";
import { buildSolanaToEvmTx } from "./cctp/solanaBurn.js";
import { feePayerSignature, isPreBroadcastFailure, type SolanaSender } from "./transfers.js";

/** Polymarket's bridge ignores deposits under $2; keep headroom for the CCTP fees taken on the way. */
const BRIDGE_MIN_USD = 2;
const LAND_POLL_MS = 2_000;
const LAND_TRIES = 30;
const FORWARD_TRIES = 45;

export interface FundPolymarketDeps {
  /** The user's Polymarket bridge EVM deposit address for their Deposit Wallet (POST bridge.polymarket.com/deposit). */
  bridgeAddress(depositWallet: string): Promise<string>;
  fees(): Promise<CctpFees>;
  sender: SolanaSender;
  /** The user's Solana server signer, with its guard pinned to exactly these CCTP EVM recipients. */
  signerFor(evmRecipients: { domain: number; recipient: string }[]): SolanaTxSigner;
  /** Iris status by Solana signature; complete = Circle minted on Polygon (forwarded). */
  transferStatus(signature: string): Promise<{ complete: boolean }>;
  sleep?: (ms: number) => Promise<void>;
  /** Tx id of a signed tx (fee payer's signature); known before sending. Injected in tests. */
  signatureOf?: (signedTxBase64: string) => string;
}

export interface FundPolymarketResult {
  status: "done" | "pending" | "failed";
  signature?: string;
  bridgeAddress: string;
  /** USDC expected at the bridge after CCTP fees (Polymarket credits it as pUSD to the Deposit Wallet). */
  expectedUsd: number;
  reason?: string;
}

/**
 * Funds a user's Polymarket Deposit Wallet from their Solana USDC: a server-signed CCTP burn to Polygon whose mint
 * recipient is the user's own Polymarket bridge address (Circle's Forwarding Service mints; the bridge converts to pUSD).
 * The signer's guard only allows that exact recipient, so the server can't route the burn anywhere else.
 */
export async function fundPolymarket(
  p: { owner: string; depositWallet: string; amountUsd: number },
  deps: FundPolymarketDeps,
): Promise<FundPolymarketResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const bridgeAddress = await deps.bridgeAddress(p.depositWallet);
  const amount = BigInt(Math.floor(p.amountUsd * 1e6));
  const maxFee = computeMaxFee(amount, await deps.fees());
  const expectedUsd = Number(amount - maxFee) / 1e6;
  if (expectedUsd < BRIDGE_MIN_USD + 0.5) throw new Error(`amount too small: $${expectedUsd.toFixed(2)} would arrive, under the bridge minimum of $${BRIDGE_MIN_USD} plus headroom`);

  const bh = await deps.sender.latestBlockhash();
  const { txBase64 } = await buildSolanaToEvmTx({ owner: p.owner, amount, maxFee, destinationDomain: CCTP.domains.polygon, recipient: bridgeAddress }, bh);
  const signer = deps.signerFor([{ domain: CCTP.domains.polygon, recipient: bridgeAddress }]);
  const signed = await signer.signBase64(txBase64);
  // From here on the burn may be on chain. Only a send the RPC rejected before broadcasting may throw (= refused);
  // anything else comes back as pending with the signature, so the user checks it instead of paying twice.
  const expected = (deps.signatureOf ?? ((s: string) => feePayerSignature(s, p.owner)))(signed);
  const pending = (signature: string, reason: string): FundPolymarketResult => ({ status: "pending", signature, bridgeAddress, expectedUsd, reason });
  let signature: string;
  try {
    signature = await deps.sender.send(signed);
  } catch (e) {
    if (isPreBroadcastFailure(e)) throw e;
    return pending(expected, `send outcome unknown (${e instanceof Error ? e.message : String(e)}) — check the signature before retrying`);
  }

  try {
    let landed: "confirmed" | "failed" | "pending" = "pending";
    for (let i = 0; i < LAND_TRIES && landed === "pending"; i++) {
      landed = await deps.sender.status(signature);
      if (landed === "pending") await sleep(LAND_POLL_MS);
    }
    if (landed === "failed") return { status: "failed", signature, bridgeAddress, expectedUsd, reason: "burn transaction failed on Solana" };
    if (landed === "pending") return pending(signature, "burn not confirmed yet — check the signature before retrying");

    for (let i = 0; i < FORWARD_TRIES; i++) {
      if ((await deps.transferStatus(signature)).complete) return { status: "done", signature, bridgeAddress, expectedUsd };
      await sleep(LAND_POLL_MS);
    }
    return pending(signature, "burn confirmed; Circle hasn't minted on Polygon yet");
  } catch (e) {
    return pending(signature, `status check failed (${e instanceof Error ? e.message : String(e)}) — check the signature before retrying`);
  }
}
