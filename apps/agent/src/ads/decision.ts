import { type Address, type Hex, keccak256, stringToHex } from "viem";
import type { AssetClass, Rail, Side } from "../basket.js";
import { type SettlementTarget, type TypedDataSigner, signDelivery } from "./adfi.js";
import { type DeclinedReason, type LegOrder, type Route, type SlotDecision, costBps } from "./execution.js";

/**
 * The AdFi v2 Decision Record for one basket leg, in the `order` domain: every venue we quoted for the leg and what
 * each would cost, which one we took, who sponsors it and what the user gets back, in one object the publisher signs.
 * Spec: Agentic-AdFi `docs/product/spec/adfi-v2-draft.md` §5. The order domain and the Hyperliquid binding are this
 * product's and are written down in `docs/adfi-order-domain.md`.
 *
 * The record holds the order and the quotes. The user's sentence and the theme are never in it.
 */

export const ADFI_VERSION = 2;
export const DOMAIN = "order";
/** Costs are compared to two decimals of a basis point, so a record hashes the same wherever it is rebuilt. */
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface DecisionRoute {
  binding: "hyperliquid" | "solana-jupiter" | "jupiter-prediction";
  /** CAIP-2 where one exists. Hyperliquid's order book is not an EVM chain, so it has its own name. */
  network: string;
  /** Within the binding: a HIP-3 dex ("xyz", "io"), "" for Hyperliquid's own book, "jupiter" for its router. */
  venue: string;
  product_id: string;
  kind: "perp" | "spot" | "prediction";
}

export interface Candidate {
  route: DecisionRoute;
  quote: {
    /** Mid price when quoted, the price slippage is measured from. */
    reference_price: string;
    expected_price: string;
    expected_size: string;
    /** What the venue charges on this order, in base units of `subject.amount.asset`. */
    venue_fee: string;
    /** What we charge the user on this route, same units. Counted in `cost_bps`. */
    publisher_fee: string;
    slippage_bps: number;
    /** Slippage plus both fees, in basis points of the order. */
    cost_bps: number;
    quoted_at: string;
    /** We read these ourselves; nobody else has signed them. */
    evidence: { kind: "self" };
  };
}

export type UnquotedReason = "not_listed" | "venue_error" | "below_minimum" | "no_short";

export interface DecisionRecord {
  adfi_version: typeof ADFI_VERSION;
  domain: typeof DOMAIN;
  decision_id: string;
  publisher: Address;
  user: Address;
  issued_at: string;
  expires_at: string;
  subject: {
    exposure: string;
    asset_class: AssetClass;
    side: Side;
    amount: { amount: string; asset: "USDC"; decimals: 6 };
  };
  /** Hash of the venue list we publish (`universeHash`). */
  universe: Hex;
  candidates: Candidate[];
  unquoted: { binding: string; network: string; venue: string; reason: UnquotedReason }[];
  floor_bps: number;
  chosen: number;
  /** Order domain: how far past the quoted average price the order's limit may sit. */
  max_slippage_bps: number;
  sponsored?: {
    campaign_id: string;
    advertiser: { name: string; id: string };
    expected_fee: string;
    user_share_bps: number;
    expected_user_amount: string;
    net_cost_bps: number;
    disclosure: string;
  };
  declined: { campaign_id: string; reason: DeclinedReason }[];
}

// --- the venues we can quote ---

export const HYPERLIQUID_NETWORK = "hyperliquid:mainnet";
export const SOLANA_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

export interface UniverseManifest {
  publisher: Address;
  domain: typeof DOMAIN;
  valid_from: string;
  venues: { binding: DecisionRoute["binding"]; network: string; venue: string }[];
}

/**
 * Every venue this app can get a quote from. Publishing it is what makes "we took the cheapest route" checkable:
 * each venue here must show up in a record, either with a quote or with the reason it has none.
 */
export function universeManifest(publisher: Address, validFrom: string, hip3Dexes: string[] = ["xyz", "io"]): UniverseManifest {
  return {
    publisher,
    domain: DOMAIN,
    valid_from: validFrom,
    venues: [
      ...["", ...hip3Dexes].map((venue) => ({ binding: "hyperliquid" as const, network: HYPERLIQUID_NETWORK, venue })),
      { binding: "solana-jupiter", network: SOLANA_NETWORK, venue: "jupiter" },
      { binding: "jupiter-prediction", network: SOLANA_NETWORK, venue: "jupiter" },
    ],
  };
}

export function universeHash(manifest: UniverseManifest): Hex {
  return keccak256(stringToHex(canonicalize(manifest)));
}

