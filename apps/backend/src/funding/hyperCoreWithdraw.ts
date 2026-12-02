import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import type { EvmWalletSigner } from "../rails/RailAdapter.js";
import type { HlNetwork } from "../rails/hyperliquid/markets.js";
import { encodeSolanaAtaHook } from "./cctp/hookData.js";
import { associatedTokenAddress } from "./solanaAta.js";

/** CoreDepositWallet forwarding fee to Solana (read from calculateCrossChainWithdrawalFee, 2026-11-22). */
export const HYPERCORE_SOLANA_FORWARD_FEE_USDC = 0.5;

export interface SendToSolanaInput {
  amountUsd: number;
  solanaOwner: string;
  usdcMint: string;
  sourceDex: "spot" | "";
}

/**
 * HL `sendToEvmWithData` → CoreDepositWallet → CCTP (standard) → Circle forwards the mint on Solana.
 * destinationRecipient must be the owner's USDC ATA; the hook asks the forwarder to create it.
 */
export async function buildSendToSolanaParams(p: SendToSolanaInput) {
  if (!(p.amountUsd > HYPERCORE_SOLANA_FORWARD_FEE_USDC)) {
    throw new Error(`amount ${p.amountUsd} must exceed the ${HYPERCORE_SOLANA_FORWARD_FEE_USDC} USDC forwarding fee`);
  }
  const amount = String(Number(p.amountUsd.toFixed(6)));
  return {
    token: "USDC",
    amount,
    sourceDex: p.sourceDex,
    destinationRecipient: await associatedTokenAddress(p.solanaOwner, p.usdcMint),
    addressEncoding: "base58" as const,
    destinationChainId: 5,
    gasLimit: 200000,
    data: `0x${Buffer.from(encodeSolanaAtaHook(p.solanaOwner)).toString("hex")}`,
  };
}

/** Live only — callers must gate on ALLOW_LIVE_TRADING. Signed by the account owner (not an agent). */
export async function withdrawToSolana(signer: EvmWalletSigner, network: HlNetwork, p: SendToSolanaInput) {
  const client = new ExchangeClient({
    transport: new HttpTransport({ isTestnet: network === "testnet" }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    wallet: signer.wallet as any,
  });
  return client.sendToEvmWithData(await buildSendToSolanaParams(p));
}
