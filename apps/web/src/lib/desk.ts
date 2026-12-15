import { useEffect, useState } from "react";
import type { DeskVenuesResponse } from "./deskTypes";
import { bookBuyCost, fillPrice, loopEquity, liquidationRatio, poolBuyCost, rankVenues, type LoopTerms, type VenueFill } from "./risk";

/** Reads the desk's server functions. They run next to the page (Vercel functions, or the Vite dev server). */
export async function deskGet<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? `Request failed (${res.status})`);
  return body as T;
}

/** Fetch `path` (null waits), again every `refreshMs` while the page is visible. Keeps the last good data on errors. */
export function useDesk<T>(path: string | null, refreshMs = 0) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path });
  useEffect(() => {
    if (!path) return;
    let alive = true;
    const load = () =>
      deskGet<T>(path).then(
        (data) => alive && setState({ path, data }),
        (err: Error) => alive && setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: err.message })),
      );
    void load();
    if (!refreshMs) return () => void (alive = false);
    const timer = setInterval(() => document.visibilityState === "visible" && void load(), refreshMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [path, refreshMs]);
  const current = state.path === path;
  return { data: current ? state.data : undefined, error: current ? state.error : undefined, loading: current && !state.data && !state.error };
}

/** US stock market hours, Monday to Friday 9:30 to 16:00 New York time. Holidays aren't counted. */
export function usMarketOpen(now = new Date()): boolean {
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = ny.getDay();
  const minutes = ny.getHours() * 60 + ny.getMinutes();
  return day > 0 && day < 6 && minutes >= 570 && minutes < 960;
}

/* ---- Practice book: loops opened with practice money, marked to Kamino's oracle price. ---- */

/** A practice position the user signed in their own wallet: a message, not a transaction, so no funds move. */
export interface PracticeTicket {
  /** The wallet address that signed. */
  signer: string;
  /** The wallet app, e.g. "Phantom". */
  wallet: string;
  /** Base58 ed25519 signature over `message`. */
  signature: string;
  message: string;
  signedAt: number;
}

export interface PracticeLoop extends LoopTerms {
  id: string;
  symbol: string;
  mint: string;
  marketName: string;
  /** Own money in cents. */
  principal: number;
  /** Average fill on Jupiter for the whole loop (own money plus the loan). Older loops opened at the oracle price. */
  entryPrice: number;
  openedAt: number;
  /** Tokens bought and the Jupiter route, for loops opened through the step-by-step run. */
  fill?: { tokens: number; route: string[] };
  ticket?: PracticeTicket;
}

/** Practice money put in a Meteora pool: half the stock, half the pool's other token, both bought on Jupiter. */
export interface PracticePool {
  id: string;
  symbol: string;
  mint: string;
  /** Meteora DLMM pool address. */
  pool: string;
  name: string;
  pairSymbol: string;
  pairMint: string;
  /** Practice money spent, in cents. */
  cost: number;
  stockTokens: number;
  pairTokens: number;
  /** Jupiter's USD prices when the position opened. */
  entryStockUsd: number;
  entryPairUsd: number;
  /** Fees a day as a share of the position: the pool's base fee after the protocol cut, on its last 24 h volume over its TVL. */
  feeDaily: number;
  openedAt: number;
  route: string[];
  ticket?: PracticeTicket;
}

/** Shares bought on Solana with practice money, at the price the order would have paid there. */
export interface PracticeHolding {
  id: string;
  symbol: string;
  mint: string;
  /** Practice money spent, in cents. */
  cost: number;
  shares: number;
  /** Fill price: the Solana DEX price plus the order's size premium. */
  entryPrice: number;
  openedAt: number;
  /** Bought by an auto-buy rule rather than by hand. */
  auto: boolean;
}

/** Buy `amount` cents of a stock on Solana once its fill price is `below` (a fraction) under the CoinGecko market
 *  price. Checked each time the desk refreshes prices, only while the page is open. */
