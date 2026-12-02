import type { AssetClass } from "../../domain/types.js";
import { QuoteRejected, UnverifiedTokenError } from "../errors.js";

/**
 * Equity issuers we allow: xStocks, Ondo, Backpack Securities. Tags observed live on Jupiter Tokens V2; the catalog
 * additionally checks Backpack mints against Backpack's own asset list.
 */
const EQUITY_ISSUER_TAGS = ["xstocks", "ondo", "backpack"];
const PRIVATE_TAGS = ["prestocks", "pre-ipo"];

/**
 * Deterministic guard against LLM mislabelling: the leg's asset class must match the token's tags.
 * Stops e.g. a pre-IPO token labelled "equity"/"crypto" from dodging private-leg caps, or a
 * verified memecoin being bought as an "equity".
 */
export function assertAssetClassMatchesTags(assetClass: AssetClass, tags: string[], symbol: string): void {
  const has = (t: string) => tags.includes(t);
  const isPrivate = PRIVATE_TAGS.some(has);
  const isStock = has("stocks") || has("rwa");
  switch (assetClass) {
    case "equity":
      if (isPrivate) throw new QuoteRejected(`${symbol} is a pre-IPO token; label it "private"`);
      if (!has("stocks") || !EQUITY_ISSUER_TAGS.some(has)) {
        throw new QuoteRejected(`${symbol} is not an allow-listed equity (needs stocks + ${EQUITY_ISSUER_TAGS.join("|")})`);
      }
      return;
    case "private":
      if (!has("prestocks")) throw new QuoteRejected(`${symbol} is not a PreStocks token`);
      return;
    case "crypto":
      if (isPrivate || isStock) throw new QuoteRejected(`${symbol} is a stock/RWA token, not crypto`);
      return;
    default:
      throw new QuoteRejected(`asset class ${assetClass} is not tradable as a spot token`);
  }
}
import type { JupiterClient } from "./client.js";

export interface TokenInfo {
  mint: string;
  symbol: string;
  decimals: number;
  usdPrice?: number;
  isVerified: boolean;
  tags: string[];
}

interface RawToken {
  id: string;
  symbol: string;
  decimals: number;
  usdPrice?: number;
  isVerified?: boolean;
  tags?: string[];
}

const TTL_MS = 10 * 60_000;

/**
 * Resolves mints via Jupiter Tokens V2 and refuses unverified tokens.
 * Searching "TSLAx" returns several look-alike pump tokens; only the verified one is tradable here.
 */
export class TokenRegistry {
  private cache = new Map<string, { at: number; info: Promise<TokenInfo> }>();

  constructor(private readonly client: JupiterClient, private readonly now: () => number = Date.now) {}

  get(mint: string): Promise<TokenInfo> {
    const hit = this.cache.get(mint);
    if (hit && this.now() - hit.at < TTL_MS) return hit.info;
    const info = this.fetch(mint);
    this.cache.set(mint, { at: this.now(), info });
    info.catch(() => this.cache.delete(mint));
    return info;
  }

  private async fetch(mint: string): Promise<TokenInfo> {
    const res = await this.client.get<RawToken[]>("/tokens/v2/search", { query: mint });
    const t = (Array.isArray(res) ? res : []).find((x) => x.id === mint);
    if (!t) throw new UnverifiedTokenError(mint, "not found");
    if (t.isVerified !== true) throw new UnverifiedTokenError(mint, `${t.symbol} is not verified`);
    return { mint: t.id, symbol: t.symbol, decimals: t.decimals, usdPrice: t.usdPrice, isVerified: true, tags: t.tags ?? [] };
  }

  /** Search by symbol, returning only verified matches (for catalog building). */
  async searchVerified(query: string): Promise<TokenInfo[]> {
    const res = await this.client.get<RawToken[]>("/tokens/v2/search", { query });
    return (Array.isArray(res) ? res : [])
      .filter((t) => t.isVerified === true)
      .map((t) => ({ mint: t.id, symbol: t.symbol, decimals: t.decimals, usdPrice: t.usdPrice, isVerified: true, tags: t.tags ?? [] }));
  }
}
