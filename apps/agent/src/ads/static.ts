import type { AssetClass } from "../basket.js";

/**
 * The static slot under the chat (moyed's 11/18 draft, p. 8): it sells attention, not order flow, so it is priced
 * per thousand impressions with a generalized second-price auction. Charging for impressions at all is still an
 * open decision; the principle so far is that ad money follows confirmed fills.
 *
 * Targeting sees the asset classes in the user's basket and nothing else: no sentence, no names, no amounts.
 */
export interface SlotBid {
  advertiser: { name: string; id: string };
  /** Most the advertiser pays per thousand impressions. */
  cpmUsd: number;
  /** Baskets it wants to appear under. Missing means any. */
  assetClasses?: AssetClass[];
  title: string;
  url: string;
}

export interface Placement {
  sponsored: true;
  advertiser: { name: string; id: string };
  disclosure: string;
  title: string;
  url: string;
  /** What the advertiser is charged: the next bid down, or the reserve for the last slot. */
  cpmUsd: number;
}

export function rankStaticSlots(
  bids: SlotBid[],
  context: { assetClasses: AssetClass[] },
  options: { slots?: number; reserveCpmUsd?: number } = {},
): Placement[] {
  const reserve = options.reserveCpmUsd ?? 0;
  const eligible = bids
    .filter((bid) => bid.cpmUsd >= reserve && bid.cpmUsd > 0)
    .filter((bid) => !bid.assetClasses || bid.assetClasses.some((c) => context.assetClasses.includes(c)))
    .sort((a, b) => b.cpmUsd - a.cpmUsd || a.advertiser.id.localeCompare(b.advertiser.id));
  return eligible.slice(0, options.slots ?? 1).map((bid, i) => ({
    sponsored: true,
    advertiser: bid.advertiser,
    disclosure: `Sponsored by ${bid.advertiser.name}.`,
    title: bid.title,
    url: bid.url,
    cpmUsd: eligible[i + 1]?.cpmUsd ?? reserve,
  }));
}