// The record format comes from the Agentic AdFi core: the backend's prediction router (rail "prediction") is not a
// binding there yet, so sponsored router legs need a format change in Agentic-AdFi first.
// Perps (Phoenix, Pacifica) have no AdFi binding yet; Decision Records stay off for the hackathon build.
const BINDING: Partial<Record<Rail, DecisionRoute["binding"]>> = {
  spot: "solana-jupiter",
  prediction: "jupiter-prediction",
};

/** Rails the AdFi record format can describe. */
export const isBoundRail = (rail: Rail): boolean => BINDING[rail] !== undefined;

export function routeOf(product: { rail: Rail; productId: string; kind: "perp" | "spot" }, assetClass: AssetClass): DecisionRoute {
  const binding = BINDING[product.rail];
  if (!binding) throw new Error(`rail ${product.rail} is not in the AdFi universe yet`);
  if (binding === "hyperliquid") {
    const dex = product.productId.includes(":") ? product.productId.split(":")[0] : "";
    return { binding, network: HYPERLIQUID_NETWORK, venue: dex, product_id: product.productId, kind: "perp" };
  }
  const kind = assetClass === "prediction" ? "prediction" : product.kind;
  return { binding, network: SOLANA_NETWORK, venue: "jupiter", product_id: product.productId, kind };
}

// --- building the record ---

const USDC_DECIMALS = 6;
const usdc = (usd: number) => BigInt(Math.round(usd * 10 ** USDC_DECIMALS)).toString();

export interface RecordInput {
  decisionId: string;
  publisher: Address;
  user: Address;
  /** Epoch ms. */
  issuedAt: number;
  /** How long the user has to approve and the order to fill. */
  ttlMs: number;
  /** What the leg is exposure to, e.g. "equity:NVDA". Never the user's words. */
  exposure: string;
  order: LegOrder;
  slot: SlotDecision;
  /** The route the order goes to when no campaign takes the leg. */
  defaultRoute: Route;
  manifest: UniverseManifest;
  /** Venues that list the exposure but gave no quote, and why. Venues not named here count as not listing it. */
  unquoted?: { product: { rail: Rail; productId: string; kind: "perp" | "spot" }; reason: UnquotedReason }[];
  maxSlippageBps: number;
  /** Our own fee per rail, in basis points of the order. It is inside the backend's fee; this says how much of it is ours. */
  publisherFeeBps?: Partial<Record<Rail, number>>;
}

export function buildRecord(input: RecordInput): DecisionRecord {
  const { order, slot } = input;
  const notional = order.notionalUsd;
  const candidates: Candidate[] = order.routes.map((route) => {
    const { quote, product } = route;
    const ours = Math.min(((input.publisherFeeBps?.[product.rail] ?? 0) / 10_000) * notional, quote.feeUsd);
    const slip = quote.slippageBps / 10_000;
    // Slippage is |average − mid| / mid, and a buy fills above mid while a sell fills below it.
    const reference = quote.expectedPrice / (order.side === "long" ? 1 + slip : 1 - slip);
    return {
      route: routeOf(product, order.assetClass),
      quote: {
        reference_price: reference.toPrecision(8),
        expected_price: String(quote.expectedPrice),
        expected_size: String(quote.expectedSize),
        venue_fee: usdc(quote.feeUsd - ours),
        publisher_fee: usdc(ours),
        slippage_bps: round2(quote.slippageBps),
        cost_bps: round2(costBps(route, notional)),
        quoted_at: new Date(quote.quotedAt ?? input.issuedAt).toISOString(),
        evidence: { kind: "self" },
      },
    };
  });

  const taken = slot.sponsored?.route ?? input.defaultRoute;
  const chosen = order.routes.indexOf(taken);
  if (chosen === -1) throw new Error("the route taken is not among the quoted routes");
  const floor = Math.min(...candidates.map((c) => c.quote.cost_bps));

  const quotedVenues = new Set(candidates.map((c) => venueKey(c.route)));
  const reasons = new Map((input.unquoted ?? []).map((u) => [venueKey(routeOf(u.product, order.assetClass)), u.reason]));
  const unquoted = input.manifest.venues
    .filter((venue) => !quotedVenues.has(venueKey(venue)))
    .map((venue) => ({ ...venue, reason: reasons.get(venueKey(venue)) ?? ("not_listed" as const) }));

  const record: DecisionRecord = {
    adfi_version: ADFI_VERSION,
    domain: DOMAIN,
    decision_id: input.decisionId,
    publisher: input.publisher,
    user: input.user,
    issued_at: new Date(input.issuedAt).toISOString(),
    expires_at: new Date(input.issuedAt + input.ttlMs).toISOString(),
    subject: {
      exposure: input.exposure,
      asset_class: order.assetClass,
      side: order.side,
      amount: { amount: usdc(notional), asset: "USDC", decimals: USDC_DECIMALS },
    },
    universe: universeHash(input.manifest),
    candidates,
    unquoted,
    floor_bps: floor,
    chosen,
    max_slippage_bps: input.maxSlippageBps,
    declined: slot.declined,
  };
  if (slot.sponsored) {
    const s = slot.sponsored;
    const userAmount = usdc(s.userPaybackUsd);
    record.sponsored = {
      campaign_id: s.campaign_id,
      advertiser: s.advertiser,
      expected_fee: usdc(s.feeUsd),
      user_share_bps: s.userShareBps,
      expected_user_amount: userAmount,
      net_cost_bps: netCostBps(candidates[chosen].quote.cost_bps, userAmount, record.subject.amount.amount),
      disclosure: s.disclosure,
    };
  }
  return record;
}

