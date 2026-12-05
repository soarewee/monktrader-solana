import { useCallback, useEffect, useState } from "react";
import { ErrorNote } from "../components/ui";
import { backend, explain } from "../lib/api";
import { useAuth } from "../lib/auth";
import { count, signedUsd, usd } from "../lib/format";
import { Link, useTitle } from "../lib/router";
import { useTakes } from "../lib/store";
import type { PaperRow } from "../lib/types";

export function Takes() {
  useTitle("Your takes");
  const auth = useAuth();
  const list = useTakes();
  const [rows, setRows] = useState<PaperRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!auth.authenticated) return;
    setErr(null);
    try {
      const r = await backend<{ rows: PaperRow[]; totalPnlUsd: number }>(await auth.getToken(), "/v1/paper/pnl");
      setRows(r.rows ?? []);
      setTotal(r.totalPnlUsd ?? 0);
    } catch (e) {
      setErr(explain(e));
    }
  }, [auth.getToken, auth.authenticated]);
  useEffect(() => {
    void load();
  }, [load]);

  // Group the backend's paper rows by basket and match each basket to a take on this device.
  const groups = new Map<string, PaperRow[]>();
  for (const r of rows ?? []) groups.set(r.basketId, [...(groups.get(r.basketId) ?? []), r]);
  const drafts = list.filter((t) => t.status === "draft");
  const realActive = list.filter((t) => t.status === "active" && t.fund === "real");

  return (
    <div className="stack-lg">
      <header className="row-between">
        <h1>Your takes</h1>
        {auth.authenticated && <button className="link-btn" onClick={load}>Refresh</button>}
      </header>

      {!auth.authenticated && (
        <div className="card stack-sm">
          <p>{auth.configured ? "Log in to see how your takes are doing." : "Login is off on this build, so there are no positions to show."}</p>
          {auth.configured && <button className="btn btn-ink" onClick={auth.login}>Log in</button>}
        </div>
      )}

      {auth.authenticated && (
        <section className="stack">
          <div className="pnl-hero">
            <p className="eyebrow">Practice money</p>
            <p className={`pnl-big mono ${total >= 0 ? "ok" : "bad"}`}>{rows ? signedUsd(total) : "…"}</p>
            <p className="muted small">Profit or loss across all practice takes, at today's prices.</p>
          </div>
          <ErrorNote>{err}</ErrorNote>
          {rows && groups.size === 0 && <p className="muted">No practice takes yet. <Link to="/" className="link-btn">Start one →</Link></p>}
          <div className="list">
            {[...groups.entries()].map(([basketId, legs]) => {
              const take = list.find((t) => t.proposal?.basket.id === basketId);
              const pnl = legs.reduce((s, l) => s + (l.pnlUsd ?? 0), 0);
              const cost = legs.reduce((s, l) => s + l.size * l.entryPrice, 0);
              const body = (
                <>
                  <span>
                    <b>{take?.title ?? basketId}</b>
                    <span className="muted small block">{count(legs.length, "position")} · {usd(cost)} in{take ? "" : " · from another device"}</span>
                  </span>
                  <span className={`mono ${pnl >= 0 ? "ok" : "bad"}`}>{signedUsd(pnl)}<span className="muted small block right">{cost > 0 ? `${((pnl / cost) * 100).toFixed(2)}%` : ""}</span></span>
                </>
              );
              return take ? <Link key={basketId} to={`/take/${take.id}`} className="list-row">{body}</Link> : <div key={basketId} className="list-row">{body}</div>;
            })}
          </div>
        </section>
      )}

      {realActive.length > 0 && (
        <section className="stack-sm">
          <p className="eyebrow">Real money</p>
          <div className="list">
            {realActive.map((t) => <Link key={t.id} to={`/take/${t.id}`} className="list-row"><b>{t.title}</b><span aria-hidden="true">→</span></Link>)}
          </div>
          <Link to="/wallet" className="link-btn">Positions and close-all are in your wallet →</Link>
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
