import { randomUUID } from "node:crypto";
import type { Address } from "viem";
import type { SettlementTarget, TypedDataSigner } from "./ads/adfi.js";
import type { VenueCampaign } from "./ads/campaign.js";
import { type SealedRecord, type UniverseManifest, type UnquotedReason, buildRecord, isBoundRail, seal, sign } from "./ads/decision.js";
import { type LegOrder, type Route, type SponsoredExecution, decideSlot } from "./ads/execution.js";
import type { Backend, LegQuote } from "./backend.js";
import { type Basket, type Rail, VENUE_MIN_USD, isYieldRail } from "./basket.js";
import type { Catalog } from "./catalog.js";
import { type Proposal, type ProposedLeg, compose, mapToProducts, pickPrediction, routeTo } from "./compose.js";
import { type Intent, type ReadyIntent, parseIntent, withDefaults } from "./intent.js";
import type { Model } from "./model.js";
import { type Searcher, research } from "./research.js";

/**
 * The harness that takes a user from one sentence to "Want me to buy it?":
 * take → sourced basket → amount and paper or live → quotes with the sponsored venue.
 */

export interface AgentDeps {
  model: Model;
  searcher: Searcher;
  catalog: Catalog;
}

/** What the conversation remembers between turns: the take as read so far. The client keeps it and sends it back. */
export interface TakeState {
  intent: Intent;
}

export interface Turn {
  kind: "proposal";
  proposal: Proposal;
  notes: string[];
}

/**
 * One line in, a basket out. Nothing is asked first: how much to put in and whether it is paper or live are
 * chosen on the basket screen, once the user has seen what they would own. Until then the basket carries the
 * safe defaults (a small amount, paper).
 */
export async function takeTurn(deps: AgentDeps, message: string, state?: TakeState): Promise<Turn> {
  const intent = await parseIntent(deps.model, message, state?.intent);
  const { intent: ready, clipped } = withDefaults(intent);
  const notes = clipped ? [`Baskets are capped at $${ready.amountUsd} for now.`] : [];
  return { kind: "proposal", proposal: await propose(deps, ready), notes };
}

export async function propose(deps: AgentDeps, intent: ReadyIntent): Promise<Proposal> {
  const { sourced, dropped, reading } = await research(deps, intent);
  const mapped = await mapToProducts(deps.catalog, sourced);
  // A take can be about an event with no company behind it, so this runs even when no link was sourced.
  const prediction = await pickPrediction(deps, intent, sourced).catch(() => undefined);
  const candidates = prediction ? [...mapped.legs, prediction] : mapped.legs;
  const proposal = compose(intent, candidates, [...dropped, ...mapped.dropped]);
  return reading ? { ...proposal, reading } : proposal;
}

// --- the quote screen: real prices, and the venue that sponsors each leg ---

export interface QuotedLeg {
  leg: ProposedLeg;
  quote?: NonNullable<LegQuote["quote"]>;
  /** Why the venue could not quote this leg. */
  error?: string;
  sponsored?: SponsoredExecution;
  /** The AdFi Decision Record for a sponsored leg: what we compared, what we took and why. The user keeps it. */
  decision?: SealedRecord;
}

/** What it takes to write Decision Records. Without it sponsored legs are still disclosed, just not recorded. */
export interface AdfiConfig {
  /** Our address as the AdFi publisher. It receives the publisher's share of a venue's fee. */
  publisher: Address;
  /** The venue list we publish; its hash goes in every record. */
  manifest: UniverseManifest;
  /** With a signer and the settlement contract, each record also carries our `Delivery` signature. */
  signer?: TypedDataSigner;
  target?: SettlementTarget;
  /** How long the user has to approve and the order to fill. Two minutes by default. */
  ttlMs?: number;
  /** The backend's limit-price buffer (its `maxSlippageBps`), which is what bounds a fill. */
  maxSlippageBps?: number;
  /** Our own fee per rail in basis points, when the backend adds one (a Hyperliquid builder fee). */
  publisherFeeBps?: Partial<Record<Rail, number>>;
}

export interface Quoted {
  /** The proposal as it will be executed: a sponsored leg may have moved to the sponsor's venue. */
  proposal: Proposal;
  legs: QuotedLeg[];
  totals: { notionalUsd: number; feeUsd: number; userPaybackUsd: number };
  warnings: string[];
}

export interface QuoteDeps {
  backend: Backend;
  campaigns: VenueCampaign[];
  /** Share of each venue fee paid back to the user. */
  userShareBps: number;
  now?: number;
  adfi?: AdfiConfig;
}

/**
 * Quotes the basket and every alternative venue for each leg, then lets at most one campaign per leg take the
 * order. A campaign only wins a route that costs the user no more than the best one quoted, so moving a leg to
 * its sponsor never makes the fill worse.
 *
 * With `deps.adfi` and the user's wallet address, each sponsored leg also gets a Decision Record, and its tag goes
 * on the basket leg so the backend can put it in the order.
 */