const venueKey = (v: { binding: string; network: string; venue: string }) => `${v.binding}|${v.network}|${v.venue}`;

/** What the chosen route costs the user once the sponsor's payback is counted (spec §3.4). */
export function netCostBps(costBps: number, userAmount: string, amount: string): number {
  return round2(costBps - (Number(userAmount) / Number(amount)) * 10_000);
}

// --- hashing and signing ---

export interface SealedRecord {
  record: DecisionRecord;
  /** keccak256 of the canonical JSON. */
  record_hash: Hex;
  /** Takes the place of v1's offer id, so the publisher's `Delivery` signature covers the whole record. */
  offer_id: string;
  /** First 16 bytes of the hash: what rides in the order (a Hyperliquid cloid is exactly this long). */
  decision_tag: Hex;
  /** EIP-712 `Delivery` over (offerId, user, userShareBps). Present when a signer and a settlement contract are set. */
  publisher_signature?: Hex;
}

export function seal(record: DecisionRecord): SealedRecord {
  const record_hash = keccak256(stringToHex(canonicalize(record)));
  return { record, record_hash, offer_id: `dr:${record_hash}`, decision_tag: `0x${record_hash.slice(2, 34)}` };
}

export async function sign(sealed: SealedRecord, publisher: TypedDataSigner, target: SettlementTarget): Promise<SealedRecord> {
  const { record, offer_id } = sealed;
  if (publisher.address.toLowerCase() !== record.publisher.toLowerCase()) throw new Error("signer is not the record's publisher");
  const publisher_signature = await signDelivery(publisher, target, {
    offer_id,
    user: record.user,
    user_share_bps: record.sponsored?.user_share_bps ?? 0,
  });
  return { ...sealed, publisher_signature };
}

/**
 * RFC 8785 canonical JSON: keys sorted by UTF-16 code units, no whitespace, numbers as ECMAScript prints them.
 * Two parties that hold the same record get the same bytes, so the same hash.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("a record cannot hold NaN or Infinity");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(",")}}`;
  }
  throw new Error(`cannot put a ${typeof value} in a record`);
}

// --- checking a record (spec §5.3) ---

export type RecordProblem =
  | "bad_record"
  | "non_equivalent_route"
  | "floor_mismatch"
  | "net_cost_mismatch"
  | "not_harmless"
  | "not_cheapest_unsponsored"
  | "missing_venue";

/**
 * The checks anyone can run on a record alone, in the order the spec gives them. Returns the first thing wrong,
 * or undefined. Whether the quotes were true, and whether the fill matches, are separate checks.
 */
export function checkRecord(record: DecisionRecord, manifest?: UniverseManifest): RecordProblem | undefined {
  const { candidates, chosen } = record;
  if (record.adfi_version !== ADFI_VERSION || record.domain !== DOMAIN) return "bad_record";
  if (!Number.isInteger(chosen) || !candidates[chosen]) return "bad_record";
  // Same exposure and side by construction; a short can only be compared across venues that can short.
  if (record.subject.side === "short" && candidates.some((c) => c.route.kind !== "perp")) return "non_equivalent_route";

  const floor = Math.min(...candidates.map((c) => c.quote.cost_bps));
  if (record.floor_bps !== floor) return "floor_mismatch";

  const cost = candidates[chosen].quote.cost_bps;
  if (record.sponsored) {
    const net = netCostBps(cost, record.sponsored.expected_user_amount, record.subject.amount.amount);
    if (record.sponsored.net_cost_bps !== net) return "net_cost_mismatch";
    if (net > floor) return "not_harmless";
  } else if (cost !== floor) {
    return "not_cheapest_unsponsored";
  }

  if (manifest) {
    if (record.universe !== universeHash(manifest)) return "missing_venue";
    const seen = new Set([...candidates.map((c) => venueKey(c.route)), ...record.unquoted.map(venueKey)]);
    if (manifest.venues.some((venue) => !seen.has(venueKey(venue)))) return "missing_venue";
  }
  return undefined;
}
