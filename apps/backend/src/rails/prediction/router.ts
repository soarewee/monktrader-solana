import type { ExecutableLeg, Fill, Position, PredictionVenueName, PreparedTx, Quote } from "../../domain/types.js";
import { QuoteRejected } from "../errors.js";
import type { CloseResult, RailAdapter, Signer } from "../RailAdapter.js";
import { costPerContract, selectRoute, type SponsorPolicy } from "./select.js";
import type { Outcome, PredictionCandidate, PredictionVenue, VenueExecContext, VenueQuote } from "./types.js";

const QUOTE_TTL_MS = 10_000;

export interface PredictionRouterOptions {
  venues: PredictionVenue[];
  sponsoredVenues?: PredictionVenueName[];
  maxSponsorPremiumBps?: number;
  now?: () => number;
  /** Live only: resolves the owner addresses + signers for a submit (the engine passes one signer per call). */
  execContext?: (signer: Signer) => Promise<VenueExecContext> | VenueExecContext;
}

interface RouterVenueData {
  venue: PredictionVenueName;
  quote: VenueQuote;
}

/**
 * The `prediction` rail. The agent's model picks market + venue from `candidates()` before the user approves; after
 * approval this router only executes what was approved — it never re-picks. Venues are pluggable clients.
 */
export class PredictionRouter implements RailAdapter {
  readonly rail = "prediction" as const;
  private readonly venues = new Map<PredictionVenueName, PredictionVenue>();
  private readonly now: () => number;
  readonly policy: SponsorPolicy;
  /** venue:marketId → match keys, from the last candidate searches (the same question on other venues). */
  private readonly seen = new Map<string, { venue: PredictionVenueName; marketId: string; matchKeys: string[] }>();

  constructor(private readonly opts: PredictionRouterOptions) {
    for (const v of opts.venues) this.venues.set(v.venue, v);
    this.now = opts.now ?? Date.now;
    this.policy = { sponsoredVenues: opts.sponsoredVenues ?? [], maxSponsorPremiumBps: opts.maxSponsorPremiumBps ?? 0 };
  }

  /** Cross-venue search for the agent. One venue failing does not hide the others; all failing throws. */
  async candidates(query: string, limit: number): Promise<PredictionCandidate[]> {
    const venues = [...this.venues.values()];
    const results = await Promise.allSettled(venues.map((v) => v.search(query, limit)));
    if (results.length > 0 && results.every((r) => r.status === "rejected")) {
      throw (results[0] as PromiseRejectedResult).reason;
    }
    const out = results.flatMap((r, i) =>
      r.status === "fulfilled" ? r.value.map((c) => ({ ...c, executable: c.executable && venues[i]!.executable })) : [],
    );
    for (const c of out) this.seen.set(`${c.venue}:${c.marketId}`, { venue: c.venue, marketId: c.marketId, matchKeys: c.matchKeys });
    return out;
  }

  private venueFor(leg: Pick<ExecutableLeg, "venue">): PredictionVenue {
    if (!leg.venue) throw new QuoteRejected("prediction leg has no venue");
    const v = this.venues.get(leg.venue);
    if (!v) throw new QuoteRejected(`prediction venue ${leg.venue} is not connected`);
    return v;
  }

  async quote(leg: ExecutableLeg): Promise<Quote> {
    const venue = this.venueFor(leg);
    if (!venue.executable) throw new QuoteRejected(`${venue.venue} is search-only; it cannot execute orders`);
    if (!leg.outcome) throw new QuoteRejected("prediction leg requires outcome");
    const q = await venue.quote(leg.productId, leg.outcome, leg.notionalUsd);
    const sponsored = this.policy.sponsoredVenues.includes(venue.venue);
    if (sponsored) await this.enforceBestExecution(q, leg.outcome, leg.notionalUsd);
    const quotedAt = this.now();
    const venueData: RouterVenueData = { venue: venue.venue, quote: q };
    return {
      legId: leg.id,
      rail: this.rail,
      productId: leg.productId,
      side: leg.side,
      notionalUsd: leg.notionalUsd,
      expectedPrice: q.avgPrice,
      expectedSize: q.contracts,
      feeUsd: q.feeUsd,
      slippageBps: q.slippageBps,
      sponsored,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      venueData,
    };
  }

