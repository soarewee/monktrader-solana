import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { Link, navigate, useTitle } from "../lib/router";
import { account, applyScenario, closePosition, openPosition, plans, quoteLife, terms, validate, valueOf } from "./stockAccount";
import type { Book, Holding, Payment, Prices, Strategy, Ticket } from "./stockAccount";
import "./stockPractice.css";

const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });
const qty = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 5 });
const percent = (value: number) => (value * 100).toFixed(1) + "%";
const time = (value: number) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const date = (value: number) => new Date(value).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
const states = { active: "Active", closed: "Closed", liquidated: "Liquidated", shortfall: "Repayment due" };
const logo = (s: string) => "/logos/assets/" + (s === "NVDAx" ? "nvda" : s.toLowerCase()) + ".svg";

function useOwner() {
  const auth = useAuth();
  if (!auth.ready) return null;
  return auth.authenticated ? (auth.accountId ? "user/" + auth.accountId : null) : "guest";
}
function useBook(owner: string | null) {
  const [result, setResult] = useState<{ owner: string; book?: Book; error?: string }>();
  const refresh = useCallback(async () => {
    if (!owner) return;
    try { const book = await account(owner); setResult({ owner, book }); }
    catch { setResult({ owner, error: "Your practice account could not be opened." }); }
  }, [owner]);
  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  return { book: result?.owner === owner ? result?.book : undefined, error: result?.owner === owner ? result?.error : undefined, refresh };
}
function Line({ name, value }: { name: string; value: string }) {
  return <div className="stock-line"><span>{name}</span><strong>{value}</strong></div>;
}
function Notice({ children }: { children?: string }) {
  return children ? <p role="alert" className="stock-error">{children}</p> : null;
}
function Title({ title, children }: { title: string; children?: React.ReactNode }) {
  return <header className="stock-heading"><span className="stock-mode">Stock practice account</span><h1>{title}</h1>{children && <p>{children}</p>}</header>;
}

export function StockTakeList() {
  const { book, error } = useBook(useOwner());
  if (!book?.positions.length && !error) return null;
  return <section className="stack stock-list"><h2>Stock strategies</h2><Notice>{error}</Notice>{book?.positions.map(p =>
    <Link key={p.id} className="card stock-list-item" to={"/stock/" + p.id}>
      <img src={logo(plans[p.kind].stock)} alt="" /><span><strong>{plans[p.kind].name}</strong><small>{states[p.status]} · Practice money</small></span>
      <b>{money(valueOf(p, book, Date.now()).pnl)}</b>
    </Link>)}</section>;
}

export function StockPractice({ id }: { id: string }) {
  const owner = useOwner();
  const { book, error, refresh } = useBook(owner);
  useTitle("Stock strategies");
  if (!owner || !book) return <section className="stock-screen"><Title title="Stock strategies" /><Notice>{error}</Notice>
    {error ? <button className="btn btn-line" onClick={() => void refresh()}>Try again</button> : <p role="status">Opening your practice account…</p>}</section>;
  if (id === "choose") return <section className="stock-screen"><Title title="Put your stocks to work">These demo strategies use simulated shares and prices. Your positions are saved in this browser.</Title>
    {(["earn", "short"] as const).map(kind => <Link key={kind} className="card stock-list-item" to={"/stock/" + kind}><img src={logo(plans[kind].stock)} alt="" /><span><strong>{plans[kind].name}</strong><small>{plans[kind].destination}</small></span><b>→</b></Link>)}</section>;
  if (id === "earn" || id === "short") return <Proposal key={owner + id} owner={owner} kind={id} book={book} refresh={refresh} />;
  const p = book.positions.find(row => row.id === id);
  return p ? <Position key={owner + id} owner={owner} book={book} p={p} refresh={refresh} /> :
    <section className="stock-screen"><Title title="Take unavailable" /><Link to="/takes">Back to your takes</Link></section>;
}

