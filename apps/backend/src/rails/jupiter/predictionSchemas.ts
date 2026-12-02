import { z } from "zod";

/** Jupiter Prediction API is beta — parse loosely (passthrough) and only require what we use. */
const microUsd = z.union([z.number(), z.string()]).nullable().optional();

export const PredMarketSchema = z
  .object({
    marketId: z.string(),
    status: z.string(),
    title: z.string().optional(),
    pricing: z
      .object({
        buyYesPriceUsd: microUsd,
        buyNoPriceUsd: microUsd,
        sellYesPriceUsd: microUsd,
        sellNoPriceUsd: microUsd,
      })
      .passthrough(),
  })
  .passthrough();
export type PredMarket = z.infer<typeof PredMarketSchema>;

const level = z.tuple([z.string(), z.number()]);
export const PredOrderbookSchema = z
  .object({ yes_dollars: z.array(level).default([]), no_dollars: z.array(level).default([]) })
  .passthrough();
export type PredOrderbook = z.infer<typeof PredOrderbookSchema>;

export const PredOrderResponseSchema = z
  .object({
    transaction: z.string().nullable().optional(),
    execution: z.unknown().optional(),
    order: z
      .object({
        contractsDecimal: z.string(),
        orderCostUsd: z.union([z.string(), z.number()]),
        estimatedTotalFeeUsd: z.union([z.string(), z.number()]).nullable().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export const PredPositionSchema = z
  .object({
    pubkey: z.string().optional(),
    claimed: z.boolean().optional(),
    marketId: z.string(),
    isYes: z.boolean(),
    contractsDecimal: z.string(),
    avgPriceUsd: microUsd,
    markPriceUsd: microUsd,
    pnlUsd: microUsd,
  })
  .passthrough();

export const PredEventsSchema = z
  .object({
    data: z.array(z.object({ markets: z.array(PredMarketSchema).nullable().optional() }).passthrough()),
  })
  .passthrough();
