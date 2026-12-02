import type { VenueId } from "../../domain/types.js";

export interface SponsorPolicy {
  sponsoredVenues: readonly VenueId[];
  /**
   * How much worse (bps of the best score's magnitude) a sponsored venue may be and still win. 0 = AGENTS.md "best
   * execution before sponsorship": a sponsor wins only at an equal or better score.
   */
  maxSponsorPremiumBps: number;
}

/**
 * Picks the venue among quotes for the same product. Deterministic: same quotes in, same venue out; ties go to the
 * earlier quote. A sponsored venue wins only within the premium of the best score.
 */
export function selectRoute<T extends { venue: VenueId; score: number }>(quotes: readonly T[], policy: SponsorPolicy): T {
  if (quotes.length === 0) throw new Error("no executable route to choose from");
  const best = quotes.reduce((a, b) => (b.score < a.score ? b : a));
  const limit = best.score + (Math.abs(best.score) * policy.maxSponsorPremiumBps) / 10_000;
  const sponsored = quotes
    .filter((q) => policy.sponsoredVenues.includes(q.venue) && q.score <= limit + 1e-12)
    .reduce<T | undefined>((a, b) => (!a || b.score < a.score ? b : a), undefined);
  return sponsored ?? best;
}
