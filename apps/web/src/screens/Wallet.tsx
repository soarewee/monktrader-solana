import { useLinkAccount } from "@privy-io/react-auth";
import { useSignMessage, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { getBase58Decoder } from "@solana/kit";
import { useCallback, useEffect, useRef, useState } from "react";
import { CopyButton, ErrorNote, Modal } from "../components/ui";
import { ApiError, backend, explain } from "../lib/api";
import { SOLANA_WALLETS, useAuth } from "../lib/auth";
import { signedUsd } from "../lib/format";
import { Link, query, useTitle } from "../lib/router";
import { type Started, useWalletSigning } from "../lib/signing";
import type { LivePosition, Onboarding } from "../lib/types";

/** Solana-only setup: the terms, then a funded wallet. Every order is signed in the user's own wallet, so there is nothing to delegate. Venue accounts (Phoenix, Pacifica) open with the first order. */
const STEPS = [
  { stage: "needs_terms", label: "Read and accept the terms", sub: "What Monktrader does for you, what it can't do, and the risks." },
  { stage: "needs_funding", label: "Have USDC and a little SOL in your wallet", sub: "Your money stays in your own Solana wallet, and you sign every order yourself. SOL pays network fees." },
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
        <p className="muted">Log in with Google or email so your takes stay with you, then connect your own Solana wallet (Phantom, Solflare, Backpack, MetaMask) to trade with real money. Practice money works without a wallet.</p>
        <button className="btn btn-ink" onClick={auth.login}>Log in</button>
      </div>
    );
  }
  return <WalletSetup />;
}

/** Privy makes a new user's Solana wallet just after the first login, and the backend can take a few seconds to see
 *  it. Until then it answers no_wallets, so ask again a few times before telling the user to log in again. */
async function untilWallet<T>(get: () => Promise<T>, tries = 6): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await get();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "no_wallets") || i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

