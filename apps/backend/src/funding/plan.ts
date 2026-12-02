import type { ExecutableLeg, Quote } from "../domain/types.js";

export interface FundingPlan {
  need: { wallet: number };
  have: { wallet: number };
  /** USDC missing from the wallet to run the basket (0 when enough). */
  shortUsd: number;
}

/** Every Solana leg spends from the user's wallet: notional plus fees, with a buffer. */
export function planFunding(legs: ExecutableLeg[], quotes: Map<string, Pick<Quote, "feeUsd">>, walletUsdc: number, bufferPct = 0.02): FundingPlan {
  const need = legs.reduce((s, l) => s + l.notionalUsd + (quotes.get(l.id)?.feeUsd ?? 0), 0) * (1 + bufferPct);
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  return { need: { wallet: round(need) }, have: { wallet: round(walletUsdc) }, shortUsd: round(Math.max(0, need - walletUsdc)) };
}
