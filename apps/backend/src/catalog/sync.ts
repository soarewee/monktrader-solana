import type { Db } from "../db/db.js";
import { getJson, HttpError } from "../lib/http.js";
import { backpackStockMints, jupiterPredictionMarkets, jupiterProducts, type CatalogMarket, type CatalogProduct, type JupPredEvent, type JupToken } from "./normalize.js";
import type { CatalogStore, ProductSource } from "./store.js";
import { PHOENIX_API, phoenixProducts, type PhoenixMarket } from "../rails/perp/phoenix.js";
import { PACIFICA_API, pacificaProducts, type PacificaMarket } from "../rails/perp/pacifica.js";
import { jupiterLendProducts, type LendToken } from "../rails/earn/jupiterLend.js";
import { KaminoEarnVenue, kaminoProducts } from "../rails/earn/kamino.js";

/** A venue listing, read page by page so a 40k-market venue never sits in memory at once. */
export type CatalogSource =
  | { kind: "products"; name: ProductSource; pages: () => AsyncIterable<CatalogProduct[]> }
  | { kind: "markets"; name: string; pages: () => AsyncIterable<CatalogMarket[]> };

export interface SourceReport {
  name: string;
  kind: "products" | "markets";
  ok: boolean;
  count: number;
  error?: string;
}
export interface SyncReport {
  startedAt: string;
  finishedAt: string;
  sources: SourceReport[];
}

/**
 * One pass over every source. A source that throws keeps whatever it upserted but is not swept: a partial read must not
 * close the markets it never reached. Sources run one after another (they share the server's venue rate limits).
 */
