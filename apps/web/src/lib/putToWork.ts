import { useEffect, useState } from "react";
import { backend } from "./api";
import type { HeldAs, Proposal, ProposedLeg } from "./types";

/**
 * Putting a stock to work instead of just holding it (practice money for now):
 * - loop: deposit it on Kamino Lend, borrow USDC, buy more and deposit that too (rail `loop`, productId = the stock).
 * - lp: put it in a Meteora pool next to another token, e.g. SPYx–QQQx (rail `lp`, productId = the pool).
 *
 * Done on this device, like the split: the leg keeps what it was (`held`) so "Just hold it" turns it back.
 * The backend's public `/v1/lp/pools` and `/v1/loop/markets` say what each stock can do.
 */

/** A Meteora pool holding the stock (`GET /v1/lp/pools`). */
export interface LpPool {
  address: string;
  name: string;
  pair: [string, string];
  pairMints: [string, string];
  tvlUsd: number;
  /** Fees a year over what is in the pool, from the last 24 hours. */
  feeApy: number;
  volume24hUsd: number;
  /** Both sides are tokenized stocks. */
  stockPair: boolean;
}

/** A Kamino market lending USDC against the stock (`GET /v1/loop/markets`), best first. */
export interface LoopMarket {
  market: string;
  name: string;
  token: string;
  maxLtv: number;
  maxLeverage: number;
  borrowApy: number;
  supplyApy: number;
  lendableUsd: number;
}

export const DEFAULT_LOOP_LEVERAGE = 2;
/** The backend's `LOOP_LTV_HEADROOM`: a loop starts at no more than 80% of the market's max loan-to-value. */
const LOOP_LTV_HEADROOM = 0.8;
/** The backend's `loopLeverage` with nothing asked: the most a loop on a market with this max LTV starts at. */
export const maxLoopLeverage = (maxLtv: number): number => {
  const cap = maxLtv * LOOP_LTV_HEADROOM;
  return cap > 0 && cap < 1 ? Math.floor((1 / (1 - cap)) * 20 + 1e-9) / 20 : 1;
};
/** Below this a loop adds too little over holding (the backend refuses it). */
export const MIN_LOOP_LEVERAGE = 1.1;

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A stock or token held as a Solana token, long: it can be looped or put in a pool. */
export const canPutToWork = (leg: ProposedLeg): boolean =>
  leg.rail === "spot" && leg.side === "long" && !leg.outcome && (leg.assetClass === "equity" || leg.assetClass === "crypto") && MINT.test(leg.productId);

export const lpPools = async (mint: string): Promise<LpPool[]> =>
  (await backend<{ pools: LpPool[] }>(null, `/v1/lp/pools?mint=${encodeURIComponent(mint)}&limit=6`)).pools ?? [];

export const loopMarkets = async (mint: string): Promise<LoopMarket[]> =>
  (await backend<{ markets: LoopMarket[] }>(null, `/v1/loop/markets?mint=${encodeURIComponent(mint)}`)).markets ?? [];

/** SPYx: Kamino lends against it, so a backend with loops answers for it. */
const PROBE_MINT = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
let probe: Promise<boolean> | null = null;

/**
 * Whether the backend this app talks to runs pools and loops. One that predates them answers the routes with an
 * error, and then the buttons stay hidden; asked once per page load.
 */
export function useYieldRails(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    probe ??= loopMarkets(PROBE_MINT).then(() => true, () => false);
    let live = true;
    probe.then((ok) => live && setReady(ok));
    return () => void (live = false);
  }, []);
  return ready;
}

const heldOf = (leg: ProposedLeg): HeldAs =>
  leg.held ?? { id: leg.id, rail: leg.rail, productId: leg.productId, productName: leg.productName, product: leg.product, venue: leg.venue, alternatives: leg.alternatives };

/** Replaces one leg in the proposal and its basket together, so what is quoted is what is shown. */
function replaceLeg(p: Proposal, legId: string, make: (leg: ProposedLeg) => ProposedLeg): Proposal {
  const leg = p.legs.find((l) => l.id === legId);
  if (!leg) return p;
  const next = make(leg);
  const basketLeg = (old: (typeof p.basket.legs)[number]) => {
    const b = { ...old, id: next.id, rail: next.rail, productId: next.productId, venue: next.venue, leverage: next.leverage };
    if (b.venue === undefined) delete b.venue;
    if (b.leverage === undefined) delete b.leverage;
    return b;
  };
  return {
    ...p,
    legs: p.legs.map((l) => (l.id === legId ? next : l)),
    basket: { ...p.basket, legs: p.basket.legs.map((l) => (l.id === legId ? basketLeg(l) : l)) },
  };
}

export function toLoop(p: Proposal, legId: string, leverage: number): Proposal {
  return replaceLeg(p, legId, (leg) => {
    const held = heldOf(leg);
    // A loop has one venue: no other routes for the agent to try.
    return { ...leg, rail: "loop", productId: held.productId, productName: held.productName, product: held.product, venue: "kamino-lend", leverage, alternatives: [], held };
  });
}

export function toLp(p: Proposal, legId: string, pool: LpPool): Proposal {
  return replaceLeg(p, legId, (leg) => {
    const held = heldOf(leg);
    const symbol = held.product?.symbol;
    const next: ProposedLeg = {
      ...leg,
      rail: "lp",
      productId: pool.address,
      productName: pool.name,
      // The stock's own picture and ticker stay; the venue is the pool's.
      product: held.product ? { ...held.product, rail: "lp", productId: pool.address, name: `${pool.name} pool (Meteora)`, venue: "meteora", ...(symbol ? { symbol } : {}) } : undefined,
      venue: "meteora",
      alternatives: [],
      held,
    };
    delete next.leverage;
    return next;
  });
}

/** Back to the plain holding the leg was made from. */
export function toHold(p: Proposal, legId: string): Proposal {
  return replaceLeg(p, legId, (leg) => {
    if (!leg.held) return leg;
    const next: ProposedLeg = { ...leg, ...leg.held };
    delete next.held;
    delete next.leverage;
    if (leg.held.venue === undefined) delete next.venue;
    return next;
  });
}
