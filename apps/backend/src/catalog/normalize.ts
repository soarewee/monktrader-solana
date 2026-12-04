import type { Rail, VenueId } from "../domain/types.js";
/** Normalised title key used to match the same question across venues (deterministic, no model). */
export const titleKey = (title: string): string =>
  `t:${title.toLowerCase().replace(/[^a-z0-9$%. ]+/g, " ").replace(/\s+/g, " ").trim()}`;

/** Strips HTML and trims resolution text for the agent. */
export const plainRules = (text: string | undefined | null): string =>
  (text ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);

/** `fx` and `rates` are perps on a currency pair or a Treasury yield (a basket leg can carry either); `cash` is earn. */
export type CatalogAssetClass = "crypto" | "equity" | "private" | "commodity" | "fx" | "rates" | "cash";

export interface CatalogProduct {
  /** The category rail that executes it. */
  rail: Rail;
  /** Exactly what the backend takes as `productId` (perp: canonical underlying, spot: mint, earn: asset mint). */
  productId: string;
  /** The venue that lists it; the same product on several venues is one row per venue. */
  venue: VenueId;
  symbol: string;
  name: string;
  assetClass: CatalogAssetClass;
  kind: "perp" | "spot" | "earn";
  shortable: boolean;
  collateral?: string;
  /** Token issuer for stock tokens (xstocks | ondo | backpack | prestocks). */
  issuer?: string;
  /** Normalized underlying ticker that groups the same thing across venues (NVDA = xyz:NVDA, io:NVDA, NVDAx, NVDAon). */
  entityKey: string;
  liquidityUsd: number;
  volume24hUsd: number;
}

export interface CatalogMarket {
  venue: VenueId;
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

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Normalized underlying ticker: drops the dex prefix, HL's per-thousand `k`, and the xStocks `x` / Ondo `on` suffix. */
export function entityKey(symbol: string, source: "xstocks" | "ondo" | "backpack" | "prestocks" | "token"): string {
  let s = symbol.trim();
  if (source === "xstocks") s = s.replace(/x$/, "");
  if (source === "ondo") s = s.replace(/on$/, "");
  return s.toUpperCase();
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

/**
 * Jupiter verified tokens, classed exactly the way the spot venues check them (`assertAssetClassMatchesTags`).
 * Backpack-issued stock tokens count only when their mint is on Backpack's own asset list (`backpackMints`).
 */
export function jupiterProducts(tokens: JupToken[], backpackMints: ReadonlySet<string> = new Set()): CatalogProduct[] {
  const out: CatalogProduct[] = [];
  for (const t of tokens) {
    if (!t.isVerified) continue;
    const tags = t.tags ?? [];
    const has = (x: string) => tags.includes(x);
    let assetClass: CatalogAssetClass;
    let issuer: "xstocks" | "ondo" | "backpack" | "prestocks" | undefined;
    if (has("prestocks")) [assetClass, issuer] = ["private", "prestocks"];
    else if (has("pre-ipo")) continue; // pre-IPO without PreStocks: the rail rejects it either way
    else if (has("stocks") && has("xstocks")) [assetClass, issuer] = ["equity", "xstocks"];
    else if (has("stocks") && has("ondo")) [assetClass, issuer] = ["equity", "ondo"];
    else if (has("stocks") && has("backpack") && backpackMints.has(t.id)) [assetClass, issuer] = ["equity", "backpack"];
    else if (has("stocks") || has("rwa")) continue; // stock/RWA token from an issuer we don't allow
    else assetClass = "crypto";
    out.push({
      rail: "spot", productId: t.id, venue: "jupiter", symbol: t.symbol,
      name: issuer ? `${t.name} (Solana, via Jupiter)` : `${t.symbol} (Solana, via Jupiter)`,
      assetClass, kind: "spot", shortable: false, ...(issuer ? { issuer } : {}),
      entityKey: entityKey(t.symbol, issuer ?? "token"),
      liquidityUsd: num(t.liquidity), volume24hUsd: num(t.stats24h?.buyVolume) + num(t.stats24h?.sellVolume),
    });
  }
  return out;
}

/** Backpack's public asset list: the Solana mints of the stock tokens it issues (`*.US` assets). */
export function backpackStockMints(assets: { symbol?: string; tokens?: { blockchain?: string; contractAddress?: string }[] }[]): Set<string> {
  const out = new Set<string>();
  for (const a of assets) {
    if (!a.symbol?.endsWith(".US")) continue;
    for (const t of a.tokens ?? []) if (t.blockchain === "Solana" && t.contractAddress) out.add(t.contractAddress);
  }
  return out;
}

export interface JupPredEvent {
  eventId: string;
  category?: string;
  tags?: string[];
  metadata?: { title?: string; slug?: string; closeTime?: string };
  markets?: {
    provider?: string;
    marketId: string;
    status: string;
    title?: string;
    closeTime?: string | number | null;
    rulesPrimary?: string | null;
    pricing?: { volume?: number | string };
  }[] | null;
}

/**
 * Jupiter Prediction events → one row per open market the prediction venue can buy. Kalshi markets are skipped:
 * Jupiter stopped Kalshi buys (sell/claim only).
 */
const isoOrNull = (v: string | undefined): string | null => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

export function jupiterPredictionMarkets(events: JupPredEvent[]): CatalogMarket[] {
  const out: CatalogMarket[] = [];
  for (const e of events) {
    const eventTitle = e.metadata?.title ?? e.eventId;
    const tags = [...new Set([e.category, ...(e.tags ?? [])].filter((t): t is string => !!t))];
    for (const m of e.markets ?? []) {
      if (m.status !== "open" || m.provider === "kalshi") continue;
      const title = m.title && m.title !== eventTitle ? `${eventTitle}: ${m.title}` : eventTitle;
      const close = Number(m.closeTime);
      out.push({
        venue: "jupiter", marketId: m.marketId, eventTitle, title, rules: plainRules(m.rulesPrimary),
        url: e.metadata?.slug ? `https://jup.ag/prediction/${e.metadata.slug}` : "https://jup.ag/prediction",
        closesAt: Number.isFinite(close) && close > 0 ? new Date(close * 1000).toISOString() : isoOrNull(e.metadata?.closeTime),
        tags, matchKeys: [titleKey(title)], volumeUsd: num(m.pricing?.volume), liquidityUsd: 0, executable: true,
      });
    }
  }
  return out;
}
