import { vi } from "vitest";
import type { ExecutableLeg, Rail, VenueId } from "../src/domain/types.js";
import type { Venue, VenueQuote } from "../src/rails/router/venue.js";

export const NOW = 1_700_000_000_000;

/** In-memory venue: quotes at `score` (price = score), or throws when `score` is a function. */
export function fakeVenue(id: VenueId, score: number | (() => never), o: Partial<Venue> = {}): Venue & { quote: ReturnType<typeof vi.fn> } {
  const vq = (l: ExecutableLeg): VenueQuote => ({
    venue: id, productId: l.productId, side: l.side, notionalUsd: l.notionalUsd, expectedPrice: score as number, expectedSize: l.notionalUsd / (score as number),
    feeUsd: 0.01, slippageBps: 1, quotedAt: NOW, expiresAt: NOW + 10_000, score: score as number,
  });
  return {
    id, rail: (o.rail ?? "spot") as Rail, executable: true,
    lists: vi.fn(async () => true),
    quote: vi.fn(async (l: ExecutableLeg) => (typeof score === "function" ? score() : vq(l))),
    buildTx: vi.fn(async () => ({ tx: `${id}-TX` })),
    submit: vi.fn(async (_p: unknown, q: VenueQuote) => ({ status: "filled" as const, filledSize: q.expectedSize, avgPrice: q.expectedPrice, feeUsd: q.feeUsd, ref: `${id}-sig` })),
    positions: vi.fn(async () => [{ rail: "spot" as const, productId: "MINT", side: "long" as const, size: 1, entryPrice: NaN, markPrice: 100, unrealizedPnlUsd: NaN }]),
    markPrice: vi.fn(async () => 100),
    ...o,
  } as Venue & { quote: ReturnType<typeof vi.fn> };
}

import { CategoryRouter } from "../src/rails/router/router.js";
import { JupiterSpotVenue, type JupiterSpotOptions } from "../src/rails/spot/jupiter.js";
import { JupiterPredictionVenue, type JupiterPredictionVenueOptions } from "../src/rails/prediction/jupiter.js";

/** The Jupiter spot venue behind its category router: the RailAdapter the executor and API see. */
export const jupiterSpot = (o: JupiterSpotOptions) => new CategoryRouter({ rail: "spot", venues: [new JupiterSpotVenue(o)], now: o.now });
export const jupiterPrediction = (o: JupiterPredictionVenueOptions) =>
  new CategoryRouter({ rail: "prediction", venues: [new JupiterPredictionVenue(o)], now: o.now });
