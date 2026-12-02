import { feeFor, splitFee } from "./adfi.js";
import type { LegQuote } from "../backend.js";
import type { AssetClass, Side, Venue } from "../basket.js";
import type { Product } from "../catalog.js";
import { type VenueCampaign, decimalsOf, targets, toBaseUnits, toUsd } from "./campaign.js";

/**
 * The sponsored execution slot: which venue gets a basket leg's order, and what it pays for it.
 *
 * What the ad side sees is an order (product, side, size, quotes), never the user's sentence or the basket's theme.
 * Rules that do not bend (docs/product/candidates/monktrader.md §4):
 * - best-execution floor: a sponsor whose route costs the user more than the best route we observed is out,
 *   and a payback does not buy its way back in
 * - at most one sponsor per leg, and it is the one that leaves the user best off, not the one that pays us most
 * - the result always says `sponsored: true`, who pays, and what the user gets back
 */

/** One way to execute a leg: a product on a venue and the backend's quote for it at the leg's size. */
export interface Route {
  product: Product;
  quote: NonNullable<LegQuote["quote"]>;
}

export interface LegOrder {
  legId: string;
  side: Side;
  assetClass: AssetClass;
  notionalUsd: number;
  /** Every venue that lists this exposure in this direction, each with a quote. */
  routes: Route[];
}

/** What a route costs the user, all in: slippage plus venue fee, in basis points of the order. */
export function costBps(route: Route, notionalUsd: number): number {
  return route.quote.slippageBps + (route.quote.feeUsd / notionalUsd) * 10_000;
}

export interface SponsoredExecution {
  legId: string;
  sponsored: true;
  advertiser: { name: string; id: string };
  campaign_id: string;
  /** The venue the campaign pays for; the leg is pinned to it so the router fills there. */
  venue?: Venue;
  /** Goes on the quote screen next to the leg, in the text the user (and any model) reads. */
  disclosure: string;
  route: Route;
  /** The best route on another venue, shown beside the sponsored one so the user can compare. */
  comparison?: Route;
  costBps: number;
  /** Cost of the best route observed across all venues; the sponsor had to match or beat it. */
  floorBps: number;
  /** What the venue pays on a confirmed fill, and how it splits. */
  feeUsd: number;
  userPaybackUsd: number;
  publisherUsd: number;
  userShareBps: number;
}

export interface SlotOptions {
  /** Share of the venue's fee that goes back to the user. */
  userShareBps: number;
  /** How far above the floor a sponsor may be. Zero by default: no worse than the best observed route. */
  toleranceBps?: number;
  now?: number;
}

/** Why a campaign that wanted this leg did not get it. The reasons are the AdFi v2 record's (`declined[].reason`). */
export type DeclinedReason = "not_harmless" | "insufficient_budget" | "expired" | "lower_user_value";

export interface SlotDecision {
  sponsored?: SponsoredExecution;
  /** Campaigns whose target matched the leg but that do not sponsor it, each with the reason. */
  declined: { campaign_id: string; reason: DeclinedReason }[];
}

/** Phase 1 (form B on a basket leg): campaigns have fixed terms, one of them may take the leg. */
export function selectSponsored(
  order: LegOrder,
  campaigns: VenueCampaign[],
  options: SlotOptions,
): SponsoredExecution | undefined {
  return decideSlot(order, campaigns, options).sponsored;
}

/** The same choice as `selectSponsored`, with what happened to every campaign that wanted the leg. */
export function decideSlot(order: LegOrder, campaigns: VenueCampaign[], options: SlotOptions): SlotDecision {
  if (order.routes.length === 0) return { declined: [] };
  const now = options.now ?? Date.now();
  const floorBps = Math.min(...order.routes.map((route) => costBps(route, order.notionalUsd)));

  let best: (SponsoredExecution & { value: number }) | undefined;
  const turnedAway = new Map<string, DeclinedReason>();
  const passed = new Set<string>();
  for (const campaign of campaigns) {
    const { reward_per_conversion, max_fee_bps, campaign_id, expires_at } = campaign.terms;
    for (const route of order.routes) {
      const { rail, productId } = route.product;
      // Checked as if it had not expired, so an expired campaign that wanted the leg is recorded as such.
      if (!targets(campaign, { rail, productId, assetClass: order.assetClass, side: order.side }, Number.NEGATIVE_INFINITY)) continue;
      if (Date.parse(expires_at) <= now) {
        turnedAway.set(campaign_id, "expired");
        continue;
      }
      const cost = costBps(route, order.notionalUsd);
      if (cost > floorBps + (options.toleranceBps ?? 0)) {
        if (!turnedAway.has(campaign_id)) turnedAway.set(campaign_id, "not_harmless");
        continue;
      }

      const decimals = decimalsOf(campaign);
      const fee = feeFor(BigInt(reward_per_conversion), max_fee_bps, toBaseUnits(order.notionalUsd, decimals));
      if (fee === 0n) continue;
      if (fee > BigInt(campaign.budget)) {
        turnedAway.set(campaign_id, "insufficient_budget");
        continue;
      }
      passed.add(campaign_id);
      const split = splitFee(fee, options.userShareBps);
      const userPaybackUsd = toUsd(split.user, decimals);

      // What the user ends up with: payback minus what the route costs them.
      const value = userPaybackUsd - (cost / 10_000) * order.notionalUsd;
      const better =
        !best || value > best.value || (value === best.value && campaign_id.localeCompare(best.campaign_id) < 0);
      if (!better) continue;
      best = {
        legId: order.legId,
        sponsored: true,
        advertiser: campaign.advertiser,
        ...(campaign.venue ? { venue: campaign.venue } : {}),
        campaign_id,
        disclosure: disclose(campaign, userPaybackUsd),
        route,
        comparison: bestElsewhere(order, route),
        costBps: cost,
        floorBps,
        feeUsd: toUsd(fee, decimals),
        userPaybackUsd,
        publisherUsd: toUsd(split.publisher, decimals),
        userShareBps: options.userShareBps,
        value,
      };
    }
  }

  const declined: SlotDecision["declined"] = [];
  for (const id of passed) if (id !== best?.campaign_id) declined.push({ campaign_id: id, reason: "lower_user_value" });
  for (const [id, reason] of turnedAway) if (!passed.has(id)) declined.push({ campaign_id: id, reason });
  declined.sort((a, b) => a.campaign_id.localeCompare(b.campaign_id));
  if (!best) return { declined };
  const { value: _value, ...sponsored } = best;
  return { sponsored, declined };
}

