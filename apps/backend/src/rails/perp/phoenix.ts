import type { CatalogAssetClass, CatalogProduct } from "../../catalog/normalize.js";
import type { ExecutableLeg, Position } from "../../domain/types.js";
import { getJson } from "../../lib/http.js";
import { QuoteRejected } from "../errors.js";
import type { Venue, VenueExecCtx, VenueQuote } from "../router/venue.js";
import { canonicalPerp, perpEntityKey, venueSymbol } from "./symbols.js";

export const PHOENIX_API = "https://perp-api.phoenix.trade";
/** Immediate USDC withdrawal fee (mainnet parameters as of 2026-11-12). */
export const PHOENIX_WITHDRAW_FEE_USD = 0.5;
const MARKETS_TTL_MS = 5 * 60_000;
const QUOTE_TTL_MS = 15_000;

export interface PhoenixMarket {
  symbol: string;
  marketStatus: string;
  metadata?: { name?: string | null; assetClass?: string | null } | null;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
  makerFee: number;
  isolatedOnly?: boolean;
  statsSnapshot?: { openInterestBaseLots?: string } | null;
}
interface PhoenixBook {
  symbol: string;
  bids: [number, number][];
  asks: [number, number][];
  mid?: number;
}

const ASSET_CLASS: Record<string, CatalogAssetClass> = { crypto: "crypto", equities: "equity", commodities: "commodity" };
/** Phoenix leaves FX markets without an asset class. */
const classOf = (m: PhoenixMarket): CatalogAssetClass => (m.metadata?.assetClass ? (ASSET_CLASS[m.metadata.assetClass] ?? "crypto") : "fx");

/** Phoenix perps for the catalog: one row per active market, keyed by the canonical product. */
export function phoenixProducts(markets: PhoenixMarket[]): CatalogProduct[] {
  return markets
    .filter((m) => m.marketStatus === "active")
    .map((m) => {
      const productId = canonicalPerp(m.symbol);
      return {
        rail: "perp" as const, productId, venue: "phoenix" as const, symbol: m.symbol,
        name: `${m.metadata?.name ?? m.symbol} perp (Phoenix)`, assetClass: classOf(m), kind: "perp" as const, shortable: true,
        collateral: "USDC", entityKey: perpEntityKey(productId), liquidityUsd: 0, volume24hUsd: 0,
      };
    });
}

export interface PhoenixPerpOptions {
  owner: string;
  get?: (url: string) => Promise<unknown>;
  /** USDC already sitting at Phoenix for this wallet (free to margin a new order). Default: read the trader state. */
  idleCollateralUsd?: (owner: string) => Promise<number>;
  now?: () => number;
}

/**
 * Phoenix (Ellipsis Labs) perps. Orders are on-chain instructions the user's wallet signs; the order book is public,
 * so paper quotes walk it for the order's size. 1x: an order is margined with its full notional.
 */
export class PhoenixPerpVenue implements Venue {
  readonly id = "phoenix" as const;
  readonly rail = "perp" as const;
  readonly executable = true;
  private readonly now: () => number;
  private markets?: { at: number; list: Promise<PhoenixMarket[]> };

  constructor(private readonly opts: PhoenixPerpOptions) {
    this.now = opts.now ?? Date.now;
  }

  private get(path: string): Promise<unknown> {
    return (this.opts.get ?? ((u) => getJson(u)))(`${PHOENIX_API}${path}`);
  }

  private marketList(): Promise<PhoenixMarket[]> {
    if (this.markets && this.now() - this.markets.at < MARKETS_TTL_MS) return this.markets.list;
    const list = this.get("/v1/view/exchange/markets") as Promise<PhoenixMarket[]>;
    this.markets = { at: this.now(), list };
    list.catch(() => (this.markets = undefined));
    return list;
  }

  /** The active market behind a canonical product, or undefined. */
  async market(productId: string): Promise<PhoenixMarket | undefined> {
    const list = (await this.marketList()).filter((m) => m.marketStatus === "active");
    const sym = venueSymbol(productId, list.map((m) => m.symbol));
    return list.find((m) => m.symbol === sym);
  }

