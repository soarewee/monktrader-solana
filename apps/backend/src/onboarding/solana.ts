/**
 * First-time setup on Solana: the user accepts Monktrader's terms, delegates our server signer on their embedded Solana wallet, then holds enough
 * USDC to trade and SOL for fees. Per-venue setup (e.g. a perp venue account) happens inside the order flow.
 */
export type SolanaStage = "needs_terms" | "needs_signer" | "needs_funding" | "ready";

export const MIN_SOL = 0.01;
export const MIN_USDC = 1;

/** `terms` defaults to accepted for callers that don't track terms. */
export function solanaStage(s: { terms?: boolean; delegated: boolean; usdc: number; sol: number }): SolanaStage {
  if (s.terms === false) return "needs_terms";
  if (!s.delegated) return "needs_signer";
  if (s.usdc + 1e-9 < MIN_USDC || s.sol + 1e-12 < MIN_SOL) return "needs_funding";
  return "ready";
}
