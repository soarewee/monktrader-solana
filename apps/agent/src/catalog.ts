import type { AssetClass, PredictionVenue as RouterVenue, Rail } from "./basket.js";

/**
 * The tradeable universe: what the finance backend can actually execute. The model never writes a product id;
 * it names an entity and tickers, and only what this catalog finds becomes a leg.
 */

/** `macro` is a currency or an interest rate: perps only, on the rate itself. */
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
  /** "prediction" = the backend's cross-venue router; "jupiter-prediction" = Polymarket via Jupiter (fallback). */
  rail: "prediction" | "jupiter-prediction";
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
  /** Finance backend base URL: prediction search goes through its cross-venue router; Jupiter is the fallback. */
  backendUrl?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const HL_CATEGORY: Record<string, AssetClass> = {
  stocks: "equity",
  preipo: "private",
  indices: "equity",
  commodities: "commodity",
  crypto: "crypto",
  fx: "fx",
  rates: "rates",
};

/**
 * What each currency perp is a price of. The ticker alone does not say: EUR is euros in dollars, but JPY is
 * dollars in yen (it trades near 160), so buying "JPY" bets on a weaker yen. A currency perp that is not in this
 * table stays off the menu until someone has looked at how it is quoted; guessing the direction costs the user money.
 */
export const FX_PAIRS: Record<string, { pair: string; long: string }> = {
  EUR: { pair: "EUR/USD", long: "the euro rises against the dollar" },
  GBP: { pair: "GBP/USD", long: "the pound rises against the dollar" },
  JPY: { pair: "USD/JPY", long: "the dollar rises against the yen, so a stronger yen is a short" },
};

const fxKnown = (l: { ticker: string; assetClass: string }): boolean => l.assetClass !== "fx" || l.ticker.toUpperCase() in FX_PAIRS;

/** A currency leg is shown as the pair it trades, so the user reads the direction they are taking. */
const fxNamed = <P extends { assetClass: string; symbol: string; name: string }>(product: P): P => {
  const fx = product.assetClass === "fx" ? FX_PAIRS[product.symbol.toUpperCase()] : undefined;
  return fx ? { ...product, name: product.name.replace(product.symbol, fx.pair) } : product;
};

/** Which kind of thing a perp of this class is, so a ticker shared across kinds lands on the right one. */
const KIND_OF_CLASS: Partial<Record<AssetClass, EntityKind>> = { crypto: "token", fx: "macro", rates: "macro" };

const HIP3_NAMES: Record<string, string> = { xyz: "trade.xyz", io: "EntropyIO", para: "Paragon" };

const CACHE_TTL_MS = 10 * 60_000;

