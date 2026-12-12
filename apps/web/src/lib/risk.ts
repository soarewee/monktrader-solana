/**
 * Risk math for the Stock Risk Desk (/desk). Pure functions, shared by the page and the tests.
 * Every number these return is a Monktrader calculation from CoinGecko, Kamino and Meteora data. None of them is a
 * CoinGecko field, and the page says so next to each one.
 */

export type PricePoint = [time: number, price: number];

export interface LoopTerms {
  /** Exposure over own money: 2 means $1,000 of your own money holds $2,000 of the stock. */
  leverage: number;
  /** Debt over collateral value at which the lending market liquidates (Kamino's liquidation threshold). */
  liquidationLtv: number;
  /** Yearly rate on the borrowed stablecoin. */
  borrowApy: number;
  /** Yearly rate earned on the stock deposited as collateral. */
  supplyApy: number;
}

/** Debt over collateral when the loop opens: (L − 1) / L. */
export const entryLtv = (leverage: number): number => (leverage > 1 ? (leverage - 1) / leverage : 0);

/** The most leverage a market lets a loop open at: the opening LTV has to stay under its max LTV. */
export const maxLeverage = (maxLtv: number): number => (maxLtv > 0 && maxLtv < 1 ? 1 / (1 - maxLtv) : 1);

/**
 * Price that liquidates the loop, as a share of the entry price, after `days` of interest. The debt grows at the
 * borrow rate and the collateral at the supply rate, so the line creeps up the longer the loop is held.
 */
export function liquidationRatio(t: LoopTerms, days = 0): number {
  if (t.leverage <= 1 || t.liquidationLtv <= 0) return 0;
  const debt = entryLtv(t.leverage) * (1 + (t.borrowApy * days) / 365);
  const collateral = 1 + (t.supplyApy * days) / 365;
  return debt / collateral / t.liquidationLtv;
}

/** How far the stock can fall before the loop is liquidated: 0.25 means a 25% fall. */
export const cushion = (t: LoopTerms): number => 1 - liquidationRatio(t);

/** Yearly carry on your own money: the deposit earns on L, the loan costs on L − 1. Price moves not included. */
export const netCarry = (t: LoopTerms): number => t.supplyApy * t.leverage - t.borrowApy * (t.leverage - 1);

/** Your equity as a share of your own money after the price moves by `ratio` over `days`, before liquidation. */
export function loopEquity(t: LoopTerms, ratio: number, days: number): number {
  const collateral = t.leverage * ratio * (1 + (t.supplyApy * days) / 365);
  const debt = (t.leverage - 1) * (1 + (t.borrowApy * days) / 365);
  return collateral - debt;
}

export interface LoopBacktest {
  holdDays: number;
  /** Start days with a full holding period inside the history. */
  windows: number;
  liquidated: number;
  /** Start time of every window that hit the liquidation price, and the day it did. */
  hits: { start: number; at: number }[];
  /** Return on own money of the windows that survived: worst and median. Null when none survived. */
  worstSurvived: number | null;
  medianSurvived: number | null;
}

/**
 * Open the loop on every day of the history, hold it `holdDays`, and count the windows where the daily close
 * reached the liquidation price. Daily closes miss moves inside the day, so the real count can only be higher.
 */
export function backtestLoop(prices: PricePoint[], t: LoopTerms, holdDays = 30): LoopBacktest {
  const hits: LoopBacktest["hits"] = [];
  const survived: number[] = [];
  let windows = 0;
  for (let i = 0; i + holdDays < prices.length; i++) {
    windows++;
    const [start, entry] = prices[i];
    let hit: number | null = null;
    for (let d = 1; d <= holdDays; d++) {
      if (prices[i + d][1] / entry <= liquidationRatio(t, d)) {
        hit = prices[i + d][0];
        break;
      }
    }
    if (hit !== null) hits.push({ start, at: hit });
    else survived.push(loopEquity(t, prices[i + holdDays][1] / entry, holdDays) - 1);
  }
  survived.sort((a, b) => a - b);
  return {
    holdDays,
    windows,
    liquidated: hits.length,
    hits,
    worstSurvived: survived.length ? survived[0] : null,
    medianSurvived: survived.length ? survived[Math.floor(survived.length / 2)] : null,
  };
}

/** The deepest fall from any close to a later close within `days`: 0.3 means −30%. */
export function worstFall(prices: PricePoint[], days: number): number {
  let worst = 0;
  for (let i = 0; i < prices.length; i++) {
    for (let d = 1; d <= days && i + d < prices.length; d++) {
      worst = Math.max(worst, 1 - prices[i + d][1] / prices[i][1]);
    }
  }
  return worst;
}

/** Loss from holding a full-range 50/50 pool instead of the two tokens, when their price ratio moves by `r`. */
export const fullRangeIl = (r: number): number => (r > 0 ? (2 * Math.sqrt(r)) / (1 + r) - 1 : 0);

export interface PoolDay {
  time: number;
  /** The stock's price in the pool's other token, at the day's close. */
  ratio: number;
  volumeUsd: number;
}

export interface LpBacktest {
  days: number;
  /** Fees your deposit would have earned, as a share of the deposit. */
  fees: number;
  /** Price-move loss against just holding the two tokens, as a share of the deposit (negative). */
  priceMoveLoss: number;
  net: number;
  /** The fees, made yearly. */
  feeApy: number;
}

/**
 * A deposit of `depositUsd` held through the pool's last days: a share `deposit / (tvl + deposit)` of the base fee
 * on every day's volume, after the protocol's cut, against the full-range price-move loss. A tight Meteora range
 * earns more while the price stays in it and loses more when it leaves, so this is the plain full-range case.
 */
export function backtestPool(days: PoolDay[], feeRate: number, tvlUsd: number, depositUsd: number): LpBacktest | null {
  if (days.length < 2 || tvlUsd <= 0 || depositUsd <= 0) return null;
  const share = depositUsd / (tvlUsd + depositUsd);
  const feesUsd = days.slice(1).reduce((sum, d) => sum + d.volumeUsd * feeRate * share, 0);
  const fees = feesUsd / depositUsd;
  const priceMoveLoss = fullRangeIl(days[days.length - 1].ratio / days[0].ratio);
  const span = days.length - 1;
  return { days: span, fees, priceMoveLoss, net: fees + priceMoveLoss, feeApy: (fees * 365) / span };
}

/** Price over a reference, minus one: +0.006 means 0.6% above the reference. */
export const premium = (price: number | null, reference: number | null): number | null =>
  price && reference ? price / reference - 1 : null;
