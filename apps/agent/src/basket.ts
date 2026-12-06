/**
 * The basket format the finance backend takes (`POST /v1/baskets/quote|paper|approve`).
 * The source of truth is `apps/backend/src/domain/types.ts` and `apps/backend/src/engine/validate.ts`;
 * `test/contract.test.ts` runs the backend's own validator over the baskets this app builds.
 */

/**
 * The backend's category rails; each is a router that picks the best venue for the product. `lp` (a Meteora pool,
 * productId = the pool) and `loop` (a Kamino Lend loop, productId = the stock) are made by the user on the web app
 * from a stock leg, never proposed here; the backend runs them on practice money only for now.
 */
export type Rail = "perp" | "spot" | "earn" | "prediction" | "lp" | "loop";
/** Venues the backend routes to. A leg may pin one; usually the router picks. */
export type Venue = "jupiter" | "raydium" | "phoenix" | "pacifica" | "jupiter-lend" | "kamino" | "meteora" | "kamino-lend";
/** A leg that puts a stock to work (pool or loop): it has one venue, and no other side or route. */
export const isYieldRail = (rail: Rail): boolean => rail === "lp" || rail === "loop";
/** Venue of a prediction market (Jupiter is the only one on Solana). */
export type PredictionVenue = "jupiter";
export const isPredictionRail = (rail: Rail): boolean => rail === "prediction";
/** "private" is pre-IPO exposure: the backend caps it per leg and in total, and attaches a warning. */
export type AssetClass = "equity" | "private" | "crypto" | "commodity" | "fx" | "rates" | "prediction";
export type Side = "long" | "short";
export type Outcome = "yes" | "no";

export interface BasketLeg {
  id: string;
  /** Human name of what the leg is exposed to, e.g. "Tesla". The listing's own name when we have one. */
  entity: string;
  /** What the research called it, when that differs from the listing's name ("Google" for "Alphabet (Google)"). */
  askedAs?: string;
  /** perp: canonical underlying ("SOL", "NVDA", "GOLD"); spot: Solana mint; prediction: Jupiter market id ("POLY-1339767"). */
  productId: string;
  rail: Rail;
  assetClass: AssetClass;
  side: Side;
  /** Prediction legs only: which outcome is bought. They are always `side: "long"`. */
  outcome?: Outcome;
  /** Pins a venue; usually omitted so the backend's router picks the best one. */
  venue?: Venue;
  /** Loop legs only: exposure over the money put in (the backend lowers it to what the market allows). */
  leverage?: number;
  /** Share of `notionalUsd`, 0–1. Weights add up to 1. */
  weight: number;
  /** Where the link between the take and this leg comes from. We send source URLs. */
  sources: string[];
  /**
   * First 16 bytes of the leg's AdFi Decision Record hash. The backend puts it in the order as the client order id,
   * so the fill points back at the record that explains why it went to this venue.
   */
  decisionTag?: string;
}

export interface Basket {
  id: string;
  notionalUsd: number;
  legs: BasketLeg[];
}

/** Smallest order each venue takes, in USD. */
export const VENUE_MIN_USD: Record<Rail, number> = {
  // Pacifica's minimum order is $10; Phoenix rounds to whole lots.
  perp: 10,
  // Jupiter Prediction's minimum.
  prediction: 5,
  spot: 1,
  earn: 1,
  lp: 1,
  loop: 1,
};

/** Backend MVP cap per basket. */
export const MAX_NOTIONAL_USD = 1000;
/** Practice money moves no funds, so a practice basket can be far larger (the backend's PAPER_LIMITS). */
export const MAX_PAPER_NOTIONAL_USD = 100_000;
export const maxNotionalUsd = (mode: "paper" | "live" | null | undefined): number => (mode === "live" ? MAX_NOTIONAL_USD : MAX_PAPER_NOTIONAL_USD);
/** Pre-IPO legs are thin and trade at a premium: at most this much each, and this much together. */
export const PRIVATE_LEG_MAX_WEIGHT = 0.1;
export const PRIVATE_TOTAL_MAX_WEIGHT = 0.2;

const WEIGHT_TOLERANCE = 1e-6;

/** Returns what the backend or a venue would reject, in words a person can act on. Empty means sendable. */
export function checkBasket(basket: Basket): string[] {
  const problems: string[] = [];
  // The basket does not say whether it is practice or real money: the backend holds a live one to the lower cap.
  if (!(basket.notionalUsd > 0) || basket.notionalUsd > MAX_PAPER_NOTIONAL_USD) {
    problems.push(`amount must be between $1 and $${MAX_PAPER_NOTIONAL_USD}, got ${basket.notionalUsd}`);
  }
  if (basket.legs.length === 0) problems.push("basket has no legs");

  const total = basket.legs.reduce((sum, leg) => sum + leg.weight, 0);
  if (basket.legs.length > 0 && Math.abs(total - 1) > WEIGHT_TOLERANCE) {
    problems.push(`weights add up to ${total.toFixed(4)}, not 1`);
  }

  const privateLegs = basket.legs.filter((leg) => leg.assetClass === "private");
  for (const leg of privateLegs) {
    if (leg.weight > PRIVATE_LEG_MAX_WEIGHT + WEIGHT_TOLERANCE) {
      problems.push(`${leg.id}: a pre-IPO leg can be at most ${PRIVATE_LEG_MAX_WEIGHT * 100}% of the basket`);
    }
  }
  if (privateLegs.reduce((sum, leg) => sum + leg.weight, 0) > PRIVATE_TOTAL_MAX_WEIGHT + WEIGHT_TOLERANCE) {
    problems.push(`pre-IPO legs can be at most ${PRIVATE_TOTAL_MAX_WEIGHT * 100}% of the basket together`);
  }

  const ids = new Set<string>();
  for (const leg of basket.legs) {
    if (ids.has(leg.id)) problems.push(`duplicate leg id ${leg.id}`);
    ids.add(leg.id);
    if (!(leg.weight > 0)) problems.push(`${leg.id}: weight must be above 0`);
    if (leg.sources.length === 0) problems.push(`${leg.id}: no source`);
    if (isPredictionRail(leg.rail)) {
      if (!leg.outcome) problems.push(`${leg.id}: prediction leg needs an outcome`);
      if (leg.side !== "long") problems.push(`${leg.id}: prediction legs buy an outcome, so side is "long"`);
    } else if (leg.outcome) {
      problems.push(`${leg.id}: only prediction legs have an outcome`);
    }
    if (leg.side === "short" && leg.rail !== "perp") {
      problems.push(`${leg.id}: only a perp can be shorted`);
    }
    const usd = basket.notionalUsd * leg.weight;
    if (usd < VENUE_MIN_USD[leg.rail]) {
      problems.push(`${leg.id}: $${usd.toFixed(2)} is under the ${leg.rail} minimum of $${VENUE_MIN_USD[leg.rail]}`);
    }
  }
  return problems;
}
