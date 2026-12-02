import { randomUUID } from "node:crypto";
import { type SettlementTarget, type SponsoredOffer, type TypedDataSigner, signDelivery } from "./adfi.js";
import type { Address } from "viem";
import type { VenueCampaign } from "./campaign.js";
import type { SponsoredExecution } from "./execution.js";

/**
 * Turns a sponsored slot into the AdFi offer object, with the publisher's `Delivery` signature that
 * `AdFiSettlement.settle` checks: this user, this offer, this share. One offer id per leg per quote,
 * so a fill can be paid for once.
 *
 * `resource` names the venue product, not an x402 URL: an on-chain fill has no attribution format yet
 * (docs/product/proposal.md §4), so how the fill carries `offer_id` back to the attester is still open.
 */
export async function toSponsoredOffer(
  publisher: TypedDataSigner,
  target: SettlementTarget,
  user: Address,
  slot: SponsoredExecution,
  campaign: VenueCampaign,
): Promise<SponsoredOffer> {
  if (campaign.terms.campaign_id !== slot.campaign_id) throw new Error("slot and campaign don't match");
  const offer_id = `ofr_${randomUUID()}`;
  const user_share_bps = slot.userShareBps;
  return {
    sponsored: true,
    disclosure: slot.disclosure,
    offer_id,
    campaign_id: slot.campaign_id,
    advertiser: slot.advertiser,
    title: campaign.title,
    resource: `${slot.route.product.rail}:${slot.route.product.productId}`,
    expires_at: campaign.terms.expires_at,
    signature: campaign.signature,
    publisher: publisher.address,
    user,
    user_share_bps,
    publisher_signature: await signDelivery(publisher, target, { offer_id, user, user_share_bps }),
  };
}
