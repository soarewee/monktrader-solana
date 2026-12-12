import { useEffect, useState } from "react";
import { loopEquity, liquidationRatio, type LoopTerms } from "./risk";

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

export interface PracticeLoop extends LoopTerms {
  id: string;
  symbol: string;
  mint: string;
  marketName: string;
  /** Own money in cents. */
  principal: number;
  entryPrice: number;
  openedAt: number;
}

export interface PracticeBook {
  cash: number;
  loops: PracticeLoop[];
}

const BOOK_KEY = "monktrader.desk.v1";
export const STARTING_CASH = 1_000_000;

export function readBook(): PracticeBook {
  try {
    const saved = JSON.parse(localStorage.getItem(BOOK_KEY) ?? "null") as PracticeBook | null;
    if (saved && Number.isSafeInteger(saved.cash) && Array.isArray(saved.loops)) return saved;
  } catch {
    /* Blocked or broken storage starts a fresh practice book. */
  }
  return { cash: STARTING_CASH, loops: [] };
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
