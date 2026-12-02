import { useSigners } from "@privy-io/react-auth";
import { useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { useCallback, useEffect, useRef, useState } from "react";
import { CopyButton, ErrorNote, Modal } from "../components/ui";
import { ApiError, backend, explain } from "../lib/api";
import { useAuth } from "../lib/auth";
import { signedUsd } from "../lib/format";
import { Link, query, useTitle } from "../lib/router";
import type { LivePosition, Onboarding } from "../lib/types";

/** Solana-only setup: the terms, one approval, then a funded wallet. Venue accounts (Phoenix, Pacifica) open with the first order. */
const STEPS = [
  { stage: "needs_terms", label: "Read and accept the terms", sub: "What Monktrader does for you, what it can't do, and the risks." },
  { stage: "needs_signer", label: "Let Monktrader place orders for you", sub: "It can place and close orders on the venues we route to. It can never withdraw or send your money." },
  { stage: "needs_funding", label: "Add USDC and a little SOL to your wallet", sub: "Your money stays in your own Solana wallet. SOL pays network fees." },
  { stage: "ready", label: "Ready for real money", sub: "" },
];

export function Wallet() {
  useTitle("Wallet");
  const auth = useAuth();
  if (!auth.configured) {
    return <div className="empty"><p>Login is off on this build, so there's no wallet to set up. Set VITE_PRIVY_APP_ID in apps/web/.env.local.</p></div>;
  }
  if (!auth.ready) return <div className="empty"><p className="muted">Loading…</p></div>;
  if (!auth.authenticated) {
    return (
      <div className="empty">
        <h1>Your wallet</h1>
        <p className="muted">Log in to set up real-money trading. Practice money works without any of this.</p>
        <button className="btn btn-ink" onClick={auth.login}>Log in</button>
      </div>
    );
  }
  return <WalletSetup />;
}

function WalletSetup() {
  const auth = useAuth();
  const { addSigners } = useSigners();
  const [ob, setOb] = useState<Onboarding | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const back = query("return");

  const refresh = useCallback(async () => {
    setLoadErr(null);
    try {
      setOb(await backend<Onboarding>(await auth.getToken(), "/v1/onboarding"));
    } catch (e) {
      setLoadErr(explain(e));
    }
  }, [auth]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const delegate = async () => {
    setWorking(true);
    setMsg(null);
    try {
      await addSigners({ address: ob!.address, signers: [{ signerId: ob!.signerInfo.signerId, policyIds: [ob!.signerInfo.policyId] }] });
      setMsg({ ok: true, text: "Done. Monktrader can now place orders for you, and nothing else." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? explain(e) : (e as Error).message });
    } finally {
      setWorking(false);
      await refresh();
    }
  };

  const idx = ob ? STEPS.findIndex((s) => s.stage === ob.stage) : -1;

  return (
    <div className="stack-lg">
      <header className="stack-sm">
        <h1>Your wallet</h1>
        <p className="lede">Set this up once to trade with real money. Practice money works without it.</p>
        {back && <Link to={back} className="link-btn">← Back to your take</Link>}
      </header>

      {loadErr && <p className="note note-bad">{loadErr} <button className="link-btn" onClick={refresh}>Try again</button></p>}
      {!ob && !loadErr && <p className="muted">Checking your wallet…</p>}

      {ob && (
        <section className="card stack">
          <div className="row-between"><h2>Real-money setup</h2><button className="link-btn" disabled={working} onClick={refresh}>Refresh</button></div>
          <ol className="steps-v">
            {STEPS.map((s, i) => (
              <li key={s.stage} className={i < idx ? "done" : i === idx ? "now" : ""}>
                <span className="step-mark">{i < idx ? "✓" : i + 1}</span>
                <span className="stack-xs">
                  <b>{s.label}</b>
                  {s.sub && <span className="muted small">{s.sub}</span>}
                  {i === idx && <span className="step-action">{stageAction()}</span>}
                </span>
              </li>
            ))}
          </ol>
          {msg && <p className={`note ${msg.ok ? "note-ok" : "note-bad"}`}>{msg.text}</p>}
          <p className="fine">Solana wallet · {ob.usdc} USDC · {ob.sol} SOL</p>
        </section>
      )}

      <LivePositionsCard />
    </div>
  );

  function stageAction() {
    const b = ob!;
    switch (b.stage) {
      case "needs_terms":
        return <TermsGate onAccepted={refresh} />;
      case "needs_signer":
        return <button className="btn btn-ink btn-sm" disabled={working} onClick={delegate}>{working ? "Waiting for approval…" : "Allow"}</button>;
      case "needs_funding":
        return (
          <span className="stack-xs">
            <span className="small">Send at least {b.next?.minUsdc ?? 1} USDC and {b.next?.minSol ?? 0.01} SOL (Solana network) to:</span>
            <span className="row-gap"><code className="mono small">{b.address}</code><CopyButton text={b.address} /></span>
          </span>
        );
      default:
        return null;
    }
  }
}

/** The terms in a scroll box; the box must be scrolled to the end before the checkbox unlocks. */
function TermsGate({ onAccepted }: { onAccepted: () => Promise<void> }) {
  const auth = useAuth();
  const box = useRef<HTMLDivElement>(null);
  const [terms, setTerms] = useState<{ version: string; text: string } | null>(null);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        setTerms(await backend<{ version: string; text: string }>(await auth.getToken(), "/v1/terms"));
      } catch (e) {
        setErr(explain(e));
      }
    })();
  }, [auth]);

  const checkEnd = useCallback(() => {
    const el = box.current;
    if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - 8) setReachedEnd(true);
  }, []);
  // A screen tall enough to show it all needs no scrolling.
  useEffect(checkEnd, [terms, checkEnd]);

  const accept = async () => {
    setSaving(true);
    setErr(null);
    try {
      await backend(await auth.getToken(), "/v1/onboarding/terms", { version: terms!.version });
      await onAccepted();
    } catch (e) {
      setErr(explain(e));
    } finally {
      setSaving(false);
    }
  };

  if (!terms) return <span className="stack-xs">{err ? <ErrorNote>{err}</ErrorNote> : <span className="muted small">Loading the terms…</span>}</span>;
  return (
    <span className="stack-xs terms-gate">
      <div ref={box} className="terms-box" tabIndex={0} role="document" aria-label="Terms of service" onScroll={checkEnd}>{terms.text}</div>
      <label className={`row-gap small ${reachedEnd ? "" : "muted"}`}>
        <input type="checkbox" disabled={!reachedEnd} checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        {reachedEnd ? "I have read and accept these terms" : "Scroll to the end to accept"}
      </label>
      <button className="btn btn-ink btn-sm" disabled={!checked || saving} onClick={accept}>{saving ? "Saving…" : "Accept and continue"}</button>
      <ErrorNote>{err}</ErrorNote>
    </span>
  );
}

