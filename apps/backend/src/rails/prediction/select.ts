import type { PredictionVenueName } from "../../domain/types.js";
import type { VenueQuote } from "./types.js";

export interface SponsorPolicy {
  sponsoredVenues: readonly PredictionVenueName[];
  /**
   * How much worse (in bps of the user's all-in cost per contract) a sponsored route may be than the best route and
   * still win. 0 = AGENTS.md "best execution before sponsorship": a sponsor wins only at equal or better cost.
   */
  maxSponsorPremiumBps: number;
}

/** All-in USD the user pays per contract received (fees included). Lower is better. */
export const costPerContract = (q: VenueQuote): number => (q.contracts > 0 ? q.usd / q.contracts : Number.POSITIVE_INFINITY);

/**
 * Picks the venue for the same market quoted on several executable venues. Deterministic: same quotes in, same
 * venue out. A sponsored venue wins only if its all-in cost is within the premium of the best route.
 */
export function selectRoute(quotes: readonly VenueQuote[], policy: SponsorPolicy): VenueQuote {
  if (quotes.length === 0) throw new Error("no executable route to choose from");
  const best = [...quotes].sort((a, b) => costPerContract(a) - costPerContract(b))[0]!;
  const limit = costPerContract(best) * (1 + policy.maxSponsorPremiumBps / 10_000);
  const sponsored = quotes
    .filter((q) => policy.sponsoredVenues.includes(q.venue) && costPerContract(q) <= limit + 1e-12)
    .sort((a, b) => costPerContract(a) - costPerContract(b))[0];
  return sponsored ?? best;
}
