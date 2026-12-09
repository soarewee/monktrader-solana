import { type ReactNode, useEffect, useMemo, useState } from "react";
import { AssetLogo, positionSubject, positionVenue } from "../components/AssetLogo";
import { Delta, ResultHeadline, UpDownStrip, priceLine, stripOrder } from "../components/charts";
import { ErrorNote } from "../components/ui";
import { useAuth } from "../lib/auth";
import { VENUE_NAMES, count, pct, railKind, shortDate, sideTag, signedPct, signedUsd, tickerOf, times, usd, venueLabel } from "../lib/format";
import { type BasketResult, type PositionResult, ago, basketTitle, isStale, liveResult, paperResults, recordLive, stoppedResults, useLivePositions, usePaperClosed, usePaperRows } from "../lib/performance";
import { Link, useTitle } from "../lib/router";
import { useTakes } from "../lib/store";
import type { Take } from "../lib/types";
import { StockTakeList } from "./StockPractice";

export function Takes() {
  useTitle("Your takes");
  const auth = useAuth();
  const list = useTakes();
  const drafts = list.filter((t) => t.status === "draft");
  const realActive = list.filter((t) => t.status === "active" && t.fund === "real" && t.proposal);

  const paper = usePaperRows();
  const closed = usePaperClosed();
  // A basket invested in again after being stopped is running, so it is not listed as stopped.
  const stopped = useMemo(
    () => (closed.data ? stoppedResults(closed.data, list).filter((s) => !paper.data?.some((r) => r.basketId === s.id)) : []),
    [closed.data, paper.data, list],
  );
  const live = useLivePositions(realActive.length > 0);

  // Each basket on its own, newest first, matched to the take in this browser that placed it (when there is one).
  const practice = useMemo(
    () => (paper.data ? paperResults(paper.data, list).sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0)) : null),
    [paper.data, list],
  );
  const real = useMemo(() => (live.data ? realActive.map((take) => ({ take, ...liveResult(take, live.data!, list) })) : null), [live.data, list]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    for (const r of real ?? []) if (r.result.positions.length > 0) recordLive(r.result);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.at]);

  const all: BasketResult | null = useMemo(() => {
    if (!practice || practice.length === 0) return null;
    const costUsd = practice.reduce((s, r) => s + r.costUsd, 0);
    const pnlUsd = practice.reduce((s, r) => s + r.pnlUsd, 0);
    return { id: "all", positions: [], costUsd, pnlUsd, returnFrac: costUsd > 0 ? pnlUsd / costUsd : null, openedAt: null, unpriced: 0 };
  }, [practice]);

  const loading = paper.loading || live.loading;
  const reload = () => {
    paper.reload();
    closed.reload();
    live.reload();
  };

  return (
    <div className="stack-lg takes">
      <header className="row-between">
        <h1>Your takes</h1>
        {auth.authenticated && <button className="link-btn" onClick={reload} disabled={loading}>{loading ? "Refreshing…" : "Refresh"}</button>}
      </header>
      <StockTakeList />

      {!auth.authenticated && (
        <div className="card stack-sm">
          <p>{auth.configured ? "Log in to see your account positions." : "Start a stock strategy with practice money."}</p>
          {!auth.configured && <Link to="/stock/choose" className="link-btn">Choose a stock strategy</Link>}
          {auth.configured && <button className="btn btn-ink" onClick={auth.login}>Log in</button>}
        </div>
      )}

      {auth.authenticated && (
        <section className={`stack ${paper.loading && practice ? "is-loading" : ""}`} aria-busy={paper.loading}>
          <p className="eyebrow">Practice money{practice && practice.length > 0 ? ` · ${count(practice.length, "take")}` : ""}</p>
          {all ? <ResultHeadline result={all} /> : !paper.data && !paper.error ? <p className="muted">Getting today's prices…</p> : null}
          <ErrorNote>{paper.error}</ErrorNote>
          {practice && practice.length === 0 && <p className="muted">No practice takes yet. <Link to="/" className="link-btn">Start one →</Link></p>}
          {practice && practice.length > 0 && (
            <TakeColumns cards={practice.map((r) => ({ key: r.id, rows: r.positions.length, node: <TakeCard result={r} take={list.find((t) => t.proposal?.basket.id === r.id)} /> }))} />
          )}
          {practice && practice.length > 0 && <p className="fine">Practice money at real market prices{paper.at ? `, as of ${shortDate(paper.at, true)}` : ""}. Open a take to see what moved it.</p>}
        </section>
      )}

      {auth.authenticated && realActive.length > 0 && (
        <section className={`stack ${live.loading && real ? "is-loading" : ""}`} aria-busy={live.loading}>
          <p className="eyebrow">Real money · {count(realActive.length, "take")}</p>
          <ErrorNote>{live.error}</ErrorNote>
          {!live.data && !live.error && <p className="muted">Reading your wallet…</p>}
          {real && (
            <TakeColumns cards={real.map((r) => ({ key: r.take.id, rows: r.result.positions.length, node: <TakeCard result={r.result} take={r.take} real /> }))} />
          )}
          <p className="fine">Read from your wallet's open positions.</p>
          <Link to="/wallet" className="link-btn">Positions and close-all are in your wallet →</Link>
        </section>
      )}

      {auth.authenticated && stopped.length > 0 && (
        <section className="stack-sm">
          <p className="eyebrow">Stopped · {count(stopped.length, "take")}</p>
          <div className="list">
            {stopped.map((r) => {
              const take = list.find((t) => t.proposal?.basket.id === r.id);
              return (
                <Link key={r.id} to={take ? `/take/${take.id}` : `/basket/${encodeURIComponent(r.id)}`} className="list-row">
                  <span>
                    <b>{take?.title ?? basketTitle(r.id) ?? "Practice take"}</b>
                    <span className="muted small block">{usd(r.costUsd)} in · stopped {shortDate(r.closedAt)}</span>
                  </span>
                  <span className="take-card-num">
                    <span className={`mono take-card-pnl ${r.pnlUsd > 0 ? "gain" : r.pnlUsd < 0 ? "loss" : ""}`}>{signedUsd(r.pnlUsd)}</span>
                    <span className="small block"><Delta frac={r.returnFrac} /></span>
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {drafts.length > 0 && (
        <section className="stack-sm">
          <p className="eyebrow">Drafts</p>
          <div className="list">
            {drafts.map((t) => (
              <Link key={t.id} to={t.proposal ? `/take/${t.id}` : `/c/${t.id}`} className="list-row">
                <span><b>{t.title}</b><span className="muted small block">{t.proposal ? `${count(t.proposal.legs.length, "position")}, not started` : "Conversation"}</span></span>
                <span aria-hidden="true">→</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Take cards in two columns that each stack on their own, so a short card never leaves a hole beside a long one.
 * Each card goes to whichever column is shorter so far (heights guessed from the number of positions). On a narrow
 * screen the columns dissolve and `order` puts the cards back in their original order.
 */
function TakeColumns({ cards }: { cards: { key: string; rows: number; node: ReactNode }[] }) {
  const cols: { height: number; items: { key: string; order: number; node: ReactNode }[] }[] = [{ height: 0, items: [] }, { height: 0, items: [] }];
  cards.forEach((c, order) => {
    const col = cols[1].height < cols[0].height ? cols[1] : cols[0];
    col.items.push({ key: c.key, order, node: c.node });
    col.height += 150 + c.rows * 52;
  });
  return (
    <div className="take-cards">
      {cols.map((col, i) => (
        <div className="take-col" key={i}>
          {col.items.map((it) => <div className="take-slot" key={it.key} style={{ order: it.order }}>{it.node}</div>)}
        </div>
      ))}
    </div>
  );
}

/** One basket's result, on its own: what it made or lost, the return, and how many of its positions are up. */
export function TakeCard({ result, take, real }: { result: BasketResult; take?: Take; real?: boolean }) {
  const empty = result.positions.length === 0;
  const [pointed, setPointed] = useState<string | null>(null);
  const body = (
    <>
      <div className="take-card-top">
        <span className="grow">
          <b>{take?.title ?? basketTitle(result.id) ?? "Practice take"}</b>
          <span className="muted small block">
            {empty ? "No open positions found" : `${usd(result.costUsd)} in${result.openedAt ? ` · since ${shortDate(result.openedAt)}` : ""}`}
          </span>
        </span>
        {!empty && (
          <span className="take-card-num">
            <span className={`mono take-card-pnl ${result.pnlUsd > 0 ? "gain" : result.pnlUsd < 0 ? "loss" : ""}`}>{signedUsd(result.pnlUsd)}</span>
            <span className="small block"><Delta frac={result.returnFrac} /></span>
          </span>
        )}
      </div>
      {!empty && <UpDownStrip result={result} active={pointed} />}
      {!empty && (
        <ul className="pos-rows" onPointerLeave={() => setPointed(null)}>
          {stripOrder(result.positions).map((p) => <PositionRow key={p.legId} p={p} totalUsd={result.costUsd} onPoint={setPointed} />)}
        </ul>
      )}
      {empty && real && <p className="fine">The orders may still be waiting to fill, or the positions were closed.</p>}
    </>
  );
  // A basket with no take in this browser still opens: its positions are on the account.
  return <Link to={take ? `/take/${take.id}` : `/basket/${encodeURIComponent(result.id)}`} className="take-card">{body}</Link>;
}

/**
 * One position in a take card: what it is, which way, what it's worth now and how it's doing. Pointing at it lights
 * its segment in the strip above and shows where it's held, its share of the take, the money in, the prices and the
 * reason it's in the basket. On touch screens, where there is no pointing, the venue and share sit under the name
 * instead. With no price yet, the value column shows the money in, dimmed.
 */
function PositionRow({ p, totalUsd, onPoint }: { p: PositionResult; totalUsd: number; onPoint: (legId: string) => void }) {
  const tag = sideTag(p);
  const yieldPos = p.rail === "lp" || p.rail === "loop";
  const frac = p.pnlUsd !== null && p.costUsd > 0 ? p.pnlUsd / p.costUsd : null;
  const share = totalUsd > 0 ? p.costUsd / totalUsd : null;
  const ticker = p.leg ? tickerOf(p.leg) : null;
  const venue = positionVenue(p);
  const where = yieldPos
    ? venueLabel({ ...(p.leg ?? {}), rail: p.rail, productId: p.productId, leverage: p.leverage ?? p.leg?.leverage })
    : p.isPrediction && venue
      ? `${VENUE_NAMES[venue] ?? venue} via Jupiter`
      : venue ? `${VENUE_NAMES[venue] ?? venue} ${railKind(p.rail).toLowerCase()}` : p.leg ? venueLabel(p.leg) : railKind(p.rail);
  const price = priceLine(p);
  const stale = p.pnlUsd !== null && isStale(p);
  return (
    <li className="pos-row" onPointerEnter={(e) => e.pointerType === "mouse" && onPoint(p.legId)}>
      <AssetLogo subject={positionSubject(p)} venue={venue} size={32} />
      <span className="pos-name">
        <b>{p.name}</b>
        {ticker && ticker !== p.name && !p.outcome && <span className="mono muted"> {ticker}</span>}
        <span className="pos-meta muted small block">{where}{share !== null ? ` · ${pct(share)}` : ""}</span>
      </span>
      <span className={`pill pill-${tag}`}>{tag === "lp" ? "LP" : tag === "loop" ? times(p.leverage ?? 2) : tag}</span>
      <span className={`pos-val mono${p.pnlUsd === null || stale ? " muted" : ""}`} title={p.pnlUsd === null ? "Money in (no price yet)" : stale ? `Worth at the last price, ${ago(p.markAt!)} ago` : "Worth now"}>
        {usd(p.costUsd + (p.pnlUsd ?? 0))}
      </span>
      <span className="pos-ret">{frac === null ? <span className="muted small">No price</span> : <Delta frac={frac} />}</span>
      <span className="tip pos-tip" role="tooltip">
        <b>{p.name}</b>
        <span>{yieldPos ? where : `${tag === "yes" || tag === "no" ? `Bet ${tag.toUpperCase()}` : tag === "long" ? "Long" : "Short"} on ${where}`}</span>
        {share !== null && <span>{pct(share)} of this take · {usd(p.costUsd)} in{p.pnlUsd !== null ? ` · worth ${usd(p.costUsd + p.pnlUsd)} now` : ""}</span>}
        {p.pnlUsd !== null && <span>{signedUsd(p.pnlUsd)}{frac !== null ? ` (${signedPct(frac)})` : ""} so far</span>}
        {price && <span>{price}</span>}
        {p.leg?.why && <span className="pos-why">Why it's in: {p.leg.why}</span>}
      </span>
    </li>
  );
}
