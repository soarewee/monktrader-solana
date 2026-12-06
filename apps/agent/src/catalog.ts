import type { AssetClass, PredictionVenue as RouterVenue, Rail } from "./basket.js";

/**
 * The tradeable universe: what the finance backend can actually execute. The model never writes a product id;
 * it names an entity and tickers, and only what this catalog finds becomes a leg.
 */

/** `macro` is a currency (an FX perp on the pair itself). */
export type EntityKind = "company" | "token" | "commodity" | "macro";

export interface Product {
  rail: Rail;
  /** Exactly what the backend takes as `productId`. */
  productId: string;
  assetClass: AssetClass;
  symbol: string;
  /** Shown to the user, e.g. "Tesla xStock" or "TSLA perp (trade.xyz)". */
  name: string;
  kind: "perp" | "spot";
  /** Only perps can be shorted. */
  shortable: boolean;
  liquidityUsd?: number;
}

export interface PredictionMarket {
  /** The backend's `productId` for a prediction leg. */
  marketId: string;
  rail: "prediction";
  /** Prediction markets on Solana go through Jupiter (Polymarket markets, via Jupiter). */
  venue: RouterVenue;
  /** Event title plus the market's own title when the event has several. */
  title: string;
  rules: string;
  url: string;
  closesAt: string;
  yesPriceUsd: number;
  noPriceUsd: number;
  volumeUsd: number;
}

/** One line of the menu the model picks from: a ticker we can trade and what kind of thing it is. */
export interface Listing {
  ticker: string;
  assetClass: AssetClass;
  /** Set when the same ticker is listed as two different things, so they can be told apart (BP: oil company or Backpack token). */
  name?: string;
}

export interface Catalog {
  /** Everything that can be traded both ways (perps), as tickers. This is the menu the model is held to. */
  listed(): Promise<Listing[]>;
  /** Every product that gives exposure to one of `tickers`, across venues. Empty when nothing is listed. */
  products(tickers: string[], kind: EntityKind): Promise<Product[]>;
  /** Open prediction markets matching a keyword, most traded first. */
  predictions(query: string, limit?: number): Promise<PredictionMarket[]>;
}

export interface LiveCatalogConfig {
  fetch?: typeof fetch;
  hyperliquidUrl?: string;
  jupiterUrl?: string;
  /** HIP-3 dexes the backend executes on, besides Hyperliquid's own perps. */
  hip3Dexes?: string[];
  /** Lifts Jupiter's keyless rate limit (5 token lookups per 10 s). */
  jupiterApiKey?: string;
  /** Tokens thinner than this are left out: thin pools are where fake and rug tokens live. */
  minTokenLiquidityUsd?: number;
  /** xStocks are tagged by their issuer, so a lower bar is safe for them. */
  minXStockLiquidityUsd?: number;
  minPredictionVolumeUsd?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const CACHE_TTL_MS = 10 * 60_000;

/** Reads the venues' public market data when the backend catalog is down: Jupiter tokens and prediction markets. */
export function liveCatalog(config: LiveCatalogConfig = {}): Catalog {
  const fetchFn = config.fetch ?? fetch;
  const jupUrl = (config.jupiterUrl ?? "https://lite-api.jup.ag").replace(/\/$/, "");
  const minTokenLiquidity = config.minTokenLiquidityUsd ?? 1_000_000;
  const minXStockLiquidity = config.minXStockLiquidityUsd ?? 250_000;
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const minVolume = config.minPredictionVolumeUsd ?? 10_000;
  const now = config.now ?? Date.now;

  const getJson = async (url: string, body?: unknown): Promise<unknown> => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchFn(url, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(config.jupiterApiKey && url.startsWith(jupUrl) ? { "x-api-key": config.jupiterApiKey } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.ok) return res.json();
      if (res.status !== 429 || attempt === 2) throw new Error(`${url} answered ${res.status}`);
      // Rate limited: the header says when the window reopens (epoch seconds).
      const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000 - now();
      await sleep(Math.min(Math.max(reset, 1000), 11_000));
    }
  };

  // Perps come from the finance backend's catalog only (Phoenix, Pacifica); there is no live venue fallback for them.
  const hyperliquidPerps = async (): Promise<Map<string, Product[]>> => new Map();

