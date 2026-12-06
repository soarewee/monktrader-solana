import { useCallback, useEffect, useRef, useState } from "react";
import { backend, explain } from "./api";
import { useAuth } from "./auth";
import type { LivePosition, Outcome, PaperRow, ProposedLeg, Rail, Side, Take } from "./types";

/**
 * How each basket is doing, on its own. The backend reports one row per position (`GET /v1/paper/pnl` for practice
 * money, `GET /v1/live/positions` for the real wallet); here they are added up per basket and matched to the take
 * that placed them. Takes are kept in the browser and positions on the account, so a practice basket can turn up
 * with no take here (started in another browser, or this one's storage was cleared); it is still shown, named
 * from what the backend's rows say.
 *
 * The backend has no price history, so the trend line is built on this device: each time results are loaded, one
 * sample per basket is kept. The chart says so, and it only draws points that were really seen.
 */

export interface PositionResult {
  legId: string;
  name: string;
  /** The leg it came from, when the take that placed it is in this browser. */
  leg?: ProposedLeg;
  /** What it is, from the backend's own row, so it can be pictured even without the take. */
  rail: Rail;
  productId: string;
  outcome?: Outcome;
  /** The venue holding it, when known (the leg's routed venue, or the wallet's). */
  venue?: string;
  side: Side;
  /** What went in: size × entry price. */
  costUsd: number;
  /** null when the venue gave no price this time. */
  pnlUsd: number | null;
  entryPrice: number;
  mark?: number;
  /** When the price behind `pnlUsd` was read (ms), when the backend says. */
  markAt?: number;
  isPrediction: boolean;
  /** Loop positions: how many times the money in it holds of the stock. */
  leverage?: number;
  /** lp and loop positions: what the money in earns (+) or pays (−) a year besides the price. */
  carryApy?: number;
}

export interface BasketResult {
  id: string;
  positions: PositionResult[];
  costUsd: number;
  pnlUsd: number;
  /** pnl ÷ cost, or null when nothing went in. */
  returnFrac: number | null;
  openedAt: number | null;
  /** Positions with no price right now. They count as flat in the total. */
  unpriced: number;
}

const toMs = (v: string | number): number => (typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v));

function total(id: string, positions: PositionResult[], openedAt: number | null): BasketResult {
  const costUsd = positions.reduce((s, p) => s + p.costUsd, 0);
  const pnlUsd = positions.reduce((s, p) => s + (p.pnlUsd ?? 0), 0);
  return { id, positions, costUsd, pnlUsd, returnFrac: costUsd > 0 ? pnlUsd / costUsd : null, openedAt, unpriced: positions.filter((p) => p.pnlUsd === null).length };
}

/**
 * What to call a basket whose take isn't in this browser. The agent names a basket after the take's theme
 * ("quantum-computing-was-scam-1a2b3c4d"), so the id still says what it was about. null when the id says nothing.
 */
export function basketTitle(id: string): string | null {
  const slug = /^(.+)-[0-9a-f]{8}$/.exec(id)?.[1];
  if (!slug || slug === "take") return null;
  // The agent cuts the theme at 32 characters, so a slug that long may end in half a word: drop it.
  const cut = slug.length >= 32 && slug.includes("-");
  const words = (cut ? slug.slice(0, slug.lastIndexOf("-")) : slug).replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1) + (cut ? "…" : "");
}

/** A position's name from the backend's row alone: leg ids are "long-nvda", "short-xyz:tsla", "yes-<market id>". */
function rowName(r: PaperRow): string {
  if (r.outcome) return `Prediction market · ${r.outcome === "yes" ? "Yes" : "No"}`;
  const symbol = /^(?:long|short)-(.+)$/.exec(r.legId)?.[1];
  if (symbol) return symbol.slice(symbol.lastIndexOf(":") + 1).toUpperCase();
  return r.productId.length > 16 ? `${r.productId.slice(0, 8)}…` : r.productId;
}