export interface BuyRule {
  id: string;
  symbol: string;
  mint: string;
  amount: number;
  below: number;
  createdAt: number;
}

export interface PracticeBook {
  cash: number;
  loops: PracticeLoop[];
  holdings: PracticeHolding[];
  rules: BuyRule[];
  pools: PracticePool[];
}

const BOOK_KEY = "monktrader.desk.v1";
export const STARTING_CASH = 1_000_000;
export const freshBook = (): PracticeBook => ({ cash: STARTING_CASH, loops: [], holdings: [], rules: [], pools: [] });

export function readBook(): PracticeBook {
  try {
    const saved = JSON.parse(localStorage.getItem(BOOK_KEY) ?? "null") as Partial<PracticeBook> | null;
    // Books saved before holdings, rules and pools existed have only cash and loops.
    if (saved && Number.isSafeInteger(saved.cash) && Array.isArray(saved.loops)) {
      const list = <T,>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
      return { cash: saved.cash as number, loops: saved.loops, holdings: list(saved.holdings), rules: list(saved.rules), pools: list(saved.pools) };
    }
  } catch {
    /* Blocked or broken storage starts a fresh practice book. */
  }
  return freshBook();
}

/** Buy `cents` of a stock at `fillPrice` with practice cash. Null when there isn't enough cash or no price. */
export function buyShares(book: PracticeBook, stock: { symbol: string; mint: string }, cents: number, fillPrice: number, auto: boolean, now = Date.now()): PracticeBook | null {
  if (!(fillPrice > 0) || cents <= 0 || book.cash < cents) return null;
  const holding: PracticeHolding = { id: crypto.randomUUID(), symbol: stock.symbol, mint: stock.mint, cost: cents, shares: cents / 100 / fillPrice, entryPrice: fillPrice, openedAt: now, auto };
  return { ...book, cash: book.cash - cents, holdings: [holding, ...book.holdings] };
}

export function saveBook(book: PracticeBook) {
  try {
    localStorage.setItem(BOOK_KEY, JSON.stringify(book));
  } catch {
    /* The book still works for this visit. */
  }
}

/** Where a practice loop stands at `price`: equity in cents, today's liquidation price, and whether it was hit. */
export function markLoop(loop: PracticeLoop, price: number, now = Date.now()) {
  const days = Math.max(0, (now - loop.openedAt) / 86_400_000);
  const liquidationPrice = loop.entryPrice * liquidationRatio(loop, days);
  const equity = Math.max(0, Math.round(loop.principal * loopEquity(loop, price / loop.entryPrice, days)));
  return { days, liquidationPrice, equity, liquidated: price <= liquidationPrice };
}

/**
 * Where a practice pool stands at today's USD prices, in cents. A full-range pool share moves with the square root of
 * both prices (a DLMM range loses more once the price leaves it), and earns the fee rate it opened with, by the day.
 */
export function markPool(p: PracticePool, stockUsd: number, pairUsd: number, now = Date.now()) {
  const days = Math.max(0, (now - p.openedAt) / 86_400_000);
  const start = p.stockTokens * p.entryStockUsd + p.pairTokens * p.entryPairUsd;
  const share = start * Math.sqrt((stockUsd / p.entryStockUsd) * (pairUsd / p.entryPairUsd));
  const fees = start * p.feeDaily * days;
  const hold = p.stockTokens * stockUsd + p.pairTokens * pairUsd;
  return { days, value: Math.round((share + fees) * 100), fees: Math.round(fees * 100), hold: Math.round(hold * 100) };
}

/* ---- Where to buy: every venue for one stock, with what an order of a given size would pay there. ---- */

export interface VenueRow extends VenueFill {
  name: string;
  /** "DEX pools" for a chain, the pair for an exchange. */
  detail: string;
  kind: "chain" | "exchange";
  solana: boolean;
  /** Pool liquidity for a chain; USD it takes to move the price up 2% for an exchange. */
  depthUsd: number | null;
  /** Where the fill price comes from: Jupiter's live quote, or the desk's estimate from depth. */
  source: "jupiter" | "estimate";
  /** DEXs Jupiter routes the order through. */
  route: string[];
  href: string | null;
}

