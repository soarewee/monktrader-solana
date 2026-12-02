import type { ExecutableLeg, Fill, Position, Quote, Rail, VenueId } from "../../domain/types.js";
import type { CloseResult, Signer } from "../RailAdapter.js";

/**
 * A venue's quote for one leg. `score` makes quotes for the same product comparable across venues; lower is better:
 * - perp/spot: effective USD per unit incl. fees and one-off costs (short perp: the negated net proceeds per unit)
 * - earn: −(net APY in bps)
 * - prediction: all-in USD per contract
 */
export interface VenueQuote extends Omit<Quote, "legId" | "rail" | "sponsored" | "alternatives" | "venue"> {
  venue: VenueId;
  score: number;
}

export interface VenueExecCtx {
  owner: string;
  signer: Signer;
}

/** One venue behind a category router. Paper mode never calls `submit` or `closeAll`. */
export interface Venue {
  readonly id: VenueId;
  readonly rail: Rail;
  readonly executable: boolean;
  /** Whether this venue serves the product (the category's product key). */
  lists(productId: string): Promise<boolean>;
  quote(leg: ExecutableLeg): Promise<VenueQuote>;
  /** What `submit` needs (e.g. unsigned base64 txs). Built the same way in paper and live. */
  buildTx(leg: ExecutableLeg, q: VenueQuote): Promise<unknown>;
  submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx): Promise<Omit<Fill, "legId" | "rail" | "mode" | "at">>;
  positions(owner: string): Promise<Position[]>;
  markPrice(leg: Pick<ExecutableLeg, "productId" | "outcome">): Promise<number>;
  closeAll?(ctx: VenueExecCtx, opts?: { onlyMints?: string[] }): Promise<CloseResult[]>;
  /** Prediction venues: market search for the catalog and the agent. */
  search?(query: string, limit: number): Promise<unknown[]>;
}
