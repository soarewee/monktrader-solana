import type { PredictionVenueName } from "../../domain/types.js";
import type { CloseResult, Signer } from "../RailAdapter.js";
import type { Fill, Position } from "../../domain/types.js";

export type Outcome = "yes" | "no";

/**
 * One market on one venue, as the router shows it to the agent. Prices are live best asks (USD per contract,
 * 0..1); `null` when the side has no asks. `matchKeys` group the same real-world market across venues — only
 * deterministic keys (a venue's declared source market, normalised title + close date), never a model's guess.
 */
export interface PredictionCandidate {
  venue: PredictionVenueName;
  marketId: string;
  title: string;
  /** Resolution criteria (plain text, ≤600 chars) — the agent quotes it as the leg's evidence. */
  rules: string;
  yesAsk: number | null;
  noAsk: number | null;
  /** Venue-reported depth/liquidity in USD (venue-specific; compare like for like only). */
  liquidityUsd: number;
  volume24hUsd: number;
  closesAt: string | null;
  url: string;
  matchKeys: string[];
  /** False for search-only venues (Opinion): never quoted for execution. */
  executable: boolean;
}

/** A venue's executable quote for spending `usd` (fees included) on one outcome. */
export interface VenueQuote {
  venue: PredictionVenueName;
  marketId: string;
  outcome: Outcome;
  usd: number;
  /** Average fill price excluding fees. */
  avgPrice: number;
  contracts: number;
  feeUsd: number;
  slippageBps: number;
  /** Venue-specific payload carried to build/submit (token id, exchange address, book snapshot...). */
  venueData?: unknown;
}

/** Live-execution context the router hands a venue: the owner's addresses and signers. */
export interface VenueExecContext {
  userId?: string;
  owner: { evm?: string; sol?: string };
  signers: Partial<Record<Signer["kind"], Signer>>;
}

/**
 * One prediction venue behind the router. Read methods are required; live methods exist only on executable venues.
 * Paper mode never calls `submit`.
 */
export interface PredictionVenue {
  readonly venue: PredictionVenueName;
  readonly executable: boolean;
  search(query: string, limit: number): Promise<PredictionCandidate[]>;
  quote(marketId: string, outcome: Outcome, usd: number): Promise<VenueQuote>;
  markPrice(marketId: string, outcome: Outcome): Promise<number>;
  submit?(quote: VenueQuote, ctx: VenueExecContext): Promise<Omit<Fill, "legId" | "rail" | "mode" | "at">>;
  positions?(owner: { evm?: string; sol?: string }): Promise<Position[]>;
  closeAll?(ctx: VenueExecContext): Promise<CloseResult[]>;
}