const UTM = "utm_source=monktrader&utm_medium=referral";

/**
 * Venues for an order of `sizeUsd`, best first (see rankVenues). Solana uses Jupiter's quote for that size when there
 * is one; other chains and exchanges use the depth estimates in risk.ts. Chains CoinGecko has no price for come back
 * by name in `unpriced`.
 */
export function venueRows(v: DeskVenuesResponse, sizeUsd: number): { ranked: VenueRow[]; best: string | null; unpriced: string[] } {
  const rows: VenueRow[] = [];
  const unpriced: string[] = [];
  for (const c of v.chains) {
    if (c.price === null || !(c.price > 0)) {
      // A chain whose price didn't load is named in `missing` instead.
      if (c.loaded !== false) unpriced.push(c.chain);
      continue;
    }
    const solana = c.platform === "solana";
    const quote = solana ? v.solanaQuotes.find((q) => q.amountUsd === sizeUsd) : undefined;
    rows.push({
      key: `chain:${c.platform}`,
      name: c.chain,
      detail: "DEX pools",
      kind: "chain",
      solana,
      price: c.price,
      cost: quote ? quote.fillPrice / c.price - 1 : poolBuyCost(sizeUsd, c.liquidityUsd),
      depthUsd: c.liquidityUsd,
      source: quote ? "jupiter" : "estimate",
      route: quote?.route ?? [],
      href: `https://www.geckoterminal.com/${c.network}/tokens/${c.address}?${UTM}`,
    });
  }
  for (const e of v.exchanges) {
    if (e.price === null || !(e.price > 0)) continue;
    rows.push({
      key: `cex:${e.exchange}`,
      name: e.exchange,
      detail: e.pair,
      kind: "exchange",
      solana: false,
      price: e.price,
      cost: bookBuyCost(sizeUsd, e.spread, e.depthUpUsd),
      depthUsd: e.depthUpUsd,
      source: "estimate",
      route: [],
      href: e.url,
    });
  }
  return { ...rankVenues(rows), unpriced };
}

/** What `sizeUsd` of the stock fills at on Solana: Jupiter's quote, or the pool estimate when there's no quote. */
export function solanaFill(v: DeskVenuesResponse, sizeUsd: number): number | null {
  const row = venueRows(v, sizeUsd).ranked.find((r) => r.solana);
  return row ? fillPrice(row) : null;
}

/** A rule fires when the Solana fill is at least `below` under the CoinGecko market price. */
export const ruleFires = (rule: BuyRule, fill: number | null, market: number | null): boolean =>
  fill !== null && market !== null && market > 0 && fill <= market * (1 - rule.below);

/** Runs every rule against fresh venue data (by mint): a rule that fires buys once and is removed. A rule without
 *  enough practice cash stays and waits. */
export function fireRules(book: PracticeBook, venues: Map<string, DeskVenuesResponse | null>, now = Date.now()): PracticeBook {
  let next = book;
  for (const rule of book.rules) {
    const v = venues.get(rule.mint);
    if (!v) continue;
    const fill = solanaFill(v, rule.amount / 100);
    if (fill === null || !ruleFires(rule, fill, v.marketPrice)) continue;
    const bought = buyShares(next, rule, rule.amount, fill, true, now);
    if (bought) next = { ...bought, rules: bought.rules.filter((r) => r.id !== rule.id) };
  }
  return next;
}

/** A holding's value in cents at `price`, and what closing it would bring after an estimate for selling that size into
 *  pools holding `liquidityUsd`. */
export function markHolding(h: PracticeHolding, price: number, liquidityUsd: number | null): { value: number; proceeds: number } {
  const value = Math.round(h.shares * price * 100);
  const cost = Math.min(1, poolBuyCost(value / 100, liquidityUsd) ?? 0);
  return { value, proceeds: Math.round(value * (1 - cost)) };
}
