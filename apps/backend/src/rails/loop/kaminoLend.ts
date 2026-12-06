import { DEFAULT_LOOP_LEVERAGE, type ExecutableLeg, type LegTerms, type Position } from "../../domain/types.js";
import { getJson } from "../../lib/http.js";
import { QuoteRejected } from "../errors.js";
import type { Venue, VenueQuote } from "../router/venue.js";

export const KAMINO_API = "https://api.kamino.finance";
const MARKETS_TTL_MS = 10 * 60_000;
const PRICES_TTL_MS = 15_000;
const QUOTE_TTL_MS = 30_000;
/** A loop never starts above this share of the market's max LTV, so a normal day's move doesn't liquidate it. */
export const LOOP_LTV_HEADROOM = 0.8;
/** Below this the loop adds too little over just holding the stock. */
export const MIN_LOOP_LEVERAGE = 1.1;
const DISCOVERY_CONCURRENCY = 8;

interface KMarket {
  lendingMarket: string;
  name: string;
}
interface KReserve {
  reserve: string;
  liquidityToken: string;
  liquidityTokenMint: string;
  maxLtv: number | string;
  borrowApy: number | string;
  supplyApy: number | string;
  totalSupplyUsd: number | string;
  totalBorrowUsd: number | string;
}
interface KPrice {
  mint: string;
  token: string;
  usdPrice: string;
  oracleStatus?: string;
}

/** One lending market where the stock is collateral and USDC can be borrowed. */
export interface LoopMarket {
  market: string;
  name: string;
  collateral: KReserve;
  borrow: KReserve;
}

/** A market the web can offer for looping a stock. */
export interface LoopOption {
  market: string;
  name: string;
  token: string;
  maxLtv: number;
  /** The most leverage a loop here starts at (`loopLeverage` with no cap asked). */
  maxLeverage: number;
  borrowApy: number;
  supplyApy: number;
  /** USDC the market still has to lend. */
  lendableUsd: number;
}

export interface KaminoLoopOptions {
  /** The mint the loop borrows (USDC, QUOTE_MINT_USDC). */
  borrowMint: string;
  get?: (path: string) => Promise<unknown>;
  now?: () => number;
}

const num = (v: number | string | undefined): number => Number(v ?? NaN);

/** The leverage a loop can run on a market: what was asked, lowered to stay under the market's limit (0.05 steps). */
export function loopLeverage(asked: number, maxLtv: number): number {
  const ltvCap = maxLtv * LOOP_LTV_HEADROOM;
  const most = ltvCap > 0 && ltvCap < 1 ? 1 / (1 - ltvCap) : 1;
  return Math.min(asked, Math.floor(most * 20 + 1e-9) / 20);
}

/**
 * Kamino Lend loop, practice only: deposit the stock, borrow USDC against it, buy more of the stock and deposit that
 * too, until the exposure is `leverage` times the user's own money. Size = stock units held as collateral, price =
 * Kamino's oracle price for the stock (what Kamino values the collateral at). The loan is the size·entry·(L−1)/L
 * left after the user's own money; its interest and the deposit's yield come in through `terms.carryApy`.
 *
 * Markets are found from Kamino's public API: every market listing the stock with a non-zero max LTV and a USDC reserve.
 */
export class KaminoLoopVenue implements Venue {
  readonly id = "kamino-lend" as const;
  readonly rail = "loop" as const;
  /** Quotes and practice fills work; `buildTx` refuses, so no real loan is ever taken. */
  readonly executable = true;
  private readonly now: () => number;
  private markets?: { at: number; all: Promise<{ market: KMarket; reserves: KReserve[] }[]> };
  private prices?: { at: number; byMint: Promise<Map<string, KPrice>> };

  constructor(private readonly opts: KaminoLoopOptions) {
    this.now = opts.now ?? Date.now;
  }

  private get(path: string) {
    return (this.opts.get ?? ((p) => getJson(`${KAMINO_API}${p}`)))(path);
  }

  private allMarkets() {
    if (this.markets && this.now() - this.markets.at < MARKETS_TTL_MS) return this.markets.all;
    const all = (async () => {
      const list = (await this.get("/v2/kamino-market")) as KMarket[];
      const out: { market: KMarket; reserves: KReserve[] }[] = [];
      for (let i = 0; i < list.length; i += DISCOVERY_CONCURRENCY) {
        const batch = await Promise.allSettled(
          list.slice(i, i + DISCOVERY_CONCURRENCY).map(async (m) => ({
            market: m,
            reserves: (await this.get(`/kamino-market/${m.lendingMarket}/reserves/metrics`)) as KReserve[],
          })),
        );
        for (const r of batch) if (r.status === "fulfilled" && Array.isArray(r.value.reserves)) out.push(r.value);
      }
      return out;
    })();
    all.catch(() => (this.markets = undefined));
    this.markets = { at: this.now(), all };
    return all;
  }