function WalletSetup() {
  const auth = useAuth();
  const [ob, setOb] = useState<Onboarding | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const back = query("return");

  const refresh = useCallback(async () => {
    setLoadErr(null);
    try {
      setOb(await untilWallet(async () => backend<Onboarding>(await auth.getToken(), "/v1/onboarding")));
    } catch (e) {
      setLoadErr(explain(e));
    }
  }, [auth]);
  useEffect(() => {
    // Privy creates a new user's Solana wallet after login; fetching before that showed "no wallets" for a moment.
    if (auth.walletsReady) void refresh();
    // The wallet changes when the user connects their own: read its balance and stage again.
  }, [refresh, auth.walletsReady, auth.solAddress]);

  const idx = ob ? STEPS.findIndex((s) => s.stage === ob.stage) : -1;

  return (
    <div className="stack-lg">
      <header className="stack-sm">
        <h1>Your wallet</h1>
        <p className="lede">Set this up once to trade with real money. Practice money works without it.</p>
        {back && <Link to={back} className="link-btn">← Back to your take</Link>}
      </header>

      <TradingWallet />
      {auth.privyWallet && <MoveOut from={auth.privyWallet} />}

      {loadErr && <p className="note note-bad">{loadErr} <button className="link-btn" onClick={refresh}>Try again</button></p>}
      {!ob && !loadErr && <p className="muted">Checking your wallet…</p>}

      {ob && (
        <section className="card stack">
          <div className="row-between"><h2>Real-money setup</h2><button className="link-btn" onClick={refresh}>Refresh</button></div>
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

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const WALLET_NAME: Record<string, string> = { phantom: "Phantom", solflare: "Solflare", backpack: "Backpack", metamask: "MetaMask" };

/**
 * Which wallet real money trades from, and connecting the user's own wallet to this account (Privy linkWallet). The
 * account stays the same, so takes and practice money stay with it. A wallet the user connected wins over the Privy
 * wallet made on login (backend: pickSolanaWallet; web: solanaWalletOf).
 */
function TradingWallet() {
  const auth = useAuth();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { linkWallet } = useLinkAccount({
    onSuccess: () => setNote({ ok: true, text: "Connected. Real money now trades from this wallet, and you sign every order in it." }),
    onError: (code) => {
      if (code === "exited_link_flow") return;
      setNote({
        ok: false,
        text: code === "linked_to_another_user"
          ? "That wallet already belongs to another Monktrader account (you logged in with it before). Log out and log in with that wallet, or pick another one."
          : `The wallet wasn't connected (${code}). Try again.`,
      });
    },
  });
  const connect = () => {
    setNote(null);
    linkWallet({ walletChainType: "solana-only", walletList: SOLANA_WALLETS, description: "Connect the Solana wallet you want to trade from. You'll sign every order in it." });
  };
  const own = !!auth.solClient;
  return (
    <section className="card stack-sm">
      <div className="row-between">
        <h2>Trading wallet</h2>
        <button className={`btn btn-sm ${own ? "btn-line" : "btn-ink"}`} onClick={connect}>{own ? "Connect another wallet" : "Connect your own wallet"}</button>
      </div>
      {auth.solAddress ? (
        <p>
          <b>{own ? (WALLET_NAME[auth.solClient!] ?? auth.solClient) : "Monktrader wallet"}</b>{" "}
          <code className="mono small">{short(auth.solAddress)}</code> <CopyButton text={auth.solAddress} />
          <span className="muted small block">{own ? "Your own wallet. You sign every order in it." : "Made for you when you logged in. Connect your own wallet to trade from it instead."}</span>
        </p>
      ) : (
        <p className="muted small">No Solana wallet yet. Connect your own wallet.</p>
      )}
      {own && auth.privyWallet && auth.privyWallet !== auth.solAddress && (
        <p className="fine">Money in your Monktrader wallet ({short(auth.privyWallet)}) is still yours, but orders now come from your own wallet.</p>
      )}
      {note && <p className={`note ${note.ok ? "note-ok" : "note-bad"}`}>{note.text}</p>}
    </section>
  );
}

type SweepRound = { from: string; to: string; step: "tokens" | "sol" | "done"; transactions: string[]; moves: { mint: string; amount: string }[]; lamports?: string };
const MINT_NAME: Record<string, string> = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC" };

/**
 * Empties the Monktrader (Privy) wallet into another Solana wallet of the user's and closes its token accounts. The
 * server builds each round, the user signs it here, the server relays it. Tokens go first; the last round sends all
 * the SOL, so nothing is left behind.
 */
function MoveOut({ from }: { from: string }) {
  const auth = useAuth();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const [to, setTo] = useState(auth.solClient && auth.solAddress !== from ? auth.solAddress! : "");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<{ ok: boolean; text: string }[]>([]);
  const add = (ok: boolean, text: string) => setLog((l) => [...l, { ok, text }]);

  const run = async () => {
    setConfirming(false);
    setBusy(true);
    setLog([]);
    try {
      const wallet = wallets.find((w) => w.address === from);
      if (!wallet) throw new Error("Your Monktrader wallet isn't loaded yet. Refresh the page and try again.");
      for (let round = 0; round < 6; round++) {
        const r = await backend<SweepRound>(await auth.getToken(), "/v1/wallet/sweep", { to: to.trim() });
        if (r.step === "done") {
          add(true, "Done. Your Monktrader wallet is empty and its token accounts are closed.");
          return;
        }
        const inputs = r.transactions.map((t) => ({ transaction: fromBase64(t), wallet }));
        const signed = inputs.length === 1 ? [await signTransaction(inputs[0]!)] : await (signTransaction as (...i: typeof inputs) => Promise<{ signedTransaction: Uint8Array }[]>)(...inputs);
        for (const s of signed) {
          const sent = await backend<{ status: string; error?: string }>(await auth.getToken(), "/v1/wallet/sweep/submit", { transaction: toBase64(s.signedTransaction) });
          if (sent.status !== "confirmed") throw new Error(`The network didn't confirm it (${sent.status}${sent.error ? `: ${sent.error}` : ""}). Refresh and check before trying again.`);
        }
        add(true, r.step === "tokens"
          ? `Sent ${r.moves.map((m) => `${m.amount} ${MINT_NAME[m.mint] ?? short(m.mint)}`).join(", ") || "nothing"} and closed the token accounts.`
          : `Sent ${(Number(r.lamports) / 1e9).toFixed(6)} SOL.`);
      }
    } catch (e) {
      add(false, e instanceof ApiError ? explain(e) : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack-sm">
      <h2>Move everything out of your Monktrader wallet</h2>
      <p className="muted small">Sends every token and all the SOL in {short(from)} to a Solana wallet of yours, and closes its token accounts. You sign each step. Close real-money positions first: money at a venue isn't in the wallet.</p>
      <label className="stack-xs small">
        <span>Send to</span>
        <input className="input mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Solana address" disabled={busy} />
      </label>
      {!confirming ? (
        <button className="btn btn-line btn-sm" disabled={busy || to.trim().length < 32 || to.trim() === from} onClick={() => setConfirming(true)}>{busy ? "Approve in your wallet…" : "Move everything"}</button>
      ) : (
        <div className="stack-xs">
          <p className="note note-warn">Everything in {short(from)} goes to <b className="mono">{to.trim()}</b>. Check the address: this can't be undone.</p>
          <div className="row-gap">
            <button className="btn btn-ink btn-sm" onClick={run}>Yes, move everything</button>
            <button className="btn btn-line btn-sm" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
      {log.map((n, i) => <p key={i} className={`note ${n.ok ? "note-ok" : "note-bad"}`}>{n.text}</p>)}
    </section>
  );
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
const toBase58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes);

type WithdrawVenue = "phoenix" | "pacifica";
type Note = { ok: boolean; text: string };
const VENUE_NAME: Record<WithdrawVenue, string> = { phoenix: "Phoenix", pacifica: "Pacifica" };
/** Idle margin rows the user can take back to the wallet, in the order we ask for signatures. */
const withdrawable = (rows: LivePosition[] | null) =>
  (["phoenix", "pacifica"] as const).flatMap((venue) => {
    const row = rows?.find((p) => p.venue === venue && p.productId === "collateral");
    return row ? [{ venue, usd: row.size }] : [];
  });

/**
 * Moves idle margin from a perp venue back to the wallet. Withdrawals are not part of an order run (Phoenix needs
 * a token approval, Pacifica a "withdraw" message), so the user signs each one here, in their own wallet.
 */
function useVenueWithdrawals() {
  const auth = useAuth();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const { signMessage } = useSignMessage();
  const [busy, setBusy] = useState<WithdrawVenue | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);

  const one = async (venue: WithdrawVenue): Promise<Note> => {
    const wallet = wallets.find((w) => w.address === auth.solAddress);
    if (!wallet) return { ok: false, text: "Your wallet isn't connected. Open your wallet app, connect it, and try again." };
    try {
      if (venue === "phoenix") {
        const built = await backend<{ transaction: string; amountUsd: number }>(await auth.getToken(), "/v1/withdrawals/phoenix", {});
        const { signedTransaction } = await signTransaction({ transaction: fromBase64(built.transaction), wallet });
        const sent = await backend<{ status: string; error?: string }>(await auth.getToken(), "/v1/withdrawals/phoenix/submit", { transaction: toBase64(signedTransaction) });
        if (sent.status === "confirmed") return { ok: true, text: `Withdrew $${built.amountUsd.toFixed(2)} from Phoenix to your wallet.` };
        // "rejected" means nothing was sent; most often the transaction sat unsigned for over a minute and expired.
        return sent.status === "rejected"
          ? { ok: false, text: `The network refused the Phoenix withdrawal${sent.error ? ` (${sent.error})` : ""}. Nothing moved; press Withdraw again and approve within a minute.` }
          : { ok: false, text: `Phoenix withdrawal ${sent.status}${sent.error ? `: ${sent.error}` : ""}. Refresh before trying again.` };
      }
      const req = await backend<{ message: string; amount: string; amountUsd: number; feeUsd: number; timestamp: number; expiryWindow: number }>(await auth.getToken(), "/v1/withdrawals/pacifica", {});
      const { signature } = await signMessage({ message: new TextEncoder().encode(req.message), wallet });
      const sent = await backend<{ status: string; error?: string; requestedUsd?: number; feeUsd?: number }>(await auth.getToken(), "/v1/withdrawals/pacifica/submit", {
        amount: req.amount, timestamp: req.timestamp, expiryWindow: req.expiryWindow, signature: toBase58(signature),
      });
      if (sent.status !== "submitted") return { ok: false, text: `Pacifica refused the withdrawal${sent.error ? ` (${sent.error})` : ""}. Nothing moved; try again.` };
      const fee = sent.feeUsd ?? req.feeUsd;
      return { ok: true, text: `Asked Pacifica to send $${(req.amountUsd - fee).toFixed(2)} to your wallet ($${fee.toFixed(2)} Pacifica fee). It arrives within a few minutes.` };
    } catch (e) {
      if (e instanceof ApiError && e.code === "nothing_to_withdraw") return { ok: true, text: `Nothing left to withdraw at ${VENUE_NAME[venue]}.` };
      return { ok: false, text: `${VENUE_NAME[venue]}: ${e instanceof ApiError ? explain(e) : (e as Error).message}` };
    }
  };

  /** One signature prompt per venue, one after another. */
  const run = async (venues: WithdrawVenue[]) => {
    setNotes([]);
    for (const venue of venues) {
      setBusy(venue);
      const note = await one(venue);
      setNotes((n) => [...n, note]);
    }
    setBusy(null);
  };
  return { run, busy, notes };
}

function LivePositionsCard() {
  const auth = useAuth();
  const [rows, setRows] = useState<LivePosition[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [closing, setClosing] = useState(false);
  const [inWallet, setInWallet] = useState(false);
  const signInWallet = useWalletSigning();
  const [results, setResults] = useState<{ rail: string; productId: string; status: string; reason?: string }[] | null>(null);
  const withdrawals = useVenueWithdrawals();

  const fetchRows = useCallback(async () => {
    const r = await backend<{ positions: LivePosition[] }>(await auth.getToken(), "/v1/live/positions");
    return r.positions ?? [];
  }, [auth]);
  const load = useCallback(async () => {
    setErr(null);
    try {
      setRows(await untilWallet(fetchRows));
    } catch (e) {
      setErr(explain(e));
    }
  }, [fetchRows]);
  useEffect(() => {
    if (auth.walletsReady) void load();
  }, [load, auth.walletsReady]);

  const idle = withdrawable(rows);
  const withdrawIdle = async (venues: WithdrawVenue[]) => {
    await withdrawals.run(venues);
    void load();
  };

  // Close everything, then bring the margin left at Phoenix and Pacifica back to the wallet: one signature each.
  const closeAll = async () => {
    setClosing(true);
    let after: LivePosition[] | null = null;
    try {
      const started = await backend<Started>(await auth.getToken(), "/v1/positions/close", {});
      const r = await signInWallet<{ results: any[] }>(started, setInWallet);
      setResults(r.results ?? []);
      after = await fetchRows();
      setRows(after);
    } catch (e) {
      setErr(explain(e));
    } finally {
      setClosing(false);
      setConfirm(false);
    }
    const venues = withdrawable(after).map((w) => w.venue);
    if (venues.length) await withdrawIdle(venues);
  };

  return (
    <section className="card stack-sm">
      <div className="row-between"><h2>Real-money positions</h2><button className="link-btn" onClick={load}>Refresh</button></div>
      <ErrorNote>{err}</ErrorNote>
      {rows && rows.length === 0 && <p className="muted small">No real-money positions yet.</p>}
      {withdrawals.busy && <p className="note">Approve the {VENUE_NAME[withdrawals.busy]} withdrawal in the wallet window to get your margin back.</p>}
      {withdrawals.notes.map((n, i) => <p key={i} className={`note ${n.ok ? "note-ok" : "note-bad"}`}>{n.text}</p>)}
      {rows && rows.length > 0 && (
        <>
          <ul className="list">
            {rows.map((p) => (
              <li key={`${p.rail}-${p.venue}-${p.productId}`} className="list-row">
                <span><b className="mono">{p.productId.length > 16 ? `${p.productId.slice(0, 8)}…` : p.productId}</b><span className="muted small block">{p.venue ? `${p.venue} · ` : ""}{p.rail} · {p.side} · {p.size}</span></span>
                <span className={`mono ${p.unrealizedPnlUsd >= 0 ? "ok" : "bad"}`}>{signedUsd(p.unrealizedPnlUsd)}</span>
              </li>
            ))}
          </ul>
          {idle.length > 0 && !withdrawals.busy && (
            <span className="row-gap">
              <button className="btn btn-line btn-sm" onClick={() => withdrawIdle(idle.map((w) => w.venue))}>
                Withdraw ${idle.reduce((sum, w) => sum + w.usd, 0).toFixed(2)} of margin to your wallet
              </button>
              <span className="muted small">{idle.map((w) => VENUE_NAME[w.venue]).join(" and ")} · you sign {idle.length === 1 ? "it" : "each one"} yourself{idle.some((w) => w.venue === "pacifica") ? " · Pacifica keeps a $1 fee" : ""}</span>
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
        <p className="muted small">Then your margin at Phoenix and Pacifica comes back to your wallet too: your wallet asks you to approve each withdrawal (Pacifica keeps a $1 fee and pays out within a few minutes).</p>
        <p className="muted small">Your wallet asks you to approve the sells, a few at a time. It can take a couple of minutes.</p>
        <div className="row-gap">
          <button className="btn btn-ink grow danger-fill" disabled={closing} onClick={closeAll}>{inWallet ? "Approve in your wallet…" : closing ? "Closing…" : "Close everything"}</button>
          <button className="btn btn-line" disabled={closing} onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      </Modal>
    </section>
  );
}
