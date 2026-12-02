import { getJson } from "../../../lib/http.js";
import { QuoteRejected } from "../../errors.js";
import { plainRules, slippageBps, titleKey, walkAsks, type Level } from "../book.js";
import type { Outcome, PredictionCandidate, PredictionVenue, VenueExecContext, VenueQuote } from "../types.js";

const GAMMA = "https://gamma-api.polymarket.com";
const CLOB = "https://clob.polymarket.com";

interface GammaMarket {
  question: string;
  description?: string;
  slug?: string;
  conditionId: string;
  clobTokenIds: string; // JSON array [yes, no]
  bestAsk?: number;
  bestBid?: number;
  active?: boolean;
  closed?: boolean;
  endDate?: string;
  liquidityNum?: number;
  volume24hr?: number;
  feeSchedule?: { rate: number | string; exponent: number } | null;
  negRisk?: boolean;
  orderPriceMinTickSize?: number;
}
interface GammaEvent {
  slug: string;
  title: string;
  markets?: GammaMarket[];
}

export interface PolymarketVenueData {
  conditionId: string;
  tokenId: string;
  negRisk: boolean;
  feeRate: number;
  feeExponent: number;
  /** Price increment the CLOB accepts (prices must be multiples of it). */
  tickSize?: number;
}

export interface PolymarketVenueOptions {
  get?: (url: string) => Promise<unknown>;
  /** Our builder taker fee (flat bps of notional, set on the Polymarket builder profile); added on top of the platform fee. */
  builderFeeBps?: number;
  /** Live order submission (session-key client); absent = read/paper only. */
  submit?: PredictionVenue["submit"];
  positions?: PredictionVenue["positions"];
  closeAll?: PredictionVenue["closeAll"];
  now?: () => number;
}

/** Gamma keeps markets active past their endDate until resolution; don't offer or buy one closing within this window. */
const MIN_TIME_TO_CLOSE_MS = 60 * 60 * 1000;

const tokens = (m: GammaMarket): [string, string] => {
  const ids = JSON.parse(m.clobTokenIds) as string[];
  if (ids.length < 2) throw new QuoteRejected(`polymarket market ${m.conditionId} has no outcome tokens`);
  return [ids[0]!, ids[1]!];
};

/** Polymarket direct (CLOB). Reads via gamma + CLOB `/book`; live orders via the session-key client when wired. */
export class PolymarketVenue implements PredictionVenue {
  readonly venue = "polymarket" as const;
  readonly executable = true;
  private readonly get: (url: string) => Promise<unknown>;
  private readonly now: () => number;

  constructor(private readonly opts: PolymarketVenueOptions = {}) {
    this.get = opts.get ?? ((u) => getJson(u, { headers: { accept: "application/json" } }));
    this.now = opts.now ?? Date.now;
    if (opts.submit) this.submit = opts.submit;
    if (opts.positions) this.positions = opts.positions;
    if (opts.closeAll) this.closeAll = opts.closeAll;
  }

  submit?: (quote: VenueQuote, ctx: VenueExecContext) => ReturnType<NonNullable<PredictionVenue["submit"]>>;
  positions?: PredictionVenue["positions"];
  closeAll?: PredictionVenue["closeAll"];

