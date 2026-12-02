import type { CampaignTerms } from "./adfi.js";
import type { AssetClass, Rail, Side, Venue } from "../basket.js";

/**
 * A venue's campaign: the venue is the advertiser, Monktrader the publisher, a fill on the venue the conversion.
 * `terms` are the on-chain terms of `AdFiSettlement.createCampaign`, so what we promise a user here is what the
 * contract pays: fee = min(reward_per_conversion, fill amount × max_fee_bps).
 */
export interface VenueCampaign {
  terms: CampaignTerms;
  advertiser: { name: string; id: string };
  /** The venue the campaign pays for fills on. */
  rail: Rail;
  /**
   * The venue inside the rail's router. Required on every rail but prediction: perp, spot and earn route across
   * several venues that share product ids (Phoenix and Pacifica both list "SOL"), so a campaign without a venue
   * could be shown as paying for a fill that lands elsewhere.
   */
  venue?: Venue;
  /** What the venue wants to pay for. Missing fields mean "any". */
  target?: { assetClasses?: AssetClass[]; productIds?: string[]; sides?: Side[] };
  /** Deposit left in the contract, base units of `terms.asset`. A campaign that can't pay is not shown. */
  budget: string;
  /** Decimals of `terms.asset`; USDC has 6. */
  decimals?: number;
  title: string;
  /** The venue's own disclosure line. We always add who pays and what the user gets back. */
  disclosure?: string;
  /** AdFi's signature over the campaign ad (`CampaignOffer.signature`). */
  signature: string;
}

export function decimalsOf(campaign: VenueCampaign): number {
  return campaign.decimals ?? 6;
}

export function toBaseUnits(usd: number, decimals: number): bigint {
  return BigInt(Math.round(usd * 10 ** decimals));
}

export function toUsd(amount: bigint, decimals: number): number {
  return Number(amount) / 10 ** decimals;
}

/** Is this campaign allowed to pay for this order at all? Price is checked separately, against the floor. */
export function targets(
  campaign: VenueCampaign,
  order: { rail: Rail; productId: string; assetClass: AssetClass; side: Side },
  now: number,
): boolean {
  if (campaign.rail !== order.rail || Date.parse(campaign.terms.expires_at) <= now) return false;
  if (campaign.rail !== "prediction" && !campaign.venue) return false;
  const { assetClasses, productIds, sides } = campaign.target ?? {};
  if (assetClasses && !assetClasses.includes(order.assetClass)) return false;
  if (productIds && !productIds.includes(order.productId)) return false;
  if (sides && !sides.includes(order.side)) return false;
  return true;
}
