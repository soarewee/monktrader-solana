import type { ExecutableLeg, Quote, Rail } from "../domain/types.js";

export type Venue = "hypercore" | "solana";
export type VenueAmounts = Record<Venue, number>;

export const railFunding = (rail: Rail): Venue => (rail === "hyperliquid" ? "hypercore" : "solana");

/**
 * USDC each venue needs to execute the legs. HL perps need margin (notional × marginRatio);
 * Solana legs spend the full notional. Fees and a buffer on top.
 */
export function requiredByVenue(
  legs: ExecutableLeg[],
  quotes: Map<string, Pick<Quote, "feeUsd">>,
  opts: { hlMarginRatio: number; bufferPct: number } = { hlMarginRatio: 1, bufferPct: 0.02 },
): VenueAmounts {
  const need: VenueAmounts = { hypercore: 0, solana: 0 };
  for (const l of legs) {
    const v = railFunding(l.rail);
    const base = v === "hypercore" ? l.notionalUsd * opts.hlMarginRatio : l.notionalUsd;
    need[v] += base + (quotes.get(l.id)?.feeUsd ?? 0);
  }
  return { hypercore: need.hypercore * (1 + opts.bufferPct), solana: need.solana * (1 + opts.bufferPct) };
}

export type RebalanceStep =
  | { direction: "solana->hypercore" | "hypercore->solana"; amountUsd: number; feeUsd: number; reason: string }
  | { skip: true; reason: string };

export interface TransferFees {
  /** CCTP fast + forwarding (from Iris). */
  toHyperCoreUsd: number;
  /** CoreDepositWallet forwarding fee to Solana. */
  toSolanaUsd: number;
  minTransferUsd: number;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Pre-split balances across venues; only top up the short side from the surplus side
 * (CLAUDE.md: don't round-trip per basket). Never plans a transfer below the minimum.
 */
export function planRebalance(need: VenueAmounts, have: VenueAmounts, fees: TransferFees): RebalanceStep[] {
  const shortHc = Math.max(0, need.hypercore - have.hypercore);
  const shortSol = Math.max(0, need.solana - have.solana);
  if (shortHc === 0 && shortSol === 0) return [];
  if (shortHc > 0 && shortSol > 0) return [{ skip: true, reason: "insufficient total funds: both venues short" }];

  const toHc = shortHc > 0;
  const shortfall = toHc ? shortHc : shortSol;
  const fee = toHc ? fees.toHyperCoreUsd : fees.toSolanaUsd;
  const from: keyof VenueAmounts = toHc ? "solana" : "hypercore";
  const surplus = have[from] - need[from];

  if (shortfall < fees.minTransferUsd) {
    return [{ skip: true, reason: `shortfall $${shortfall.toFixed(2)} below minimum transfer $${fees.minTransferUsd}` }];
  }
  if (surplus < shortfall + fee) {
    return [{ skip: true, reason: `insufficient total funds: ${from} surplus $${surplus.toFixed(2)} < $${(shortfall + fee).toFixed(2)}` }];
  }
  return [
    {
      direction: toHc ? "solana->hypercore" : "hypercore->solana",
      amountUsd: round6(shortfall + fee),
      feeUsd: fee,
      reason: `${toHc ? "hypercore" : "solana"} short $${shortfall.toFixed(2)}`,
    },
  ];
}
