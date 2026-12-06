import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../lib/auth";
import { ApiError, explain } from "../lib/api";
import { count, shortDate, signedUsd } from "../lib/format";
import { history, liveResult, paperResults, recordLive, stopPaperTake, stoppedResults, useLivePositions, usePaperClosed, usePaperRows } from "../lib/performance";
import { Link } from "../lib/router";
import { useTakes } from "../lib/store";
import type { Take } from "../lib/types";
import { ContributionBars, ResultHeadline, TrendLine } from "./charts";
import { ErrorNote, Modal } from "./ui";

/** A trend line needs the opening point and at least two looks after it; fewer is just the headline drawn as a slope. */
const MIN_POINTS = 3;

/**
 * One take's result on its own page: the headline, how it moved, and which positions did it. Practice takes read
 * the paper book; real-money takes read the wallet's open positions in the products they bought. A practice basket
 * with no take in this browser is shown by its `basketId` alone.
 */
export function TakePerformance({ take, basketId }: { take?: Take; basketId?: string }) {
  const auth = useAuth();
  const all = useTakes();
  const real = take?.fund === "real";
  const id = take?.proposal?.basket.id ?? basketId;
  const paper = usePaperRows(!real);
  const closed = usePaperClosed(!real);
  const live = useLivePositions(real);
  const source = real ? live : paper;
  const [confirm, setConfirm] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  // The backend refused because a position has no price right now; the user may stop anyway.
  const [noPrice, setNoPrice] = useState(false);
  // The last time this basket was stopped, when it has no open positions now.
  const stopped = useMemo(() => (!real && closed.data ? stoppedResults(closed.data, all).find((r) => r.id === id) : undefined), [real, closed.data, all, id]);
  const stop = async (anyway = false) => {
    if (!id) return;
    setStopping(true);
    setStopError(null);
    try {
      await stopPaperTake(await auth.getToken(), id, anyway);
      setConfirm(false);
      setNoPrice(false);
      paper.reload();
      closed.reload();
    } catch (e) {
      if (e instanceof ApiError && e.code === "no_price") setNoPrice(true);
      else setStopError(explain(e));
    } finally {
      setStopping(false);
    }
  };

  const view = useMemo(() => {
    if (real && take) return live.data ? liveResult(take, live.data, all) : null;
    const result = paper.data ? paperResults(paper.data, all).find((r) => r.id === id) : undefined;
    return result ? { result, missing: 0, shared: false } : null;
  }, [real, live.data, paper.data, take, id, all]);
  const result = view && view.result.positions.length > 0 ? view.result : null;

  // Practice baskets get their sample when the paper book loads; a real-money take gets its own here.
  useEffect(() => {
    if (real && result && live.at) recordLive(result);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [real, live.at]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const samples = useMemo(() => (result ? history(result) : []), [result, source.at]);

  return (
    <section className={`card stack take-perf ${source.loading && result ? "is-loading" : ""}`} aria-busy={source.loading}>
      <div className="row-between">
        <p className="eyebrow">How it's doing · {real ? "real money" : "practice money"}</p>
        {auth.authenticated && <button className="link-btn" onClick={source.reload} disabled={source.loading}>{source.loading ? "Refreshing…" : "Refresh"}</button>}
      </div>

      {!auth.authenticated ? (
        <div className="stack-sm">
          <p>{auth.configured ? "Log in to see how this take is doing." : "Login is off on this build, so there are no positions to show."}</p>
          {auth.configured && <button className="btn btn-ink" onClick={auth.login}>Log in</button>}
        </div>
      ) : !source.data && source.error ? (
        <ErrorNote>{source.error}</ErrorNote>
      ) : !source.data ? (
        <p className="muted">Getting today's prices…</p>
      ) : !result && stopped ? (
        <>
          <p className="pill pill-soft stopped-pill">Stopped {shortDate(stopped.closedAt, true)}</p>
          <ResultHeadline result={stopped} since={stopped.openedAt} />
          <ContributionBars positions={stopped.positions} />
          <p className="fine">Final result. Every position was closed at the price when you stopped it; nothing in this take moves any more.</p>
        </>
      ) : !result ? (
        <p className="muted">
          {real
            ? "No open positions for this take were found in your wallet. They may have been closed, or the orders are still waiting to fill."
            : "No practice positions for this take were found on your account."}{" "}
          {real && <Link to="/wallet" className="link-btn">Open your wallet →</Link>}
        </p>
      ) : (
        <>
          <ResultHeadline result={result} since={result.openedAt} />
          {samples.length >= MIN_POINTS ? (
            <TrendLine samples={samples} />
          ) : (
            <p className="fine">A line of how it moved appears here after you've checked back a couple of times. This device keeps one point each time you open this page.</p>
          )}
          <ContributionBars positions={result.positions} />
          <ErrorNote>{source.error}</ErrorNote>
          {!real && (
            <div className="row-gap wrap">
              <button className="btn btn-line btn-sm danger" onClick={() => { setNoPrice(false); setStopError(null); setConfirm(true); }}>Stop this take</button>
            </div>
          )}
          <Modal open={confirm} label="Stop this take" onClose={stopping ? undefined : () => setConfirm(false)}>
            <h2>Stop this take?</h2>
            <p className="muted">
              All {count(result.positions.length, "position")} close at the price right now and the result is fixed at about <b>{signedUsd(result.pnlUsd)}</b>. This can't be undone; you can always invest in the idea again.
            </p>
            <ErrorNote>{stopError}</ErrorNote>
            {noPrice && (
              <p className="fine">
                Nothing was stopped: at least one position has no price right now. You can try again in a moment, or stop anyway. A position
                without a price then closes at the last price we have, or at what you paid if there is none.
              </p>
            )}
            <div className="row-gap">
              <button className="btn btn-line grow" disabled={stopping} onClick={() => setConfirm(false)}>Keep it running</button>
              <button className="btn btn-ink grow danger-fill" disabled={stopping} onClick={() => stop(noPrice)}>{stopping ? "Stopping…" : noPrice ? "Stop anyway" : "Stop take"}</button>
            </div>
          </Modal>
          <p className="fine">
            {real ? "Read from your wallet's open positions." : "Practice money at real market prices."}
            {source.at ? ` Prices as of ${shortDate(source.at, true)}.` : ""}
            {samples.length >= MIN_POINTS ? " The line joins the times you checked on this device; it doesn't show what happened in between." : ""}
            {result.unpriced > 0 ? ` ${count(result.unpriced, "position")} had no price just now and ${result.unpriced === 1 ? "counts" : "count"} as flat.` : ""}
            {view && view.missing > 0 ? ` ${count(view.missing, "position")} of this take ${view.missing === 1 ? "isn't" : "aren't"} open in your wallet.` : ""}
            {view?.shared ? " Another real-money take holds some of the same products, and the wallet keeps one position per product, so those are counted in both." : ""}
          </p>
        </>
      )}
    </section>
  );
}
