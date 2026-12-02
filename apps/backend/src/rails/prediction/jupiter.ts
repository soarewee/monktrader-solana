import type { ExecutableLeg, Position } from "../../domain/types.js";
import { HttpError } from "../../lib/http.js";
import { QuoteRejected, RegionBlockedError } from "../errors.js";
import { isSolanaTxSigner, type CloseResult } from "../RailAdapter.js";
import type { Venue, VenueExecCtx, VenueQuote } from "../router/venue.js";
import type { JupiterClient } from "../jupiter/client.js";
import {
  PredEventsSchema,
  PredMarketSchema,
  PredOrderbookSchema,
  PredOrderResponseSchema,
  PredPositionSchema,
  type PredMarket,
} from "../jupiter/predictionSchemas.js";

const BASE = "/prediction/v1";
const MIN_ORDER_USD = 5;
const QUOTE_TTL_MS = 15_000;
const MARKETS_TTL_MS = 60_000;

const micro = (v: unknown) => Number(v ?? NaN) / 1_000_000;

/** Order-build failures that say nothing about the market itself; the orderbook price is still valid. */
const ESTIMATABLE_CODES = new Set(["INSUFFICIENT_FUNDS"]);
function canEstimateInstead(e: unknown): boolean {
  if (e instanceof RegionBlockedError) return true;
  return e instanceof HttpError && ESTIMATABLE_CODES.has(String((e.body as { code?: unknown } | null)?.code ?? ""));
}

/**
 * Estimated taker fee, rounded up to the cent. Kalshi-style 0.07·C·P·(1−P);
 * reproduces the Jupiter docs example (100 contracts @ $0.25 → $1.32).
 * Only used when POST /orders (which returns the real estimate) is unavailable.
 */
export function predictionFeeUsd(contracts: number, price: number): number {
  const raw = 0.07 * contracts * price * (1 - price);
  return Math.ceil(raw * 100 - 1e-9) / 100;
}

interface PredVenueData {
  source: "orders" | "estimate";
  transaction?: string | null;
  execution?: unknown;
  orderPubkey?: string;
}

interface PredPayload {
  transaction: string;
  execution?: { context?: unknown };
  orderPubkey?: string;
}

export interface JupiterPredictionVenueOptions {
  client: JupiterClient;
  owner: string;
  now?: () => number;
  /** Keeper fill polling after /execute (defaults: every 3 s for up to 45 s). */
  pollMs?: number;
  pollTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Jupiter Prediction (beta) as a prediction venue. Buys YES/NO outcome contracts priced $0.01–$0.99. */
export class JupiterPredictionVenue implements Venue {
  readonly id = "jupiter" as const;
  readonly rail = "prediction" as const;
  readonly executable = true;
  private readonly now: () => number;
  private marketsCache = new Map<string, { at: number; markets: PredMarket[] }>();

  constructor(private readonly opts: JupiterPredictionVenueOptions) {
    this.now = opts.now ?? Date.now;
  }

  private async market(marketId: string): Promise<PredMarket> {
    return PredMarketSchema.parse(await this.opts.client.get(`${BASE}/markets/${encodeURIComponent(marketId)}`));
  }

  /** The prediction product key is Jupiter's market id; whether it is open is checked at quote time. */
  async lists(_marketId: string): Promise<boolean> {
    return true;
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    if (!leg.outcome) throw new QuoteRejected("prediction leg requires outcome");
    if (leg.notionalUsd < MIN_ORDER_USD) throw new QuoteRejected(`prediction minimum is $${MIN_ORDER_USD}`);
    const m = await this.market(leg.productId);
    if (m.status !== "open") throw new QuoteRejected(`market ${leg.productId} is ${m.status}`);

    const quotedAt = this.now();
    const base = {
      venue: this.id,
      productId: leg.productId,
      side: leg.side,
      notionalUsd: leg.notionalUsd,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
    };
    const topPrice = micro(leg.outcome === "yes" ? m.pricing.buyYesPriceUsd : m.pricing.buyNoPriceUsd);

    try {
      const r = PredOrderResponseSchema.parse(await this.postOrder(leg));
      const contracts = Number(r.order.contractsDecimal);
      const avg = micro(r.order.orderCostUsd) / contracts;
      const venueData: PredVenueData = { source: "orders", transaction: r.transaction, execution: r.execution, orderPubkey: (r.order as { orderPubkey?: string }).orderPubkey };
      return {
        ...base,
        score: leg.notionalUsd / contracts,
        expectedPrice: avg,
        expectedSize: contracts,
        feeUsd: micro(r.order.estimatedTotalFeeUsd ?? 0),
        slippageBps: Number.isFinite(topPrice) && topPrice > 0 ? ((avg - topPrice) / topPrice) * 10_000 : 0,
        venueData,
      };
    } catch (e) {
      if (!canEstimateInstead(e)) throw e;
    }

    // POST /orders can't build for this wallet/region (KR block, unfunded paper wallet):
    // estimate from the public orderbook so paper mode still works on real prices.
    const book = PredOrderbookSchema.parse(await this.opts.client.get(`${BASE}/orderbook/${encodeURIComponent(leg.productId)}`));
    // Arrays are BIDS ascending (best last). Buying YES fills against NO bids at 1 − bid, and vice versa.
    const opposite = leg.outcome === "yes" ? book.no_dollars : book.yes_dollars;
    const asks = [...opposite]
      .map(([px, qty]) => ({ px: Math.round((1 - Number(px)) * 1e4) / 1e4, qty }))
      .sort((a, b) => a.px - b.px);

    let remaining = leg.notionalUsd;
    let contracts = 0;
    for (const l of asks) {
      if (remaining <= 1e-9) break;
      const spend = Math.min(remaining, l.px * l.qty);
      contracts += spend / l.px;
      remaining -= spend;
    }
    if (remaining > 1e-6) {
      throw new QuoteRejected(`insufficient depth for $${leg.notionalUsd} on ${leg.productId} ${leg.outcome}`);
    }
    const avg = leg.notionalUsd / contracts;
    const best = asks[0]!.px;
    const venueData: PredVenueData = { source: "estimate" };
    return {
      ...base,
      score: (leg.notionalUsd + predictionFeeUsd(contracts, avg)) / contracts,
      expectedPrice: avg,
      expectedSize: contracts,
      feeUsd: predictionFeeUsd(contracts, avg),
      slippageBps: ((avg - best) / best) * 10_000,
      venueData,
    };
  }