  async lists(productId: string): Promise<boolean> {
    return !!(await this.market(productId));
  }

  private async book(symbol: string): Promise<PhoenixBook> {
    return (await this.get(`/v1/view/orderbook/${encodeURIComponent(symbol)}`)) as PhoenixBook;
  }

  /** USDC at Phoenix the order can use without a new deposit; any read failure counts as none (worst case). */
  private async idle(): Promise<number> {
    if (this.opts.idleCollateralUsd) return this.opts.idleCollateralUsd(this.opts.owner).catch(() => 0);
    try {
      const s = (await this.get(`/v1/trader/state/${this.opts.owner}`)) as {
        snapshot?: { capabilities?: { state?: string }; subaccounts?: { collateral?: number | string; freeCollateral?: number | string }[] };
      };
      if (s.snapshot?.capabilities?.state === "uninitialized") return 0;
      return (s.snapshot?.subaccounts ?? []).reduce((sum, a) => sum + Number(a.freeCollateral ?? a.collateral ?? 0), 0);
    } catch {
      return 0;
    }
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    const m = await this.market(leg.productId);
    if (!m) throw new QuoteRejected(`phoenix does not list ${leg.productId}`);
    const [book, idle] = await Promise.all([this.book(m.symbol), this.idle()]);
    const levels = leg.side === "long" ? book.asks : book.bids;
    const lot = 10 ** -m.baseLotsDecimals;
    // Walk the book with the notional (USD), then floor to whole lots.
    let remaining = leg.notionalUsd;
    let raw = 0;
    for (const [px, qty] of levels) {
      if (remaining <= 1e-9) break;
      const take = Math.min(qty, remaining / px);
      raw += take;
      remaining -= take * px;
    }
    if (remaining > 1e-6) throw new QuoteRejected(`insufficient depth on phoenix ${m.symbol} for $${leg.notionalUsd}`);
    const size = Math.floor(raw / lot + 1e-9) * lot;
    if (!(size > 0)) throw new QuoteRejected(`$${leg.notionalUsd} is below one lot of ${m.symbol}`);
    let left = size;
    let cost = 0;
    for (const [px, qty] of levels) {
      if (left <= 1e-12) break;
      const take = Math.min(qty, left);
      cost += take * px;
      left -= take;
    }
    const price = cost / size;
    const feeUsd = price * size * m.takerFee;
    const best = levels[0]![0];
    const oneOffUsd = idle >= leg.notionalUsd ? 0 : PHOENIX_WITHDRAW_FEE_USD;
    const perUnitExtra = oneOffUsd / size;
    const score = leg.side === "long" ? price * (1 + m.takerFee) + perUnitExtra : -(price * (1 - m.takerFee) - perUnitExtra);
    const quotedAt = this.now();
    return {
      venue: this.id,
      score,
      productId: leg.productId,
      side: leg.side,
      notionalUsd: leg.notionalUsd,
      expectedPrice: price,
      expectedSize: size,
      feeUsd,
      slippageBps: (Math.abs(price - best) / best) * 10_000,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData: { symbol: m.symbol, oneOffUsd, isolatedOnly: !!m.isolatedOnly, baseLotsDecimals: m.baseLotsDecimals },
    };
  }

  async buildTx(_leg: ExecutableLeg, _q: VenueQuote): Promise<unknown> {
    throw new QuoteRejected("phoenix live orders are not wired yet");
  }

  async submit(_payload: unknown, _q: VenueQuote, _ctx: VenueExecCtx): Promise<never> {
    throw new QuoteRejected("phoenix live orders are not wired yet");
  }

  async positions(_owner: string): Promise<Position[]> {
    return [];
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    const m = await this.market(leg.productId);
    if (!m) throw new QuoteRejected(`phoenix does not list ${leg.productId}`);
    const b = await this.book(m.symbol);
    const mid = b.mid ?? (b.bids[0] && b.asks[0] ? (b.bids[0][0] + b.asks[0][0]) / 2 : NaN);
    if (!Number.isFinite(mid)) throw new QuoteRejected(`no phoenix mark for ${m.symbol}`);
    return mid;
  }
}