const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));

/**
 * Moves idle margin from Phoenix back to the wallet. The server can't sign this (it needs a token approval the
 * signer is not allowed to make), so the user signs it here, in their own wallet.
 */
function useWithdrawPhoenix(onDone: () => void) {
  const auth = useAuth();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const withdraw = async () => {
    setBusy(true);
    setResult(null);
    try {
      const wallet = wallets.find((w) => w.address === auth.solAddress) ?? wallets[0];
      if (!wallet) throw new Error("No Solana wallet is connected.");
      const token = await auth.getToken();
      const built = await backend<{ transaction: string; amountUsd: number }>(token, "/v1/withdrawals/phoenix", {});
      const { signedTransaction } = await signTransaction({ transaction: fromBase64(built.transaction), wallet });
      const sent = await backend<{ status: string; signature?: string; error?: string }>(await auth.getToken(), "/v1/withdrawals/phoenix/submit", { transaction: toBase64(signedTransaction) });
      setResult(
        sent.status === "confirmed"
          ? { ok: true, text: `Withdrew $${built.amountUsd.toFixed(2)} from Phoenix to your wallet.` }
          : sent.status === "rejected"
            ? // Nothing was sent; most often the transaction sat unsigned for over a minute and expired.
              { ok: false, text: `The network refused the withdrawal${sent.error ? ` (${sent.error})` : ""}. Nothing moved; press Withdraw again and approve within a minute.` }
            : { ok: false, text: `Withdrawal ${sent.status}${sent.error ? `: ${sent.error}` : ""}. Refresh before trying again.` },
      );
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? explain(e) : (e as Error).message });
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return { withdraw, busy, result };
}