  private postOrder(leg: ExecutableLeg): Promise<unknown> {
    return this.opts.client.post(`${BASE}/orders`, {
      ownerPubkey: this.opts.owner,
      marketId: leg.productId,
      isYes: leg.outcome === "yes",
      isBuy: true,
      depositAmount: String(Math.round(leg.notionalUsd * 1_000_000)),
    });
  }

  async buildTx(leg: ExecutableLeg, q: VenueQuote): Promise<PredPayload> {
    let v = q.venueData as PredVenueData;
    if (v.source !== "orders") {
      const r = PredOrderResponseSchema.parse(await this.postOrder(leg)); // throws RegionBlockedError from KR
      v = { source: "orders", transaction: r.transaction, execution: r.execution, orderPubkey: (r.order as { orderPubkey?: string }).orderPubkey };
    }
    if (!v.transaction) throw new QuoteRejected("prediction order returned no transaction");
    return { transaction: v.transaction, execution: v.execution as PredPayload["execution"], orderPubkey: v.orderPubkey };
  }

  /**
   * Live: user signs the built order tx (Jupiter pre-signed its co-signer), submit via /execute with the build's
   * context unchanged, then poll the keeper fill. Ambiguous submit errors → "unknown" (never blindly retried).
   */
  async submit(payload: unknown, q: VenueQuote, ctx: VenueExecCtx) {
    const { signer } = ctx;
    if (!isSolanaTxSigner(signer)) throw new Error("prediction submit requires a Solana signer");
    const p = payload as PredPayload;
    const startedAt = this.now();
    const base = {};
    const empty = { filledSize: 0, avgPrice: 0, feeUsd: 0 };
    const signedTransaction = await signer.signBase64(p.transaction);
    let r: { status?: string; signature?: string | null; error?: string | null };
    try {
      r = await this.opts.client.post(`${BASE}/execute`, { signedTransaction, context: p.execution?.context });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (e instanceof HttpError && e.status >= 400 && e.status < 500) return { ...base, ...empty, status: "rejected" as const, ref: "", reason };
      return { ...base, ...empty, status: "unknown" as const, ref: p.orderPubkey ?? "", reason };
    }
    // Beta API: only an explicit "Failed" is a safe rejection; any other non-Success shape is ambiguous.
    if (r.status === "Failed") return { ...base, ...empty, status: "rejected" as const, ref: r.signature ?? "", reason: r.error ?? "execute failed" };
    if (r.status !== "Success") return { ...base, ...empty, status: "unknown" as const, ref: p.orderPubkey ?? r.signature ?? "", reason: `unexpected execute status ${String(r.status)}` };
    const ref = r.signature ?? "";

    // Keeper fill: poll the order status.
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((res) => setTimeout(res, ms)));
    const pollMs = this.opts.pollMs ?? 3_000;
    const deadline = this.now() + (this.opts.pollTimeoutMs ?? 45_000);
    let status = "created";
    if (p.orderPubkey) {
      while (this.now() <= deadline) {
        try {
          const s = await this.opts.client.get<{ status?: string }>(`${BASE}/orders/status/${encodeURIComponent(p.orderPubkey)}`);
          status = s.status ?? status;
          if (status === "filled" || status === "failed") break;
        } catch {
          /* "no order history found" right after submit — keep polling */
        }
        await sleep(pollMs);
        if (pollMs <= 1 && this.now() === startedAt) break; // test clocks that don't advance
      }
    }
    if (status === "filled") return { ...base, status: "filled" as const, filledSize: q.expectedSize, avgPrice: q.expectedPrice, feeUsd: q.feeUsd, ref };
    if (status === "failed") return { ...base, ...empty, status: "rejected" as const, ref, reason: "keeper failed to fill the order" };
    return { ...base, ...empty, status: "pending" as const, ref, reason: `order ${status}; keeper fill not confirmed yet` };
  }

