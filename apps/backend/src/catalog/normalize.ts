import type { PredictionVenueName } from "../domain/types.js";
/** Normalised title key used to match the same question across venues (deterministic, no model). */
export const titleKey = (title: string): string =>
  `t:${title.toLowerCase().replace(/[^a-z0-9$%. ]+/g, " ").replace(/\s+/g, " ").trim()}`;

/** Strips HTML and trims resolution text for the agent. */
export const plainRules = (text: string | undefined | null): string =>
  (text ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);

/** Catalog-only classes: `fx` and `rates` exist on HIP-3 dexes but are not basket asset classes yet. */
export type CatalogAssetClass = "crypto" | "equity" | "private" | "commodity" | "fx" | "rates";

export interface CatalogProduct {
  /** The backend rail that executes it (narrowed when the category rails land). */
  rail: string;
  /** Exactly what the backend takes as `productId`. */
  productId: string;
  /** The venue that lists it (jupiter). */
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

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Normalized underlying ticker: drops the dex prefix, HL's per-thousand `k`, and the xStocks `x` / Ondo `on` suffix. */
export function entityKey(symbol: string, source: "xstocks" | "ondo" | "prestocks" | "token"): string {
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
