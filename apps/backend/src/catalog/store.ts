import type { Db } from "../db/db.js";
import type { CatalogAssetClass, CatalogMarket, CatalogProduct } from "./normalize.js";

/** What the agent names an entity as: a company/fund, a crypto token, a commodity, a macro rate (a currency or a
 *  yield), or cash (a stablecoin to earn on). */
export type EntityKind = "company" | "token" | "commodity" | "macro" | "cash";
/** The venue listing a sync source reads (one source per venue). */
export type ProductSource = "jupiter" | "phoenix" | "pacifica" | "jupiter-lend" | "kamino";

export interface ProductQuery {
  /** Jupiter crypto tokens thinner than this are left out: thin pools are where fake and rug tokens live. */
  minCryptoLiquidityUsd?: number;
  /** Issuer-tagged stock tokens (xStocks, Ondo) need less, but a near-empty pool is not a route. */
  minStockTokenLiquidityUsd?: number;
}
export interface MarketQuery {
  now?: number;
  tags?: string[];
  venues?: string[];
  executableOnly?: boolean;
  minVolumeUsd?: number;
  /** Markets closing sooner than this are left out (no time to act on them). */
  minLeadMs?: number;
  limit?: number;
}
export interface Listing {
  ticker: string;
  assetClass: CatalogAssetClass;
  /** How it can be traded: perp (long/short), spot (long), earn (deposit). */
  kinds: CatalogProduct["kind"][];
  /** Only when the ticker is listed as more than one thing: what this one is. */
  name?: string;
}
export interface Snapshot {
  at: string;
  /** Products come with the first page only (a few thousand rows). */
  products: CatalogProduct[];
  markets: CatalogMarket[];
  /** Pass as `after` for the next page of markets; null on the last page. */
  nextCursor: string | null;
}
export interface SnapshotQuery {
  /** Filters markets by their volume now (volume history isn't kept). */
  minVolumeUsd?: number;
  limit?: number;
  after?: string;
  /** Resolution rules are most of a market's size; left out unless asked for. */
  includeRules?: boolean;
}
export interface CatalogCounts {
  products: Record<string, number>;
  markets: Record<string, number>;
  lastSyncAt: string | null;
}

/**
 * The synced catalog. Upserts mark rows seen at `at`; `sweep` closes a source's rows that the latest successful sync
 * didn't see. Rows are never deleted, so `snapshot(at)` can rebuild what was live at any moment.
 */
export interface CatalogStore {
  upsertProducts(source: ProductSource, rows: CatalogProduct[], at: Date): Promise<void>;
  upsertMarkets(source: string, rows: CatalogMarket[], at: Date): Promise<void>;
  sweep(kind: "products" | "markets", source: string, at: Date): Promise<void>;
  listed(): Promise<Listing[]>;
  products(tickers: string[], kind: EntityKind, q?: ProductQuery): Promise<CatalogProduct[]>;
  predictions(query: string, q?: MarketQuery): Promise<CatalogMarket[]>;
  snapshot(at: Date, opts?: SnapshotQuery): Promise<Snapshot>;
  counts(): Promise<CatalogCounts>;
}

const SNAPSHOT_PAGE = 2_000;
const marketKey = (r: CatalogMarket) => `${r.venue}:${r.marketId}`;
const productKey = (r: CatalogProduct) => `${r.rail}:${r.venue}:${r.productId}`;
/** Postgres can't upsert the same key twice in one statement; venues occasionally repeat a market. Last one wins. */
const dedupe = <T>(rows: T[], key: (r: T) => string): T[] => [...new Map(rows.map((r) => [key(r), r])).values()];
const byDepth = (a: CatalogProduct, b: CatalogProduct) => b.liquidityUsd - a.liquidityUsd || a.productId.localeCompare(b.productId);

const DEFAULTS = { minCryptoLiquidityUsd: 1_000_000, minStockTokenLiquidityUsd: 250_000, minVolumeUsd: 10_000, minLeadMs: 3_600_000, limit: 20 };

export function normalizeTickers(tickers: string[]): string[] {
  return [...new Set(tickers.map((t) => t.trim().replace(/^\$/, "").toUpperCase()).filter((t) => /^[A-Z0-9.]{1,12}$/.test(t)))];
}
const words = (q: string): string[] => q.toLowerCase().split(/\s+/).filter(Boolean);

