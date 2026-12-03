import type { PredictionVenueName } from "../domain/types.js";
import { plainRules, titleKey } from "../rails/prediction/book.js";

/** `fx` and `rates` are HIP-3 perps on a currency pair or a Treasury yield; a basket leg can carry either class. */
export type CatalogAssetClass = "crypto" | "equity" | "private" | "commodity" | "fx" | "rates";

export interface CatalogProduct {
  rail: "hyperliquid" | "jupiter-swap";
  /** Exactly what the backend takes as `productId`. */
  productId: string;
  /** hyperliquid (own perps) | a HIP-3 dex name | jupiter */
  venue: string;
  symbol: string;
  name: string;
  assetClass: CatalogAssetClass;
  kind: "perp" | "spot";
  shortable: boolean;
  collateral?: string;
  /** Token issuer for Jupiter stock tokens (xstocks | ondo | prestocks). */
  issuer?: string;
  /** Normalized underlying ticker that groups the same thing across venues (NVDA = xyz:NVDA, io:NVDA, NVDAx, NVDAon). */
  entityKey: string;
  liquidityUsd: number;
  volume24hUsd: number;
}

export interface CatalogMarket {
  venue: PredictionVenueName;
  /** The router's `productId` for this market. */
  marketId: string;
  eventTitle: string;
  title: string;
  rules: string;
  url: string;
  closesAt: string | null;
  tags: string[];
  matchKeys: string[];
  volumeUsd: number;
  liquidityUsd: number;
  executable: boolean;
}

const HL_CATEGORY: Record<string, CatalogAssetClass> = {
  stocks: "equity",
  stock: "equity",
  indices: "equity",
  preipo: "private",
  commodities: "commodity",
  crypto: "crypto",
  fx: "fx",
  rates: "rates",
};
const HIP3_NAMES: Record<string, string> = { xyz: "trade.xyz", io: "EntropyIO", para: "Paragon" };

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Normalized underlying ticker: drops the dex prefix, HL's per-thousand `k`, and the xStocks `x` / Ondo `on` suffix. */
export function entityKey(symbol: string, source: "hyperliquid" | "xstocks" | "ondo" | "prestocks" | "token"): string {
  let s = symbol.trim();
  if (source === "hyperliquid") s = s.slice(s.indexOf(":") + 1).replace(/^k(?=[A-Z])/, "");
  if (source === "xstocks") s = s.replace(/x$/, "");
  if (source === "ondo") s = s.replace(/on$/, "");
  return s.toUpperCase();
}

export interface HlMeta {
  dex: string;
  universe: { name: string; isDelisted?: boolean }[];
}
export type HlCtx = { dayNtlVlm?: string; openInterest?: string; markPx?: string };

/** Hyperliquid perps (own + allowed HIP-3 dexes). `ctxs[dex][i]` lines up with `metas[dex].universe[i]`. */
export function hlProducts(categories: [string, string][], metas: HlMeta[], ctxs: Record<string, HlCtx[]>, collateral: Record<string, string> = {}): CatalogProduct[] {
  const categoryOf = new Map(categories);
  const out: CatalogProduct[] = [];
  for (const meta of metas) {
    meta.universe.forEach(({ name, isDelisted }, i) => {
      if (isDelisted) return;
      // Hyperliquid's own perps are all crypto and carry no category; HIP-3 ones without a class we know are skipped.
      // Labels are not spelled consistently across dexes ("stock", "FX").
      const assetClass = meta.dex === "" ? "crypto" : HL_CATEGORY[(categoryOf.get(name) ?? "").toLowerCase()];
      if (!assetClass) return;
      const ctx = ctxs[meta.dex]?.[i] ?? {};
      const symbol = name.slice(name.indexOf(":") + 1).replace(/^k(?=[A-Z])/, "");
      const where = meta.dex === "" ? "Hyperliquid" : `${HIP3_NAMES[meta.dex] ?? meta.dex} on Hyperliquid`;
      out.push({
        rail: "hyperliquid", productId: name, venue: meta.dex || "hyperliquid", symbol, name: `${symbol} perp (${where})`,
        assetClass, kind: "perp", shortable: true, collateral: collateral[meta.dex] ?? "USDC",
        entityKey: entityKey(name, "hyperliquid"),
        liquidityUsd: num(ctx.openInterest) * num(ctx.markPx), volume24hUsd: num(ctx.dayNtlVlm),
      });
    });
  }
  return out;
}

export interface JupToken {
  id: string;
  name: string;
  symbol: string;
  liquidity?: number;
  isVerified?: boolean;
  tags?: string[];
  stats24h?: { buyVolume?: number; sellVolume?: number };
}