  async positions(owner: string): Promise<Position[]> {
    const r = await this.opts.client.get<{ data?: unknown[] }>(`${BASE}/positions`, { ownerPubkey: owner });
    // Jupiter keeps sold/settled positions listed with 0 contracts; only report what the user still holds.
    return this.parsePositions(r.data).filter((p) => Number(p.contractsDecimal) > 0 && !p.claimed).map((p) => {
      return {
        rail: this.rail,
        productId: `${p.marketId}:${p.isYes ? "yes" : "no"}`,
        side: "long" as const,
        size: Number(p.contractsDecimal),
        entryPrice: micro(p.avgPriceUsd),
        markPrice: micro(p.markPriceUsd),
        unrealizedPnlUsd: micro(p.pnlUsd),
      };
    });
  }

  /** Live exit: sell every open position (DELETE /positions/{pubkey} → sign → /execute; keeper fills async). */
  async closeAll(ctx: VenueExecCtx): Promise<CloseResult[]> {
    if (!isSolanaTxSigner(ctx.signer)) throw new Error("prediction close requires a Solana signer");
    const r = await this.opts.client.get<{ data?: unknown[] }>(`${BASE}/positions`, { ownerPubkey: ctx.owner });
    const open = this.parsePositions(r.data).filter((p) => p.pubkey && Number(p.contractsDecimal) > 0 && !p.claimed && p.markPriceUsd != null);
    const out: CloseResult[] = [];
    for (const p of open) {
      const productId = `${p.marketId}:${p.isYes ? "yes" : "no"}`;
      try {
        const built = await this.opts.client.delete<{ transaction?: string; execution?: { context?: unknown } }>(`${BASE}/positions/${encodeURIComponent(p.pubkey!)}`, { ownerPubkey: ctx.owner });
        if (!built.transaction) {
          out.push({ rail: this.rail, productId, status: "rejected" as const, reason: "no sell transaction returned" });
          continue;
        }
        const ex = await this.opts.client.post<{ status?: string; signature?: string | null; error?: string | null }>(`${BASE}/execute`, {
          signedTransaction: await ctx.signer.signBase64(built.transaction),
          context: built.execution?.context,
        });
        out.push(ex.status === "Success"
          ? { rail: this.rail, productId, status: "submitted", ref: ex.signature ?? "" }
          : ex.status === "Failed"
            ? { rail: this.rail, productId, status: "rejected" as const, ref: ex.signature ?? "", reason: ex.error ?? "execute failed" }
            : { rail: this.rail, productId, status: "unknown" as const, ref: ex.signature ?? p.pubkey ?? "", reason: `unexpected execute status ${String(ex.status)}` });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        out.push({ rail: this.rail, productId, status: e instanceof HttpError && e.status < 500 ? "rejected" : "unknown", reason });
      }
    }
    return out;
  }

  /** Beta API: skip records that don't match the schema instead of failing the whole list. */
  private parsePositions(data: unknown[] | undefined) {
    return (data ?? []).flatMap((x) => {
      const r = PredPositionSchema.safeParse(x);
      return r.success ? [r.data] : [];
    });
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId" | "outcome">): Promise<number> {
    if (!leg.outcome) throw new QuoteRejected("prediction mark requires outcome");
    const m = await this.market(leg.productId);
    const px = micro(leg.outcome === "yes" ? m.pricing.sellYesPriceUsd : m.pricing.sellNoPriceUsd);
    if (!Number.isFinite(px)) throw new QuoteRejected(`no sell price for ${leg.productId} ${leg.outcome}`);
    return px;
  }

  /** Market search for the agent: open markets whose title has every word of the query (most traded first). */
  async search(query: string, limit: number): Promise<PredMarket[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const all = await this.listOpenMarkets("all", 200);
    return all.filter((m) => words.every((w) => (m.title ?? "").toLowerCase().includes(w))).slice(0, limit);
  }

  /** Open markets for the catalog team (events include markets; cached 60 s). */
  async listOpenMarkets(category = "all", limit = 20): Promise<PredMarket[]> {
    const hit = this.marketsCache.get(category);
    if (hit && this.now() - hit.at < MARKETS_TTL_MS) return hit.markets.slice(0, limit);
    const r = PredEventsSchema.parse(
      await this.opts.client.get(`${BASE}/events`, { includeMarkets: true, category, sortBy: "volume", sortDirection: "desc", start: 0, end: 20 }),
    );
    const markets = r.data.flatMap((e) => e.markets ?? []).filter((m) => m.status === "open");
    this.marketsCache.set(category, { at: this.now(), markets });
    return markets.slice(0, limit);
  }
}
