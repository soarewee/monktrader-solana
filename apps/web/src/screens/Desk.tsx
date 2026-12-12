import { useEffect, useState } from "react";
import { Delta } from "../components/charts";
import { ErrorNote } from "../components/ui";
import { useAuth } from "../lib/auth";
import { deskGet, markLoop, readBook, saveBook, STARTING_CASH, useDesk, usMarketOpen, type PracticeBook } from "../lib/desk";
import type { DeskHistoryResponse, DeskLoopMarket, DeskPool, DeskPoolsResponse, DeskStock, DeskStocksResponse, DeskWalletResponse } from "../lib/deskTypes";
import { apy, pct, shortDate, signedPct, signedUsd, times, usd } from "../lib/format";
import { query, useTitle } from "../lib/router";
import { backtestLoop, backtestPool, cushion, entryLtv, liquidationRatio, maxLeverage, netCarry, premium, worstFall, type LoopTerms, type PoolDay } from "../lib/risk";
import "./desk.css";

/**
 * Stock Risk Desk (/desk): for tokenized stocks that can back a loan on Kamino, three questions in order.
 *   1. Is the price right?    CoinGecko's market price, CoinGecko's Solana DEX price and Kamino's oracle side by side.
 *   2. Where is the risk?     A loop's liquidation price and cushion, and a year of CoinGecko closes replayed through it.
 *   3. Does a pool pay?       Meteora pools: 30 days of fees against the price-move loss, from CoinGecko pool candles.
 * Practice money only. Every derived number carries a "Monktrader calc" tag so nobody reads it as a CoinGecko field.
 */

const CG_LINK = "https://www.coingecko.com/en/api/?utm_source=monktrader&utm_medium=referral";
const GT_LINK = "https://www.geckoterminal.com/solana/pools?utm_source=monktrader&utm_medium=referral";
const HOLD_DAYS = 30;
const LP_DEPOSIT = 1_000;
const PRACTICE_AMOUNTS = [1_000, 5_000, 10_000];
const STABLE = /^(USDC|USDT|PYUSD|USDG|USD1|USDS)$/i;

const CoinGecko = ({ label = "CoinGecko" }: { label?: string }) => <a href={CG_LINK} target="_blank" rel="noreferrer">{label}</a>;
const GeckoTerminal = () => <a href={GT_LINK} target="_blank" rel="noreferrer">GeckoTerminal</a>;
const Calc = () => (
  <span className="pill pill-soft desk-calc" title="Worked out by Monktrader from the data on this page. Not a CoinGecko figure.">
    Monktrader calc
  </span>
);
/** A number the desk couldn't get this time shows as n/a, never as zero. */
const NA = "n/a";
const price = (n: number | null) => (n === null ? NA : usd(n, n < 10 ? 3 : 2));
/** A swap fee, which can be a hundredth of a percent: fee(0.0001) is "0.01%". */
const fee = (f: number) => `${(f * 100).toFixed(2)}%`;
const logo = (s: DeskStock) => s.image ?? `/logos/assets/${s.symbol.replace(/x$/, "").toLowerCase()}.svg`;

function Stat({ label, value, calc, tone }: { label: string; value: React.ReactNode; calc?: boolean; tone?: "ok" | "bad" }) {
  return (
    <div className="desk-stat">
      <span className="desk-stat-label">{label}{calc && <Calc />}</span>
      <strong className={`mono ${tone ?? ""}`}>{value}</strong>
    </div>
  );
}

