import { usePrivy } from "@privy-io/react-auth";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, API_URL, type ApiResult } from "./api";
import { legMinimum, PRESETS, toBasket, venueLabel } from "./presets";
import { Onboarding } from "./Onboarding";

const usd = (n: unknown, dp = 2) => (typeof n === "number" && Number.isFinite(n) ? `$${n.toFixed(Math.abs(n) < 1 && n !== 0 ? 4 : dp)}` : "—");
const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? +n.toPrecision(6) : "—");

function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>{title}</h2>
        <div>{right}</div>
      </div>
      {children}
    </section>
  );
}

function ErrorBox({ r }: { r: ApiResult | null }) {
  if (!r || r.ok) return null;
  const e = r.body?.error;
  return (
    <div className="error">
      HTTP {r.status} {e?.code ? <b>{e.code}</b> : null} {e?.message ?? (typeof r.body === "string" ? r.body : "")}
      {Array.isArray(e?.details) && <ul>{e.details.map((d: unknown, i: number) => <li key={i}>{typeof d === "string" ? d : JSON.stringify(d)}</li>)}</ul>}
    </div>
  );
}

export function App() {
  const { ready, authenticated, login, logout, user, getAccessToken } = usePrivy();
  const [presetId, setPresetId] = useState(PRESETS[0]!.id);
  const [amountText, setAmountText] = useState("100");
  const [jsonOverride, setJsonOverride] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [health, setHealth] = useState<ApiResult | null>(null);
  const [quote, setQuote] = useState<ApiResult | null>(null);
  const [paper, setPaper] = useState<ApiResult | null>(null);
  const [pnl, setPnl] = useState<ApiResult | null>(null);
  const [funding, setFunding] = useState<ApiResult | null>(null);
  const [live, setLive] = useState<ApiResult | null>(null);
  const [livePos, setLivePos] = useState<ApiResult | null>(null);
  const [closeRes, setCloseRes] = useState<ApiResult | null>(null);

  const call = useCallback(
    async (label: string, path: string, body?: unknown) => {
      setBusy(label);
      try {
        return await api(await getAccessToken(), path, body);
      } catch (e) {
        return { ok: false, status: 0, body: { error: { code: "network", message: (e as Error).message } } };
      } finally {
        setBusy(null);
      }
    },
    [getAccessToken],
  );

  const preset = PRESETS.find((p) => p.id === presetId)!;
  const amount = Number(amountText);
  const amountOk = Number.isFinite(amount) && amount > 0 && amount <= 1000;
  const generated = JSON.stringify(toBasket(preset, amountOk ? amount : 0), null, 2);
  const basketText = jsonOverride ?? generated;
  const basket = (): unknown => {
    if (!amountOk && jsonOverride === null) return null;
    try {
      return JSON.parse(basketText);
    } catch {
      return null;
    }
  };
  const resetResults = () => {
    setQuote(null);
    setPaper(null);
    setFunding(null);
    setLive(null);
  };

  useEffect(() => {
    api(null, "/health").then(setHealth).catch(() => setHealth({ ok: false, status: 0, body: null }));
  }, []);

  const refreshPnl = useCallback(async () => setPnl(await call("pnl", "/v1/paper/pnl")), [call]);
  const wallets = (user?.linkedAccounts ?? []).filter((a: any) => a.type === "wallet") as any[];
  useEffect(() => {
    if (authenticated) void refreshPnl();
  }, [authenticated, refreshPnl]);


  return (
    <div className="page">
      <header>
        <div>
          <h1>Narrative Agent · Finance Backend Demo</h1>
          <p className="muted">
            Basket in → real mainnet quotes → paper execution → positions &amp; PnL. API: <code>{API_URL}</code>{" "}
            {health && <span className={health.ok ? "pill ok" : "pill bad"}>{health.ok ? `healthy · db ${health.body?.db}` : "API down"}</span>}
          </p>
        </div>
        <div>
          {!ready ? (
            <span className="muted">loading…</span>
          ) : authenticated ? (
            <div className="who">
              <span>{user?.email?.address ?? user?.google?.email ?? user?.id}</span>
              <button onClick={logout}>Log out</button>
            </div>
          ) : (
            <button className="primary" onClick={login}>Log in with Privy</button>
          )}
        </div>
      </header>

      {!authenticated ? (
        <Section title="How this demo works">
          <ol>
            <li>Log in (Privy creates an embedded EVM + Solana wallet for you).</li>
            <li>Pick a basket — in the product the agent builds this from one sentence.</li>
            <li>Quote it on real mainnet prices (Hyperliquid perps incl. trade.xyz stocks, Jupiter xStocks, prediction markets).</li>
            <li>Run it on paper and watch positions &amp; PnL move with the market.</li>
          </ol>
        </Section>
      ) : (
        <>
          {wallets.length > 0 && (
            <p className="muted small">
              Wallets: {wallets.map((w) => `${w.chainType === "solana" ? "SOL" : "EVM"} ${w.address.slice(0, 6)}…${w.address.slice(-4)}`).join(" · ")}
            </p>
          )}

          <Section title="1 · Your portfolio">
            <label className="amount">
              <span>How much do you want to put in?</span>
              <span className="money">
                $
                <input type="number" min={1} max={1000} step={1} value={amountText}
                  onChange={(e) => { setAmountText(e.target.value); setJsonOverride(null); resetResults(); }} />
              </span>
            </label>
            {!amountOk && <div className="error">Enter an amount between $1 and $1,000 (MVP cap).</div>}
            <div className="toggle">
              {PRESETS.map((p) => (
                <button key={p.id} className={p.id === presetId ? "on" : ""}
                  onClick={() => { setPresetId(p.id); setJsonOverride(null); resetResults(); }}>
                  “{p.prompt}”
                </button>
              ))}
            </div>
          </Section>

          <Section title={`2 · What's in “${preset.name}”`}>
            <p>{preset.thesis}</p>
            <ul className="legs">
              {preset.legs.map((l) => {
                const legUsd = amountOk ? amount * l.weight : 0;
                const tooSmall = amountOk && legUsd < legMinimum(l);
                const verb = l.rail === "jupiter-prediction" ? `Bet ${l.outcome?.toUpperCase()} on` : l.side === "long" ? "Buy" : "Short";
                return (
                  <li key={l.id}>
                    <b className={l.side === "short" ? "bad" : "ok"}>{verb}</b> <b>{l.entity}</b> — {Math.round(l.weight * 100)}%
                    {amountOk ? ` ($${legUsd.toFixed(2)})` : ""}
                    <span className="muted"> · {venueLabel(l)}</span>
                    <div className="muted small">Why: {l.why}</div>
                    {tooSmall && <div className="warn small">Below the venue minimum (${legMinimum(l)}) — raise the amount or this leg will be rejected.</div>}
                  </li>
                );
              })}
            </ul>
            <details>
              <summary className="muted">Basket JSON sent to the backend{jsonOverride !== null ? " (edited)" : ""}</summary>
              <textarea value={basketText} onChange={(e) => setJsonOverride(e.target.value)} spellCheck={false} rows={14} />
              {jsonOverride !== null && <button onClick={() => setJsonOverride(null)}>Reset to generated</button>}
              {basket() === null && amountOk && <div className="error">Basket is not valid JSON</div>}
            </details>
            <div className="row">
              <button className="primary" disabled={!!busy || !basket()} onClick={async () => setQuote(await call("quote", "/v1/baskets/quote", basket()))}>
                {busy === "quote" ? "Quoting…" : "3 · Get quotes"}
              </button>
              <button disabled={!!busy || !basket()} onClick={async () => { setPaper(await call("paper", "/v1/baskets/paper", basket())); void refreshPnl(); }}>
                {busy === "paper" ? "Running…" : "4 · Run on paper"}
              </button>
              <button disabled={!!busy || !basket()} onClick={async () => setFunding(await call("funding", "/v1/funding/plan", basket()))}>
                {busy === "funding" ? "Planning…" : "Funding plan"}
              </button>
              <button
                disabled={!!busy || !basket()}
                title="Approve once, then execute live (server is in paper mode — expect live_disabled)"
                onClick={async () => {
                  const ap = await call("approve", "/v1/baskets/approve", basket());
                  if (!ap.ok) return setLive(ap);
                  setLive(await call("execute", "/v1/baskets/execute", { approvalId: ap.body.approvalId }));
                }}
              >
                {busy === "approve" || busy === "execute" ? "…" : "Approve & execute live"}
              </button>
            </div>
          </Section>

          {quote && (
            <Section title="3 · Quotes (real mainnet prices, nothing executed)">
              <ErrorBox r={quote} />
              {quote.ok && (
                <>
                  <table>
                    <thead><tr><th>Leg</th><th>Venue</th><th>USD</th><th>Price</th><th>Size</th><th>Fee</th><th>Slippage</th><th>Status</th></tr></thead>
                    <tbody>
                      {quote.body.legs.map((l: any) => (
                        <tr key={l.legId}>
                          <td>{l.legId}</td><td>{l.rail}</td><td>{usd(l.notionalUsd)}</td>
                          <td>{usd(l.quote?.expectedPrice)}</td><td>{num(l.quote?.expectedSize)}</td><td>{usd(l.quote?.feeUsd)}</td>
                          <td>{l.quote ? `${l.quote.slippageBps.toFixed(1)} bp` : "—"}</td>
                          <td>{l.error ? <span className="bad">{l.error}</span> : <span className="ok">ok</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="muted small">Total {usd(quote.body.totals.notionalUsd)} · fees {usd(quote.body.totals.feeUsd)}</p>
                  {quote.body.warnings?.map((w: string) => <div key={w} className="warn">⚠ {w}</div>)}
                </>
              )}
            </Section>
          )}

          {paper && (
            <Section title="4 · Paper execution">
              <ErrorBox r={paper} />
              {paper.ok && (
                <table>
                  <thead><tr><th>Leg</th><th>Venue</th><th>Status</th><th>Filled</th><th>Avg price</th><th>Fee</th><th>Note</th></tr></thead>
                  <tbody>
                    {paper.body.results.map((r: any) => (
                      <tr key={r.legId}>
                        <td>{r.legId}</td><td>{r.rail}</td>
                        <td className={r.status === "filled" ? "ok" : "bad"}>{r.status}</td>
                        <td>{num(r.fill?.filledSize)}</td><td>{usd(r.fill?.avgPrice)}</td><td>{usd(r.fill?.feeUsd)}</td>
                        <td className="small">{r.error ?? r.warning ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>
          )}

          <Section title="5 · My paper positions & PnL" right={<button disabled={!!busy} onClick={refreshPnl}>{busy === "pnl" ? "…" : "Refresh"}</button>}>
            <ErrorBox r={pnl} />
            {pnl?.ok && (pnl.body.rows.length === 0 ? (
              <p className="muted">No positions yet — run a basket on paper.</p>
            ) : (
              <>
                <table>
                  <thead><tr><th>Basket</th><th>Leg</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>Fees</th><th>PnL</th></tr></thead>
                  <tbody>
                    {pnl.body.rows.map((r: any, i: number) => (
                      <tr key={i}>
                        <td>{r.basketId}</td><td>{r.legId}</td><td>{r.outcome ? `${r.side} ${r.outcome}` : r.side}</td>
                        <td>{num(r.size)}</td><td>{usd(r.entryPrice)}</td><td>{usd(r.mark)}</td><td>{usd(r.feesUsd)}</td>
                        <td className={r.pnlUsd >= 0 ? "ok" : "bad"}>{usd(r.pnlUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className={pnl.body.totalPnlUsd >= 0 ? "ok big" : "bad big"}>Total PnL {usd(pnl.body.totalPnlUsd)}</p>
              </>
            ))}
          </Section>

          <div className="grid2">
            <Section title="Funding plan (Hyperliquid ↔ Solana)">
              {!funding ? <p className="muted">Click “Funding plan” to see what each venue needs vs your balances.</p> : <ErrorBox r={funding} />}
              {funding?.ok && (
                <>
                  <table>
                    <thead><tr><th></th><th>Hyperliquid</th><th>Solana</th></tr></thead>
                    <tbody>
                      <tr><td>Needs</td><td>{usd(funding.body.need.hypercore)}</td><td>{usd(funding.body.need.solana)}</td></tr>
                      <tr><td>Has</td><td>{usd(funding.body.balances.hypercore)}</td><td>{usd(funding.body.balances.solana)}</td></tr>
                    </tbody>
                  </table>
                  {funding.body.steps.length === 0 ? <p className="ok">Balances already cover this basket.</p> : funding.body.steps.map((s: any, i: number) => (
                    <p key={i}>{s.skip ? <span className="warn">Skip: {s.reason}</span> : <>Move <b>{usd(s.amountUsd)}</b> {s.direction} (fee {usd(s.feeUsd)}) — {s.reason}</>}</p>
                  ))}
                </>
              )}
            </Section>

            <Section title="Onboarding & live trading">
              <Onboarding call={call} walletCount={wallets.length} busy={busy} />
              <hr />
              {live ? <ErrorBox r={live} /> : <p className="muted">“Approve &amp; execute live” shows the server’s real answer.</p>}
              {live?.ok && <pre>{JSON.stringify(live.body, null, 2)}</pre>}
            </Section>
          </div>

          <Section
            title="My live positions (real venues)"
            right={
              <div className="row" style={{ marginTop: 0 }}>
                <button disabled={!!busy} onClick={async () => setLivePos(await call("livepos", "/v1/live/positions"))}>{busy === "livepos" ? "…" : "Refresh"}</button>
                <button
                  disabled={!!busy}
                  onClick={async () => {
                    if (!confirm("Close ALL live positions on every venue?")) return;
                    setCloseRes(await call("close", "/v1/positions/close", {}));
                    setLivePos(await call("livepos", "/v1/live/positions"));
                  }}
                >
                  {busy === "close" ? "Closing…" : "Close all live positions"}
                </button>
              </div>
            }
          >
            <ErrorBox r={livePos} />
            {!livePos ? (
              <p className="muted">Shows what you actually hold on Hyperliquid, Jupiter (Solana tokens) and Polymarket.</p>
            ) : livePos.ok && livePos.body.positions.length === 0 ? (
              <p className="muted">No live positions.</p>
            ) : livePos.ok ? (
              <table>
                <thead><tr><th>Venue</th><th>Product</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>uPnL</th></tr></thead>
                <tbody>
                  {livePos.body.positions.map((p: any, i: number) => (
                    <tr key={i}>
                      <td>{p.rail}</td><td>{String(p.productId).length > 20 ? `${String(p.productId).slice(0, 8)}…` : p.productId}</td><td>{p.side}</td>
                      <td>{num(p.size)}</td><td>{usd(p.entryPrice)}</td><td>{usd(p.markPrice)}</td>
                      <td className={p.unrealizedPnlUsd >= 0 ? "ok" : "bad"}>{usd(p.unrealizedPnlUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <ErrorBox r={closeRes} />
            {closeRes?.ok && (
              <ul>
                {closeRes.body.results.length === 0 ? <li className="muted">Nothing to close.</li> : closeRes.body.results.map((r: any, i: number) => (
                  <li key={i} className={r.status === "closed" || r.status === "submitted" ? "ok" : r.status === "unknown" ? "warn" : "bad"}>
                    {r.rail} · {String(r.productId).slice(0, 14)} → {r.status}{r.reason ? ` (${r.reason})` : ""}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
      <footer className="muted small">Demo only — paper trading on real mainnet prices. No funds move.</footer>
    </div>
  );
}