/** Practice-money rows grouped by basket. A leg bought twice ("Invest again") is one position with both fills. */
export function paperResults(rows: PaperRow[], takes: Take[]): BasketResult[] {
  const byBasket = new Map<string, PaperRow[]>();
  for (const r of rows) byBasket.set(r.basketId, [...(byBasket.get(r.basketId) ?? []), r]);
  return [...byBasket.entries()].map(([basketId, list]) => {
    const take = takes.find((t) => t.proposal?.basket.id === basketId);
    const byLeg = new Map<string, PositionResult>();
    for (const r of list) {
      const leg = take?.proposal?.legs.find((l) => l.id === r.legId);
      const prior = byLeg.get(r.legId);
      // What was put in: a loop holds `leverage` times that much of the stock.
      const lev = r.leverage ?? 1;
      const cost = (r.size * r.entryPrice) / lev;
      const pnl = r.pnlUsd ?? null;
      byLeg.set(r.legId, {
        legId: r.legId,
        name: leg?.entity ?? rowName(r),
        leg,
        rail: r.rail,
        productId: r.productId,
        outcome: r.outcome,
        venue: r.venue ?? leg?.venue ?? leg?.product?.venue,
        side: r.side,
        costUsd: (prior?.costUsd ?? 0) + cost,
        pnlUsd: prior ? (prior.pnlUsd === null || pnl === null ? null : prior.pnlUsd + pnl) : pnl,
        // Bought more than once: the average price paid.
        entryPrice: prior && prior.entryPrice > 0 ? ((prior.costUsd + cost) * lev) / ((prior.costUsd * lev) / prior.entryPrice + r.size) : r.entryPrice,
        mark: r.mark,
        markAt: r.markAt,
        isPrediction: !!r.outcome,
        ...(r.leverage !== undefined ? { leverage: r.leverage } : {}),
        ...(r.carryApy !== undefined ? { carryApy: r.carryApy } : {}),
      });
    }
    const opened = Math.min(...list.map((r) => toMs(r.openedAt)).filter(Number.isFinite));
    return total(basketId, [...byLeg.values()], Number.isFinite(opened) ? opened : null);
  });
}

/**
 * A real-money take's result, read from the wallet's open positions in the products it bought. The wallet holds one
 * position per product, so two takes that hold the same product see the same position; `shared` says when that is so.
 */
export function liveResult(take: Take, positions: LivePosition[], others: Take[]): { result: BasketResult; missing: number; shared: boolean } {
  const legs = take.proposal?.legs ?? [];
  const found: PositionResult[] = [];
  for (const leg of legs) {
    const p = positions.find((x) => x.rail === leg.rail && x.productId === leg.productId && (leg.outcome ? true : x.side === leg.side));
    if (!p) continue;
    found.push({ legId: leg.id, name: leg.entity, leg, rail: leg.rail, productId: leg.productId, outcome: leg.outcome, venue: p.venue ?? leg.venue ?? leg.product?.venue, side: leg.side, costUsd: p.size * p.entryPrice, pnlUsd: p.unrealizedPnlUsd, entryPrice: p.entryPrice, mark: p.markPrice, isPrediction: !!leg.outcome });
  }
  const mine = new Set(legs.map((l) => `${l.rail}|${l.productId}`));
  const shared = others.some((t) => t.id !== take.id && t.status === "active" && t.fund === "real" && t.proposal?.legs.some((l) => mine.has(`${l.rail}|${l.productId}`)));
  return { result: total(`live:${take.id}`, found, take.activatedAt ?? null), missing: legs.length - found.length, shared };
}

// --- samples kept on this device, for the trend line ---

export interface Sample {
  at: number;
  pnlUsd: number;
  costUsd: number;
}

const KEY = "monktrader.results.v1";
/** Loads closer together than this replace the last sample instead of adding one. */
const MIN_GAP_MS = 60_000;
const MAX_SAMPLES = 400;

type Stored = Record<string, [number, number, number][]>;

function readSamples(): Stored {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Stored;
  } catch {
    return {};
  }
}

function record(results: BasketResult[]) {
  const all = readSamples();
  const now = Date.now();
  for (const r of results) {
    // A sample with a missing price would draw a dip that never happened.
    if (r.unpriced > 0 || r.positions.length === 0) continue;
    const list = all[r.id] ?? [];
    const last = list[list.length - 1];
    if (last && now - last[0] < MIN_GAP_MS) list.pop();
    list.push([now, Number(r.pnlUsd.toFixed(4)), Number(r.costUsd.toFixed(2))]);
    all[r.id] = list.slice(-MAX_SAMPLES);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage full or blocked: the line just won't grow this visit */
  }
}

/**
 * What the trend line draws: the moment the basket was opened (profit is zero by definition there), then every
 * sample this device kept.
 */
