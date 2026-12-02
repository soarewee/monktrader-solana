/**
 * The parts of the Agentic AdFi core this app needs: the offer object, campaign terms, the publisher's
 * `Delivery` signature and the fee math. Copied from `packages/sdk` of soarewee/Agentic-AdFi on 2026-11-25;
 * that repo is the source of truth for the format, so change it there first and copy again.
 */
import {
  type Address,
  type Hex,
  type LocalAccount,
  type TypedDataDomain,
  isAddressEqual,
  keccak256,
  recoverTypedDataAddress,
  stringToHex,
} from "viem";

/** Amounts are base-unit integer strings (e.g. USDC 6 decimals: "2000" = $0.002). */
export interface PriceHint {
  amount: string;
  asset: string;
  /** CAIP-2 network id. */
  network: string;
}

export interface Deal {
  kind: "coupon" | "discount";
  description: string;
  code?: string;
  discount_bps?: number;
}

/** An ad as it comes from the advertiser's campaign. */
export interface CampaignOffer {
  sponsored: true;
  /** Human-readable disclosure; it must stay with the offer wherever it is shown. */
  disclosure: string;
  /** Unique per delivery; a fill is paid for once per offer id. */
  offer_id: string;
  campaign_id: string;
  advertiser: { name: string; id: string };
  title: string;
  description?: string;
  /** What is advertised. For us: the venue product, as `<rail>:<productId>`. */
  resource: string;
  deal?: Deal;
  price_hint?: PriceHint;
  context_match?: string[];
  expires_at: string;
  /** AdFi signature over the fields above. */
  signature: string;
}

/** The offer as delivered to the user. */
export interface SponsoredOffer extends CampaignOffer {
  /** Wallet of the publisher that delivered the offer (Monktrader). */
  publisher: string;
  /** User wallet that receives its share. */
  user: string;
  /** Share of the fee paid back to the user, in basis points (3000 = 30%). */
  user_share_bps: number;
  /** Publisher signature over offer_id, user and user_share_bps. */
  publisher_signature: string;
}

/** On-chain campaign terms that bound each payout. */
export interface CampaignTerms {
  campaign_id: string;
  /** Base units of `asset` per conversion. */
  reward_per_conversion: string;
  /** Fee cap as a share of the purchase amount (1000 = 10%). */
  max_fee_bps: number;
  asset: string;
  network: string;
  /** Only purchases paid to it count as conversions. */
  pay_to: string;
  expires_at: string;
}

export const EIP712_DOMAIN = { name: "AgenticAdFi", version: "1" } as const;

export const DELIVERY_TYPES = {
  Delivery: [
    { name: "offerId", type: "bytes32" },
    { name: "user", type: "address" },
    { name: "userShareBps", type: "uint16" },
  ],
} as const;

/** Anything that can sign EIP-712 typed data, e.g. viem's `privateKeyToAccount(...)`. */
export type TypedDataSigner = Pick<LocalAccount, "address" | "signTypedData">;

/** Where the settlement contract (AdFiSettlement) lives. */
export interface SettlementTarget {
  chainId: number;
  contract: Address;
}

/** On-chain form of a string id (`campaign_id`, `offer_id`). */
export function idHash(id: string): Hex {
  return keccak256(stringToHex(id));
}

export function settlementDomain({ chainId, contract }: SettlementTarget): TypedDataDomain {
  return { ...EIP712_DOMAIN, chainId, verifyingContract: contract };
}

/** What the publisher promises when it delivers an offer: this user gets this share. */
export interface Delivery {
  offer_id: string;
  user: Address;
  user_share_bps: number;
}

function deliveryMessage(d: Delivery) {
  assertShare(d.user_share_bps);
  return { offerId: idHash(d.offer_id), user: d.user, userShareBps: d.user_share_bps };
}

export function signDelivery(publisher: TypedDataSigner, target: SettlementTarget, delivery: Delivery): Promise<Hex> {
  return publisher.signTypedData({
    domain: settlementDomain(target),
    types: DELIVERY_TYPES,
    primaryType: "Delivery",
    message: deliveryMessage(delivery),
  });
}

export async function verifyDelivery(
  target: SettlementTarget,
  delivery: Delivery,
  publisher: Address,
  signature: Hex,
): Promise<boolean> {
  const signer = await recoverTypedDataAddress({
    domain: settlementDomain(target),
    types: DELIVERY_TYPES,
    primaryType: "Delivery",
    message: deliveryMessage(delivery),
    signature,
  }).catch(() => undefined);
  return signer !== undefined && isAddressEqual(signer, publisher);
}

const BPS = 10_000n;

/** fee = min(reward, amount × max_fee_bps / 10000), rounded down like the contract. */
export function feeFor(rewardPerConversion: bigint, maxFeeBps: number, amount: bigint): bigint {
  const cap = (amount * BigInt(maxFeeBps)) / BPS;
  return rewardPerConversion < cap ? rewardPerConversion : cap;
}

/** How the contract splits a fee. */
export function splitFee(fee: bigint, userShareBps: number): { user: bigint; publisher: bigint } {
  assertShare(userShareBps);
  const user = (fee * BigInt(userShareBps)) / BPS;
  return { user, publisher: fee - user };
}

function assertShare(bps: number): void {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new Error(`user_share_bps must be 0–10000, got ${bps}`);
}
