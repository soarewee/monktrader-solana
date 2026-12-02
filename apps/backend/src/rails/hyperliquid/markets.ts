import { postJson } from "../../lib/http.js";
import { QuoteRejected } from "../errors.js";

export type HlNetwork = "mainnet" | "testnet";

export const hlApiUrl = (n: HlNetwork) =>
  n === "mainnet" ? "https://api.hyperliquid.xyz" : "https://api.hyperliquid-testnet.xyz";
export const hlInfoUrl = (n: HlNetwork) => `${hlApiUrl(n)}/info`;

export type InfoFetcher = (body: Record<string, unknown>) => Promise<unknown>;

export interface HlAsset {
  coin: string;
  /** "" = main (validator-operated) dex; otherwise HIP-3 dex name, e.g. "xyz". */
  dex: string;
  assetId: number;
  szDecimals: number;
  maxLeverage: number;
}

export interface HlLevel {
  px: number;
  sz: number;
}

export interface HlBook {
  bids: HlLevel[];
  asks: HlLevel[];
  time: number;
}

interface RawMeta {
  universe: { name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }[];
}
interface RawBook {
  time: number;
  levels: [{ px: string; sz: string }[], { px: string; sz: string }[]];
}

/**
 * Market metadata for one HL network. Asset IDs are always looked up, never hardcoded
 * (testnet and mainnet differ: BTC is 0 on mainnet, 3 on testnet).
 */
export class HlMarkets {
  private metaCache = new Map<string, Promise<RawMeta>>();
  private dexIndexCache?: Promise<Map<string, number>>;
  private readonly info: InfoFetcher;

  constructor(public readonly network: HlNetwork, fetcher?: InfoFetcher) {
    this.info = fetcher ?? ((body) => postJson(hlInfoUrl(network), body));
  }

  private meta(dex: string): Promise<RawMeta> {
    let p = this.metaCache.get(dex);
    if (!p) {
      p = this.info(dex ? { type: "meta", dex } : { type: "meta" }) as Promise<RawMeta>;
      p.catch(() => this.metaCache.delete(dex));
      this.metaCache.set(dex, p);
    }
    return p;
  }

  private dexIndex(): Promise<Map<string, number>> {
    if (!this.dexIndexCache) {
      this.dexIndexCache = (this.info({ type: "perpDexs" }) as Promise<({ name: string } | null)[]>).then(
        (dexs) => new Map(dexs.flatMap((d, i) => (d ? [[d.name, i] as const] : []))),
      );
      this.dexIndexCache.catch(() => (this.dexIndexCache = undefined));
    }
    return this.dexIndexCache;
  }

  /** HIP-3 dex names on this network (e.g. "xyz"). */
  async dexNames(): Promise<string[]> {
    return [...(await this.dexIndex()).keys()];
  }

  async resolve(coin: string): Promise<HlAsset> {
    const dex = coin.includes(":") ? coin.split(":")[0]! : "";
    const meta = await this.meta(dex);
    const index = meta.universe.findIndex((a) => a.name === coin && !a.isDelisted);
    if (index < 0) throw new QuoteRejected(`unknown HL asset ${coin} on ${this.network}`);
    const a = meta.universe[index]!;
    let assetId = index;
    if (dex) {
      const di = (await this.dexIndex()).get(dex);
      if (di === undefined) throw new QuoteRejected(`unknown HL dex ${dex} on ${this.network}`);
      assetId = 100_000 + di * 10_000 + index;
    }
    return { coin, dex, assetId, szDecimals: a.szDecimals, maxLeverage: a.maxLeverage };
  }

  async l2Book(coin: string): Promise<HlBook> {
    const raw = (await this.info({ type: "l2Book", coin })) as RawBook | null;
    if (!raw?.levels) throw new QuoteRejected(`no order book for ${coin} on ${this.network}`);
    const conv = (l: { px: string; sz: string }) => ({ px: Number(l.px), sz: Number(l.sz) });
    return {
      bids: raw.levels[0].map(conv).sort((x, y) => y.px - x.px),
      asks: raw.levels[1].map(conv).sort((x, y) => x.px - y.px),
      time: raw.time,
    };
  }

  async mid(coin: string): Promise<number> {
    const b = await this.l2Book(coin);
    const bid = b.bids[0]?.px;
    const ask = b.asks[0]?.px;
    if (bid === undefined || ask === undefined) throw new QuoteRejected(`one-sided book for ${coin}`);
    return (bid + ask) / 2;
  }
}