  interface JupToken {
    id: string;
    name: string;
    symbol: string;
    liquidity?: number;
    isVerified?: boolean;
    tags?: string[];
  }
  const tokens = new Map<string, { at: number; token: Promise<Product | undefined> }>();
  const jupiterToken = (symbol: string, xstock: boolean): Promise<Product | undefined> => {
    const key = `${symbol.toUpperCase()}:${xstock}`;
    const cached = tokens.get(key);
    if (cached && now() - cached.at < CACHE_TTL_MS) return cached.token;
    const token = lookUpToken(symbol, xstock);
    tokens.set(key, { at: now(), token });
    token.catch(() => tokens.delete(key));
    return token;
  };
  const lookUpToken = async (symbol: string, xstock: boolean): Promise<Product | undefined> => {
    const minLiquidity = xstock ? minXStockLiquidity : minTokenLiquidity;
    const found = (await getJson(`${jupUrl}/tokens/v2/search?query=${encodeURIComponent(symbol)}`)) as JupToken[];
    const match = found
      .filter((t) => t.symbol.toUpperCase() === symbol.toUpperCase() && t.isVerified)
      .filter((t) => (t.tags ?? []).includes("xstocks") === xstock && (t.liquidity ?? 0) >= minLiquidity)
      .sort((a, b) => (b.liquidity ?? 0) - (a.liquidity ?? 0))[0];
    if (!match) return undefined;
    return {
      rail: "spot",
      productId: match.id,
      assetClass: xstock ? "equity" : "crypto",
      symbol: match.symbol,
      name: xstock ? `${match.name} (Solana, via Jupiter)` : `${match.symbol} (Solana, via Jupiter)`,
      kind: "spot",
      shortable: false,
      liquidityUsd: match.liquidity,
    };
  };

  return {
    async listed() {
      const perps = await hyperliquidPerps();
      const menu = new Map<string, Listing>();
      for (const [ticker, products] of perps) {
        for (const { assetClass } of products) menu.set(`${ticker}:${assetClass}`, { ticker, assetClass });
      }
      return [...menu.values()];
    },

    async products(tickers, kind) {
      const perps = await hyperliquidPerps();
      const found = new Map<string, Product>();
      for (const raw of tickers) {
        const ticker = raw.trim().replace(/^\$/, "").toUpperCase();
        if (!/^[A-Z0-9.]{1,12}$/.test(ticker)) continue;
        for (const perp of perps.get(ticker) ?? []) {
          // A company ticker must not land on a crypto perp that happens to share its letters, and the reverse.
          if ((kind === "token") === (perp.assetClass === "crypto")) found.set(perp.productId, perp);
        }
        const token = await (kind === "token" ? jupiterToken(ticker, false) : jupiterToken(`${ticker}x`, true)).catch(
          () => undefined,
        );
        // A tokenized gold fund keeps its equity class: the swap rail checks the class against the token's tags.
        if (token) found.set(token.productId, token);
      }
      return [...found.values()];
    },

    async predictions(query, limit = 5) {
      return jupiterPredictions(query, limit);
    },
  };

  async function jupiterPredictions(query: string, limit: number): Promise<PredictionMarket[]> {
      interface JupMarket {
        marketId: string;
        status: string;
        title: string;
        closeTime: number;
        rulesPrimary?: string;
        pricing?: { buyYesPriceUsd?: number; buyNoPriceUsd?: number; volume?: number };
      }
      interface JupEvent {
        eventId: string;
        isActive: boolean;
        metadata: { slug: string; title: string };
        markets?: JupMarket[];
      }
      const search = (await getJson(
        `${jupUrl}/prediction/v1/events/search?query=${encodeURIComponent(query)}&includeMarkets=true`,
      )) as { data: JupEvent[] };
      const events = search.data.filter((event) => event.isActive);
      const markets: PredictionMarket[] = [];
      const soon = now() / 1000 + 86_400;
      for (const event of events) {
        for (const market of event.markets ?? []) {
          const yes = (market.pricing?.buyYesPriceUsd ?? 0) / 1e6;
          const no = (market.pricing?.buyNoPriceUsd ?? 0) / 1e6;
          const volume = market.pricing?.volume ?? 0;
          // Skip markets that are closed, about to close, already decided in all but name, or too thin to fill.
          if (market.status !== "open" || market.closeTime < soon || volume < minVolume) continue;
          if (!(yes > 0.03 && yes < 0.97 && no > 0.03 && no < 0.97)) continue;
          const single = event.markets?.length === 1 || /^(yes|no)$/i.test(market.title);
          markets.push({
            marketId: market.marketId,
            rail: "prediction",
            venue: "jupiter",
            title: single ? event.metadata.title : `${event.metadata.title} — ${market.title}`,
            rules: (market.rulesPrimary ?? "").slice(0, 600),
            url: `https://polymarket.com/event/${event.metadata.slug}`,
            closesAt: new Date(market.closeTime * 1000).toISOString(),
            yesPriceUsd: yes,
            noPriceUsd: no,
            volumeUsd: volume,
          });
        }
      }
      return markets.sort((a, b) => b.volumeUsd - a.volumeUsd).slice(0, limit);
  }
}