/** Shared filter so both stores answer `products` the same way. */
/**
 * A ticker means different things per kind: CL is Colgate as a company and crude oil as a commodity. Company = stocks
 * (and pre-IPO); commodity = commodity perps plus stock-wrapped funds on Jupiter (GLDx); token = crypto.
 */
const KIND_CLASSES: Record<EntityKind, Record<CatalogProduct["kind"], CatalogAssetClass[]>> = {
  company: { perp: ["equity", "private"], spot: ["equity", "private"], earn: [] },
  commodity: { perp: ["commodity"], spot: ["equity"], earn: [] },
  token: { perp: ["crypto"], spot: ["crypto"], earn: [] },
  // Currencies and yields trade as perps only; there is no spot token for them.
  macro: { perp: ["fx", "rates"], spot: [], earn: [] },
  cash: { perp: [], spot: [], earn: ["cash"] },
};
/** Thin spot pools are where fake and rug tokens live: a spot row needs depth to count (PreStocks excepted). */
function liquidEnough(r: CatalogProduct, q: Required<ProductQuery>): boolean {
  if (r.kind !== "spot") return true;
  if (r.assetClass === "crypto") return r.liquidityUsd >= q.minCryptoLiquidityUsd;
  if (r.assetClass === "private") return true; // PreStocks: the only route to that exposure; weight caps apply
  return r.liquidityUsd >= q.minStockTokenLiquidityUsd;
}
const KIND_ORDER: CatalogProduct["kind"][] = ["perp", "spot", "earn"];
/** The agent's menu: one listing per (ticker, class), with every way it can be traded. */
function menuOf(rows: CatalogProduct[], names: Pick<CatalogProduct, "entityKey" | "assetClass" | "name">[] = rows): Listing[] {
  const q = { ...DEFAULTS } as Required<ProductQuery>;
  const menu = new Map<string, { ticker: string; assetClass: CatalogAssetClass; kinds: Set<CatalogProduct["kind"]>; name?: string }>();
  for (const r of rows) {
    if (!liquidEnough(r, q)) continue;
    const key = `${r.entityKey}:${r.assetClass}`;
    const l = menu.get(key) ?? { ticker: r.entityKey, assetClass: r.assetClass, kinds: new Set() };
    l.kinds.add(r.kind);
    menu.set(key, l);
  }
  // Any venue's name will do, so every row is read for it, not only the deepest one per kind.
  for (const r of names) {
    const l = menu.get(`${r.entityKey}:${r.assetClass}`);
    if (!l) continue;
    // The venue's own name for it, without the "perp (Venue)" tail. The shortest is the plainest ("NVIDIA").
    const name = r.name.replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+perp$/i, "").trim();
    if (name && name.toUpperCase() !== r.entityKey.toUpperCase() && name.length < (l.name?.length ?? Infinity)) l.name = name;
  }
  // A listing carries the venue's name whenever the venue has one. One ticker can be two different things (BP the
  // oil company and BP the Backpack token), and the agent checks a leg's name against it before anything is bought
  // (a leg called "Hedera" bought HYPE, both seen 2026-12-06).
  return [...menu.values()].map((l) => ({
    ticker: l.ticker,
    assetClass: l.assetClass,
    kinds: KIND_ORDER.filter((k) => l.kinds.has(k)),
    ...(l.name ? { name: l.name } : {}),
  }));
}
function productMatches(r: CatalogProduct, kind: EntityKind, q: Required<ProductQuery>): boolean {
  if (!KIND_CLASSES[kind][r.kind].includes(r.assetClass)) return false;
  if (r.kind !== "spot") return true;
  if (r.assetClass === "crypto") return r.liquidityUsd >= q.minCryptoLiquidityUsd;
  if (r.assetClass === "private") return true; // PreStocks: the only route to that exposure; weight caps apply
  return r.liquidityUsd >= q.minStockTokenLiquidityUsd;
}
function marketOrder(a: CatalogMarket, b: CatalogMarket): number {
  return b.volumeUsd - a.volumeUsd || Number(b.executable) - Number(a.executable) || a.venue.localeCompare(b.venue) || a.marketId.localeCompare(b.marketId);
}

interface Row<T> {
  source: string;
  row: T;
  status: "active" | "closed";
  firstSeen: number;
  lastSeen: number;
  closedAt: number | null;
}

