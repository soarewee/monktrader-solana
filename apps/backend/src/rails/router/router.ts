import type { Alternative, ExecutableLeg, Fill, Position, PreparedTx, Quote, Rail, VenueId } from "../../domain/types.js";
import { QuoteRejected } from "../errors.js";
import type { CloseResult, RailAdapter, Signer } from "../RailAdapter.js";
import { selectRoute, type SponsorPolicy } from "./select.js";
import type { Venue, VenueQuote } from "./venue.js";

const QUOTE_TTL_MS = 20_000;

export interface CategoryRouterOptions {
  rail: Rail;
  venues: Venue[];
  sponsoredVenues?: VenueId[];
  maxSponsorPremiumBps?: number;
  now?: () => number;
  quoteTtlMs?: number;
}

interface RouterVenueData {
  venue: VenueId;
  vq: VenueQuote;
}
interface RouterPayload extends RouterVenueData {
  tx: unknown;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * One rail per product category. Quotes every executable venue that serves the product, picks the best for the user
 * (sponsors only within the premium cap) and pins it in the quote. After approval only the pinned venue is used:
 * the executor re-quotes with `leg.venue` set to it.
 */
export class CategoryRouter implements RailAdapter {
  readonly rail: Rail;
  readonly policy: SponsorPolicy;
  private readonly venues: Venue[];
  private readonly now: () => number;

  constructor(private readonly opts: CategoryRouterOptions) {
    this.rail = opts.rail;
    this.venues = opts.venues;
    this.now = opts.now ?? Date.now;
    this.policy = { sponsoredVenues: opts.sponsoredVenues ?? [], maxSponsorPremiumBps: opts.maxSponsorPremiumBps ?? 0 };
  }

  venue(id: VenueId): Venue | undefined {
    return this.venues.find((v) => v.id === id);
  }

  private async candidates(leg: ExecutableLeg): Promise<Venue[]> {
    if (leg.venue) {
      const v = this.venue(leg.venue);
      if (!v) throw new QuoteRejected(`${leg.venue} is not a ${this.rail} venue`);
      if (!v.executable) throw new QuoteRejected(`${leg.venue} cannot execute orders`);
      return [v];
    }
    const listed = await Promise.all(this.venues.map(async (v) => v.executable && (await v.lists(leg.productId).catch(() => false))));
    return this.venues.filter((_, i) => listed[i]);
  }

  async quote(leg: ExecutableLeg): Promise<Quote> {
    const venues = await this.candidates(leg);
    if (!venues.length) throw new QuoteRejected(`no venue serves ${this.rail} ${leg.productId}`);
    const settled = await Promise.allSettled(venues.map((v) => v.quote(leg)));
    const ok = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    if (!ok.length) throw (settled[0] as PromiseRejectedResult).reason;
    const pick = selectRoute(ok, this.policy);
    const alternatives: Alternative[] = settled.flatMap((r, i): Alternative[] => {
      if (r.status === "rejected") return [{ venue: venues[i]!.id, error: reason(r.reason) }];
      if (r.value === pick) return [];
      return [{ venue: r.value.venue, score: r.value.score, expectedPrice: r.value.expectedPrice, feeUsd: r.value.feeUsd }];
    });
    const quotedAt = this.now();
    const { venue, score: _score, ...rest } = pick;
    const venueData: RouterVenueData = { venue, vq: pick };
    return {
      ...rest,
      legId: leg.id,
      rail: this.rail,
      venue,
      alternatives,
      sponsored: this.policy.sponsoredVenues.includes(venue),
      quotedAt,
      expiresAt: Math.min(pick.expiresAt, quotedAt + (this.opts.quoteTtlMs ?? QUOTE_TTL_MS)),
      venueData,
    };
  }

  private pinned(quote: Quote): RouterVenueData & { v: Venue } {
    const d = quote.venueData as RouterVenueData | undefined;
    const v = d && this.venue(d.venue);
    if (!d || !v) throw new QuoteRejected("quote has no venue route");
    return { ...d, v };
  }

  async buildTx(leg: ExecutableLeg, quote: Quote): Promise<PreparedTx> {
    const { venue, vq, v } = this.pinned(quote);
    const payload: RouterPayload = { venue, vq, tx: await v.buildTx(leg, vq) };
    return { legId: leg.id, rail: this.rail, signer: "solana", quote, payload };
  }

  async simulateFill(prepared: PreparedTx): Promise<Fill> {
    const q = prepared.quote;
    return {
      legId: prepared.legId, rail: this.rail, mode: "paper", status: "filled", filledSize: q.expectedSize, avgPrice: q.expectedPrice,
      feeUsd: q.feeUsd, ref: `paper-${this.rail}-${q.venue ?? "unknown"}-${prepared.legId}-${q.quotedAt}`, at: this.now(),
    };
  }

  async submit(prepared: PreparedTx, signer: Signer): Promise<Fill> {
    const base = { legId: prepared.legId, rail: this.rail, mode: "live" as const };
    const p = prepared.payload as RouterPayload | undefined;
    const v = p && this.venue(p.venue);
    if (!p || !v) return { ...base, at: this.now(), status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason: "missing venue route" };
    const r = await v.submit(p.tx, p.vq, { owner: signer.address, signer });
    return { ...base, ...r, at: this.now() };
  }

  async status(fill: Fill): Promise<Fill> {
    return fill;
  }

  async positions(owner: string): Promise<Position[]> {
    const lists = await Promise.allSettled(this.venues.map(async (v) => (await v.positions(owner)).map((p) => ({ ...p, venue: v.id }))));
    return lists.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId" | "outcome" | "venue">): Promise<number> {
    if (leg.venue) {
      const v = this.venue(leg.venue);
      if (!v) throw new QuoteRejected(`${leg.venue} is not a ${this.rail} venue`);
      return v.markPrice(leg);
    }
    for (const v of this.venues) if (await v.lists(leg.productId).catch(() => false)) return v.markPrice(leg);
    throw new QuoteRejected(`no venue serves ${this.rail} ${leg.productId}`);
  }

  async closeAll(ctx: { owner: string; signer: Signer }, opts?: { onlyMints?: string[] }): Promise<CloseResult[]> {
    const out: CloseResult[] = [];
    for (const v of this.venues) {
      if (!v.closeAll) continue;
      try {
        out.push(...(await v.closeAll(ctx, opts)));
      } catch (e) {
        out.push({ rail: this.rail, productId: `${v.id}:*`, status: "unknown", reason: reason(e) });
      }
    }
    return out;
  }
}
