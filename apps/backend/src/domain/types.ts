/**
 * Cross-team contracts (see CLAUDE.md "첫 주에 합의할 스키마").
 *
 * - BasketLeg: owned by agent eng + venue/ads. Draft here so the backend can build;
 *   the shape is validated at runtime because it comes from an LLM.
 * - Quote: owned by finance backend (this repo).
 *
 * Everything an LLM produces is parsed with these schemas before the engine touches it.
 */
import { z } from "zod";

export const RailSchema = z.enum(["hyperliquid", "jupiter-swap", "jupiter-prediction", "prediction"]);
export type Rail = z.infer<typeof RailSchema>;

/** Prediction venues the router knows. Opinion is search/compare only (never executed). */
export const PredictionVenueSchema = z.enum(["polymarket", "limitless", "opinion"]);
export type PredictionVenueName = z.infer<typeof PredictionVenueSchema>;

/** Both prediction rails take an outcome; `prediction` (the router) also names the venue. */
export const isPredictionRail = (rail: Rail): boolean => rail === "jupiter-prediction" || rail === "prediction";

export const SideSchema = z.enum(["long", "short"]);
export type Side = z.infer<typeof SideSchema>;

export const AssetClassSchema = z.enum([
  "crypto",
  "equity",
  "private", // pre-IPO / PreStocks SPV — capped weight + warning required
  "commodity",
  "fx", // a currency against the US dollar (HIP-3 perp)
  "rates", // a Treasury yield (HIP-3 perp on the yield itself)
  "prediction",
]);
export type AssetClass = z.infer<typeof AssetClassSchema>;

export const ExecutionModeSchema = z.enum(["paper", "live"]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

/** One leg of an LLM-generated basket. Structured data only — no signing authority. */
export const BasketLegSchema = z
  .object({
    id: z.string().min(1),
    entity: z.string().min(1), // human label, e.g. "Tesla"
    /**
     * Product ID from the product catalog / venue lookup. Never a hardcoded mint.
     * HL: coin name ("BTC", "xyz:NVDA"). Jupiter swap: mint address. Prediction: market id.
     */
    productId: z.string().min(1),
    rail: RailSchema,
    assetClass: AssetClassSchema,
    side: SideSchema,
    /** Fraction of the basket notional, (0, 1]. */
    weight: z.number().positive().max(1),
    /** Prediction markets only: which outcome to buy. */
    outcome: z.enum(["yes", "no"]).optional(),
    /** `prediction` rail only: the venue the agent picked; `productId` is that venue's market id. */
    venue: PredictionVenueSchema.optional(),
    sources: z.array(z.string()).default([]),
    /**
     * First 16 bytes of the leg's AdFi Decision Record hash, set by the agent on sponsored legs. Rails that have a
     * slot for it carry it in the order (Hyperliquid: the client order id), so the fill points back at the record.
     */
    decisionTag: z
      .string()
      .regex(/^0x[0-9a-f]{32}$/)
      .optional(),
  })
  .superRefine((leg, ctx) => {
    if (isPredictionRail(leg.rail) && !leg.outcome) {
      ctx.addIssue({ code: "custom", message: "prediction leg requires outcome", path: ["outcome"] });
    }
    if (!isPredictionRail(leg.rail) && leg.outcome) {
      ctx.addIssue({ code: "custom", message: "outcome only valid on prediction legs", path: ["outcome"] });
    }
    if (leg.rail === "prediction" && !leg.venue) {
      ctx.addIssue({ code: "custom", message: "prediction leg requires venue", path: ["venue"] });
    }
    if (leg.rail !== "prediction" && leg.venue) {
      ctx.addIssue({ code: "custom", message: "venue only valid on prediction-rail legs", path: ["venue"] });
    }
    // Jupiter has no shorting. Prediction "short" must be expressed as buying the No outcome.
    if (leg.rail !== "hyperliquid" && leg.side === "short") {
      ctx.addIssue({
        code: "custom",
        message: `${leg.rail} cannot short; use hyperliquid or a prediction 'no' outcome`,
        path: ["side"],
      });
    }
  });
export type BasketLeg = z.infer<typeof BasketLegSchema>;

export const BasketSchema = z.object({
  id: z.string().min(1),
  notionalUsd: z.number().positive(),
  legs: z.array(BasketLegSchema).min(1),
});
export type Basket = z.infer<typeof BasketSchema>;

/** A leg after the engine has sized it. This is what adapters receive. */
export interface ExecutableLeg extends BasketLeg {
  notionalUsd: number;
}

/** Quote schema — owned by the finance backend. */
export interface Quote {
  legId: string;
  rail: Rail;
  productId: string;
  side: Side;
  notionalUsd: number;
  /** Expected average fill price in USD per unit (prediction: 0..1 probability price). */
  expectedPrice: number;
  /** Expected size in venue units (coins, tokens, contracts). */
  expectedSize: number;
  feeUsd: number;
  slippageBps: number;
  sponsored: boolean;
  quotedAt: number; // epoch ms
  expiresAt: number; // epoch ms
  /** Venue-specific payload needed by buildTx (order response, l2 snapshot, ...). */
  venueData?: unknown;
}

export type SignerKind = "evm" | "solana";

/** A deterministically built, unsigned transaction or exchange action. */
export interface PreparedTx {
  legId: string;
  rail: Rail;
  signer: SignerKind;
  quote: Quote;
  /** HL: exchange action object. Solana: base64 unsigned tx. */
  payload: unknown;
}

/** "unknown": sent but outcome not confirmed (timeout/transport). Must be reconciled before any retry. */
export type FillStatus = "filled" | "partial" | "pending" | "rejected" | "unknown";

export interface Fill {
  legId: string;
  rail: Rail;
  mode: ExecutionMode;
  status: FillStatus;
  filledSize: number;
  avgPrice: number;
  feeUsd: number;
  /** Venue order id / tx signature. Paper fills get a synthetic id. */
  ref: string;
  at: number;
  reason?: string;
}

export interface Position {
  rail: Rail;
  productId: string;
  side: Side;
  size: number;
  entryPrice: number;
  markPrice: number;
  unrealizedPnlUsd: number;
}
