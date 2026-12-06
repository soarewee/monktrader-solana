import { BasketSchema, type Basket, type ExecutableLeg } from "../domain/types.js";

/** Deterministic guardrails applied to every LLM-produced basket before any quote. */
export interface BasketLimits {
  maxNotionalUsd: number;
  /** Max weight for a single private/pre-IPO leg (PreStocks: thin liquidity, premium gaps). */
  maxPrivateLegWeight: number;
  /** Max combined weight of private legs. */
  maxPrivateTotalWeight: number;
  /** Tolerance for weights summing to 1. */
  weightSumTolerance: number;
}

export const DEFAULT_LIMITS: BasketLimits = {
  maxNotionalUsd: 1_000,
  maxPrivateLegWeight: 0.1,
  maxPrivateTotalWeight: 0.2,
  weightSumTolerance: 0.001,
};

/**
 * Practice money moves no funds, so a practice basket can be far larger. Quotes still walk the real order book,
 * so a leg too big for a thin market is refused at quote time rather than filled at a price nobody could get.
 */
export const PAPER_LIMITS: BasketLimits = { ...DEFAULT_LIMITS, maxNotionalUsd: 100_000 };

export class BasketValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`basket rejected: ${issues.join("; ")}`);
    this.name = "BasketValidationError";
  }
}

export interface ValidatedBasket {
  basket: Basket;
  legs: ExecutableLeg[];
  warnings: string[];
}

export function validateBasket(input: unknown, limits: BasketLimits = DEFAULT_LIMITS): ValidatedBasket {
  const parsed = BasketSchema.safeParse(input);
  if (!parsed.success) {
    throw new BasketValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const basket = parsed.data;
  const issues: string[] = [];
  const warnings: string[] = [];

  if (basket.notionalUsd > limits.maxNotionalUsd) {
    issues.push(`notional ${basket.notionalUsd} exceeds max ${limits.maxNotionalUsd}`);
  }

  const ids = new Set<string>();
  for (const leg of basket.legs) {
    if (ids.has(leg.id)) issues.push(`duplicate leg id ${leg.id}`);
    ids.add(leg.id);
  }

  const sum = basket.legs.reduce((s, l) => s + l.weight, 0);
  if (Math.abs(sum - 1) > limits.weightSumTolerance) {
    issues.push(`weights sum to ${sum.toFixed(4)}, expected 1`);
  }

  const privateLegs = basket.legs.filter((l) => l.assetClass === "private");
  for (const leg of privateLegs) {
    if (leg.weight > limits.maxPrivateLegWeight) {
      issues.push(`private leg ${leg.id} weight ${leg.weight} exceeds ${limits.maxPrivateLegWeight}`);
    }
    warnings.push(
      `${leg.entity}: pre-IPO token — thin liquidity, may trade at a premium, issuer may not recognize the transfer`,
    );
  }
  const privateTotal = privateLegs.reduce((s, l) => s + l.weight, 0);
  if (privateTotal > limits.maxPrivateTotalWeight) {
    issues.push(`private legs total ${privateTotal} exceeds ${limits.maxPrivateTotalWeight}`);
  }

  if (issues.length) throw new BasketValidationError(issues);

  const legs = basket.legs.map((l) => ({ ...l, notionalUsd: round2(basket.notionalUsd * l.weight) }));
  return { basket, legs, warnings };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