  /**
   * AGENTS.md: a sponsored venue that costs the user more than the best route (beyond the configured premium) is
   * dropped. Compares against the same market on other executable venues known from candidate searches.
   */
  private async enforceBestExecution(q: VenueQuote, outcome: Outcome, usd: number): Promise<void> {
    const rivals = [...this.venues.values()].some((v) => v.venue !== q.venue && v.executable);
    if (!rivals) return; // the only executable venue: there is no better route to lose to
    const me = this.seen.get(`${q.venue}:${q.marketId}`);
    // The map is in memory and empty after a restart: fail closed rather than let a sponsored leg through unchecked.
    if (!me) throw new QuoteRejected(`can't confirm sponsored ${q.venue} is the best route for ${q.marketId}; search candidates again`);
    if (!me.matchKeys.length) return;
    const twins = [...this.seen.values()].filter(
      (o) => o.venue !== q.venue && this.venues.get(o.venue)?.executable && o.matchKeys.some((k) => me.matchKeys.includes(k)),
    );
    const others = (await Promise.allSettled(twins.map((t) => this.venues.get(t.venue)!.quote(t.marketId, outcome, usd))))
      .flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    if (!others.length) return;
    const pick = selectRoute([q, ...others], this.policy);
    if (pick.venue !== q.venue) {
      throw new QuoteRejected(
        `sponsored ${q.venue} costs more than ${pick.venue} for the same market ($${costPerContract(q).toFixed(4)} vs $${costPerContract(pick).toFixed(4)} per contract)`,
      );
    }
  }

  async buildTx(leg: ExecutableLeg, quote: Quote): Promise<PreparedTx> {
    // Venues build and sign at submit time (EIP-712 orders signed against a fresh book); the quote carries the inputs.
    return { legId: leg.id, rail: this.rail, signer: "evm", quote, payload: quote.venueData };
  }

  async simulateFill(prepared: PreparedTx): Promise<Fill> {
    const q = prepared.quote;
    const venue = (q.venueData as RouterVenueData | undefined)?.venue ?? "unknown";
    return {
      legId: prepared.legId, rail: this.rail, mode: "paper", status: "filled", filledSize: q.expectedSize,
      avgPrice: q.expectedPrice, feeUsd: q.feeUsd, ref: `paper-pred-${venue}-${prepared.legId}-${q.quotedAt}`, at: this.now(),
    };
  }

  async submit(prepared: PreparedTx, signer: Signer): Promise<Fill> {
    const data = prepared.payload as RouterVenueData | undefined;
    const base = { legId: prepared.legId, rail: this.rail, mode: "live" as const, at: this.now() };
    if (!data) return { ...base, status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason: "missing route data" };
    const venue = this.venues.get(data.venue);
    if (!venue?.executable || !venue.submit) {
      return { ...base, status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason: `${data.venue} cannot execute live orders yet` };
    }
    if (!this.opts.execContext) {
      return { ...base, status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason: "prediction live execution is not configured" };
    }
    const ctx = await this.opts.execContext(signer);
    return { ...base, ...(await venue.submit(data.quote, ctx)) };
  }

  async status(fill: Fill): Promise<Fill> {
    return fill;
  }

  async positions(owner: string): Promise<Position[]> {
    const lists = await Promise.allSettled(
      [...this.venues.values()].filter((v) => v.executable && v.positions).map((v) => v.positions!({ evm: owner, sol: owner })),
    );
    return lists.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId" | "outcome" | "venue">): Promise<number> {
    const venue = this.venueFor(leg);
    return venue.markPrice(leg.productId, (leg.outcome ?? "yes") as Outcome);
  }

  async closeAll(ctx: { owner: string; signer: Signer }): Promise<CloseResult[]> {
    if (!this.opts.execContext) return [];
    const exec = await this.opts.execContext(ctx.signer);
    const out: CloseResult[] = [];
    for (const v of this.venues.values()) {
      if (!v.executable || !v.closeAll) continue;
      try {
        out.push(...(await v.closeAll(exec)));
      } catch (e) {
        out.push({ rail: this.rail, productId: `${v.venue}:*`, status: "unknown", reason: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }
}