export async function quote(deps: QuoteDeps, token: string, proposal: Proposal, user?: Address): Promise<Quoted> {
  const { basket } = proposal;
  const usdOf = (leg: ProposedLeg) => basket.notionalUsd * leg.weight;

  // Variant k is the same basket with every leg moved to its k-th alternative, so each stays a valid basket.
  const depth = Math.max(0, ...proposal.legs.map((leg) => leg.alternatives.length));
  const variants: Basket[] = [];
  for (let k = 0; k < depth; k++) {
    variants.push({
      ...basket,
      legs: basket.legs.map((sent, i) => {
        const alt = alternative(proposal.legs[i], k);
        return alt ? { ...sent, productId: alt.productId, rail: alt.rail, assetClass: alt.assetClass } : sent;
      }),
    });
  }
  /** The k-th other venue for a leg, if the leg's size clears that venue's minimum. */
  function alternative(leg: ProposedLeg, k: number) {
    // A pool or a loop is the user's pick of venue, not one route among several.
    if (isYieldRail(leg.rail)) return undefined;
    const alt = leg.alternatives[k];
    return alt && usdOf(leg) >= VENUE_MIN_USD[alt.rail] ? alt : undefined;
  }
  const [primary, ...others] = await Promise.all([
    deps.backend.quote(token, basket),
    // An alternative that fails to quote just isn't a route; the basket itself must quote.
    ...variants.map((variant) => deps.backend.quote(token, variant).catch(() => undefined)),
  ]);

  let legsOut = proposal.legs;
  const tags = new Map<number, string>();
  const issuedAt = deps.now ?? Date.now();
  const quoted: QuotedLeg[] = await Promise.all(proposal.legs.map(async (leg, i) => {
    const own = primary.legs.find((q) => q.legId === leg.id);
    const routes: Route[] = [];
    if (leg.product && own?.quote) routes.push({ product: leg.product, quote: own.quote });
    others.forEach((other, k) => {
      const alt = alternative(leg, k);
      const q = other?.legs.find((x) => x.legId === leg.id);
      if (alt && q?.quote) routes.push({ product: alt, quote: q.quote });
    });
    // A prediction market has one venue; it can still be sponsored on the route it has.
    if (!leg.product && own?.quote) {
      routes.push({ product: predictionProduct(leg), quote: own.quote });
    }

    // No sponsor can move a pool or a loop to its venue: the venue is the position.
    if (isYieldRail(leg.rail)) return { leg, quote: own?.quote, error: own?.error };

    const order: LegOrder = {
      legId: leg.id,
      side: leg.side,
      assetClass: leg.assetClass,
      notionalUsd: usdOf(leg),
      routes,
    };
    const slot = decideSlot(order, deps.campaigns, { userShareBps: deps.userShareBps, now: deps.now });
    const { sponsored } = slot;
    if (!sponsored) return { leg, quote: own?.quote, error: own?.error };

    const routed = leg.product ? routeTo(leg, sponsored.route.product) : leg;
    // Pin the router to the sponsor's venue; otherwise it may fill the same product id on another venue.
    const moved = sponsored.venue ? { ...routed, venue: sponsored.venue } : routed;
    if (moved !== leg) legsOut = legsOut.map((l, j) => (j === i ? moved : l));

    let decision: SealedRecord | undefined;
    // Records need an AdFi binding for every route compared; Solana perps have none yet (the format lives in
    // Agentic-AdFi), so a leg that compared a perp is disclosed as sponsored but not recorded.
    const bindable = [...routes.map((r) => r.product), ...leg.alternatives].every((p) => isBoundRail(p.rail));
    if (deps.adfi && user && bindable) {
      const { adfi } = deps;
      // Venues that list this exposure but are not among the routes: too small for them, or they did not answer.
      const unquoted = leg.alternatives
        .filter((alt) => !routes.some((route) => route.product === alt))
        .map((alt) => ({ product: alt, reason: (usdOf(leg) < VENUE_MIN_USD[alt.rail] ? "below_minimum" : "venue_error") as UnquotedReason }));
      decision = seal(
        buildRecord({
          decisionId: `dec_${randomUUID()}`,
          publisher: adfi.publisher,
          user,
          issuedAt,
          ttlMs: adfi.ttlMs ?? 120_000,
          exposure: `${leg.assetClass}:${leg.product?.symbol ?? leg.productId}`,
          order,
          slot,
          defaultRoute: sponsored.route,
          manifest: adfi.manifest,
          unquoted,
          maxSlippageBps: adfi.maxSlippageBps ?? 50,
          publisherFeeBps: adfi.publisherFeeBps,
        }),
      );
      if (adfi.signer && adfi.target) decision = await sign(decision, adfi.signer, adfi.target);
      tags.set(i, decision.decision_tag);
    }
    return { leg: moved, quote: sponsored.route.quote, sponsored, decision };
  }));

  const final: Proposal = {
    ...proposal,
    legs: legsOut,
    basket: {
      ...basket,
      legs: basket.legs.map((sent, i) => {
        const { productId, rail, assetClass, venue } = legsOut[i];
        const decisionTag = tags.get(i);
        return { ...sent, productId, rail, assetClass, ...(venue ? { venue } : {}), ...(decisionTag ? { decisionTag } : {}) };
      }),
    },
  };
  return {
    proposal: final,
    legs: quoted,
    totals: {
      notionalUsd: basket.notionalUsd,
      feeUsd: quoted.reduce((sum, q) => sum + (q.quote?.feeUsd ?? 0), 0),
      userPaybackUsd: quoted.reduce((sum, q) => sum + (q.sponsored?.userPaybackUsd ?? 0), 0),
    },
    warnings: primary.warnings ?? [],
  };
}

function predictionProduct(leg: ProposedLeg): Route["product"] {
  return {
    rail: leg.rail,
    productId: leg.productId,
    assetClass: leg.assetClass,
    symbol: leg.productId,
    name: leg.productName,
    kind: "spot",
    shortable: false,
  };
}