  /** Where this stock can be looped: highest max LTV first, then the cheapest USDC loan. */
  async marketsFor(mint: string): Promise<LoopMarket[]> {
    return (await this.allMarkets())
      .flatMap(({ market, reserves }): LoopMarket[] => {
        const collateral = reserves.find((r) => r.liquidityTokenMint === mint && num(r.maxLtv) > 0);
        const borrow = reserves.find((r) => r.liquidityTokenMint === this.opts.borrowMint);
        return collateral && borrow ? [{ market: market.lendingMarket, name: market.name, collateral, borrow }] : [];
      })
      .sort((a, b) => num(b.collateral.maxLtv) - num(a.collateral.maxLtv) || num(a.borrow.borrowApy) - num(b.borrow.borrowApy));
  }

  /** Every market that would loop this stock, best first, with the most leverage each allows. */
  async options(mint: string): Promise<LoopOption[]> {
    return (await this.marketsFor(mint)).map((m) => ({
      market: m.market,
      name: m.name,
      token: m.collateral.liquidityToken,
      maxLtv: num(m.collateral.maxLtv),
      maxLeverage: loopLeverage(Infinity, num(m.collateral.maxLtv)),
      borrowApy: num(m.borrow.borrowApy),
      supplyApy: num(m.collateral.supplyApy) || 0,
      lendableUsd: num(m.borrow.totalSupplyUsd) - num(m.borrow.totalBorrowUsd),
    }));
  }

  private price(mint: string): Promise<number> {
    if (!this.prices || this.now() - this.prices.at >= PRICES_TTL_MS) {
      const byMint = (this.get("/prices?env=mainnet-beta&source=scope") as Promise<KPrice[]>).then((rows) => new Map(rows.map((r) => [r.mint, r])));
      byMint.catch(() => (this.prices = undefined));
      this.prices = { at: this.now(), byMint };
    }
    return this.prices.byMint.then((m) => {
      const px = num(m.get(mint)?.usdPrice);
      if (!Number.isFinite(px) || px <= 0) throw new QuoteRejected(`no Kamino price for ${mint}`);
      return px;
    });
  }

  async lists(mint: string): Promise<boolean> {
    return (await this.marketsFor(mint)).length > 0;
  }

  /** Reads every market once ahead of time: the first look-up walks ~50 markets and takes a few seconds. */
  warm(): void {
    this.allMarkets().catch(() => undefined);
  }

  terms(m: LoopMarket, leverage: number): LegTerms {
    const borrowApy = num(m.borrow.borrowApy);
    const supplyApy = num(m.collateral.supplyApy) || 0;
    return {
      carryApy: leverage * supplyApy - (leverage - 1) * borrowApy,
      leverage,
      borrowApy,
      supplyApy,
      ltv: (leverage - 1) / leverage,
      maxLtv: num(m.collateral.maxLtv),
      market: m.name,
    };
  }

  async quote(leg: ExecutableLeg): Promise<VenueQuote> {
    const [m] = await this.marketsFor(leg.productId);
    if (!m) throw new QuoteRejected(`no Kamino market lends USDC against ${leg.productId}`);
    const leverage = loopLeverage(leg.leverage ?? DEFAULT_LOOP_LEVERAGE, num(m.collateral.maxLtv));
    if (leverage < MIN_LOOP_LEVERAGE) {
      throw new QuoteRejected(`Kamino lends only ${Math.round(num(m.collateral.maxLtv) * 100)}% against ${m.collateral.liquidityToken}, too little to loop`);
    }
    const loanUsd = leg.notionalUsd * (leverage - 1);
    const available = num(m.borrow.totalSupplyUsd) - num(m.borrow.totalBorrowUsd);
    if (Number.isFinite(available) && available < loanUsd) {
      throw new QuoteRejected(`${m.name} has only $${Math.round(available)} USDC left to lend`);
    }
    const price = await this.price(leg.productId);
    const terms = this.terms(m, leverage);
    const quotedAt = this.now();
    return {
      venue: this.id,
      score: -terms.carryApy * 10_000,
      productId: leg.productId,
      side: "long",
      notionalUsd: leg.notionalUsd,
      expectedPrice: price,
      expectedSize: (leg.notionalUsd * leverage) / price,
      feeUsd: 0,
      slippageBps: 0,
      quotedAt,
      expiresAt: quotedAt + QUOTE_TTL_MS,
      terms,
      venueData: { market: m.market, collateralReserve: m.collateral.reserve, borrowReserve: m.borrow.reserve, loanUsd },
    };
  }

  async buildTx(): Promise<never> {
    throw new QuoteRejected("kamino loops are practice only for now");
  }

  async submit(): Promise<never> {
    throw new Error("kamino loops are practice only for now");
  }

  async positions(): Promise<Position[]> {
    return [];
  }

  async markPrice(leg: Pick<ExecutableLeg, "productId">): Promise<number> {
    return this.price(leg.productId);
  }
}
