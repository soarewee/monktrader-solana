import { useEffect, useRef, useState } from "react";
import { Delta } from "../components/charts";
import { ErrorNote } from "../components/ui";
import { useAuth } from "../lib/auth";
import {
  buyShares,
  deskGet,
  fireRules,
  freshBook,
  markHolding,
  markLoop,
  readBook,
  saveBook,
  STARTING_CASH,
  useDesk,
  usMarketOpen,
  venueRows,
  type PracticeBook,
  type VenueRow,
} from "../lib/desk";
import type { DeskHistoryResponse, DeskLoopMarket, DeskPool, DeskPoolsResponse, DeskStock, DeskStocksResponse, DeskVenuesResponse, DeskWalletResponse } from "../lib/deskTypes";
import { apy, count, pct, shortDate, signedPct, signedUsd, times, usd } from "../lib/format";
import { query, useTitle } from "../lib/router";
import {
  backtestLoop,
  backtestPool,
  cushion,
  entryLtv,
  fillPrice,
  liquidationRatio,
  maxLeverage,
  netCarry,
  premium,
  THIN,
  worstFall,
  type LoopTerms,
  type PoolDay,
} from "../lib/risk";
import "./desk.css";

/**
 * Stock Risk Desk (/desk): one tokenized stock is issued on several chains. For the ones that can back a loan on
 * Kamino, four questions in order.
 *   1. Is the price right?    CoinGecko's market price, CoinGecko's Solana DEX price and Kamino's oracle side by side.
 *   2. Where should you buy?  The same token on every chain CoinGecko lists and on the larger exchanges, ranked by what
 *                             an order of your size would pay. Practice-buy on Solana by hand or with a one-shot rule.
 *   3. Where is the risk?     A loop's liquidation price and cushion, and a year of CoinGecko closes replayed through it.
 *   4. Does a pool pay?       Meteora pools: 30 days of fees against the price-move loss, from CoinGecko pool candles.
 * Practice money only. Every derived number carries a "Monktrader calc" tag so nobody reads it as a CoinGecko field.
 */

