import type { Db } from "../db/db.js";
import { getJson, postJson } from "../lib/http.js";
import {
  hlProducts, jupiterProducts, limitlessMarkets, opinionMarkets, polymarketMarkets,
  type CatalogMarket, type CatalogProduct, type GammaEventLite, type HlCtx, type HlMeta, type JupToken, type LmMarketLite, type OpMarketLite,
} from "./normalize.js";
import type { CatalogStore, ProductSource } from "./store.js";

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
type Post = (url: string, body: unknown) => Promise<unknown>;
const LONG = { timeoutMs: 60_000 };

const GAMMA = "https://gamma-api.polymarket.com";
/** Offset paging stops at 2,100 events; keyset paging walks all of them. */
export async function* polymarketPages(get: Get, opts: { maxPages?: number; failOnCap?: boolean } = {}): AsyncIterable<CatalogMarket[]> {
  // ~2,100 events per 30 pages today; the cap only stops a cursor that never ends.
  const maxPages = opts.maxPages ?? 3_000;
  let cursor: string | null | undefined;
  for (let i = 0; i < maxPages; i++) {
    const url = `${GAMMA}/events/keyset?active=true&closed=false&limit=100${cursor ? `&after_cursor=${encodeURIComponent(cursor)}` : ""}`;
    const r = (await get(url)) as { events?: GammaEventLite[]; next_cursor?: string | null };
    const events = r.events ?? [];
    if (!events.length) return;
    yield polymarketMarkets(events);
    cursor = r.next_cursor;
    if (!cursor) return;
  }
  if (opts.failOnCap) throw new Error(`polymarket stopped at the page cap (${maxPages} pages); not sweeping`);
}

export interface SourceConfig {
  hyperliquidUrl?: string;
  /** HIP-3 dexes the backend executes on (`HL_ALLOWED_DEXES`). */
  dexes: string[];
  jupiterUrl?: string;
  jupiterApiKey?: string;
  opinionApiKey?: string;
  get?: Get;
  post?: Post;
}

/** Every venue listing the catalog keeps: what the backend can execute plus Opinion (search/compare only). */
export function defaultSources(c: SourceConfig): CatalogSource[] {
  const get: Get = c.get ?? ((u) => getJson(u, LONG));
  const post: Post = c.post ?? ((u, b) => postJson(u, b, LONG));
  const hl = c.hyperliquidUrl ?? "https://api.hyperliquid.xyz/info";
  const jup = (c.jupiterUrl ?? "https://lite-api.jup.ag").replace(/\/$/, "");
  const jupGet: Get = c.get ?? ((u) => getJson(u, { ...LONG, ...(c.jupiterApiKey ? { headers: { "x-api-key": c.jupiterApiKey } } : {}) }));

  const sources: CatalogSource[] = [
    {
      kind: "products", name: "hyperliquid",
      pages: async function* () {
        const dexes = ["", ...c.dexes];
        const [categories, ...both] = await Promise.all([
          post(hl, { type: "perpCategories" }) as Promise<[string, string][]>,
          ...dexes.map((dex) => post(hl, { type: "metaAndAssetCtxs", ...(dex ? { dex } : {}) }) as Promise<[{ universe: HlMeta["universe"] }, HlCtx[]]>),
        ]);
        const metas = both.map(([meta], i) => ({ dex: dexes[i]!, universe: meta.universe }));
        const ctxs = Object.fromEntries(both.map(([, ctx], i) => [dexes[i]!, ctx]));
        yield hlProducts(categories, metas, ctxs);
      },
    },
    {
      kind: "products", name: "jupiter",
      pages: async function* () {
        yield jupiterProducts((await jupGet(`${jup}/tokens/v2/tag?query=verified`)) as JupToken[]);
      },
    },
    { kind: "markets", name: "polymarket", pages: () => polymarketPages(get, { failOnCap: true }) },
    {
      kind: "markets", name: "limitless",
      pages: async function* () {
        for (let page = 1; page <= 100; page++) {
          const r = (await get(`https://api.limitless.exchange/markets/active?page=${page}&limit=25`)) as { data?: LmMarketLite[]; totalMarketsCount?: number };
          const data = r.data ?? [];
          if (!data.length) return;
          yield limitlessMarkets(data);
          if (page * 25 >= (r.totalMarketsCount ?? 0)) return;
        }
        throw new Error("limitless stopped at the page cap; not sweeping");
      },
    },
  ];
  if (c.opinionApiKey) {
    const key = c.opinionApiKey;
    sources.push({
      kind: "markets", name: "opinion",
      pages: async function* () {
        const og: Get = c.get ?? ((u) => getJson(u, { ...LONG, headers: { apikey: key } }));
        for (let page = 1; page <= 50; page++) {
          const r = (await og(`https://openapi.opinion.trade/openapi/market?page=${page}&limit=20&status=activated&marketType=0`)) as { result?: { list?: OpMarketLite[]; total?: number } };
          const list = r.result?.list ?? [];
          if (!list.length) return;
          yield opinionMarkets(list);
          if (list.length < 20 || (r.result?.total !== undefined && page * 20 >= r.result.total)) return;
        }
        throw new Error("opinion stopped at the page cap; not sweeping");
      },
    });
  }
  return sources;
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
