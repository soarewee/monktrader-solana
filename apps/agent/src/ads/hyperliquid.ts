import { type Hex, encodeAbiParameters, keccak256 } from "viem";
import { type DecisionRecord, type SealedRecord, HYPERLIQUID_NETWORK } from "./decision.js";

/**
 * The Hyperliquid binding of AdFi v2: given a Decision Record and the order it produced, checks from Hyperliquid's
 * public data that the fill carries the record's tag, is the order the record describes, happened inside the
 * record's window, and did not cost the user more than the record allowed. `docs/adfi-order-domain.md` §3.
 *
 * This is what an attester runs before it signs a conversion. It lives here because the binding is this product's;
 * anyone holding the record and the order id can run it too.
 */

/** A fill as Hyperliquid's info endpoint returns it. `cloid` is in live responses but not in the documented type. */
export interface HlFill {
  coin: string;
  px: string;
  sz: string;
  /** "B" is a buy, "A" a sell. */
  side: "B" | "A";
  time: number;
  hash: string;
  oid: number;
  fee: string;
  feeToken?: string;
  builderFee?: string;
  cloid?: string;
}

/** POSTs a body to `https://api.hyperliquid.xyz/info` and returns the JSON. */
export type HlInfo = (body: Record<string, unknown>) => Promise<unknown>;

export function hyperliquidInfo(url = "https://api.hyperliquid.xyz/info", fetchFn: typeof fetch = fetch): HlInfo {
  return async (body) => {
    const res = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`hyperliquid info answered ${res.status}`);
    return res.json();
  };
}

export interface HlOutcome {
  network: typeof HYPERLIQUID_NETWORK;
  /** The Hyperliquid account the order filled under. Must be the record's `user`. */
  user: string;
  oid: number;
}

/** The AdFi v2 rejection codes this binding can raise. */
export type FillProblem =
  | "wrong_user"
  | "binding_mismatch"
  | "outcome_not_found"
  | "tag_mismatch"
  | "wrong_subject"
  | "outside_window"
  | "worse_than_quoted";

export type FillCheck =
  | { ok: false; problem: FillProblem; detail: string }
  | {
      ok: true;
      /** Filled notional in USDC base units: the `amount` of the conversion. */
      amount: string;
      /** `settlementTx` of the conversion: one per (transaction, order). */
      settlementTx: Hex;
      hash: string;
      realizedCostBps: number;
      fills: number;
    };

/** How long after `expires_at` we still look for fills, to allow for clock differences. They are still rejected. */
const LOOKAHEAD_MS = 60_000;

export async function checkHyperliquidFill(sealed: SealedRecord, outcome: HlOutcome, info: HlInfo): Promise<FillCheck> {
  const { record, decision_tag } = sealed;
  const fail = (problem: FillProblem, detail: string): FillCheck => ({ ok: false, problem, detail });
  const chosen = record.candidates[record.chosen];
  if (chosen.route.binding !== "hyperliquid" || outcome.network !== chosen.route.network) {
    return fail("binding_mismatch", `the record's route is ${chosen.route.binding} on ${chosen.route.network}`);
  }
  if (outcome.user.toLowerCase() !== record.user.toLowerCase()) return fail("wrong_user", "the order is not under the record's user");

  const issued = Date.parse(record.issued_at);
  const expires = Date.parse(record.expires_at);
  const all = (await info({ type: "userFillsByTime", user: outcome.user, startTime: issued - LOOKAHEAD_MS, endTime: expires + LOOKAHEAD_MS })) as HlFill[];
  const fills = (Array.isArray(all) ? all : []).filter((fill) => fill.oid === outcome.oid);
  if (fills.length === 0) return fail("outcome_not_found", `no fill for order ${outcome.oid} around the record's window`);

  // The tag is the order's client order id. Fills usually carry it; when they do not, ask for the order by that id.
  const onFill = fills[0].cloid;
  if (onFill !== undefined) {
    if (onFill.toLowerCase() !== decision_tag.toLowerCase()) return fail("tag_mismatch", `the order carries ${onFill}`);
  } else {
    const status = (await info({ type: "orderStatus", user: outcome.user, oid: decision_tag })) as { order?: { order?: { oid?: number } } };
    if (status?.order?.order?.oid !== outcome.oid) return fail("tag_mismatch", "no order with the record's tag under this user");
  }

  const wantSide = record.subject.side === "long" ? "B" : "A";
  if (fills.some((fill) => fill.coin !== chosen.route.product_id || fill.side !== wantSide)) {
    return fail("wrong_subject", `expected ${wantSide} ${chosen.route.product_id}`);
  }
  if (fills.some((fill) => fill.time < issued || fill.time > expires)) {
    return fail("outside_window", "a fill is outside the record's window");
  }

  const size = fills.reduce((sum, fill) => sum + Number(fill.sz), 0);
  const notional = fills.reduce((sum, fill) => sum + Number(fill.px) * Number(fill.sz), 0);
  // `fee` already includes the builder fee, so this is everything the user paid on top of the price.
  const fees = fills.reduce((sum, fill) => sum + Number(fill.fee), 0);
  const realizedCostBps = realizedCost(record, notional / size, fees, notional);
  const allowed = chosen.quote.cost_bps + record.max_slippage_bps;
  if (realizedCostBps > allowed) {
    return fail("worse_than_quoted", `filled at ${realizedCostBps.toFixed(2)} bp all in, the record allows ${allowed.toFixed(2)}`);
  }

  const hash = fills[0].hash;
  return {
    ok: true,
    amount: BigInt(Math.round(notional * 1e6)).toString(),
    settlementTx: settlementTx(hash as Hex, outcome.oid),
    hash,
    realizedCostBps,
    fills: fills.length,
  };
}

/** All-in cost of the fill against the record's reference price, in basis points of the filled notional. */
export function realizedCost(record: DecisionRecord, avgPrice: number, feesUsd: number, notionalUsd: number): number {
  const reference = Number(record.candidates[record.chosen].quote.reference_price);
  const sign = record.subject.side === "long" ? 1 : -1;
  const slippage = (sign * (avgPrice - reference)) / reference;
  return (slippage + feesUsd / notionalUsd) * 10_000;
}

/** One action can hold several orders, so the transaction hash alone does not name a conversion. */
export function settlementTx(hash: Hex, oid: number): Hex {
  return keccak256(
    encodeAbiParameters([{ type: "string" }, { type: "bytes32" }, { type: "uint256" }], [HYPERLIQUID_NETWORK, hash, BigInt(oid)]),
  );
}
