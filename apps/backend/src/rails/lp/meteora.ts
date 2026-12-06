import type { ExecutableLeg, LegTerms, Position } from "../../domain/types.js";
import { getJson } from "../../lib/http.js";
import { QuoteRejected } from "../errors.js";
import type { Venue, VenueQuote } from "../router/venue.js";

export const METEORA_DLMM_API = "https://dlmm.datapi.meteora.ag";
const CACHE_TTL_MS = 30_000;
const QUOTE_TTL_MS = 30_000;
/** A pool thinner than this can't take a practice deposit at a price anybody would get. */
export const MIN_POOL_TVL_USD = 1_000;

interface MeteoraToken {
  address: string;
  name: string;
  symbol: string;
  price: number;
}
export interface MeteoraPool {
  address: string;
  name: string;
  token_x: MeteoraToken;
  token_y: MeteoraToken;
  tvl: number;
  /** Fees over TVL in the last 24 h, in percent (a daily rate). */
  apr: number;
  pool_config?: { bin_step?: number; base_fee_pct?: number };
  is_blacklisted?: boolean;
  volume?: Record<string, number>;
}

/** One pool the web can offer for a stock. */
export interface LpPoolOption {
  address: string;
  name: string;
  pair: [string, string];
  pairMints: [string, string];
  tvlUsd: number;
  feeApy: number;
  volume24hUsd: number;
  /** Both sides are tokenized stocks (the Meteora stock-pair pools). */
  stockPair: boolean;
}

export interface MeteoraLpOptions {
  get?: (path: string) => Promise<unknown>;
  now?: () => number;
}

/**
 * Value of one unit of liquidity in a two-token pool, in USD: 2·√(Px·Py). A full-range constant-product position's
 * value moves exactly like this, so marking at it counts impermanent loss as the two prices drift apart.
 */
export const lpUnitValue = (px: number, py: number): number => 2 * Math.sqrt(px * py);

/** Fees a year over TVL, from the pool's last 24 h (simple, not compounded). */
export const poolFeeApy = (p: Pick<MeteoraPool, "apr">): number => ((Number(p.apr) || 0) / 100) * 365;

const STOCK_NAME = /xStock|Ondo Tokenized|Backpack Securities|tokenized stock/i;
const looksLikeStock = (t: MeteoraToken): boolean => STOCK_NAME.test(t.name ?? "");

/**
 * Meteora DLMM liquidity, practice only. Size = units of liquidity, price = USD per unit (`lpUnitValue`). Quotes and
 * marks read the pool from Meteora's public data API, the same numbers the pool page shows.
 *
 * Practice values the position as full-range liquidity; a real DLMM position sits in bins around the price, earns
 * more fees while the price stays there and moves differently once it leaves.
 */
export class MeteoraLpVenue implements Venue {
  readonly id = "meteora" as const;
  readonly rail = "lp" as const;
  /** Quotes and practice fills work; `buildTx` refuses, so no real deposit is ever sent. */
  readonly executable = true;
  private readonly now: () => number;
  private readonly cache = new Map<string, { at: number; pool: Promise<MeteoraPool> }>();

  constructor(private readonly opts: MeteoraLpOptions = {}) {
    this.now = opts.now ?? Date.now;
  }

  private get(path: string) {
    return (this.opts.get ?? ((p) => getJson(`${METEORA_DLMM_API}${p}`)))(path);
  }

  pool(address: string): Promise<MeteoraPool> {
    const hit = this.cache.get(address);
    if (hit && this.now() - hit.at < CACHE_TTL_MS) return hit.pool;
    const pool = (this.get(`/pools/${encodeURIComponent(address)}`) as Promise<MeteoraPool>).then((p) => {
      if (!p?.token_x || !p?.token_y) throw new QuoteRejected(`no meteora pool ${address}`);
      return p;
    });
    pool.catch(() => this.cache.delete(address));
    this.cache.set(address, { at: this.now(), pool });
    return pool;
  }

  async lists(address: string): Promise<boolean> {
    const p = await this.pool(address).catch(() => undefined);
    return !!p && !p.is_blacklisted && p.tvl >= MIN_POOL_TVL_USD;
  }

  terms(p: MeteoraPool): LegTerms {
    return {
      carryApy: poolFeeApy(p),
      market: p.name,
      pair: [p.token_x.symbol, p.token_y.symbol],
      pairMints: [p.token_x.address, p.token_y.address],
      tvlUsd: p.tvl,
    };
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    const p = await this.pool(leg.productId);
    if (p.is_blacklisted) throw new QuoteRejected(`meteora pool ${p.name} is blacklisted`);
    if (p.tvl < MIN_POOL_TVL_USD) throw new QuoteRejected(`meteora pool ${p.name} holds only $${Math.round(p.tvl)}`);
    const unit = lpUnitValue(Number(p.token_x.price), Number(p.token_y.price));
    if (!Number.isFinite(unit) || unit <= 0) throw new QuoteRejected(`no price for meteora pool ${p.name}`);
    // Getting in from USDC swaps half the money into the other side; that half pays the pool's base fee.
    const feeUsd = (leg.notionalUsd / 2) * ((p.pool_config?.base_fee_pct ?? 0) / 100);
    const terms = this.terms(p);
    const quotedAt = this.now();
    return {
      venue: this.id,
      score: -terms.carryApy * 10_000,
      productId: leg.productId,
      side: "long",
      notionalUsd: leg.notionalUsd,
      expectedPrice: unit,
      expectedSize: leg.notionalUsd / unit,
      feeUsd,
      slippageBps: 0,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      terms,
      venueData: { pool: p.address, binStep: p.pool_config?.bin_step, baseFeePct: p.pool_config?.base_fee_pct },
    };
  }

  async buildTx(): Promise<never> {
    throw new QuoteRejected("meteora LP is practice only for now");
  }

  async submit(): Promise<never> {
    throw new Error("meteora LP is practice only for now");
  }

  async positions(): Promise<Position[]> {
    return [];
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    const p = await this.pool(leg.productId);
    return lpUnitValue(Number(p.token_x.price), Number(p.token_y.price));
  }

  /** Pools that hold this token, stock pairs first, then by TVL. Thin or blacklisted pools are left out. */
  async poolsFor(mint: string, limit = 6): Promise<LpPoolOption[]> {
    const r = (await this.get(`/pools?query=${encodeURIComponent(mint)}&page_size=50&sort_by=tvl:desc`)) as { data?: MeteoraPool[] };
    return (r.data ?? [])
      .filter((p) => !p.is_blacklisted && p.tvl >= MIN_POOL_TVL_USD && (p.token_x.address === mint || p.token_y.address === mint))
      .map((p): LpPoolOption => ({
        address: p.address,
        name: p.name,
        pair: [p.token_x.symbol, p.token_y.symbol],
        pairMints: [p.token_x.address, p.token_y.address],
        tvlUsd: p.tvl,
        feeApy: poolFeeApy(p),
        volume24hUsd: Number(p.volume?.["24h"] ?? 0),
        stockPair: looksLikeStock(p.token_x) && looksLikeStock(p.token_y),
      }))
      .sort((a, b) => Number(b.stockPair) - Number(a.stockPair) || b.tvlUsd - a.tvlUsd)
      .slice(0, limit);
  }
}
