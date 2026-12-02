import { getJson } from "../../../lib/http.js";
import { QuoteRejected } from "../../errors.js";
import { plainRules, titleKey } from "../book.js";
import type { Outcome, PredictionCandidate, PredictionVenue, VenueQuote } from "../types.js";

const API = "https://openapi.opinion.trade/openapi";
const LIST_TTL_MS = 5 * 60_000;

interface OpMarket {
  marketId: number;
  marketTitle: string;
  rules?: string;
  status: number; // 2 = Activated
  marketType: number; // 0 binary
  yesTokenId?: string;
  noTokenId?: string;
  volume24h?: string;
  cutoffAt?: number;
}
interface OpEnvelope<T> {
  code: number;
  result: T;
}

export interface OpinionVenueOptions {
  apiKey: string;
  get?: (url: string) => Promise<unknown>;
  now?: () => number;
}

/**
 * Opinion (BNB Chain) — search/compare only. Its terms bar Singapore, the EU/EEA, the UK and Korea, so we never
 * execute there; quotes always reject. The Open API has no search, so the active list is cached and filtered locally.
 */
export class OpinionVenue implements PredictionVenue {
  readonly venue = "opinion" as const;
  readonly executable = false;
  private readonly get: (url: string) => Promise<unknown>;
  private readonly now: () => number;
  private cache?: { at: number; list: OpMarket[] };

  constructor(private readonly opts: OpinionVenueOptions) {
    this.get = opts.get ?? ((u) => getJson(u, { headers: { apikey: opts.apiKey } }));
    this.now = opts.now ?? Date.now;
  }

  private async active(): Promise<OpMarket[]> {
    if (this.cache && this.now() - this.cache.at < LIST_TTL_MS) return this.cache.list;
    const r = (await this.get(`${API}/market?page=1&limit=20&status=activated&marketType=0&sortBy=5`)) as OpEnvelope<{ list: OpMarket[] }>;
    const list = (r.result?.list ?? []).filter((m) => m.status === 2 && m.marketType === 0 && m.yesTokenId);
    this.cache = { at: this.now(), list };
    return list;
  }

  private async bestAsk(tokenId: string): Promise<number | null> {
    const r = (await this.get(`${API}/token/orderbook?token_id=${encodeURIComponent(tokenId)}`)) as OpEnvelope<{ asks?: { price: string }[] }>;
    const asks = (r.result?.asks ?? []).map((l) => Number(l.price)).filter((p) => p > 0 && p < 1);
    return asks.length ? Math.min(...asks) : null;
  }

  async search(query: string, limit: number): Promise<PredictionCandidate[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = (await this.active()).filter((m) => words.every((w) => m.marketTitle.toLowerCase().includes(w))).slice(0, limit);
    return Promise.all(
      hits.map(async (m) => ({
        venue: this.venue,
        marketId: String(m.marketId),
        title: m.marketTitle,
        rules: plainRules(m.rules),
        yesAsk: m.yesTokenId ? await this.bestAsk(m.yesTokenId).catch(() => null) : null,
        noAsk: m.noTokenId ? await this.bestAsk(m.noTokenId).catch(() => null) : null,
        liquidityUsd: 0,
        volume24hUsd: Number(m.volume24h ?? 0),
        closesAt: m.cutoffAt ? new Date(m.cutoffAt * 1000).toISOString() : null,
        url: `https://app.opinion.trade/detail?topicId=${m.marketId}`,
        matchKeys: [titleKey(m.marketTitle)],
        executable: false,
      })),
    );
  }

  async quote(marketId: string, _outcome?: Outcome, _usd?: number): Promise<VenueQuote> {
    throw new QuoteRejected(`opinion is search-only (market ${marketId}); orders are not routed there`);
  }

  async markPrice(marketId: string, outcome: Outcome): Promise<number> {
    const m = (await this.active()).find((x) => String(x.marketId) === marketId);
    const token = outcome === "yes" ? m?.yesTokenId : m?.noTokenId;
    return token ? ((await this.bestAsk(token)) ?? 0) : 0;
  }
}