export class MemoryCatalogStore implements CatalogStore {
  private readonly prods = new Map<string, Row<CatalogProduct>>();
  private readonly mkts = new Map<string, Row<CatalogMarket>>();
  private lastSync: number | null = null;

  private put<T>(map: Map<string, Row<T>>, key: string, source: string, row: T, at: number) {
    const old = map.get(key);
    map.set(key, { source, row, status: "active", firstSeen: old?.firstSeen ?? at, lastSeen: at, closedAt: null });
    this.lastSync = Math.max(this.lastSync ?? 0, at);
  }
  async upsertProducts(source: ProductSource, rows: CatalogProduct[], at: Date) {
    for (const r of dedupe(rows, productKey)) this.put(this.prods, productKey(r), source, r, at.getTime());
  }
  async upsertMarkets(source: string, rows: CatalogMarket[], at: Date) {
    for (const r of dedupe(rows, marketKey)) this.put(this.mkts, `${r.venue}:${r.marketId}`, source, r, at.getTime());
  }
  async sweep(kind: "products" | "markets", source: string, at: Date) {
    const map: Map<string, Row<unknown>> = kind === "products" ? this.prods : this.mkts;
    for (const r of map.values()) {
      if (r.source === source && r.status === "active" && r.lastSeen < at.getTime()) Object.assign(r, { status: "closed", closedAt: at.getTime() });
    }
  }
  private active<T>(map: Map<string, Row<T>>): T[] {
    return [...map.values()].filter((r) => r.status === "active").map((r) => r.row);
  }
  async listed() {
    return menuOf(this.active(this.prods));
  }
  async products(tickers: string[], kind: EntityKind, q: ProductQuery = {}) {
    const want = new Set(normalizeTickers(tickers));
    const opts = { ...DEFAULTS, ...q };
    return this.active(this.prods).filter((r) => want.has(r.entityKey) && productMatches(r, kind, opts)).sort(byDepth);
  }
  async predictions(query: string, q: MarketQuery = {}) {
    const o = { ...DEFAULTS, now: Date.now(), ...q };
    const ws = words(query);
    const tags = (o.tags ?? []).map((t) => t.toLowerCase());
    return this.active(this.mkts)
      .filter((r) => (!r.closesAt || Date.parse(r.closesAt) >= o.now + o.minLeadMs) && r.volumeUsd >= o.minVolumeUsd)
      .filter((r) => (!o.executableOnly || r.executable) && (!o.venues?.length || o.venues.includes(r.venue)))
      .filter((r) => !tags.length || r.tags.some((t) => tags.includes(t.toLowerCase())))
      .filter((r) => ws.every((w) => r.title.toLowerCase().includes(w)))
      .sort(marketOrder)
      .slice(0, o.limit);
  }
  async snapshot(at: Date, opts: SnapshotQuery = {}) {
    const t = at.getTime();
    const limit = Math.min(opts.limit ?? SNAPSHOT_PAGE, SNAPSHOT_PAGE);
    const live = <T>(map: Map<string, Row<T>>) => [...map.values()].filter((r) => r.firstSeen <= t && (r.closedAt === null || r.closedAt > t)).map((r) => r.row);
    const all = live(this.mkts)
      .filter((m) => m.volumeUsd >= (opts.minVolumeUsd ?? 0) && (!opts.after || marketKey(m) > opts.after))
      .sort((a, b) => (marketKey(a) < marketKey(b) ? -1 : 1));
    const page = all.slice(0, limit).map((m) => (opts.includeRules ? m : { ...m, rules: "" }));
    return {
      at: at.toISOString(), products: opts.after ? [] : live(this.prods), markets: page,
      nextCursor: all.length > limit ? marketKey(page[page.length - 1]!) : null,
    };
  }
  async counts() {
    const tally = <T>(map: Map<string, Row<T>>) => {
      const c: Record<string, number> = {};
      for (const r of map.values()) if (r.status === "active") c[r.source] = (c[r.source] ?? 0) + 1;
      return c;
    };
    return { products: tally(this.prods), markets: tally(this.mkts), lastSyncAt: this.lastSync ? new Date(this.lastSync).toISOString() : null };
  }
}

const BATCH = 500;
const chunks = <T>(xs: T[]): T[][] => Array.from({ length: Math.ceil(xs.length / BATCH) }, (_, i) => xs.slice(i * BATCH, (i + 1) * BATCH));

