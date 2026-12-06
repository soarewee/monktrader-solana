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

/** One rail per product category; each is a router over the venues that serve it. */
export const RailSchema = z.enum(["perp", "spot", "earn", "prediction", "lp", "loop"]);
export type Rail = z.infer<typeof RailSchema>;

/** Every venue a router can send an order to. */
export const VenueIdSchema = z.enum(["jupiter", "raydium", "phoenix", "pacifica", "jupiter-lend", "kamino", "meteora", "kamino-lend"]);
export type VenueId = z.infer<typeof VenueIdSchema>;

/** Prediction rails take an outcome. */
export const isPredictionRail = (rail: Rail): boolean => rail === "prediction";

/**
 * Rails that put a stock to work instead of just holding it (practice only for now):
 * - lp: liquidity in a two-token pool (Meteora DLMM), e.g. SPYx–QQQx. productId = pool address.
 * - loop: deposit the stock on Kamino Lend, borrow USDC, buy more, deposit again. productId = the stock's mint.
 */
export const isYieldRail = (rail: Rail): boolean => rail === "lp" || rail === "loop";

/** A loop leg without `leverage` asks for this much; the venue lowers it to what the lender allows. */
export const DEFAULT_LOOP_LEVERAGE = 2;
export const MAX_LOOP_LEVERAGE = 3;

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
  "cash", // stablecoin deposits on the earn rail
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
     * perp: canonical underlying (SOL, NVDA, GOLD). spot: token mint. earn: underlying stablecoin mint. prediction: market id.
     */
    productId: z.string().min(1),
    rail: RailSchema,
    assetClass: AssetClassSchema,
    side: SideSchema,
    /** Fraction of the basket notional, (0, 1]. */
    weight: z.number().positive().max(1),
    /** Prediction markets only: which outcome to buy. */
    outcome: z.enum(["yes", "no"]).optional(),
    /** Pins the venue; unset lets the rail's router pick the best venue for the user. */
    venue: VenueIdSchema.optional(),
    /** Loop legs only: total exposure over the user's own money, e.g. 2 = $100 of your money holds $200 of the stock. */
    leverage: z.number().gt(1).max(MAX_LOOP_LEVERAGE).optional(),
    sources: z.array(z.string()).default([]),
    /**
     * First 16 bytes of the leg's AdFi Decision Record hash, set by the agent on sponsored legs. Rails that have a
     * slot for it carry it in the order (e.g. a client order id), so the fill points back at the record.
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
    // Only perps can short. Prediction "short" is buying the No outcome.
    if (leg.side === "short" && leg.rail !== "perp") {
      ctx.addIssue({ code: "custom", message: `${leg.rail} cannot short; use a perp or a prediction 'no' outcome`, path: ["side"] });
    }
    if (leg.rail === "earn" && leg.assetClass !== "cash") {
      ctx.addIssue({ code: "custom", message: "earn legs are assetClass cash", path: ["assetClass"] });
    }
    if (leg.assetClass === "cash" && leg.rail !== "earn") {
      ctx.addIssue({ code: "custom", message: "cash is only valid on the earn rail", path: ["assetClass"] });
    }
    if (isYieldRail(leg.rail) && leg.assetClass !== "equity" && leg.assetClass !== "crypto") {
      ctx.addIssue({ code: "custom", message: `${leg.rail} legs hold a stock or a token`, path: ["assetClass"] });
    }
    if (leg.leverage !== undefined && leg.rail !== "loop") {
      ctx.addIssue({ code: "custom", message: "leverage only valid on loop legs", path: ["leverage"] });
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
  /** The venue the router picked; execution after approval goes only here. */
  venue?: VenueId;
  /** Every other venue the router asked, with its score or why it couldn't quote. */
  alternatives?: Alternative[];
  /** lp/loop legs: what the position runs on (rates, leverage, pool). */
  terms?: LegTerms;
}

/**
 * The running terms of an lp or loop position, fixed when it is quoted.
 * `carryApy` is the yearly rate the user's own money earns (+) or pays (−) besides the price move:
 * lp = the pool's fee yield; loop = leverage·supplyApy − (leverage−1)·borrowApy.
 */
export interface LegTerms {
  carryApy: number;
  /** loop: total exposure over own money, after the lender's limit. */
  leverage?: number;
  /** loop: what the USDC loan costs and the stock deposit earns, a year. */
  borrowApy?: number;
  supplyApy?: number;
  /** loop: loan over collateral at the start, and the most the market lends against this stock. */
  ltv?: number;
  maxLtv?: number;
  /** loop: the lending market's name. lp: the pool's name, e.g. "SPYx-QQQx". */
  market?: string;
  /** lp: the two tokens and their mints, in pool order. */
  pair?: [string, string];
  pairMints?: [string, string];
  tvlUsd?: number;
}

/** A venue the router compared but didn't pick. */
export interface Alternative {
  venue: VenueId;
  score?: number;
  expectedPrice?: number;
  feeUsd?: number;
  error?: string;
}

export type SignerKind = "solana";

/** A deterministically built, unsigned transaction or exchange action. */
export interface PreparedTx {
  legId: string;
  rail: Rail;
  signer: SignerKind;
  quote: Quote;
  /** Venue payload; for Solana venues a base64 unsigned tx. */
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
  /** The venue holding it (set by the category routers). */
  venue?: VenueId;
  productId: string;
  side: Side;
  size: number;
  entryPrice: number;
  markPrice: number;
  unrealizedPnlUsd: number;
}