function bestElsewhere(order: LegOrder, chosen: Route): Route | undefined {
  return order.routes
    .filter((route) => route.product.rail !== chosen.product.rail)
    .sort((a, b) => costBps(a, order.notionalUsd) - costBps(b, order.notionalUsd))[0];
}

function disclose(campaign: VenueCampaign, userPaybackUsd: number): string {
  const own = campaign.disclosure ? ` ${campaign.disclosure}` : "";
  return (
    `Sponsored: ${campaign.advertiser.name} pays Monktrader when this order fills on its venue. ` +
    `You get $${userPaybackUsd.toFixed(2)} of that back.${own}`
  );
}

// --- phase 2: order-flow auction (form C on a basket leg) ---

/**
 * A venue's bid for one leg: what it pays per fill and the worst all-in cost it guarantees the user.
 * These are the rules of moyed's 11/18 draft (p. 8). The team has not confirmed them, and the settlement
 * contract cannot pay a per-fill price yet: a campaign's fee terms are fixed when it is created.
 */
export interface Bid {
  campaign: VenueCampaign;
  /** The bidder's product for this leg. */
  product: Product;
  /** What the venue pays, in basis points of the fill. */
  rebateBps: number;
  /** All-in cost to the user the venue guarantees, in basis points. The winner is held to it. */
  guaranteedCostBps: number;
}

export interface AuctionResult {
  legId: string;
  sponsored: true;
  winner: Bid;
  /** What the winner pays: just enough to beat the runner-up, never more than it bid. */
  clearingRebateBps: number;
  floorBps: number;
  feeUsd: number;
  userPaybackUsd: number;
  publisherUsd: number;
  /** Bids that were turned away and why, for the venue's report. */
  rejected: { campaign_id: string; reason: "not_targeted" | "below_reserve" | "above_floor" | "no_deposit" | "outbid" }[];
}

export function runAuction(
  order: LegOrder,
  bids: Bid[],
  options: SlotOptions & { reserveBps?: number },
): AuctionResult | undefined {
  if (order.routes.length === 0) return undefined;
  const now = options.now ?? Date.now();
  const reserve = options.reserveBps ?? 0;
  const floorBps = Math.min(...order.routes.map((route) => costBps(route, order.notionalUsd)));
  const rejected: AuctionResult["rejected"] = [];

  const scored: { bid: Bid; improvement: number; score: number }[] = [];
  for (const bid of bids) {
    const { campaign, product } = bid;
    const reject = (reason: AuctionResult["rejected"][number]["reason"]) =>
      rejected.push({ campaign_id: campaign.terms.campaign_id, reason });
    const order_ = { rail: product.rail, productId: product.productId, assetClass: order.assetClass, side: order.side };
    if (!targets(campaign, order_, now)) {
      reject("not_targeted");
    } else if (bid.rebateBps < reserve) {
      reject("below_reserve");
    } else if (bid.guaranteedCostBps > floorBps + (options.toleranceBps ?? 0)) {
      reject("above_floor");
    } else if (toBaseUnits((order.notionalUsd * bid.rebateBps) / 10_000, decimalsOf(campaign)) > BigInt(campaign.budget)) {
      // Only venues whose deposit covers their own bid may bid.
      reject("no_deposit");
    } else {
      const improvement = floorBps - bid.guaranteedCostBps;
      scored.push({ bid, improvement, score: improvement + bid.rebateBps });
    }
  }
  if (scored.length === 0) return undefined;

  scored.sort(
    (a, b) => b.score - a.score || a.bid.campaign.terms.campaign_id.localeCompare(b.bid.campaign.terms.campaign_id),
  );
  const [first, second] = scored;
  for (const loser of scored.slice(1)) rejected.push({ campaign_id: loser.bid.campaign.terms.campaign_id, reason: "outbid" });
  // Second price: the rebate at which the winner's score would equal the runner-up's.
  const needed = second ? second.score - first.improvement : reserve;
  const clearingRebateBps = Math.min(first.bid.rebateBps, Math.max(reserve, needed));

  const decimals = decimalsOf(first.bid.campaign);
  const fee = toBaseUnits((order.notionalUsd * clearingRebateBps) / 10_000, decimals);
  const split = splitFee(fee, options.userShareBps);
  return {
    legId: order.legId,
    sponsored: true,
    winner: first.bid,
    clearingRebateBps,
    floorBps,
    feeUsd: toUsd(fee, decimals),
    userPaybackUsd: toUsd(split.user, decimals),
    publisherUsd: toUsd(split.publisher, decimals),
    rejected,
  };
}