type PRow = Record<string, unknown>;
const toProduct = (r: PRow): CatalogProduct => ({
  rail: r.rail as CatalogProduct["rail"], productId: r.product_id as string, venue: r.venue as CatalogProduct["venue"], symbol: r.symbol as string, name: r.name as string,
  assetClass: r.asset_class as CatalogAssetClass, kind: r.kind as CatalogProduct["kind"], shortable: r.shortable as boolean,
  ...(r.collateral ? { collateral: r.collateral as string } : {}), ...(r.issuer ? { issuer: r.issuer as string } : {}),
  entityKey: r.entity_key as string, liquidityUsd: Number(r.liquidity_usd), volume24hUsd: Number(r.volume24h_usd),
});
const toMarket = (r: PRow): CatalogMarket => ({
  venue: r.venue as CatalogMarket["venue"], marketId: r.market_id as string, eventTitle: r.event_title as string, title: r.title as string,
  rules: r.rules as string, url: r.url as string, closesAt: r.closes_at ? new Date(r.closes_at as string).toISOString() : null,
  tags: r.tags as string[], matchKeys: r.match_keys as string[], volumeUsd: Number(r.volume_usd), liquidityUsd: Number(r.liquidity_usd), executable: r.executable as boolean,
});

export class PgCatalogStore implements CatalogStore {
  constructor(private readonly db: Db) {}

  async upsertProducts(source: ProductSource, rows: CatalogProduct[], at: Date) {
    for (const part of chunks(dedupe(rows, productKey))) {
      const values = part.map((r) => ({
        rail: r.rail, product_id: r.productId, source, venue: r.venue, symbol: r.symbol, name: r.name, asset_class: r.assetClass, kind: r.kind,
        shortable: r.shortable, collateral: r.collateral ?? null, issuer: r.issuer ?? null, entity_key: r.entityKey,
        liquidity_usd: r.liquidityUsd, volume24h_usd: r.volume24hUsd, status: "active", first_seen_at: at, last_seen_at: at, closed_at: null,
      }));
      await this.db`
        INSERT INTO catalog_products ${this.db(values)}
        ON CONFLICT (rail, venue, product_id) DO UPDATE SET
          source = EXCLUDED.source, symbol = EXCLUDED.symbol, name = EXCLUDED.name, asset_class = EXCLUDED.asset_class,
          kind = EXCLUDED.kind, shortable = EXCLUDED.shortable, collateral = EXCLUDED.collateral, issuer = EXCLUDED.issuer,
          entity_key = EXCLUDED.entity_key, liquidity_usd = EXCLUDED.liquidity_usd, volume24h_usd = EXCLUDED.volume24h_usd,
          status = 'active', last_seen_at = EXCLUDED.last_seen_at, closed_at = NULL`;
    }
  }

  async upsertMarkets(source: string, rows: CatalogMarket[], at: Date) {
    for (const part of chunks(dedupe(rows, marketKey))) {
      const values = part.map((r) => ({
        venue: r.venue, market_id: r.marketId, source, event_title: r.eventTitle, title: r.title, rules: r.rules, url: r.url,
        closes_at: r.closesAt, tags: r.tags, match_keys: r.matchKeys, volume_usd: r.volumeUsd, liquidity_usd: r.liquidityUsd,
        executable: r.executable, status: "active", first_seen_at: at, last_seen_at: at, closed_at: null,
      }));
      await this.db`
        INSERT INTO catalog_markets ${this.db(values)}
        ON CONFLICT (venue, market_id) DO UPDATE SET
          source = EXCLUDED.source, event_title = EXCLUDED.event_title, title = EXCLUDED.title, rules = EXCLUDED.rules, url = EXCLUDED.url,
          closes_at = EXCLUDED.closes_at, tags = EXCLUDED.tags, match_keys = EXCLUDED.match_keys, volume_usd = EXCLUDED.volume_usd,
          liquidity_usd = EXCLUDED.liquidity_usd, executable = EXCLUDED.executable,
          status = 'active', last_seen_at = EXCLUDED.last_seen_at, closed_at = NULL`;
    }
  }

  async sweep(kind: "products" | "markets", source: string, at: Date) {
    const table = kind === "products" ? "catalog_products" : "catalog_markets";
    await this.db`UPDATE ${this.db(table)} SET status = 'closed', closed_at = ${at} WHERE source = ${source} AND status = 'active' AND last_seen_at < ${at}`;
  }