/** Reads the venues' public market data: Hyperliquid perps (its own and trade.xyz), Jupiter tokens and prediction markets. */
export function liveCatalog(config: LiveCatalogConfig = {}): Catalog {
  const fetchFn = config.fetch ?? fetch;
  const hlUrl = config.hyperliquidUrl ?? "https://api.hyperliquid.xyz/info";
  const jupUrl = (config.jupiterUrl ?? "https://lite-api.jup.ag").replace(/\/$/, "");
  // Same default as the backend's HL_ALLOWED_DEXES.
  const dexes = config.hip3Dexes ?? ["xyz", "io", "para"];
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

  let universe: { at: number; perps: Promise<Map<string, Product[]>> } | undefined;
  const hyperliquidPerps = (): Promise<Map<string, Product[]>> => {
    if (universe && now() - universe.at < CACHE_TTL_MS) return universe.perps;
    const perps = (async () => {
      const [categories, ...metas] = (await Promise.all([
        getJson(hlUrl, { type: "perpCategories" }),
        getJson(hlUrl, { type: "meta" }),
        ...dexes.map((dex) => getJson(hlUrl, { type: "meta", dex })),
      ])) as [[string, string][], ...{ universe: { name: string; isDelisted?: boolean }[] }[]];
      const categoryOf = new Map(categories);
      // One symbol can be listed on several dexes (NVDA on trade.xyz and EntropyIO): each is its own route.
      const bySymbol = new Map<string, Product[]>();
      for (const meta of metas) {
        for (const { name, isDelisted } of meta.universe) {
          if (isDelisted) continue;
          const colon = name.indexOf(":");
          const dex = colon === -1 ? "" : name.slice(0, colon);
          // Hyperliquid's own perps are all crypto and carry no category; HIP-3 ones without a class we know are skipped.
          const assetClass = dex === "" ? "crypto" : HL_CATEGORY[categoryOf.get(name) ?? ""];
          if (!assetClass) continue;
          // "kPEPE" is PEPE quoted per thousand.
          const symbol = name.slice(colon + 1).replace(/^k(?=[A-Z])/, "");
          const venue = dex === "" ? "Hyperliquid" : `${HIP3_NAMES[dex] ?? dex} on Hyperliquid`;
          const product: Product = {
            rail: "hyperliquid",
            productId: name,
            assetClass,
            symbol,
            name: `${symbol} perp (${venue})`,
            kind: "perp",
            shortable: true,
          };
          const listed = bySymbol.get(symbol.toUpperCase()) ?? [];
          bySymbol.set(symbol.toUpperCase(), [...listed, product]);
        }
      }
      return bySymbol;
    })();
    universe = { at: now(), perps };
    // A failed load must not be cached.
    perps.catch(() => {
      if (universe?.perps === perps) universe = undefined;
    });
    return perps;
  };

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
      rail: "jupiter-swap",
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
      return [...menu.values()].filter(fxKnown);
    },

    async products(tickers, kind) {
      const perps = await hyperliquidPerps();
      const found = new Map<string, Product>();
      for (const raw of tickers) {
        const ticker = raw.trim().replace(/^\$/, "").toUpperCase();
        if (!/^[A-Z0-9.]{1,12}$/.test(ticker)) continue;
        for (const perp of perps.get(ticker) ?? []) {
          // A company ticker must not land on a crypto perp that happens to share its letters, and the reverse;
          // a currency or a yield is its own kind. Companies and commodities share what is left, as before.
          const perpKind = KIND_OF_CLASS[perp.assetClass];
          if ((perpKind ? perpKind === kind : kind === "company" || kind === "commodity") && fxKnown({ ticker, assetClass: perp.assetClass })) {
            found.set(perp.productId, fxNamed(perp));
          }
        }
        // Currencies and yields have no spot token.
        if (kind === "macro") continue;
        const token = await (kind === "token" ? jupiterToken(ticker, false) : jupiterToken(`${ticker}x`, true)).catch(
          () => undefined,
        );
        // A tokenized gold fund keeps its equity class: the swap rail checks the class against the token's tags.
        if (token) found.set(token.productId, token);
      }
      return [...found.values()];
    },

    async predictions(query, limit = 5) {
      if (config.backendUrl) {
        try {
          return await routerPredictions(query, limit);
        } catch {
          // Backend unreachable or erroring: fall back to Polymarket via Jupiter below.
        }
      }
      return jupiterPredictions(query, limit);
    },
  };

  async function routerPredictions(query: string, limit: number): Promise<PredictionMarket[]> {
    interface Candidate {
      venue: string;
      marketId: string;
      title: string;
      rules: string;
      yesAsk: number | null;
      noAsk: number | null;
      volume24hUsd: number;
      liquidityUsd?: number;
      closesAt: string | null;
      url: string;
      executable: boolean;
    }
    const base = config.backendUrl!.replace(/\/$/, "");
    const r = (await getJson(`${base}/v1/prediction/candidates?q=${encodeURIComponent(query)}&limit=${limit}`)) as { candidates: Candidate[] };
    const soonMs = now() + 86_400_000;
    const out: PredictionMarket[] = [];
    for (const c of r.candidates ?? []) {
      if (!c.executable || (c.venue !== "polymarket" && c.venue !== "limitless")) continue;
      const yes = c.yesAsk ?? 0;
      const no = c.noAsk ?? 0;
      if (!(yes > 0.03 && yes < 0.97 && no > 0.03 && no < 0.97)) continue;
      if (c.closesAt && Date.parse(c.closesAt) < soonMs) continue;
      // A floor only for Polymarket: Limitless is thin by nature and the backend quote rejects what can't fill.
      // A quiet day does not make a market dead: one with a deep book passes too. (The market for a club's
      // relegation had $42k resting and $9,965 traded that day, and was cut by $35.)
      if (c.venue === "polymarket" && c.volume24hUsd < minVolume && (c.liquidityUsd ?? 0) < minVolume) continue;
      out.push({
        marketId: c.marketId, rail: "prediction", venue: c.venue, title: c.title, rules: c.rules, url: c.url,
        closesAt: c.closesAt ?? "", yesPriceUsd: yes, noPriceUsd: no, volumeUsd: c.volume24hUsd,
      });
    }
    return out.slice(0, limit * 2);
  }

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
            rail: "jupiter-prediction",
            venue: "polymarket",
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

const AGENT_CLASSES = new Set<AssetClass>(["crypto", "equity", "private", "commodity", "fx", "rates"]);
const MACRO_CLASSES = new Set<string>(["fx", "rates"]);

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
  // Currency and yield legs need a backend that takes them in a basket. One that does also answers `kind=macro`;
  // an older one answers 400, and then those tickers stay off the menu so no basket carries a leg it would reject.
  let macro: Promise<boolean> | undefined;
  const takesMacro = (): Promise<boolean> =>
    (macro ??= get("/v1/catalog/products?tickers=EUR&kind=macro").then(
      () => true,
      () => false,
    ));

  return {
    async listed() {
      try {
        const { listings } = await get<{ listings: { ticker: string; assetClass: string }[] }>("/v1/catalog/listed");
        const withMacro = listings.some((l) => MACRO_CLASSES.has(l.assetClass)) && (await takesMacro());
        const usable = listings.filter((l): l is Listing => known(l.assetClass) && (withMacro || !MACRO_CLASSES.has(l.assetClass)) && fxKnown(l));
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
            ...(p.liquidityUsd !== undefined && p.rail === "jupiter-swap" ? { liquidityUsd: p.liquidityUsd } : {}),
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
