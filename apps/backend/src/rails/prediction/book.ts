import { QuoteRejected } from "../errors.js";

export interface Level {
  price: number;
  size: number;
}

export interface Walk {
  contracts: number;
  /** Average price excluding fees. */
  avgPrice: number;
  feeUsd: number;
  /** Worst price touched, for slippage. */
  worstPrice: number;
}

/**
 * Buys outcome contracts with a USD budget that includes fees, walking asks best-first. `feePerContract(p)` is the
 * venue's taker fee per contract at price p. Throws QuoteRejected if the book is too thin for the budget.
 */
export function walkAsks(asksBestFirst: readonly Level[], usd: number, feePerContract: (price: number) => number): Walk {
  let remaining = usd;
  let contracts = 0;
  let gross = 0;
  let fee = 0;
  let worst = 0;
  for (const { price, size } of asksBestFirst) {
    if (!(price > 0 && price < 1) || !(size > 0)) continue;
    const unit = price + feePerContract(price);
    const take = Math.min(size, remaining / unit);
    if (take <= 0) break;
    contracts += take;
    gross += take * price;
    fee += take * feePerContract(price);
    remaining -= take * unit;
    worst = price;
    if (remaining <= 1e-9) break;
  }
  if (remaining > 1e-6 || contracts === 0) {
    throw new QuoteRejected(`insufficient depth: $${(usd - remaining).toFixed(2)} of $${usd.toFixed(2)} fillable`);
  }
  return { contracts, avgPrice: gross / contracts, feeUsd: fee, worstPrice: worst };
}

export const slippageBps = (best: number, avg: number): number => (best > 0 ? Math.max(0, ((avg - best) / best) * 10_000) : 0);

/** Normalised title key used to match the same question across venues (deterministic, no model). */
export const titleKey = (title: string): string =>
  `t:${title.toLowerCase().replace(/[^a-z0-9$%. ]+/g, " ").replace(/\s+/g, " ").trim()}`;

/** Strips HTML and trims resolution text for the agent. */
export const plainRules = (text: string | undefined | null): string =>
  (text ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);