function Proposal({ kind, book, owner, refresh }: { kind: Strategy; book: Book; owner: string; refresh: () => Promise<void> }) {
  const plan = plans[kind];
  const stock = plan.stock;
  const free = book.free[stock];
  const [units, setUnits] = useState(String(free));
  const [loan, setLoan] = useState(String(Math.round(free * book.prices[stock] * (kind === "earn" ? 0.35 : 0.30) * 100) / 100));
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const collateral = Number(units) * book.prices[stock];
  const amount = Number(loan);
  const expired = ticket && (now >= ticket.at + quoteLife || ticket.revision !== book.revision);
  useEffect(() => {
    if (!ticket) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticket]);
  function review() {
    const at = Date.now();
    const candidate: Ticket = { id: crypto.randomUUID(), kind, units: Number(units), loan: amount, revision: book.revision, at };
    try { validate(book, candidate, at); setTicket(candidate); setNow(at); setError(""); }
    catch (e) { setTicket(null); setError((e as Error).message); }
  }
  async function approve() {
    if (!ticket || busy) return;
    setBusy(true);
    try { await account(owner, b => openPosition(b, ticket, Date.now())); navigate("/stock/" + ticket.id, true); }
    catch (e) { setError((e as Error).message); setTicket(null); await refresh(); }
    finally { setBusy(false); }
  }
  return <section className="stock-screen"><Title title={plan.name}>{kind === "earn" ? "Keep your MU and earn interest on the USDC you borrow." : "Keep your NVDAx and use the borrowed USDC as margin for a Netflix short."}</Title>
    <div className="stock-legs">
      <Step img={logo(stock)} action="Collateral" title={qty(Number(units) || 0) + " " + stock} venue={plan.market} />
      <Step img="/logos/usdc.png" action="Borrow" title={qty(amount || 0) + " USDC"} venue={`Kamino · ${percent(terms.borrow)} APY`} />
      <Step img={kind === "earn" ? "/logos/kamino.png" : logo("NFLX")} action={kind === "earn" ? "Deposit" : "Short"} title={kind === "earn" ? qty(amount || 0) + " USDC" : qty(amount / book.prices.NFLX || 0) + " NFLX"} venue={plan.destination} />
    </div>
    <div className="stock-columns"><div className="card stock-panel"><h2>Position size</h2>
      <label>Collateral ({stock})<input type="number" min="0" step="any" value={units} onChange={e => { setUnits(e.target.value); setTicket(null); setError(""); }} /></label>
      <small>Available in your practice account · {qty(free)} {stock}</small>
      <label>Borrow (USDC)<input type="number" min="1" step="0.01" value={loan} onChange={e => { setLoan(e.target.value); setTicket(null); setError(""); }} /></label>
      <small>Borrowing limit · {money(Math.max(0, collateral * terms.maxLtv))}</small>
    </div><div className="card stock-panel"><h2>Practice quote</h2>
      <small>Prices, rates and borrowing limits are simulated.</small>
      <Line name={stock + " price"} value={money(book.prices[stock])} /><Line name="Loan to value" value={collateral > 0 ? percent(amount / collateral) : "—"} />
      <Line name="Liquidation LTV" value={percent(terms.liquidationLtv)} />
      {kind === "earn" ? <><Line name="Deposit / borrow APY" value={percent(terms.supply) + " / " + percent(terms.borrow)} /><Line name="Estimated one-year interest after borrowing" value={money(amount * (terms.supply - terms.borrow))} /></> :
        <><Line name="NFLX entry price" value={money(book.prices.NFLX)} /><Line name="Margin / short notional" value={money(amount) + " / " + money(amount)} /><Line name="Annual borrow interest" value={money(amount * terms.borrow)} /></>}
      <small>{kind === "earn" ? "Interest accrues on the borrowed USDC. Trading fees are $0." : "1× short · 8% maintenance margin · $0 trading fees and funding."}</small>
    </div></div>
    <Notice>{error}</Notice>
    {free <= 0 ? <Link to="/takes" className="btn btn-line">View your takes</Link> : ticket && !expired ?
      <div className="stock-actions"><button className="btn btn-ink" disabled={busy} onClick={() => void approve()}>Approve practice basket</button><small>Quote expires at {time(ticket.at + quoteLife)}</small></div> :
      <div className="stock-actions"><button className="btn btn-ink" onClick={review}>{expired ? "Refresh quote" : "Review basket"}</button>{expired && <small>Get a new quote before approving.</small>}</div>}
  </section>;
}
function Step({ img, action, title, venue }: { img: string; action: string; title: string; venue: string }) {
  return <div className="stock-step"><div><img src={img} alt="" /><span>{action}</span></div><b>{title}</b><small>{venue}</small></div>;
}
function Position({ p, book, owner, refresh }: { p: Holding; book: Book; owner: string; refresh: () => Promise<void> }) {
  const [error, setError] = useState("");
  const [closing, setClosing] = useState(false);
  const [method, setMethod] = useState<Payment>("proceeds");
  const [busy, setBusy] = useState(false);
  const [reviewVersion, setReviewVersion] = useState(-1);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  const v = valueOf(p, book, now);
  const plan = plans[p.kind];
  const gap = Math.max(0, v.debt - v.destination);
  const active = p.status === "active";
  async function change(edit: (b: Book) => void) {
    if (busy) return;
    setBusy(true); setError("");
    try { await account(owner, b => { if (b.revision !== book.revision) throw Error("Your position changed. Review the updated amounts."); edit(b); }); setClosing(false); }
    catch (e) { setError((e as Error).message); }
    finally { await refresh(); setBusy(false); }
  }
  return <section className="stock-screen"><Link to="/takes" className="link-btn">← Your takes</Link><Title title={plan.name}>{states[p.status]} · Opened {date(p.opened)}</Title>
    <div className="stock-total"><span>{active ? "Position gain / loss" : "Realized gain / loss"}</span><strong>{money(v.pnl)}</strong></div>
    <div className="card stock-panel"><h2>{active ? "Your position" : "Settlement"}</h2>
      <Line name={active ? "Locked collateral" : "Collateral at close"} value={qty(p.units) + " " + plan.stock + " · " + money(v.collateral)} />
      <Line name={active ? "Loan including interest" : "Loan at close"} value={money(v.debt)} />
      <Line name={p.kind === "earn" ? "USDC lending balance" : "Short margin equity"} value={money(v.destination)} />
      {p.kind === "short" && <Line name="NFLX short gain / loss" value={money(v.shortPnl)} />}
      <Line name="Borrow interest" value={money(v.interest)} />
      {active && <Line name="Loan to value" value={percent(v.ltv)} />}
      {p.settlement && <><Line name="Shares returned" value={qty(p.settlement.returned) + " " + plan.stock} /><Line name="Shares sold to repay" value={qty(p.settlement.sold)} />{p.settlement.residual > 0.000001 && <Line name="Remaining debt" value={money(p.settlement.residual)} />}</>}
      <Line name="Available practice cash" value={money(book.cash)} />
    </div>
    {active && !closing && <><button className="btn btn-line" onClick={() => { setClosing(true); setMethod("proceeds"); setReviewVersion(book.revision); setError(""); }}>Stop take</button>
      <Scenario book={book} busy={busy} apply={(prices, days) => change(b => applyScenario(b, prices, days, Date.now()))} /></>}
    {active && closing && <div className="card stock-panel"><h2>Review repayment</h2>
      <Line name="Proceeds to repay the loan" value={money(v.destination)} /><Line name="Repayment due" value={money(v.debt)} />
      {gap > 0.000001 ? <><Line name="Shortfall" value={money(gap)} /><label>Cover the shortfall<select value={method} onChange={e => setMethod(e.target.value as Payment)}><option value="proceeds">Choose a payment source</option><option value="sell">Sell {qty(Math.min(p.units, gap / book.prices[plan.stock]))} {plan.stock}</option>{book.cash >= gap && <option value="cash">Use available USDC</option>}</select></label></> : <Line name="USDC after repayment" value={money(v.destination - v.debt)} />}
      <Line name="Shares to return" value={qty(p.units - (method === "sell" ? Math.min(p.units, gap / book.prices[plan.stock]) : 0)) + " " + plan.stock} />
      <div className="stock-actions"><button className="btn btn-ink" disabled={busy || (gap > 0.000001 && method === "proceeds")} onClick={() => void change(b => {
        if (b.revision !== reviewVersion) throw Error("Reopen the repayment review to see your current balance.");
        closePosition(b, p.id, method, Date.now());
      })}>Repay and close</button><button className="btn btn-line" onClick={() => setClosing(false)}>Keep position</button></div>
    </div>}<Notice>{error}</Notice>
  </section>;
}
function Scenario({ book, busy, apply }: { book: Book; busy: boolean; apply: (prices: Prices, days: number) => Promise<void> }) {
  const [days, setDays] = useState("0");
  const [prices, setPrices] = useState<Prices>(book.prices);
  useEffect(() => { setPrices(book.prices); setDays("0"); }, [book.revision]);
  return <details className="card stock-panel"><summary>Market scenario</summary>
    <form className="stock-form" onSubmit={e => { e.preventDefault(); void apply(prices, Number(days)); }}>
      <p>Revalue your practice positions at these prices. Positions that cross their liquidation threshold will close.</p>
      <label>Days forward<input type="number" min="0" max="365" step="1" value={days} required onChange={e => setDays(e.target.value)} /></label>
      {(Object.keys(prices) as (keyof Prices)[]).map(s => <label key={s}>{s} price (USD)<input type="number" min="0.01" max="10000000" step="0.01" required value={prices[s] || ""} onChange={e => setPrices({ ...prices, [s]: Number(e.target.value) })} /></label>)}
      <button className="btn btn-line" disabled={busy}>Apply scenario</button>
    </form></details>;
}