export function history(result: BasketResult): Sample[] {
  const kept = (readSamples()[result.id] ?? []).map(([at, pnlUsd, costUsd]) => ({ at, pnlUsd, costUsd }));
  const start = result.openedAt !== null && (kept.length === 0 || result.openedAt < kept[0].at) ? [{ at: result.openedAt, pnlUsd: 0, costUsd: result.costUsd }] : [];
  return [...start, ...kept];
}

// --- loading ---

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  /** When the numbers on screen were read. */
  at: number | null;
  reload(): void;
}

/** A price older than this is shown as an old price rather than as now. */
export const STALE_MARK_MS = 30_000;
/** "40s", "3 min": how long ago a price was read. */
export const ago = (at: number) => {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return s < 90 ? `${s}s` : `${Math.round(s / 60)} min`;
};
export const isStale = (p: { markAt?: number }) => p.markAt !== undefined && Date.now() - p.markAt > STALE_MARK_MS;

/**
 * `everyMs` reloads quietly while the page is on screen, so the numbers move on their own like a trading app's.
 * A quiet reload shows no "Refreshing…" and keeps the last numbers if it fails.
 */
function useLoad<T>(path: string, enabled: boolean, pick: (raw: any) => T, after?: (data: T) => void, everyMs?: number): Loaded<T> {
  const auth = useAuth();
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean; at: number | null }>({ data: null, error: null, loading: false, at: null });
  const on = enabled && auth.authenticated;
  const busy = useRef(false);
  const reload = useCallback(async (quiet = false) => {
    if (!on) return;
    if (busy.current) {
      // A press that lands on a quiet reload joins it: the button still answers, and no second request goes out.
      if (!quiet) setState((s) => ({ ...s, loading: true }));
      return;
    }
    busy.current = true;
    // The last numbers stay on screen while the new ones load.
    if (!quiet) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = pick(await backend<any>(await auth.getToken(), path));
      after?.(data);
      setState({ data, error: null, loading: false, at: Date.now() });
    } catch (e) {
      setState((s) => (quiet && !s.loading ? s : { ...s, loading: false, error: explain(e) }));
    } finally {
      busy.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, auth.getToken, path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (!on || !everyMs) return;
    const t = setInterval(() => document.visibilityState === "visible" && void reload(true), everyMs);
    return () => clearInterval(t);
  }, [on, everyMs, reload]);
  return { ...state, reload: () => void reload() };
}

/** Phoenix pushes new prices to the backend about every 5 seconds, and the backend answers from memory. */
const PAPER_EVERY_MS = 5_000;

/** Every practice position on this account, kept current. Each load keeps one sample per basket for the trend line. */
export function usePaperRows(enabled = true): Loaded<PaperRow[]> {
  return useLoad("/v1/paper/pnl", enabled, (raw) => (raw.rows ?? []) as PaperRow[], (rows) => record(paperResults(rows, [])), PAPER_EVERY_MS);
}

/** A stopped practice take: its final result and when it was stopped. */
export type StoppedResult = BasketResult & { closedAt: number };

/** Stopped practice takes, newest first. The rows carry their exit price as the mark, so the result is final. */
export function stoppedResults(rows: PaperRow[], takes: Take[]): StoppedResult[] {
  const final = rows.map((r) => ({ ...r, mark: r.exitPrice, markAt: undefined }));
  return paperResults(final, takes)
    .map((r) => ({ ...r, closedAt: Math.max(...rows.filter((x) => x.basketId === r.id).map((x) => x.closedAt ?? 0)) }))
    .sort((a, b) => b.closedAt - a.closedAt);
}

/** Positions of the practice takes this account has stopped. */
export function usePaperClosed(enabled = true): Loaded<PaperRow[]> {
  return useLoad("/v1/paper/closed", enabled, (raw) => (raw.rows ?? []) as PaperRow[]);
}

/** Stops a practice take: every position is closed at the price right now and the result is fixed. */
export const stopPaperTake = (token: string | null, basketId: string, allowUnpriced = false) =>
  backend<{ totalPnlUsd: number; closedAt: number; unpriced: string[] }>(token, "/v1/paper/baskets/close", { basketId, ...(allowUnpriced ? { allowUnpriced } : {}) });

/** The real wallet's open positions. Only asked for when a real-money take needs them. */
export function useLivePositions(enabled: boolean): Loaded<LivePosition[]> {
  return useLoad("/v1/live/positions", enabled, (raw) => (raw.positions ?? []) as LivePosition[]);
}

/** Keeps a sample for a real-money take, the same way practice baskets get one. */
export const recordLive = (result: BasketResult) => record([result]);