export async function syncCatalog(store: CatalogStore, sources: CatalogSource[], now: () => Date = () => new Date()): Promise<SyncReport> {
  const startedAt = now();
  const reports: SourceReport[] = [];
  const before = await store.counts();
  for (const s of sources) {
    const at = now();
    let count = 0;
    try {
      for await (const page of s.pages() as AsyncIterable<CatalogProduct[] | CatalogMarket[]>) {
        if (!page.length) continue;
        if (s.kind === "products") await store.upsertProducts(s.name, page as CatalogProduct[], at);
        else await store.upsertMarkets(s.name, page as CatalogMarket[], at);
        count += page.length;
      }
      // A venue answering 200 with an empty or reshaped body would otherwise close everything it listed.
      const had = before[s.kind][s.name] ?? 0;
      if (count === 0 || count < had * MIN_KEEP_RATIO) {
        throw new Error(`only ${count} of ${had} ${s.kind} came back from ${s.name}; not closing the rest`);
      }
      await store.sweep(s.kind, s.name, at);
      reports.push({ name: s.name, kind: s.kind, ok: true, count });
    } catch (e) {
      reports.push({ name: s.name, kind: s.kind, ok: false, count, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { startedAt: startedAt.toISOString(), finishedAt: now().toISOString(), sources: reports };
}

/** A sync that returns less than this share of a source's active rows is treated as a broken read. */
const MIN_KEEP_RATIO = 0.5;

type Get = (url: string) => Promise<unknown>;
const LONG = { timeoutMs: 60_000 };

export interface SourceConfig {
  /** Curated Kamino vaults; omitted = no Kamino source. */
  kaminoVaults?: string[];
  jupiterUrl?: string;
  jupiterApiKey?: string;
  get?: Get;
  sleep?: (ms: number) => Promise<void>;
}

/** Jupiter's free API tier allows 1 request per second; page slower than that and back off on 429. */
const JUP_PAGE_GAP_MS = 1_100;
const JUP_RETRIES = 4;

/** Every venue listing the catalog keeps. */
export function defaultSources(c: SourceConfig): CatalogSource[] {
  const jup = (c.jupiterUrl ?? "https://api.jup.ag").replace(/\/$/, "");
  const get: Get = c.get ?? ((u) => getJson(u, LONG));
  const sleep = c.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const jupGet: Get = c.get ?? ((u) => getJson(u, { ...LONG, ...(c.jupiterApiKey ? { headers: { "x-api-key": c.jupiterApiKey } } : {}) }));
  return [
    {
      kind: "products", name: "jupiter",
      pages: async function* () {
        // Stock tokens are a category on Jupiter (tag=stocks returns nothing); Backpack's own list vouches for its mints.
        const [verified, stocks, backpack] = await Promise.all([
          jupGet(`${jup}/tokens/v2/tag?query=verified`) as Promise<JupToken[]>,
          jupGet(`${jup}/tokens/v2/stocks/24h?limit=100`) as Promise<JupToken[]>,
          get("https://api.backpack.exchange/api/v1/assets").then((a) => backpackStockMints(a as never)),
        ]);
        const seen = new Set(verified.map((t) => t.id));
        yield jupiterProducts([...verified, ...stocks.filter((t) => !seen.has(t.id))], backpack);
      },
    },
    {
      kind: "products", name: "phoenix",
      pages: async function* () {
        yield phoenixProducts((await get(`${PHOENIX_API}/v1/view/exchange/markets`)) as PhoenixMarket[]);
      },
    },
    {
      kind: "products", name: "pacifica",
      pages: async function* () {
        yield pacificaProducts(((await get(`${PACIFICA_API}/api/v1/info`)) as { data: PacificaMarket[] }).data);
      },
    },
    {
      kind: "products", name: "jupiter-lend",
      pages: async function* () {
        yield jupiterLendProducts((await jupGet(`${jup}/lend/v1/earn/tokens`)) as LendToken[]);
      },
    },
    ...(c.kaminoVaults?.length
      ? [{
          kind: "products" as const, name: "kamino" as const,
          pages: async function* () {
            const lend = (await jupGet(`${jup}/lend/v1/earn/tokens`)) as LendToken[];
            const symbols = new Map(lend.map((t) => [t.assetAddress, t.asset.symbol]));
            const venue = new KaminoEarnVenue({ owner: "", vaults: c.kaminoVaults!, ...(c.get ? { get: (p: string) => get(`https://api.kamino.finance${p}`) } : {}) });
            yield await kaminoProducts(venue, (mint) => symbols.get(mint));
          },
        }]
      : []),
    {
      kind: "markets", name: "jupiter-prediction",
      pages: async function* () {
        const PAGE = 50;
        const page = async (start: number) => {
          const url = `${jup}/prediction/v1/events?includeMarkets=true&category=all&sortBy=volume&sortDirection=desc&start=${start}&end=${start + PAGE}`;
          for (let attempt = 0; ; attempt++) {
            try {
              return (await jupGet(url)) as { data?: JupPredEvent[]; pagination?: { hasNext?: boolean } };
            } catch (e) {
              if (!(e instanceof HttpError && e.status === 429) || attempt >= JUP_RETRIES) throw e;
              await sleep(JUP_PAGE_GAP_MS * 2 ** (attempt + 1));
            }
          }
        };
        for (let start = 0; start < PAGE * 200; start += PAGE) {
          if (start > 0) await sleep(JUP_PAGE_GAP_MS);
          const r = await page(start);
          const events = r.data ?? [];
          if (events.length) yield jupiterPredictionMarkets(events);
          if (!events.length || !r.pagination?.hasNext) return;
        }
        throw new Error("jupiter prediction stopped at the page cap; not sweeping");
      },
    },
  ];
}

export type SyncOutcome = { status: "done"; report: SyncReport } | { status: "already_running" };

/** Holds one sync at a time in this process and, with `lock`, across instances. */
export class CatalogSyncer {
  running = false;
  last?: SyncReport;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly opts: {
      store: CatalogStore;
      sources: () => CatalogSource[];
      /** Cross-instance lock: resolves to a release function, or null when another instance holds it. */
      lock?: () => Promise<(() => Promise<void>) | null>;
      now?: () => Date;
      log?: (msg: string) => void;
    },
  ) {}

  async run(): Promise<SyncOutcome> {
    if (this.running) return { status: "already_running" };
    this.running = true;
    try {
      const release = this.opts.lock ? await this.opts.lock() : async () => {};
      if (!release) return { status: "already_running" };
      try {
        const report = await syncCatalog(this.opts.store, this.opts.sources(), this.opts.now);
        this.last = report;
        this.opts.log?.(`catalog sync: ${report.sources.map((s) => `${s.name}=${s.ok ? s.count : `failed(${s.error})`}`).join(" ")}`);
        return { status: "done", report };
      } finally {
        await release();
      }
    } finally {
      this.running = false;
    }
  }

  /** Checks hourly and syncs when the last sync is older than `hours` (also right after boot when stale). */
  startDaily(hours: number): void {
    if (hours <= 0 || this.timer) return;
    const tick = async () => {
      try {
        const { lastSyncAt } = await this.opts.store.counts();
        const age = lastSyncAt ? Date.now() - Date.parse(lastSyncAt) : Infinity;
        if (age >= hours * 3_600_000) await this.run();
      } catch (e) {
        this.opts.log?.(`catalog sync failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    setTimeout(tick, 60_000).unref?.();
    this.timer = setInterval(tick, 3_600_000);
    this.timer.unref?.();
  }
}

const CATALOG_LOCK = 727275;
/** Postgres session advisory lock on a reserved connection (held for the whole sync, released after). */
export function pgCatalogLock(db: Db): () => Promise<(() => Promise<void>) | null> {
  return async () => {
    const conn = await db.reserve();
    let ok = false;
    try {
      const [row] = await conn`SELECT pg_try_advisory_lock(${CATALOG_LOCK}) AS ok`;
      ok = !!row?.ok;
    } finally {
      if (!ok) conn.release();
    }
    if (!ok) return null;
    return async () => {
      try {
        await conn`SELECT pg_advisory_unlock(${CATALOG_LOCK})`;
      } finally {
        conn.release();
      }
    };
  };
}