  async search(query: string, limit: number): Promise<PredictionCandidate[]> {
    const r = (await this.get(`${GAMMA}/public-search?q=${encodeURIComponent(query)}&limit_per_type=${limit}&events_status=active`)) as { events?: GammaEvent[] };
    // Per event: open markets, busiest first. Then take round-robin across events (in search order) up to `limit`,
    // so one event with dozens of brackets can't fill every slot.
    const perEvent: PredictionCandidate[][] = [];
    for (const e of r.events ?? []) {
      const single = (e.markets?.length ?? 0) <= 1;
      const open = (e.markets ?? [])
        .filter((m) => !(m.closed || m.active === false || this.closingSoon(m)))
        .sort((a, b) => (b.volume24hr ?? 0) - (a.volume24hr ?? 0));
      perEvent.push(
        open.map((m) => ({
          venue: this.venue,
          marketId: m.conditionId,
          title: single ? e.title : `${e.title} — ${m.question}`,
          rules: plainRules(m.description),
          yesAsk: m.bestAsk ?? null,
          noAsk: m.bestBid != null ? 1 - m.bestBid : null,
          liquidityUsd: m.liquidityNum ?? 0,
          volume24hUsd: m.volume24hr ?? 0,
          closesAt: m.endDate ?? null,
          url: `https://polymarket.com/event/${e.slug}`,
          matchKeys: [...(m.slug ? [`pm:${m.slug}`] : []), `pm:${e.slug}`, titleKey(m.question)],
          executable: true,
        })),
      );
    }
    const out: PredictionCandidate[] = [];
    for (let i = 0; out.length < limit && perEvent.some((ms) => i < ms.length); i++) {
      for (const ms of perEvent) if (i < ms.length && out.length < limit) out.push(ms[i]!);
    }
    return out;
  }

  private closingSoon(m: GammaMarket): boolean {
    const end = m.endDate ? Date.parse(m.endDate) : NaN;
    return Number.isFinite(end) && end < this.now() + MIN_TIME_TO_CLOSE_MS;
  }

  private async market(conditionId: string): Promise<GammaMarket> {
    const r = (await this.get(`${GAMMA}/markets?condition_ids=${encodeURIComponent(conditionId)}`)) as GammaMarket[];
    const m = r[0];
    if (!m) throw new QuoteRejected(`polymarket market ${conditionId} not found`);
    if (m.closed || m.active === false) throw new QuoteRejected(`polymarket market ${conditionId} is closed`);
    return m;
  }

  private async asks(tokenId: string): Promise<Level[]> {
    const b = (await this.get(`${CLOB}/book?token_id=${tokenId}`)) as { asks?: { price: string; size: string }[] };
    // CLOB lists asks worst-first; best ask is last.
    return (b.asks ?? []).map((l) => ({ price: Number(l.price), size: Number(l.size) })).sort((a, b) => a.price - b.price);
  }

  async quote(marketId: string, outcome: Outcome, usd: number): Promise<VenueQuote> {
    const m = await this.market(marketId);
    if (this.closingSoon(m)) throw new QuoteRejected(`polymarket market ${marketId} closes at ${m.endDate} (ended or under 1h left)`);
    const [yes, no] = tokens(m);
    const tokenId = outcome === "yes" ? yes : no;
    const rate = m.feeSchedule ? Number(m.feeSchedule.rate) : 0;
    const exp = m.feeSchedule?.exponent ?? 1;
    const asks = await this.asks(tokenId);
    const builder = (this.opts.builderFeeBps ?? 0) / 10_000;
    const walk = walkAsks(asks, usd, (p) => rate * (p * (1 - p)) ** exp + p * builder);
    const venueData: PolymarketVenueData = {
      conditionId: marketId, tokenId, negRisk: !!m.negRisk, feeRate: rate, feeExponent: exp,
      ...(m.orderPriceMinTickSize ? { tickSize: Number(m.orderPriceMinTickSize) } : {}),
    };
    return {
      venue: this.venue, marketId, outcome, usd, avgPrice: walk.avgPrice, contracts: walk.contracts, feeUsd: walk.feeUsd,
      slippageBps: slippageBps(asks[0]?.price ?? walk.avgPrice, walk.avgPrice), venueData,
    };
  }

  async markPrice(marketId: string, outcome: Outcome): Promise<number> {
    const m = await this.market(marketId);
    const [yes, no] = tokens(m);
    const b = (await this.get(`${CLOB}/book?token_id=${outcome === "yes" ? yes : no}`)) as { bids?: { price: string }[] };
    const bids = (b.bids ?? []).map((l) => Number(l.price));
    return bids.length ? Math.max(...bids) : 0;
  }
}