const CG_LINK = "https://www.coingecko.com/en/api/?utm_source=monktrader&utm_medium=referral";
const GT_LINK = "https://www.geckoterminal.com/solana/pools?utm_source=monktrader&utm_medium=referral";
const HOLD_DAYS = 30;
const LP_DEPOSIT = 1_000;
const PRACTICE_AMOUNTS = [1_000, 5_000, 10_000];
/** Order sizes for "where to buy". The server quotes the same ones on Jupiter (api/desk/venues.ts). */
const ORDER_SIZES = [1_000, 5_000, 10_000, 50_000];
/** How far under the CoinGecko market price the Solana fill must be for an auto-buy rule to fire. */
const RULE_BELOW = [0.002, 0.005, 0.01];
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
  /** Takes the next book, or a change to apply to the latest one (the auto-buy check finishes after a fetch). */
  const updateBook = (next: PracticeBook | ((b: PracticeBook) => PracticeBook)) =>
    setBook((prev) => {
      const b = typeof next === "function" ? next(prev) : next;
      if (b !== prev) saveBook(b);
      return b;
    });

  // Auto-buy rules are checked against fresh venue data each time prices refresh, and when a rule is added.
  const checking = useRef(false);
  useEffect(() => {
    if (!data || !book.rules.length || checking.current) return;
    checking.current = true;
    const coins = new Map<string, string>();
    for (const rule of book.rules) {
      const coinId = data.stocks.find((s) => s.mint === rule.mint)?.coinId;
      if (coinId) coins.set(rule.mint, coinId);
    }
    void Promise.all(
      [...coins].map(async ([mint, coinId]) => [mint, await deskGet<DeskVenuesResponse>(`/api/desk/venues?coin=${encodeURIComponent(coinId)}`).catch(() => null)] as const),
    )
      .then((results) => updateBook((b) => fireRules(b, new Map(results))))
      .finally(() => void (checking.current = false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.updatedAt, book.rules.length]);
  const choose = (symbol: string) => {
    setPick(symbol);
    history.replaceState(null, "", `/desk?stock=${encodeURIComponent(symbol)}`);
  };

  return (
    <div className="page stack-lg desk">
      <header className="stack-sm">
        <p className="eyebrow">Stock Risk Desk · Practice money</p>
        <h1>One stock, many chains. Where does it really trade?</h1>
        <p className="lede">
          The same tokenized stock is issued on Solana, Ethereum, BNB Chain and more. CoinGecko data shows which copy tracks the market and what
          an order of your size would pay for it. Then see what a Kamino loop or a Meteora pool risks on Solana before you put a share to work.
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
          <WhereToBuy key={`buy-${stock.mint}`} stock={stock} book={book} onChange={updateBook} />
          <LoopRisk key={stock.mint} stock={stock} cash={book.cash} onOpen={(loop) => updateBook((b) => ({ ...b, cash: b.cash - loop.principal, loops: [loop, ...b.loops] }))} />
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
        won't see on a price chart. Pick a stock to see where it trades, its loop and its pools.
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

/* ---- 2. Where to buy ---- */

const coinGeckoLabel = (r: VenueRow) => (r.kind === "chain" ? "CoinGecko onchain" : "CoinGecko ticker");
/** A gap against the market; under half a basis point reads as 0.00% rather than −0.00%. */
const gapPct = (g: number) => (Math.abs(g) < 0.00005 ? "0.00%" : signedPct(g));

function WhereToBuy({ stock, book, onChange }: { stock: DeskStock; book: PracticeBook; onChange: (update: (b: PracticeBook) => PracticeBook) => void }) {
  const { data, error, loading } = useDesk<DeskVenuesResponse>(stock.coinId ? `/api/desk/venues?coin=${encodeURIComponent(stock.coinId)}` : null, 60_000);
  const [size, setSize] = useState(ORDER_SIZES[0]);
  const [below, setBelow] = useState(RULE_BELOW[0]);
  if (!stock.coinId) return null;
  const market = data?.marketPrice ?? stock.price;
  const view = data ? venueRows(data, size) : null;
  const sol = view?.ranked.find((r) => r.solana) ?? null;
  const solFill = sol ? fillPrice(sol) : null;
  const cents = size * 100;
  const short = book.cash < cents;
  const waiting = book.rules.filter((r) => r.mint === stock.mint);

  return (
    <section className="card stack-sm" aria-labelledby="desk-buy">
      <h2 id="desk-buy">2. Where to buy · {stock.symbol}</h2>
      <p className="small muted">
        {stock.symbol} is the same token on every chain below, and it trades on exchanges too. The price each one shows isn't what you pay: a
        thin pool moves against a bigger order. Pick an order size to see what it would really cost at each venue.
      </p>
      <div className="row-gap wrap" role="radiogroup" aria-label="Order size">
        {ORDER_SIZES.map((a) => (
          <button key={a} type="button" role="radio" aria-checked={a === size} className={`chip chip-pick ${a === size ? "on" : ""}`} onClick={() => setSize(a)}>
            {usd(a, 0)}
          </button>
        ))}
      </div>
      {loading && <p className="fine">Loading {stock.symbol} on every chain, exchange tickers and Jupiter quotes…</p>}
      {error && !data && <p className="note note-warn">The venues didn't load: {error}</p>}
      {data && data.missing.length > 0 && (
        <p className="fine" title={data.missing.join("\n")}>Not loaded this time: {data.missing.map((m) => m.split(" (")[0]).join(", ")}.</p>
      )}
      {view && (
        <>
          <p className="small desk-summary">
            <VenueSummary view={view} market={market} size={size} symbol={stock.symbol} /> <Calc />
          </p>
          <div className="desk-scroll">
            <table className="desk-table desk-table-wide">
              <thead>
                <tr>
                  <th>Venue</th>
                  <th>Price<small>CoinGecko</small></th>
                  <th>vs market<small>Monktrader calc</small></th>
                  <th>Depth<small>CoinGecko</small></th>
                  <th>You'd pay for {usd(size, 0)}<small>Monktrader calc</small></th>
                  <th>Paid vs market<small>Monktrader calc</small></th>
                  <th aria-label="Status" />
                </tr>
              </thead>
              <tbody>
                {view.ranked.map((r) => {
                  const gap = premium(r.price, market);
                  // Past THIN the order would eat most of the pool, so a fill price would mislead; the premium stays shown.
                  const thin = r.cost !== null && r.cost > THIN;
                  const fill = thin ? null : fillPrice(r);
                  const paid = premium(fill, market);
                  return (
                    <tr key={r.key} className={r.solana ? "on" : ""}>
                      <td>
                        {r.href ? <a href={r.href} target="_blank" rel="noreferrer"><b>{r.name}</b></a> : <b>{r.name}</b>}
                        <small>{r.detail}</small>
                      </td>
                      <td className="mono">{price(r.price)}<small>{coinGeckoLabel(r)}</small></td>
                      <td className={`mono ${gap !== null && Math.abs(gap) >= 0.01 ? "bad" : ""}`}>{gap === null ? NA : gapPct(gap)}</td>
                      <td className="mono">
                        {r.depthUsd === null ? NA : usd(r.depthUsd, 0)}
                        <small>{r.kind === "chain" ? "pool liquidity" : "to move +2%"}</small>
                      </td>
                      <td className="mono">
                        {thin ? "–" : price(fill)}
                        <small className={thin ? "bad" : undefined}>{r.source === "jupiter" ? "Jupiter quote" : r.cost === null ? "depth n/a" : r.cost > 1 ? "over +100% for size" : `${signedPct(r.cost)} for size`}</small>
                      </td>
                      <td className={`mono ${paid !== null && Math.abs(paid) >= 0.01 ? "bad" : ""}`}>{thin ? "–" : paid === null ? NA : gapPct(paid)}</td>
                      <td>
                        {r.key === view.best ? (
                          <span className="pill pill-long">Best fill</span>
                        ) : r.cost === null ? (
                          <span className="pill pill-soft">Depth n/a</span>
                        ) : r.cost > THIN ? (
                          <span className="pill pill-short">Too thin</span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {view.unpriced.length > 0 && <p className="fine">Also issued on {view.unpriced.join(", ")}, with no CoinGecko onchain price there right now.</p>}

          <div className="field">
            <span className="field-label">Buy on Solana with practice money</span>
            <button
              type="button"
              className="btn btn-ink"
              disabled={solFill === null || short}
              onClick={() => solFill !== null && onChange((b) => buyShares(b, stock, cents, solFill, false) ?? b)}
            >
              Buy {usd(size, 0)} of {stock.symbol} at {price(solFill)}
            </button>
            <p className="fine">
              {short
                ? `Not enough practice cash for ${usd(size, 0)}. The size is here to show what it would cost.`
                : `Fills at ${sol?.source === "jupiter" ? "Jupiter's live quote for this size" : "the estimated fill price"} and is marked to CoinGecko's Solana DEX price from then on.`}
            </p>
          </div>
          <div className="field">
            <span className="field-label">Or buy once, automatically, when Solana dips under the market</span>
            <div className="row-gap wrap" role="radiogroup" aria-label="How far under the market">
              {RULE_BELOW.map((b) => (
                <button key={b} type="button" role="radio" aria-checked={b === below} className={`chip chip-pick ${b === below ? "on" : ""}`} onClick={() => setBelow(b)}>
                  {pct(b)} under
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-line"
              disabled={short}
              onClick={() =>
                onChange((b) => ({ ...b, rules: [{ id: crypto.randomUUID(), symbol: stock.symbol, mint: stock.mint, amount: cents, below, createdAt: Date.now() }, ...b.rules] }))
              }
            >
              Buy {usd(size, 0)} when the Solana fill is {pct(below)} under the market
            </button>
            <p className="fine">
              Checked with fresh prices every minute while this page is open, and once right away. It buys once, then the rule is gone.
              {waiting.length > 0 && ` ${count(waiting.length, "rule")} waiting for ${stock.symbol}; see the practice book.`}
            </p>
          </div>
        </>
      )}
      <p className="fine">
        Chain prices and pool liquidity from <CoinGecko label="CoinGecko's onchain token prices" /> for the contract CoinGecko lists on each chain.
        Exchange prices, spreads and 2% order book depth from <CoinGecko label="CoinGecko's tickers" />. Solana fills are Jupiter quotes for the
        exact size, after swap fees. Elsewhere the desk estimates the fill from depth (pools as one full-range pool, books as even depth to +2%),
        without trading fees; past a {pct(THIN)} premium a venue is too thin for the order.
      </p>
    </section>
  );
}

function VenueSummary({ view, market, size, symbol }: { view: ReturnType<typeof venueRows>; market: number | null; size: number; symbol: string }) {
  const best = view.ranked.find((r) => r.key === view.best) ?? null;
  const sol = view.ranked.find((r) => r.solana) ?? null;
  const others = view.ranked.filter((r) => r.kind === "chain" && !r.solana);
  const gaps = others.map((r) => premium(r.price, market)).filter((g): g is number => g !== null).map(Math.abs);
  const deepest = Math.max(0, ...others.map((r) => r.depthUsd ?? 0));
  const vs = (r: VenueRow) => {
    const p = premium(fillPrice(r), market);
    return p === null ? "" : ` (${gapPct(p)} vs market)`;
  };
  return (
    <>
      {best ? (
        <>For {usd(size, 0)} of {symbol}, <b>{best.name}</b> fills best at <b className="mono">{price(fillPrice(best))}</b>{vs(best)}.</>
      ) : (
        <>No venue has the depth to fill {usd(size, 0)} of {symbol} within {pct(THIN)}.</>
      )}
      {sol && sol.key !== view.best && fillPrice(sol) !== null && <> On Solana it fills at <b className="mono">{price(fillPrice(sol))}</b>{vs(sol)}.</>}
      {sol?.depthUsd ? <> Solana pools hold {usd(sol.depthUsd, 0)}.</> : null}
      {gaps.length > 0 && (
        <>
          {" "}On {count(others.length, "other chain")} the same token is{" "}
          <b className="bad">{gaps.length > 1 ? `${pct(Math.min(...gaps))} to ${pct(Math.max(...gaps))}` : pct(gaps[0])}</b> off the market, in pools of{" "}
          {usd(deepest, 0)} at most.
        </>
      )}
    </>
  );
}

/* ---- 3. Loop risk ---- */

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
        <h2 id="desk-loop">3. Loop risk · {stock.symbol}</h2>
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

/* ---- 4. LP check ---- */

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
      <h2 id="desk-lp">4. LP check · {stock.symbol}</h2>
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

function Book({ book, stocks, onChange }: { book: PracticeBook; stocks: DeskStock[]; onChange: (b: PracticeBook | ((b: PracticeBook) => PracticeBook)) => void }) {
  const loops = book.loops.map((loop) => {
    const now = stocks.find((s) => s.mint === loop.mint)?.oraclePrice ?? null;
    return { loop, now, mark: now === null ? null : markLoop(loop, now) };
  });
  const holdings = book.holdings.map((h) => {
    const s = stocks.find((x) => x.mint === h.mint);
    const now = s?.dexPrice ?? null;
    return { h, now, mark: now === null ? null : markHolding(h, now, s?.dexLiquidityUsd ?? null) };
  });
  const equity =
    loops.reduce((sum, r) => sum + (r.mark ? r.mark.equity : r.loop.principal), 0) + holdings.reduce((sum, r) => sum + (r.mark ? r.mark.value : r.h.cost), 0);
  const total = book.cash + equity;
  const closeLoop = (id: string) => {
    const row = loops.find((r) => r.loop.id === id);
    if (row) onChange((b) => ({ ...b, cash: b.cash + (row.mark ? row.mark.equity : row.loop.principal), loops: b.loops.filter((l) => l.id !== id) }));
  };
  const sell = (id: string) => {
    const row = holdings.find((r) => r.h.id === id);
    if (row) onChange((b) => ({ ...b, cash: b.cash + (row.mark ? row.mark.proceeds : row.h.cost), holdings: b.holdings.filter((x) => x.id !== id) }));
  };
  const empty = !book.loops.length && !book.holdings.length && !book.rules.length;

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
      {empty && <p className="fine">Nothing yet. Buy on Solana or open a loop above.</p>}
      {holdings.map(({ h, now, mark }) => (
        <article key={h.id} className="desk-pool stack-xs">
          <div className="row-between">
            <b>
              {h.symbol} on Solana {h.auto && <span className="pill pill-soft">Auto-bought</span>}
            </b>
            <button type="button" className="btn btn-line btn-sm" onClick={() => sell(h.id)}>Sell</button>
          </div>
          <p className="fine mono">
            {usd(h.cost / 100, 0)} on {shortDate(h.openedAt, true)} · {Number(h.shares.toFixed(4))} shares at {price(h.entryPrice)} · now {price(now)}
          </p>
          {mark && (
            <p className="small">
              Worth <b className="mono">{usd(mark.value / 100)}</b> ({signedUsd((mark.value - h.cost) / 100)}). Selling now would bring about{" "}
              <b className="mono">{usd(mark.proceeds / 100)}</b> <Calc />
            </p>
          )}
        </article>
      ))}
      {loops.map(({ loop, now, mark }) => (
        <article key={loop.id} className="desk-pool stack-xs">
          <div className="row-between">
            <b>{loop.symbol} {times(loop.leverage)} loop</b>
            <button type="button" className="btn btn-line btn-sm" onClick={() => closeLoop(loop.id)}>Close</button>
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
      {book.rules.map((r) => (
        <article key={r.id} className="desk-pool row-between">
          <span className="small">
            Waiting: buy <b className="mono">{usd(r.amount / 100, 0)}</b> of {r.symbol} when the Solana fill is {pct(r.below)} under the market
          </span>
          <button type="button" className="link-btn" onClick={() => onChange((b) => ({ ...b, rules: b.rules.filter((x) => x.id !== r.id) }))}>Remove</button>
        </article>
      ))}
      {!empty || book.cash !== STARTING_CASH ? (
        <button type="button" className="link-btn" onClick={() => onChange(freshBook())}>Start over with {usd(STARTING_CASH / 100, 0)}</button>
      ) : null}
      <p className="fine">
        Kept in this browser only. Shares are marked to CoinGecko's Solana DEX price and sold at it less an estimate for the size. Loops are
        marked to Kamino's oracle price, with interest added by the day.
      </p>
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
        <a href={CG_LINK} target="_blank" rel="noreferrer" className="desk-cg">Data provided by CoinGecko</a>: market prices, each stock's
        contracts across chains, onchain prices and liquidity on every chain, exchange tickers with order book depth, price history, pool
        candles and wallet balances, with onchain data via <GeckoTerminal />.
      </p>
      <p>
        Solana fill quotes from Jupiter. Loop terms and oracle prices from Kamino; liquidation thresholds read from Kamino reserve accounts on
        Solana mainnet. Pools from Meteora.
      </p>
      <p>
        Fill estimates, venue rankings, liquidation prices, cushions, carry, backtests and pool results are Monktrader calculations, not
        CoinGecko data. Monktrader is not affiliated with CoinGecko. Practice money only; nothing here is investment advice.
      </p>
    </footer>
  );
}
