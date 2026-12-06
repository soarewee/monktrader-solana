import { PHOENIX_API } from "./phoenix.js";

/** One push from Phoenix's `allMids` stream: every market's mid price, by venue symbol. */
export interface MidsUpdate {
  mids: Record<string, number>;
}

export interface PhoenixMidFeedOptions {
  /** Opens the stream; ends or throws when the socket drops. Default: the Rise SDK's anonymous WebSocket client. */
  open?: (signal: AbortSignal) => AsyncIterable<MidsUpdate>;
  /** A mid older than this is not served (the caller falls back to the order book). */
  maxAgeMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onError?: (e: unknown) => void;
}

/** Phoenix pushes the full table about every 5 seconds (measured 2026-12-06), so three missed pushes means stale. */
const MAX_AGE_MS = 20_000;
const BACKOFF_MS = [1_000, 2_000, 5_000, 15_000];

async function* sdkStream(signal: AbortSignal): AsyncIterable<MidsUpdate> {
  const { createPhoenixWsClient } = await import("@ellipsis-labs/rise");
  const client = createPhoenixWsClient({ url: `${PHOENIX_API.replace(/^http/, "ws")}/v1/ws`, authMode: "anonymous" } as never) as unknown as {
    allMids(signal?: AbortSignal): AsyncIterable<MidsUpdate>;
    close(): void;
  };
  try {
    yield* client.allMids(signal);
  } finally {
    client.close();
  }
}

/**
 * Live Phoenix mid prices from one WebSocket subscription, kept in memory for the whole process.
 *
 * Marking a position used to cost one REST order-book call each, and Phoenix answers 429 after about 18 calls in a
 * row from one IP (measured 2026-12-06), so "Your takes" showed "No price" whenever a few people looked at once.
 * The stream carries all markets in one message, so marks no longer spend that budget at all.
 */
export class PhoenixMidFeed {
  private readonly mids = new Map<string, number>();
  private at = 0;
  private stop?: AbortController;
  private readonly now: () => number;

  constructor(private readonly opts: PhoenixMidFeedOptions = {}) {
    this.now = opts.now ?? Date.now;
  }

  /** Starts the subscription and keeps it up (reconnecting with backoff) until `close()`. */
  start(): this {
    if (this.stop) return this;
    const stop = (this.stop = new AbortController());
    void this.run(stop.signal);
    return this;
  }

  close(): void {
    this.stop?.abort();
    this.stop = undefined;
  }

  /** The mid for a venue symbol ("NVDA"), or undefined when the stream has nothing fresh for it. */
  mid = (symbol: string): number | undefined => {
    if (this.now() - this.at > (this.opts.maxAgeMs ?? MAX_AGE_MS)) return undefined;
    const px = this.mids.get(symbol);
    return px !== undefined && Number.isFinite(px) && px > 0 ? px : undefined;
  };

  /** When the last push arrived (ms), 0 before the first. */
  get lastAt(): number {
    return this.at;
  }

  private async run(signal: AbortSignal): Promise<void> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let failures = 0; !signal.aborted; ) {
      try {
        for await (const u of (this.opts.open ?? sdkStream)(signal)) {
          for (const [symbol, px] of Object.entries(u.mids)) this.mids.set(symbol, px);
          this.at = this.now();
          failures = 0;
        }
      } catch (e) {
        if (!signal.aborted) this.opts.onError?.(e);
      }
      if (signal.aborted) return;
      await sleep(BACKOFF_MS[Math.min(failures++, BACKOFF_MS.length - 1)]!);
    }
  }
}