/** A fixed universe, for tests and offline demos. */
export function staticCatalog(
  products: (Product & { tickers?: string[]; entityKind?: EntityKind })[],
  markets: (PredictionMarket & { keywords: string[] })[] = [],
): Catalog {
  return {
    async listed() {
      const menu = new Map<string, Listing>();
      for (const product of products) {
        for (const ticker of product.tickers ?? [product.symbol]) {
          menu.set(`${ticker.toUpperCase()}:${product.assetClass}`, { ticker: ticker.toUpperCase(), assetClass: product.assetClass });
        }
      }
      return [...menu.values()];
    },

    async products(tickers, kind) {
      const wanted = new Set(tickers.map((t) => t.toUpperCase()));
      return products
        .filter((p) => (p.tickers ?? [p.symbol]).some((t) => wanted.has(t.toUpperCase())))
        .filter((p) => p.entityKind === undefined || p.entityKind === kind)
        .map(({ tickers: _tickers, entityKind: _kind, ...product }) => product);
    },
    async predictions(query, limit = 5) {
      const q = query.toLowerCase();
      return markets
        .filter((m) => m.keywords.some((k) => q.includes(k.toLowerCase())))
        .slice(0, limit)
        .map(({ keywords: _keywords, ...market }) => market);
    },
  };
}

/** Treasury-yield perps (`rates`) aren't listed on any Solana venue, so they stay off. */
const AGENT_CLASSES = new Set<AssetClass>(["crypto", "equity", "private", "commodity", "fx"]);

/**
 * What each currency perp is a price of, by the Solana venues' ticker. Buying USDJPY bets on a stronger dollar, i.e.
 * a weaker yen. A currency perp not in this table stays off the menu until someone has checked how it is quoted:
 * guessing the direction costs the user money. (Ported from the Hyperliquid build's table, 2026-12-03.)
 */
export const FX_PAIRS: Record<string, { pair: string; long: string }> = {
  EURUSD: { pair: "EUR/USD", long: "the euro rises against the dollar" },
  GBPUSD: { pair: "GBP/USD", long: "the pound rises against the dollar" },
  USDJPY: { pair: "USD/JPY", long: "the dollar rises against the yen, so a stronger yen is a short" },
};
const fxKnown = (l: { ticker: string; assetClass: string }): boolean => l.assetClass !== "fx" || l.ticker.toUpperCase() in FX_PAIRS;
/** A currency leg is shown as the pair it trades, so the user reads the direction they are taking. */
const fxNamed = <P extends { assetClass: string; symbol: string; name: string }>(p: P): P => {
  const fx = p.assetClass === "fx" ? FX_PAIRS[p.symbol.toUpperCase()] : undefined;
  return fx ? { ...p, name: p.name.replace(p.symbol, fx.pair) } : p;
};

interface BackendProduct {
  rail: Rail;
  productId: string;
  symbol: string;
  name: string;
  assetClass: string;
  kind: "perp" | "spot";
  shortable: boolean;
  liquidityUsd?: number;
}

/**
 * The finance backend's synced product catalog (`/v1/catalog/*`): one menu for the agent and for fine-tuning data.
 * Falls back to reading the venues live when the backend is down or hasn't synced yet. Prediction search stays on the
 * live path because it needs live prices.
 */
export function backendCatalog(config: { backendUrl: string; fallback: Catalog; fetch?: typeof fetch; timeoutMs?: number }): Catalog {
  const fetchFn = config.fetch ?? fetch;
  const base = config.backendUrl.replace(/\/$/, "");
  const get = async <T>(path: string): Promise<T> => {
    // A hung backend must not hang the agent: give up and read the venues instead.
    const res = await fetchFn(`${base}${path}`, { signal: AbortSignal.timeout(config.timeoutMs ?? 5_000) });
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return (await res.json()) as T;
  };
  const known = (c: string): c is AssetClass => AGENT_CLASSES.has(c as AssetClass);

  return {
    async listed() {
      try {
        const { listings } = await get<{ listings: { ticker: string; assetClass: string; name?: string }[] }>("/v1/catalog/listed");
        const usable = listings.filter((l): l is Listing => known(l.assetClass) && fxKnown(l));
        if (usable.length) return usable;
      } catch {
        // Backend unreachable: read the venues directly below.
      }
      return config.fallback.listed();
    },

    async products(tickers, kind) {
      try {
        const q = `tickers=${tickers.map(encodeURIComponent).join(",")}&kind=${kind}`;
        const { products } = await get<{ products: BackendProduct[] }>(`/v1/catalog/products?${q}`);
        if (!products.length) return config.fallback.products(tickers, kind);
        return products
          .filter((p) => known(p.assetClass) && fxKnown({ ticker: p.symbol, assetClass: p.assetClass }))
          .map(fxNamed)
          .map((p) => ({
            rail: p.rail,
            productId: p.productId,
            // A tokenized gold fund keeps its equity class: the swap rail checks the class against the token's tags.
            assetClass: p.assetClass as AssetClass,
            symbol: p.symbol,
            name: p.name,
            kind: p.kind,
            shortable: p.shortable,
            ...(p.liquidityUsd !== undefined && p.rail === "spot" ? { liquidityUsd: p.liquidityUsd } : {}),
          }));
      } catch {
        return config.fallback.products(tickers, kind);
      }
    },

    predictions(query, limit) {
      return config.fallback.predictions(query, limit);
    },
  };
}
