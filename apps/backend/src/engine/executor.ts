import type { ExecutableLeg, ExecutionMode, Fill, PreparedTx, Quote, Rail, VenueId } from "../domain/types.js";
import type { RailAdapter, Signer } from "../rails/RailAdapter.js";

export class LiveTradingDisabledError extends Error {
  constructor() {
    super("live trading is disabled; set ALLOW_LIVE_TRADING=true to enable");
    this.name = "LiveTradingDisabledError";
  }
}

export interface ExecutorOptions {
  mode: ExecutionMode;
  /** Must be explicitly true for live mode. Wired from ALLOW_LIVE_TRADING. */
  allowLive: boolean;
  /** Signers by kind; required only in live mode. */
  signers?: Partial<Record<Signer["kind"], Signer>>;
  now?: () => number;
}

export interface LegResult {
  leg: ExecutableLeg;
  quote?: Quote;
  fill?: Fill;
  error?: string;
  /** Non-fatal note, e.g. paper fill recorded although the tx could not be built. */
  warning?: string;
  /** The venue the leg was quoted/filled on (category routers). */
  venue?: VenueId;
}

export class Executor {
  private readonly adapters: Map<Rail, RailAdapter>;
  private readonly now: () => number;

  constructor(adapters: RailAdapter[], private readonly opts: ExecutorOptions) {
    this.adapters = new Map(adapters.map((a) => [a.rail, a]));
    this.now = opts.now ?? Date.now;
    if (opts.mode === "live" && !opts.allowLive) throw new LiveTradingDisabledError();
  }

  async executeLeg(leg: ExecutableLeg): Promise<LegResult> {
    const adapter = this.adapters.get(leg.rail);
    if (!adapter) return { leg, error: `no adapter for rail ${leg.rail}` };
    try {
      // Identical path for paper and live up to this point.
      const quote = await adapter.quote(leg);
      if (quote.expiresAt <= this.now()) return { leg, quote, error: "quote expired before build" };
      let fill: Fill;
      if (this.opts.mode === "paper") {
        // Same path as live: build the tx. Paper users may have unfunded wallets or be in a
        // venue-blocked region; the quote is still real, so fill from it and warn.
        let prepared: PreparedTx;
        let warning: string | undefined;
        try {
          prepared = await adapter.buildTx(leg, quote);
        } catch (e) {
          warning = `tx not built: ${e instanceof Error ? e.message : String(e)}`;
          prepared = { legId: leg.id, rail: leg.rail, signer: "solana", quote, payload: null };
        }
        fill = await adapter.simulateFill(prepared);
        const venue = quote.venue ? { venue: quote.venue } : {};
        return warning ? { leg, quote, fill, warning, ...venue } : { leg, quote, fill, ...venue };
      } else {
        const prepared = await adapter.buildTx(leg, quote);
        if (!this.opts.allowLive) throw new LiveTradingDisabledError();
        const signer = this.opts.signers?.[prepared.signer];
        if (!signer) return { leg, quote, error: `no ${prepared.signer} signer configured` };
        fill = await adapter.submit(prepared, signer);
      }
      return { leg, quote, fill, ...(quote.venue ? { venue: quote.venue } : {}) };
    } catch (e) {
      if (e instanceof LiveTradingDisabledError) throw e;
      return { leg, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Live execution of a user-approved basket. Each leg is re-quoted; if the fresh price is worse
   * than the approved one by more than maxDriftBps (long: higher, short: lower) the leg is refused
   * and nothing is signed for it. A leg quoted by a category router is re-quoted only on the venue it was approved on.
   */
  async executeApproved(legs: ExecutableLeg[], approved: Map<string, Pick<Quote, "expectedPrice" | "venue">>, opts: { maxDriftBps: number }): Promise<LegResult[]> {
    if (this.opts.mode !== "live" || !this.opts.allowLive) throw new LiveTradingDisabledError();
    const tol = opts.maxDriftBps / 10_000;
    // Phase 1: re-quote every leg. The user approved a whole (often hedged) basket, so any refusal
    // aborts the basket before anything is signed.
    const checked = await Promise.all(
      legs.map(async (given): Promise<{ leg: ExecutableLeg; quote?: Quote; error?: string }> => {
        const ok = approved.get(given.id);
        if (!ok) return { leg: given, error: "leg not approved" };
        const leg = ok.venue ? { ...given, venue: ok.venue } : given;
        const adapter = this.adapters.get(leg.rail);
        if (!adapter) return { leg, error: `no adapter for rail ${leg.rail}` };
        try {
          const quote = await adapter.quote(leg);
          const worse = leg.side === "short" ? quote.expectedPrice < ok.expectedPrice * (1 - tol) : quote.expectedPrice > ok.expectedPrice * (1 + tol);
          if (worse) return { leg, quote, error: `price_moved: approved ${ok.expectedPrice}, now ${quote.expectedPrice} (> ${opts.maxDriftBps} bps)` };
          return { leg, quote };
        } catch (e) {
          return { leg, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
    const failed = checked.filter((c) => c.error);
    if (failed.length) {
      const why = failed.map((f) => `${f.leg.id}: ${f.error}`).join("; ");
      return checked.map((c) => ({ leg: c.leg, ...(c.quote ? { quote: c.quote } : {}), error: c.error ?? `basket aborted (${why})` }));
    }
    // Phase 2: build every leg, one after another, before submitting any. A leg that can't be built (isolated-only
    // market, venue refusal) aborts the whole basket, and sequential builds let a venue count margin earlier legs
    // already claimed. Nothing is signed until every leg is built.
    const built: { leg: ExecutableLeg; quote: Quote; prepared?: PreparedTx; error?: string }[] = [];
    for (const { leg, quote } of checked) {
      try {
        built.push({ leg, quote: quote!, prepared: await this.adapters.get(leg.rail)!.buildTx(leg, quote!) });
      } catch (e) {
        built.push({ leg, quote: quote!, error: e instanceof Error ? e.message : String(e) });
        break;
      }
    }
    const buildFailed = built.find((b) => b.error);
    if (buildFailed) {
      const why = `${buildFailed.leg.id}: ${buildFailed.error}`;
      return checked.map((c) => ({ leg: c.leg, ...(c.quote ? { quote: c.quote } : {}), error: c.leg === buildFailed.leg ? buildFailed.error! : `basket aborted (${why})` }));
    }
    // Phase 3: sign + submit.
    return Promise.all(
      built.map(async ({ leg, quote, prepared }): Promise<LegResult> => {
        const adapter = this.adapters.get(leg.rail)!;
        try {
          const signer = this.opts.signers?.[prepared!.signer];
          if (!signer) return { leg, quote, error: `no ${prepared!.signer} signer configured` };
          return { leg, quote, fill: await adapter.submit(prepared!, signer), ...(quote?.venue ? { venue: quote.venue } : {}) };
        } catch (e) {
          return { leg, quote, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
  }

  /** Quote only (no build, no fill) — for showing the user a basket before approval. */
  async quoteBasket(legs: ExecutableLeg[]): Promise<{ leg: ExecutableLeg; quote?: Quote; error?: string }[]> {
    return Promise.all(
      legs.map(async (leg) => {
        const adapter = this.adapters.get(leg.rail);
        if (!adapter) return { leg, error: `no adapter for rail ${leg.rail}` };
        try {
          return { leg, quote: await adapter.quote(leg) };
        } catch (e) {
          return { leg, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
  }

  /** Legs run independently; one failing leg does not abort the others. */
  async executeBasket(legs: ExecutableLeg[]): Promise<LegResult[]> {
    return Promise.all(legs.map((l) => this.executeLeg(l)));
  }
}