  async listed() {
    // One row per (ticker, class, kind) is enough to build the menu; the liquidity bar needs the deepest row.
    const rows = await this.db`
      SELECT DISTINCT ON (entity_key, asset_class, kind) *
      FROM catalog_products WHERE status = 'active'
      ORDER BY entity_key, asset_class, kind, liquidity_usd DESC`;
    const names = await this.db`SELECT DISTINCT entity_key, asset_class, name FROM catalog_products WHERE status = 'active'`;
    return menuOf(rows.map(toProduct), names.map((n) => ({ entityKey: n.entity_key as string, assetClass: n.asset_class as CatalogAssetClass, name: n.name as string })));
  }

  async products(tickers: string[], kind: EntityKind, q: ProductQuery = {}) {
    const want = normalizeTickers(tickers);
    if (!want.length) return [];
    const opts = { ...DEFAULTS, ...q };
    const rows = await this.db`SELECT * FROM catalog_products WHERE status = 'active' AND entity_key = ANY(${want})`;
    return rows.map(toProduct).filter((r) => productMatches(r, kind, opts)).sort(byDepth);
  }

  async predictions(query: string, q: MarketQuery = {}) {
    const o = { ...DEFAULTS, now: Date.now(), ...q };
    const patterns = words(query).map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const tags = (o.tags ?? []).map((t) => t.toLowerCase());
    const rows = await this.db`
      SELECT * FROM catalog_markets
      WHERE status = 'active' AND volume_usd >= ${o.minVolumeUsd}
        AND (closes_at IS NULL OR closes_at >= ${new Date(o.now + o.minLeadMs)})
        ${o.executableOnly ? this.db`AND executable` : this.db``}
        ${o.venues?.length ? this.db`AND venue = ANY(${o.venues})` : this.db``}
        ${tags.length ? this.db`AND EXISTS (SELECT 1 FROM unnest(tags) t WHERE lower(t) = ANY(${tags}))` : this.db``}
        ${patterns.length ? this.db`AND title ILIKE ALL(${patterns})` : this.db``}
      ORDER BY volume_usd DESC, executable DESC, venue, market_id
      LIMIT ${o.limit}`;
    return rows.map(toMarket);
  }

  async snapshot(at: Date, opts: SnapshotQuery = {}) {
    const limit = Math.min(opts.limit ?? SNAPSHOT_PAGE, SNAPSHOT_PAGE);
    const live = this.db`first_seen_at <= ${at} AND (closed_at IS NULL OR closed_at > ${at})`;
    const rules = opts.includeRules ? this.db`rules` : this.db`'' AS rules`;
    const [products, markets] = await Promise.all([
      opts.after ? Promise.resolve([]) : this.db`SELECT * FROM catalog_products WHERE ${live}`,
      this.db`
        SELECT venue, market_id, event_title, title, ${rules}, url, closes_at, tags, match_keys, volume_usd, liquidity_usd, executable
        FROM catalog_markets
        WHERE ${live} AND volume_usd >= ${opts.minVolumeUsd ?? 0}
          ${opts.after ? this.db`AND venue || ':' || market_id > ${opts.after}` : this.db``}
        ORDER BY venue || ':' || market_id
        LIMIT ${limit + 1}`,
    ]);
    const page = (markets as PRow[]).slice(0, limit).map(toMarket);
    return {
      at: at.toISOString(), products: (products as PRow[]).map(toProduct), markets: page,
      nextCursor: markets.length > limit ? marketKey(page[page.length - 1]!) : null,
    };
  }

  async counts() {
    const [p, mk, last] = await Promise.all([
      this.db`SELECT source, count(*)::int AS n FROM catalog_products WHERE status = 'active' GROUP BY source`,
      this.db`SELECT source, count(*)::int AS n FROM catalog_markets WHERE status = 'active' GROUP BY source`,
      this.db`SELECT greatest((SELECT max(last_seen_at) FROM catalog_products), (SELECT max(last_seen_at) FROM catalog_markets)) AS at`,
    ]);
    const tally = (rows: PRow[]) => Object.fromEntries(rows.map((r) => [r.source as string, r.n as number]));
    return { products: tally(p), markets: tally(mk), lastSyncAt: last[0]?.at ? new Date(last[0].at as string).toISOString() : null };
  }
}