/** Jupiter verified tokens, classed exactly the way the swap rail checks them (`assertAssetClassMatchesTags`). */
export function jupiterProducts(tokens: JupToken[]): CatalogProduct[] {
  const out: CatalogProduct[] = [];
  for (const t of tokens) {
    if (!t.isVerified) continue;
    const tags = t.tags ?? [];
    const has = (x: string) => tags.includes(x);
    let assetClass: CatalogAssetClass;
    let issuer: "xstocks" | "ondo" | "prestocks" | undefined;
    if (has("prestocks")) [assetClass, issuer] = ["private", "prestocks"];
    else if (has("pre-ipo")) continue; // pre-IPO without PreStocks: the rail rejects it either way
    else if (has("stocks") && has("xstocks")) [assetClass, issuer] = ["equity", "xstocks"];
    else if (has("stocks") && has("ondo")) [assetClass, issuer] = ["equity", "ondo"];
    else if (has("stocks") || has("rwa")) continue; // stock/RWA token from an issuer we don't allow
    else assetClass = "crypto";
    out.push({
      rail: "jupiter-swap", productId: t.id, venue: "jupiter", symbol: t.symbol,
      name: issuer ? `${t.name} (Solana, via Jupiter)` : `${t.symbol} (Solana, via Jupiter)`,
      assetClass, kind: "spot", shortable: false, ...(issuer ? { issuer } : {}),
      entityKey: entityKey(t.symbol, issuer ?? "token"),
      liquidityUsd: num(t.liquidity), volume24hUsd: num(t.stats24h?.buyVolume) + num(t.stats24h?.sellVolume),
    });
  }
  return out;
}

export interface GammaEventLite {
  slug: string;
  title: string;
  tags?: { label?: string; slug?: string }[];
  markets?: {
    conditionId: string;
    question: string;
    slug?: string;
    description?: string;
    endDate?: string;
    volumeNum?: number;
    liquidityNum?: number;
    active?: boolean;
    closed?: boolean;
    clobTokenIds?: string;
  }[];
}

const hasBook = (ids: string | undefined): boolean => {
  try {
    const a = JSON.parse(ids ?? "[]") as unknown;
    return Array.isArray(a) && a.length === 2 && a.every((x) => typeof x === "string" && x.length > 0);
  } catch {
    return false;
  }
};

/** Same ids, titles and match keys as the router's Polymarket venue, so a catalog row quotes as-is. */
export function polymarketMarkets(events: GammaEventLite[]): CatalogMarket[] {
  const out: CatalogMarket[] = [];
  for (const e of events) {
    const single = (e.markets?.length ?? 0) <= 1;
    const tags = (e.tags ?? []).map((t) => t.label).filter((l): l is string => !!l);
    for (const m of e.markets ?? []) {
      if (m.closed || m.active === false || !m.conditionId) continue;
      out.push({
        venue: "polymarket", marketId: m.conditionId, eventTitle: e.title, title: single ? e.title : `${e.title} — ${m.question}`,
        rules: plainRules(m.description), url: `https://polymarket.com/event/${e.slug}`, closesAt: m.endDate ?? null, tags,
        matchKeys: [...(m.slug ? [`pm:${m.slug}`] : []), `pm:${e.slug}`, titleKey(m.question)],
        // The router quotes from the CLOB book; a market without both outcome tokens can't be quoted.
        volumeUsd: num(m.volumeNum), liquidityUsd: num(m.liquidityNum), executable: hasBook(m.clobTokenIds),
      });
    }
  }
  return out;
}

export interface LmMarketLite {
  slug: string;
  title: string;
  description?: string;
  status?: string;
  expired?: boolean;
  expirationTimestamp?: number;
  tradeType?: string;
  volumeFormatted?: string;
  categories?: string[];
  tokens?: { yes: string; no: string };
  venue?: { exchange: string; adapter: string | null };
  metadata?: { externalProvider?: string; externalSlug?: string };
}

export function limitlessMarkets(markets: LmMarketLite[]): CatalogMarket[] {
  return markets
    .filter((m) => m.tradeType === "clob" && !m.expired && m.status !== "RESOLVED" && !!m.tokens && !!m.venue?.exchange)
    .map((m) => ({
      venue: "limitless" as const, marketId: m.slug, eventTitle: m.title, title: m.title, rules: plainRules(m.description),
      url: `https://limitless.exchange/markets/${m.slug}`,
      closesAt: m.expirationTimestamp ? new Date(m.expirationTimestamp).toISOString() : null, tags: m.categories ?? [],
      matchKeys: [
        ...(m.metadata?.externalProvider === "polymarket" && m.metadata.externalSlug ? [`pm:${m.metadata.externalSlug}`] : []),
        titleKey(m.title),
      ],
      volumeUsd: num(m.volumeFormatted), liquidityUsd: 0, executable: true,
    }));
}

export interface OpMarketLite {
  marketId: number;
  marketTitle: string;
  rules?: string;
  status: number;
  marketType: number;
  yesTokenId?: string;
  volume24h?: string;
  cutoffAt?: number;
}

/** Opinion is search/compare only (its terms bar our server regions): rows are never executable. */
export function opinionMarkets(list: OpMarketLite[]): CatalogMarket[] {
  return list
    .filter((m) => m.status === 2 && m.marketType === 0 && m.yesTokenId)
    .map((m) => ({
      venue: "opinion" as const, marketId: String(m.marketId), eventTitle: m.marketTitle, title: m.marketTitle, rules: plainRules(m.rules),
      url: `https://app.opinion.trade/detail?topicId=${m.marketId}`, closesAt: m.cutoffAt ? new Date(m.cutoffAt * 1000).toISOString() : null,
      tags: [], matchKeys: [titleKey(m.marketTitle)], volumeUsd: num(m.volume24h), liquidityUsd: 0, executable: false,
    }));
}
