import { getJson } from "../../../lib/http.js";
import { QuoteRejected } from "../../errors.js";
import { plainRules, slippageBps, titleKey, walkAsks, type Level } from "../book.js";
import type { Outcome, PredictionCandidate, PredictionVenue, VenueExecContext, VenueQuote } from "../types.js";

const API = "https://api.limitless.exchange";
const MICRO = 1_000_000;

interface LmMarket {
  slug: string;
  title: string;
  description?: string;
  status?: string;
  expired?: boolean;
  expirationTimestamp?: number;
  tradeType?: string;
  prices?: number[];
  volumeFormatted?: string;
  tokens?: { yes: string; no: string };
  venue?: { exchange: string; adapter: string | null; feeModule?: string | null };
  metadata?: { externalProvider?: string; externalSlug?: string };
}
interface LmBook {
  asks?: { price: number; size: number }[];
  bids?: { price: number; size: number }[];
}

export interface LimitlessVenueData {
  slug: string;
  tokenId: string;
  exchange: string;
  feeModule: string | null;
  negRiskAdapter: string | null;
}

/** Legacy-venue buy fee curve (% of notional), from Limitless docs; new venues use 5%·(1−p). */
const LEGACY_BUY: [number, number][] = [[0.5, 3.0], [0.55, 2.52], [0.6, 2.13], [0.65, 1.8], [0.7, 1.51], [0.75, 1.26], [0.8, 1.05], [0.85, 0.85], [0.9, 0.68], [0.95, 0.53], [0.99, 0.42], [0.999, 0.4]];
export function limitlessFeePerContract(p: number, newVenue: boolean): number {
  if (newVenue) return 0.05 * (1 - p) * p;
  if (p <= 0.5) return 0.03 * p;
  for (let i = 1; i < LEGACY_BUY.length; i++) {
    const [p0, f0] = LEGACY_BUY[i - 1]!;
    const [p1, f1] = LEGACY_BUY[i]!;
    if (p <= p1) return ((f0 + ((f1 - f0) * (p - p0)) / (p1 - p0)) / 100) * p;
  }
  return 0.004 * p;
}

export interface LimitlessVenueOptions {
  executable?: boolean;
  get?: (url: string) => Promise<unknown>;
  submit?: PredictionVenue["submit"];
  positions?: PredictionVenue["positions"];
  closeAll?: PredictionVenue["closeAll"];
}

/** Limitless (Base). Order-book markets only; reads are public. Live submit is wired separately (partner API). */
export class LimitlessVenue implements PredictionVenue {
  readonly venue = "limitless" as const;
  /** False until the partner token is configured: without it no Limitless order can go live, so it's search-only. */
  readonly executable: boolean;
  private readonly get: (url: string) => Promise<unknown>;
  submit?: (quote: VenueQuote, ctx: VenueExecContext) => ReturnType<NonNullable<PredictionVenue["submit"]>>;
  positions?: PredictionVenue["positions"];
  closeAll?: PredictionVenue["closeAll"];

  constructor(opts: LimitlessVenueOptions = {}) {
    this.get = opts.get ?? ((u) => getJson(u));
    this.executable = opts.executable ?? true;
    if (opts.submit) this.submit = opts.submit;
    if (opts.positions) this.positions = opts.positions;
    if (opts.closeAll) this.closeAll = opts.closeAll;
  }

  private static open(m: LmMarket): boolean {
    return m.tradeType === "clob" && !m.expired && m.status !== "RESOLVED" && !!m.tokens && !!m.venue?.exchange;
  }

  async search(query: string, limit: number): Promise<PredictionCandidate[]> {
    const r = (await this.get(`${API}/markets/search?query=${encodeURIComponent(query)}&limit=${limit * 2}`)) as { markets?: LmMarket[] };
    return (r.markets ?? [])
      .filter(LimitlessVenue.open)
      .slice(0, limit)
      .map((m) => ({
        venue: this.venue,
        marketId: m.slug,
        title: m.title,
        rules: plainRules(m.description),
        yesAsk: m.prices?.[0] ?? null,
        noAsk: m.prices?.[1] ?? null,
        liquidityUsd: 0,
        volume24hUsd: Number(m.volumeFormatted ?? 0),
        closesAt: m.expirationTimestamp ? new Date(m.expirationTimestamp).toISOString() : null,
        url: `https://limitless.exchange/markets/${m.slug}`,
        matchKeys: [
          ...(m.metadata?.externalProvider === "polymarket" && m.metadata.externalSlug ? [`pm:${m.metadata.externalSlug}`] : []),
          titleKey(m.title),
        ],
        executable: true,
      }));
  }

  private async market(slug: string): Promise<LmMarket> {
    const m = (await this.get(`${API}/markets/${encodeURIComponent(slug)}`)) as LmMarket;
    if (!LimitlessVenue.open(m)) throw new QuoteRejected(`limitless market ${slug} is not an open order-book market`);
    return m;
  }

  private async book(slug: string): Promise<{ yesAsks: Level[]; noAsks: Level[] }> {
    const b = (await this.get(`${API}/markets/${encodeURIComponent(slug)}/orderbook`)) as LmBook;
    const yesAsks = (b.asks ?? []).map((l) => ({ price: l.price, size: l.size / MICRO })).sort((a, z) => a.price - z.price);
    // The book is the YES token; buying NO crosses YES bids at 1 − bid.
    const noAsks = (b.bids ?? []).map((l) => ({ price: 1 - l.price, size: l.size / MICRO })).sort((a, z) => a.price - z.price);
    return { yesAsks, noAsks };
  }

  async quote(marketId: string, outcome: Outcome, usd: number): Promise<VenueQuote> {
    const m = await this.market(marketId);
    const newVenue = !!m.venue?.feeModule;
    const { yesAsks, noAsks } = await this.book(marketId);
    const asks = outcome === "yes" ? yesAsks : noAsks;
    const walk = walkAsks(asks, usd, (p) => limitlessFeePerContract(p, newVenue));
    const venueData: LimitlessVenueData = {
      slug: marketId, tokenId: outcome === "yes" ? m.tokens!.yes : m.tokens!.no, exchange: m.venue!.exchange,
      feeModule: m.venue?.feeModule ?? null, negRiskAdapter: m.venue?.adapter ?? null,
    };
    return {
      venue: this.venue, marketId, outcome, usd, avgPrice: walk.avgPrice, contracts: walk.contracts, feeUsd: walk.feeUsd,
      slippageBps: slippageBps(asks[0]?.price ?? walk.avgPrice, walk.avgPrice), venueData,
    };
  }

  async markPrice(marketId: string, outcome: Outcome): Promise<number> {
    const b = (await this.get(`${API}/markets/${encodeURIComponent(marketId)}/orderbook`)) as LmBook;
    if (outcome === "yes") return Math.max(0, ...(b.bids ?? []).map((l) => l.price));
    const asks = (b.asks ?? []).map((l) => l.price);
    return asks.length ? 1 - Math.min(...asks) : 0;
  }
}