export function Desk() {
  useTitle("Stock Risk Desk");
  const { data, error, loading } = useDesk<DeskStocksResponse>("/api/desk/stocks", 60_000);
  const stocks = data?.stocks ?? [];
  const [pick, setPick] = useState(() => query("stock") ?? "TSLAx");
  const stock = stocks.find((s) => s.symbol.toLowerCase() === pick.toLowerCase()) ?? stocks[0];
  const [book, setBook] = useState<PracticeBook>(readBook);
  const updateBook = (next: PracticeBook) => {
    setBook(next);
    saveBook(next);
  };
  const choose = (symbol: string) => {
    setPick(symbol);
    history.replaceState(null, "", `/desk?stock=${encodeURIComponent(symbol)}`);
  };

  return (
    <div className="page stack-lg desk">
      <header className="stack-sm">
        <p className="eyebrow">Stock Risk Desk · Practice money</p>
        <h1>Is the price right? Can you see the risk?</h1>
        <p className="lede">
          Tokenized stocks on Solana can back a loan on Kamino or sit in a Meteora pool. Check the three prices, the liquidation line and the
          pool math before you put a share to work.
        </p>
        <p className="note note-warn">Practice money only. Prices and terms are live from Solana mainnet. Nothing on this page signs or sends a transaction.</p>
      </header>

      {error && !data && <ErrorNote>The desk couldn't load live prices: {error}</ErrorNote>}
      {loading && <p className="muted">Loading live prices…</p>}
      {data && data.missing.length > 0 && (
        <p className="note note-warn" title={data.missing.join("\n")}>
          Not loaded this time: {data.missing.map((m) => m.split(" (")[0]).join(", ")}. Everything else on the page is live.
        </p>
      )}

      {stocks.length > 0 && stock && (
        <>
          <PriceCheck stocks={stocks} pick={stock.symbol} onPick={choose} updatedAt={data?.updatedAt ?? Date.now()} />
          <LoopRisk key={stock.mint} stock={stock} cash={book.cash} onOpen={(loop) => updateBook({ cash: book.cash - loop.principal, loops: [loop, ...book.loops] })} />
          <LpCheck key={`lp-${stock.mint}`} stock={stock} />
          <Book book={book} stocks={stocks} onChange={updateBook} />
          <WalletCheck stocks={stocks} />
        </>
      )}

      <Attribution />
    </div>
  );
}

/* ---- 1. Price check ---- */

function PriceCheck({ stocks, pick, onPick, updatedAt }: { stocks: DeskStock[]; pick: string; onPick: (s: string) => void; updatedAt: number }) {
  const closed = !usMarketOpen();
  return (
    <section className="card stack-sm" aria-labelledby="desk-price">
      <div className="row-between">
        <h2 id="desk-price">1. Price check</h2>
        <span className="eyebrow">{shortDate(updatedAt, true)}</span>
      </div>
      <p className="small muted">
        Three prices for the same stock. Kamino liquidates a loop at its oracle price, so a gap between the oracle and the market is risk you
        won't see on a price chart. Pick a stock to check its loop and pools.
      </p>
      {closed && (
        <p className="note note-warn">
          The US market is closed now. Kamino's oracle can hold the last close while the tokens keep trading on Solana, so the gap below is
          the difference between the price a liquidation would use and the price people are paying.
        </p>
      )}
      <div className="desk-scroll">
        <table className="desk-table">
          <thead>
            <tr>
              <th>Stock</th>
              <th>Market<small>CoinGecko</small></th>
              <th>Solana DEX<small>CoinGecko onchain</small></th>
              <th>Kamino oracle<small>{closed ? "may hold last close" : "used to liquidate"}</small></th>
              <th>Oracle vs market<small>Monktrader calc</small></th>
            </tr>
          </thead>
          <tbody>
            {stocks.map((s) => {
              const gap = premium(s.oraclePrice, s.price);
              const dexGap = premium(s.dexPrice, s.price);
              return (
                <tr key={s.mint} className={s.symbol === pick ? "on" : ""}>
                  <td>
                    <button type="button" className="desk-pick" aria-pressed={s.symbol === pick} onClick={() => onPick(s.symbol)}>
                      <img src={logo(s)} alt="" width={22} height={22} />
                      <span><b>{s.symbol}</b><small><Delta frac={s.change24h === null ? null : s.change24h / 100} /></small></span>
                    </button>
                  </td>
                  <td className="mono">{price(s.price)}</td>
                  <td className="mono">{price(s.dexPrice)}{dexGap !== null && <small className="muted">{signedPct(dexGap)}</small>}</td>
                  <td className="mono">{price(s.oraclePrice)}{!s.oracleLive && s.oraclePrice !== null && <small className="bad">not live</small>}</td>
                  <td className={`mono ${gap !== null && Math.abs(gap) >= 0.01 ? "bad" : ""}`}>{gap === null ? NA : signedPct(gap)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="fine">
        Market price, 24 h change and Solana DEX prices from <CoinGecko /> (DEX data via <GeckoTerminal />). Oracle prices from Kamino's Scope
        feed. The gap columns are Monktrader calculations.
      </p>
    </section>
  );
}

/* ---- 2. Loop risk ---- */

type NewLoop = Parameters<typeof markLoop>[0];

function LoopRisk({ stock, cash, onOpen }: { stock: DeskStock; cash: number; onOpen: (loop: NewLoop) => void }) {
  const [marketIndex, setMarketIndex] = useState(0);
  const m: DeskLoopMarket | undefined = stock.markets[Math.min(marketIndex, stock.markets.length - 1)];
  const top = m ? Math.max(1.1, Math.floor(maxLeverage(m.maxLtv) * 20) / 20) : 1.1;
  const [leverage, setLeverage] = useState(() => Math.min(2, top));
  const [amount, setAmount] = useState(PRACTICE_AMOUNTS[0]);
  if (!m) return null;
  const lev = Math.min(leverage, top);
  const terms: LoopTerms | null = m.liquidationLtv ? { leverage: lev, liquidationLtv: m.liquidationLtv, borrowApy: m.borrowApy, supplyApy: m.supplyApy } : null;
  const oracle = stock.oraclePrice;
  const liqPrice = terms && oracle ? oracle * liquidationRatio(terms) : null;
  const room = terms ? cushion(terms) : null;
  const cents = amount * 100;
  const nearMax = lev >= top - 0.1;

  return (
    <section className="card stack-sm" aria-labelledby="desk-loop">
      <div className="row-between">
        <h2 id="desk-loop">2. Loop risk · {stock.symbol}</h2>
        <span className="pill pill-loop">{times(lev)}</span>
      </div>
      <p className="small muted">
        A loop deposits {stock.symbol} on Kamino, borrows {m.borrowSymbol} against it and buys more {stock.symbol}. More leverage means more
        exposure and a liquidation price closer to today's.
      </p>
      {stock.markets.length > 1 && (
        <div className="seg" role="radiogroup" aria-label="Kamino market">
          {stock.markets.map((x, i) => (
            <button key={x.market} type="button" role="radio" aria-checked={i === marketIndex} className={i === marketIndex ? "on" : ""} onClick={() => setMarketIndex(i)}>
              {x.name} · {x.borrowSymbol}
            </button>
          ))}
        </div>
      )}
      <label className="field desk-slider">
        <span className="field-label">Leverage <span className="mono">{times(lev)}</span></span>
        <input type="range" min={1.1} max={top} step={0.05} value={lev} onChange={(e) => setLeverage(Number(e.target.value))} />
        <span className="fine">1.1× to {times(top)}, the most this market's max LTV of {pct(m.maxLtv)} allows.</span>
      </label>

      <div className="desk-stats">
        <Stat label="Kamino oracle price" value={price(oracle)} />
        <Stat label="Liquidation price" value={price(liqPrice)} calc />
        <Stat label="Fall that liquidates" value={room === null ? NA : `−${pct(room)}`} calc tone={room !== null && room < 0.2 ? "bad" : undefined} />
        <Stat label="Net carry on your money" value={terms ? apy(netCarry(terms), true) : NA} calc tone={terms && netCarry(terms) < 0 ? "bad" : "ok"} />
        <Stat label="Opening LTV" value={pct(entryLtv(lev))} calc />
        <Stat label="Liquidation LTV" value={m.liquidationLtv === null ? NA : pct(m.liquidationLtv)} />
        <Stat label={`${m.borrowSymbol} borrow rate`} value={apy(m.borrowApy)} />
        <Stat label={`${m.borrowSymbol} left to borrow`} value={usd(m.lendableUsd, 0)} />
      </div>
      {nearMax && <p className="note note-warn">This is at the market's max LTV. Any fall, or a day of interest, moves the loop toward liquidation.</p>}
      {m.liquidationLtv === null && <p className="note note-bad">The liquidation LTV couldn't be read from Solana this time, so the risk numbers are off.</p>}
      <p className="fine">
        Max LTV and rates from Kamino's API. The liquidation LTV is read from the {stock.symbol} reserve account on Solana mainnet (
        <a href={`https://solscan.io/account/${m.reserve}`} target="_blank" rel="noreferrer">{m.reserve.slice(0, 4)}…{m.reserve.slice(-4)}</a>), since
        Kamino's API doesn't give it. Price moves aren't in the carry.
      </p>

      {terms && <Backtest coinId={stock.coinId} terms={terms} symbol={stock.symbol} />}

      <div className="field">
        <span className="field-label">Try it with practice money</span>
        <div className="row-gap wrap">
          {PRACTICE_AMOUNTS.map((a) => (
            <button key={a} type="button" className={`chip chip-pick ${a === amount ? "on" : ""}`} onClick={() => setAmount(a)}>{usd(a, 0)}</button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-ink"
          disabled={!terms || !oracle || cash < cents}
          onClick={() =>
            terms &&
            oracle &&
            onOpen({ ...terms, id: crypto.randomUUID(), symbol: stock.symbol, mint: stock.mint, marketName: m.name, principal: cents, entryPrice: oracle, openedAt: Date.now() })
          }
        >
          Open a {times(lev)} practice loop with {usd(amount, 0)}
        </button>
        <p className="fine">Opens at Kamino's oracle price and is marked to it from then on. {cash < cents ? "Not enough practice cash left." : ""}</p>
      </div>
    </section>
  );
}

function Backtest({ coinId, terms, symbol }: { coinId: string | null; terms: LoopTerms; symbol: string }) {
  const { data, error, loading } = useDesk<DeskHistoryResponse>(coinId ? `/api/desk/history?coin=${encodeURIComponent(coinId)}` : null);
  if (!coinId) return <p className="fine">CoinGecko has no coin for this token, so there's no history to replay.</p>;
  if (loading) return <p className="fine">Loading a year of CoinGecko closes…</p>;
  if (error || !data) return <p className="note note-warn">The price history didn't load: {error}</p>;
  const prices = data.prices;
  const result = backtestLoop(prices, terms, HOLD_DAYS);
  const hits = new Set(result.hits.map((h) => h.start));
  const fall = worstFall(prices, HOLD_DAYS);
  const share = result.windows ? result.liquidated / result.windows : 0;

  return (
    <div className="desk-backtest stack-sm">
      <div className="row-between">
        <h3>The last year, replayed</h3>
        <Calc />
      </div>
      <p className="small">
        Opened on each of the last <b>{result.windows}</b> days and held {HOLD_DAYS} days, this loop would have been liquidated{" "}
        <b className={result.liquidated ? "bad" : "ok"}>{result.liquidated === 0 ? "on none of them" : `${result.liquidated} times (${pct(share)})`}</b>.
        {result.medianSurvived !== null && (
          <> The ones that survived returned <b className="mono">{signedPct(result.medianSurvived)}</b> on your money at the median, <b className="mono">{signedPct(result.worstSurvived ?? 0)}</b> at worst.</>
        )}
      </p>
      <PriceChart prices={prices} hits={hits} label={`${symbol} daily closes over the last year`} />
      <p className="fine">
        {symbol} daily closes from <CoinGecko />. Red dots mark days when opening this loop would have ended in liquidation within {HOLD_DAYS} days.
        Worst {HOLD_DAYS}-day fall in the year: −{pct(fall)}; this loop's cushion: −{pct(cushion(terms))}. Closes miss moves inside a day, so the real
        count can only be higher.
      </p>
    </div>
  );
}

function PriceChart({ prices, hits, label }: { prices: [number, number][]; hits: Set<number>; label: string }) {
  if (prices.length < 2) return null;
  const W = 600;
  const H = 150;
  const pad = 6;
  const values = prices.map((p) => p[1]);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const x = (i: number) => pad + (i / (prices.length - 1)) * (W - 2 * pad);
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo || 1)) * (H - 2 * pad);
  const path = prices.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  return (
    <figure className="desk-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} preserveAspectRatio="none">
        <path d={path} fill="none" stroke="var(--series)" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
        {prices.map((p, i) => (hits.has(p[0]) ? <circle key={p[0]} cx={x(i)} cy={y(p[1])} r={3.2} fill="var(--loss)" /> : null))}
      </svg>
      <figcaption className="fine row-between">
        <span>{shortDate(prices[0][0])} · {price(prices[0][1])}</span>
        <span>low {price(lo)} · high {price(hi)}</span>
        <span>{shortDate(prices[prices.length - 1][0])} · {price(prices[prices.length - 1][1])}</span>
      </figcaption>
    </figure>
  );
}

/* ---- 3. LP check ---- */

function poolDays(pool: DeskPool): PoolDay[] | null {
  if (!pool.days) return null;
  const stable = STABLE.test(pool.pairSymbol);
  const days = pool.days
    .map((d) => ({ time: d.time, ratio: d.closeInPair ?? (stable ? d.closeUsd : NaN), volumeUsd: d.volumeUsd }))
    .filter((d) => Number.isFinite(d.ratio) && d.ratio > 0);
  return days.length > 1 ? days : null;
}

function LpCheck({ stock }: { stock: DeskStock }) {
  const { data, error, loading } = useDesk<DeskPoolsResponse>(`/api/desk/pools?mint=${stock.mint}`);
  return (
    <section className="card stack-sm" aria-labelledby="desk-lp">
      <h2 id="desk-lp">3. LP check · {stock.symbol}</h2>
      <p className="small muted">
        A pool pays fees on every swap, and loses against just holding when the price moves. Here is {usd(LP_DEPOSIT, 0)} in each of the
        largest Meteora pools over the last 30 days.
      </p>
      {loading && <p className="fine">Loading Meteora pools and CoinGecko pool candles…</p>}
      {error && <p className="note note-warn">The pools didn't load: {error}</p>}
      {data && data.pools.length === 0 && <p className="fine">No Meteora pool for {stock.symbol} holds more than $1,000 right now.</p>}
      {data?.pools.map((p) => {
        const days = poolDays(p);
        const r = days ? backtestPool(days, p.baseFee * (1 - p.protocolShare), p.tvlUsd, LP_DEPOSIT) : null;
        return (
          <article key={p.address} className="desk-pool stack-xs">
            <div className="row-between">
              <b>{p.name}</b>
              <a className="fine" href={`https://www.geckoterminal.com/solana/pools/${p.address}?utm_source=monktrader&utm_medium=referral`} target="_blank" rel="noreferrer">chart ↗</a>
            </div>
            <p className="fine mono">TVL {usd(p.tvlUsd, 0)} · 24 h volume {usd(p.volume24hUsd, 0)} · base fee {fee(p.baseFee)} · bin step {p.binStep}</p>
            {r ? (
              <div className="desk-stats desk-stats-3">
                <Stat label={`Fees, ${r.days} days`} value={signedUsd(r.fees * LP_DEPOSIT)} calc tone="ok" />
                <Stat label="Price-move loss" value={signedUsd(r.priceMoveLoss * LP_DEPOSIT)} calc tone={r.priceMoveLoss < -0.0001 ? "bad" : undefined} />
                <Stat label="Net" value={signedUsd(r.net * LP_DEPOSIT)} calc tone={r.net >= 0 ? "ok" : "bad"} />
              </div>
            ) : (
              <p className="fine">{p.days ? "The pool's prices didn't line up, so there's no result for it." : "CoinGecko pool candles didn't load for this pool."}</p>
            )}
          </article>
        );
      })}
      <p className="fine">
        Pools, TVL and fee settings from Meteora. Daily volume and closes from <CoinGecko label="CoinGecko's onchain pool candles" /> (via{" "}
        <GeckoTerminal />). Fees are your share of the base fee after Meteora's protocol cut; dynamic fees aren't counted. The price-move loss
        uses the full-range formula: a tight DLMM range loses more once the price leaves it, so treat it as the least you'd lose.
      </p>
    </section>
  );
}

/* ---- Practice book ---- */

function Book({ book, stocks, onChange }: { book: PracticeBook; stocks: DeskStock[]; onChange: (b: PracticeBook) => void }) {
  const rows = book.loops.map((loop) => {
    const now = stocks.find((s) => s.mint === loop.mint)?.oraclePrice ?? null;
    return { loop, now, mark: now === null ? null : markLoop(loop, now) };
  });
  const equity = rows.reduce((sum, r) => sum + (r.mark ? r.mark.equity : r.loop.principal), 0);
  const total = book.cash + equity;
  const close = (id: string) => {
    const row = rows.find((r) => r.loop.id === id);
    if (!row) return;
    onChange({ cash: book.cash + (row.mark ? row.mark.equity : row.loop.principal), loops: book.loops.filter((l) => l.id !== id) });
  };

  return (
    <section className="card stack-sm" aria-labelledby="desk-book">
      <div className="row-between">
        <h2 id="desk-book">Practice book</h2>
        <span className="pill pill-soft">Practice money</span>
      </div>
      <div className="desk-stats desk-stats-3">
        <Stat label="Total" value={usd(total / 100)} />
        <Stat label="Since start" value={signedUsd((total - STARTING_CASH) / 100)} tone={total >= STARTING_CASH ? "ok" : "bad"} />
        <Stat label="Cash" value={usd(book.cash / 100)} />
      </div>
      {rows.length === 0 && <p className="fine">No practice loops yet. Open one in the loop section above.</p>}
      {rows.map(({ loop, now, mark }) => (
        <article key={loop.id} className="desk-pool stack-xs">
          <div className="row-between">
            <b>{loop.symbol} {times(loop.leverage)} loop</b>
            <button type="button" className="btn btn-line btn-sm" onClick={() => close(loop.id)}>Close</button>
          </div>
          <p className="fine mono">
            {usd(loop.principal / 100, 0)} on {shortDate(loop.openedAt)} · {loop.marketName} · in at {price(loop.entryPrice)} · now {price(now)}
          </p>
          {mark && (
            <p className="small">
              Worth <b className="mono">{usd(mark.equity / 100)}</b> ({signedUsd((mark.equity - loop.principal) / 100)}). Liquidation price today{" "}
              <b className="mono">{price(mark.liquidationPrice)}</b> <Calc />
            </p>
          )}
          {mark?.liquidated && <p className="note note-bad">The oracle price is at or below this loop's liquidation price. A real loop would have been partly liquidated, with a penalty.</p>}
        </article>
      ))}
      {book.loops.length > 0 || book.cash !== STARTING_CASH ? (
        <button type="button" className="link-btn" onClick={() => onChange({ cash: STARTING_CASH, loops: [] })}>Start over with {usd(STARTING_CASH / 100, 0)}</button>
      ) : null}
      <p className="fine">Kept in this browser only. Loops are marked to Kamino's oracle price, with interest added by the day.</p>
    </section>
  );
}

/* ---- Wallet check ---- */

function WalletCheck({ stocks }: { stocks: DeskStock[] }) {
  const auth = useAuth();
  const [address, setAddress] = useState(auth.solAddress ?? "");
  const [state, setState] = useState<{ busy?: boolean; data?: DeskWalletResponse; error?: string }>({});
  useEffect(() => {
    if (auth.solAddress) setAddress((a) => a || auth.solAddress || "");
  }, [auth.solAddress]);
  const check = async () => {
    setState({ busy: true });
    try {
      setState({ data: await deskGet<DeskWalletResponse>(`/api/desk/wallet?address=${encodeURIComponent(address.trim())}`) });
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <section className="card stack-sm" aria-labelledby="desk-wallet">
      <h2 id="desk-wallet">Check a wallet</h2>
      <p className="small muted">Paste any Solana address to see which of its tokenized stocks could back a loan, and how far each could fall.</p>
      <form
        className="row-gap"
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <input className="input grow mono" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Solana wallet address" spellCheck={false} aria-label="Solana wallet address" />
        <button className="btn btn-ink" disabled={state.busy || address.trim().length < 32}>{state.busy ? "Checking…" : "Check"}</button>
      </form>
      {state.error && <p className="note note-warn">{state.error}</p>}
      {state.data && (
        <div className="stack-xs">
          <p className="small">
            {state.data.holdings.length === 0 ? "No tokenized stocks that Kamino lends against in this wallet." : `${state.data.holdings.length} tokenized stock${state.data.holdings.length > 1 ? "s" : ""} Kamino lends against.`}
            {state.data.totalUsd !== null && <> Wallet value {usd(state.data.totalUsd)}.</>}
          </p>
          {state.data.holdings.map((h) => {
            const s = stocks.find((x) => x.mint === h.mint);
            const m = s?.markets[0];
            const value = h.valueUsd ?? 0;
            return (
              <article key={h.mint} className="desk-pool stack-xs">
                <div className="row-between">
                  <b>{h.symbol}</b>
                  <span className="mono">{h.valueUsd === null ? NA : usd(h.valueUsd)}</span>
                </div>
                {m && (
                  <p className="small">
                    Could borrow up to <b className="mono">{usd(value * m.maxLtv)}</b> {m.borrowSymbol} at {apy(m.borrowApy)} on {m.name}.
                    {m.liquidationLtv !== null && <> Borrowed to the max, a fall of <b className="mono">−{pct(1 - m.maxLtv / m.liquidationLtv)}</b> liquidates it. <Calc /></>}
                  </p>
                )}
              </article>
            );
          })}
          <p className="fine">Balances and values from <CoinGecko label="CoinGecko's wallet balances" />. Read only: nothing is signed.</p>
        </div>
      )}
    </section>
  );
}

/* ---- Attribution ---- */

function Attribution() {
  return (
    <footer className="desk-attrib fine stack-xs">
      <p>
        <a href={CG_LINK} target="_blank" rel="noreferrer" className="desk-cg">Data provided by CoinGecko</a>: market prices, price history,
        Solana DEX prices, pool candles and wallet balances, with onchain data via <GeckoTerminal />.
      </p>
      <p>Loop terms and oracle prices from Kamino; liquidation thresholds read from Kamino reserve accounts on Solana mainnet. Pools from Meteora.</p>
      <p>
        Liquidation prices, cushions, carry, backtests and pool results are Monktrader calculations, not CoinGecko data. Monktrader is not
        affiliated with CoinGecko. Practice money only; nothing here is investment advice.
      </p>
    </footer>
  );
}