function LivePositionsCard() {
  const auth = useAuth();
  const [rows, setRows] = useState<LivePosition[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [closing, setClosing] = useState(false);
  const [results, setResults] = useState<{ rail: string; productId: string; status: string; reason?: string }[] | null>(null);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await backend<{ positions: LivePosition[] }>(await auth.getToken(), "/v1/live/positions");
      setRows(r.positions ?? []);
    } catch (e) {
      setErr(explain(e));
    }
  }, [auth]);
  useEffect(() => {
    void load();
  }, [load]);

  const phoenix = useWithdrawPhoenix(() => void load());
  const phoenixIdle = rows?.find((p) => p.venue === "phoenix" && p.productId === "collateral");

  const closeAll = async () => {
    setClosing(true);
    try {
      const r = await backend<{ results: any[] }>(await auth.getToken(), "/v1/positions/close", {});
      setResults(r.results ?? []);
    } catch (e) {
      setErr(explain(e));
    } finally {
      setClosing(false);
      setConfirm(false);
      void load();
    }
  };

  return (
    <section className="card stack-sm">
      <div className="row-between"><h2>Real-money positions</h2><button className="link-btn" onClick={load}>Refresh</button></div>
      <ErrorNote>{err}</ErrorNote>
      {rows && rows.length === 0 && <p className="muted small">No real-money positions yet.</p>}
      {phoenix.result && <p className={`note ${phoenix.result.ok ? "note-ok" : "note-bad"}`}>{phoenix.result.text}</p>}
      {rows && rows.length > 0 && (
        <>
          <ul className="list">
            {rows.map((p) => (
              <li key={`${p.rail}-${p.productId}`} className="list-row">
                <span><b className="mono">{p.productId.length > 16 ? `${p.productId.slice(0, 8)}…` : p.productId}</b><span className="muted small block">{p.venue ? `${p.venue} · ` : ""}{p.rail} · {p.side} · {p.size}</span></span>
                <span className={`mono ${p.unrealizedPnlUsd >= 0 ? "ok" : "bad"}`}>{signedUsd(p.unrealizedPnlUsd)}</span>
              </li>
            ))}
          </ul>
          {phoenixIdle && (
            <span className="row-gap">
              <button className="btn btn-line btn-sm" disabled={phoenix.busy} onClick={phoenix.withdraw}>
                {phoenix.busy ? "Waiting for your signature…" : `Withdraw $${phoenixIdle.size.toFixed(2)} from Phoenix`}
              </button>
              <span className="muted small">You sign this yourself; it goes back to your wallet as USDC.</span>
            </span>
          )}
          <button className="btn btn-line btn-sm danger" onClick={() => setConfirm(true)}>Close everything</button>
        </>
      )}
      {results && (
        <ul className="status-list">
          {results.map((r, i) => (
            <li key={i} className="small">
              <b>{r.productId === "*" || r.productId.endsWith(":*") ? r.rail : r.productId}</b>: {r.status}
              {r.status === "submitted" ? " (the market fills it shortly; press close again in a minute to convert the proceeds)" : ""}
              {r.status === "unknown" ? " (couldn't confirm; refresh and press again)" : ""}
              {r.reason ? ` · ${r.reason}` : ""}
            </li>
          ))}
        </ul>
      )}
      <Modal open={confirm} label="Close everything" onClose={closing ? undefined : () => setConfirm(false)}>
        <h2>Close everything?</h2>
        <p>This closes <b>every perp position</b> (Phoenix, Pacifica), takes <b>every savings deposit</b> back (Jupiter Lend, Kamino), sells your prediction positions, and sells <b>every token in your Solana wallet to USDC</b>, including tokens you had before Monktrader. SOL for fees is kept.</p>
        <p className="muted small">Margin you deposited at Phoenix or Pacifica stays there for your next perp order. Phoenix margin can be withdrawn here afterwards (you sign it); Pacifica margin is withdrawn in Pacifica's app.</p>
        <p className="muted small">It can take up to a minute and a half.</p>
        <div className="row-gap">
          <button className="btn btn-ink grow danger-fill" disabled={closing} onClick={closeAll}>{closing ? "Closing…" : "Close everything"}</button>
          <button className="btn btn-line" disabled={closing} onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      </Modal>
    </section>
  );
}
