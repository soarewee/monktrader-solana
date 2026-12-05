import type { BasketLeg, Proposal } from "./types";

/**
 * How a basket's money is split between its positions, changed by the user on the basket screen.
 *
 * The agent starts every basket at equal weights. Here one position is set to a share and the others shrink or
 * grow in proportion, so the total stays 100% without the user doing sums. Weights are kept in hundredths of a
 * percent, the grain the agent rounds to (apps/agent/src/compose.ts), and always add up to exactly 1.
 */

const UNITS = 10_000;
/** No position goes under 1%: a leg that small rarely clears a venue minimum, and removing it is the clearer move. */
export const MIN_WEIGHT = 0.01;
/** The backend's caps on pre-IPO legs (apps/agent/src/basket.ts): each one, and all of them together. */
const PRIVATE_LEG_MAX = 0.1;
const PRIVATE_TOTAL_MAX = 0.2;

type Leg = Pick<BasketLeg, "assetClass" | "weight">;

/** The most each position may take. Pre-IPO positions share their cap evenly, so no order of edits can break it. */
export function maxWeights(legs: Leg[]): number[] {
  const privates = legs.filter((l) => l.assetClass === "private").length;
  const privateMax = privates ? Math.floor(Math.min(PRIVATE_LEG_MAX, PRIVATE_TOTAL_MAX / privates) * UNITS) / UNITS : 0;
  const room = 1 - MIN_WEIGHT * (legs.length - 1);
  return legs.map((l) => (l.assetClass === "private" ? Math.min(privateMax, room) : room));
}

/** The range position `i` can be set to while every other position stays inside its own bounds. */
export function weightRange(legs: Leg[], i: number): { min: number; max: number } {
  const max = maxWeights(legs);
  const othersMax = max.reduce((s, m, k) => (k === i ? s : s + m), 0);
  return { min: Math.max(MIN_WEIGHT, round(1 - othersMax)), max: max[i] };
}

/**
 * Sets position `i` to `weight` and scales the others in proportion to fill the rest. A position that would pass
 * its cap or fall under the floor is held there and the remainder is shared among the ones still free.
 */
export function setWeight(legs: Leg[], i: number, weight: number): number[] {
  if (legs.length < 2) return legs.map(() => 1);
  const max = maxWeights(legs);
  const range = weightRange(legs, i);
  const target = Math.min(range.max, Math.max(range.min, weight));
  const out = legs.map((l) => l.weight);
  out[i] = target;
  let free = legs.map((_, k) => k).filter((k) => k !== i);
  let left = 1 - target;
  while (free.length) {
    const sum = free.reduce((s, k) => s + legs[k].weight, 0);
    const share = new Map(free.map((k) => [k, sum > 0 ? (legs[k].weight / sum) * left : left / free.length]));
    const held = free.filter((k) => share.get(k)! > max[k] || share.get(k)! < MIN_WEIGHT);
    if (held.length === 0) {
      for (const k of free) out[k] = share.get(k)!;
      break;
    }
    for (const k of held) {
      out[k] = share.get(k)! > max[k] ? max[k] : MIN_WEIGHT;
      left -= out[k];
    }
    free = free.filter((k) => !held.includes(k));
  }
  return exact(out, i);
}

/** Equal weights, with pre-IPO positions held to their cap and the rest sharing what is left. */
export function splitEvenly(legs: Leg[]): number[] {
  if (legs.length < 2) return legs.map(() => 1);
  const max = maxWeights(legs);
  const capped = legs.map((_, k) => max[k] < 1 / legs.length);
  const cappedTotal = legs.reduce((s, _, k) => (capped[k] ? s + max[k] : s), 0);
  const others = capped.filter((c) => !c).length;
  return exact(legs.map((_, k) => (capped[k] ? max[k] : (1 - cappedTotal) / others)));
}

export const isEvenSplit = (legs: Leg[]) => splitEvenly(legs).every((w, k) => Math.abs(w - legs[k].weight) < 0.0002);

/** The same proposal with new weights, in both places a weight lives: the legs the user reads and the basket that is sent. */
export function withWeights(proposal: Proposal, weights: number[]): Proposal {
  const byId = new Map(proposal.legs.map((l, k) => [l.id, weights[k]]));
  return {
    ...proposal,
    legs: proposal.legs.map((l, k) => ({ ...l, weight: weights[k] })),
    basket: { ...proposal.basket, legs: proposal.basket.legs.map((l) => ({ ...l, weight: byId.get(l.id) ?? l.weight })) },
  };
}

const round = (w: number) => Math.round(w * UNITS) / UNITS;

/** Rounds to 0.01% so the weights add up to exactly 1. `keep` is the position the user just set: it is not nudged. */
function exact(weights: number[], keep = -1): number[] {
  const units = weights.map((w) => Math.floor(w * UNITS + 1e-6));
  let left = UNITS - units.reduce((s, u) => s + u, 0);
  const byLoss = weights
    .map((w, k) => ({ k, lost: w * UNITS - units[k] }))
    .filter(({ k }) => k !== keep)
    .sort((a, b) => b.lost - a.lost || a.k - b.k);
  for (let n = 0; left > 0 && byLoss.length; n++, left--) units[byLoss[n % byLoss.length].k] += 1;
  return units.map((u) => u / UNITS);
}
