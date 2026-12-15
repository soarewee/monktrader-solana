import { usePrivy } from "@privy-io/react-auth";
import { useSignMessage, useWallets } from "@privy-io/react-auth/solana";
import { getBase58Decoder } from "@solana/kit";
import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "../components/ui";
import { PRIVY_APP_ID } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { PracticeTicket } from "../lib/desk";

/**
 * The Stock Risk Desk's step-by-step run. A practice loop, pool or buy opens here instead of landing in the book at
 * once: each step does its live read (Kamino terms, a Jupiter quote for the exact amount, the Meteora pool) and shows
 * what it found, in the order the real transaction would do it. Then the user can sign a practice ticket in their own
 * wallet, a message that moves no funds, and the position opens in the practice book. Nothing is sent to Solana.
 */

export interface RunStep {
  logo: string;
  title: string;
  venue: string;
  /** Does the step's live read or check and returns what to show under it. Throwing stops the run there. */
  run: () => Promise<React.ReactNode>;
}

export interface RunPlan {
  steps: RunStep[];
  /** The position the steps add up to, shown once every step is done. */
  summary: () => React.ReactNode;
  /** The practice ticket the wallet signs, in words. */
  message: () => string;
  /** Opens the position in the practice book. False when it couldn't (e.g. not enough practice cash). */
  open: (ticket?: PracticeTicket) => boolean;
}

type StepState = { status: "wait" | "run" | "done" | "fail"; detail?: React.ReactNode; error?: string };
type Phase = "running" | "failed" | "ready" | "opened";

/** Each step stays on screen at least this long, so a cached read doesn't flash past. */
const PACE_MS = 420;
/** Quotes older than this are read again before the position opens, like the take screen's approval. */
const QUOTE_LIFE_S = 60;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

export function RunModal({ label, title, intro, plan: makePlan, onClose }: { label: string; title: string; intro: React.ReactNode; plan: () => RunPlan; onClose: () => void }) {
  const planRef = useRef<RunPlan | null>(null);
  const runId = useRef(0);
  const [states, setStates] = useState<StepState[]>([]);
  const [phase, setPhase] = useState<Phase>("running");
  const [readyAt, setReadyAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [ticket, setTicket] = useState<PracticeTicket | undefined>();
  const [openError, setOpenError] = useState<string | null>(null);

  const start = useCallback(async () => {
    const id = ++runId.current;
    const plan = makePlan();
    planRef.current = plan;
    setStates(plan.steps.map(() => ({ status: "wait" })));
    setPhase("running");
    setOpenError(null);
    const set = (i: number, s: StepState) => setStates((all) => all.map((x, j) => (j === i ? s : x)));
    for (let i = 0; i < plan.steps.length; i++) {
      if (runId.current !== id) return;
      set(i, { status: "run" });
      try {
        const [detail] = await Promise.all([plan.steps[i].run(), sleep(PACE_MS)]);
        if (runId.current !== id) return;
        set(i, { status: "done", detail });
      } catch (err) {
        if (runId.current !== id) return;
        set(i, { status: "fail", error: reason(err) });
        setPhase("failed");
        return;
      }
    }
    setReadyAt(Date.now());
    setNow(Date.now());
    setPhase("ready");
  }, [makePlan]);

  useEffect(() => {
    void start();
    return () => void runId.current++;
    // The run starts once, when the modal opens; "Read again" restarts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase !== "ready") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase]);

  const left = Math.max(0, QUOTE_LIFE_S - Math.floor((now - readyAt) / 1000));
  const expired = phase === "ready" && left === 0;
  const plan = planRef.current;
  const finish = (t?: PracticeTicket) => {
    if (!plan || expired) return;
    if (!plan.open(t)) return setOpenError("There isn't enough practice cash left for this. Close a position or start the book over.");
    setTicket(t);
    setPhase("opened");
  };

  return (
    <Modal open label={label} onClose={onClose}>
      <div className="row-between">
        <h2>{title}</h2>
        <span className="pill pill-soft">Practice money</span>
      </div>
      <p className="small muted">{intro}</p>
      <ol className="desk-run">
        {plan?.steps.map((step, i) => {
          const s = states[i] ?? { status: "wait" };
          return (
            <li key={step.title} className={`desk-run-step is-${s.status}`}>
              <span className="desk-run-mark" aria-hidden="true">{s.status === "done" ? "✓" : s.status === "fail" ? "!" : s.status === "run" ? "" : i + 1}</span>
              <img src={step.logo} alt="" width={26} height={26} />
              <div className="desk-run-body">
                <b>{step.title}</b>
                <small>{step.venue}</small>
                {s.status === "run" && <span className="fine">Reading live…</span>}
                {s.detail && <div className="fine desk-run-detail">{s.detail}</div>}
                {s.error && <div className="fine bad">{s.error}</div>}
              </div>
            </li>
          );
        })}
      </ol>

      {phase === "failed" && (
        <div className="row-gap">
          <button type="button" className="btn btn-ink grow" onClick={() => void start()}>Read again</button>
          <button type="button" className="btn btn-line" onClick={onClose}>Close</button>
        </div>
      )}

      {phase === "ready" && plan && (
        <>
          <div className="desk-run-summary">{plan.summary()}</div>
          <details className="desk-ticket">
            <summary className="fine">The practice ticket you sign</summary>
            <pre>{plan.message()}</pre>
          </details>
          {expired ? (
            <button type="button" className="btn btn-ink btn-block" onClick={() => void start()}>Quotes expired · read them again</button>
          ) : PRIVY_APP_ID ? (
            <WalletSign message={plan.message()} left={left} onSigned={finish} onSkip={() => finish()} />
          ) : (
            <button type="button" className="btn btn-ink btn-block" onClick={() => finish()}>Open with practice money ({left}s)</button>
          )}
          {openError && <p className="note note-warn">{openError}</p>}
          <p className="fine">Quotes are good for {QUOTE_LIFE_S} seconds. Nothing on this desk sends a transaction or moves real funds.</p>
        </>
      )}

      {phase === "opened" && (
        <div className="stack-sm">
          <p className="note">
            <b>Opened in your practice book.</b>{" "}
            {ticket ? (
              <>
                Signed in {ticket.wallet} by <span className="mono">{short(ticket.signer)}</span>, signature <span className="mono">{short(ticket.signature)}</span>. No funds moved.
              </>
            ) : (
              "Not signed: it opened with practice money only."
            )}
          </p>
          <button
            type="button"
            className="btn btn-ink btn-block"
            onClick={() => {
              onClose();
              requestAnimationFrame(() => document.getElementById("desk-book")?.scrollIntoView({ behavior: "smooth", block: "start" }));
            }}
          >
            See it in the practice book
          </button>
        </div>
      )}
    </Modal>
  );
}

/**
 * Signs the ticket in the user's own Solana wallet (the one connected to their account, or any wallet connected in this
 * browser). A wallet connects here without logging in. Only rendered when Privy is configured.
 */
function WalletSign({ message, left, onSigned, onSkip }: { message: string; left: number; onSigned: (t: PracticeTicket) => void; onSkip: () => void }) {
  const auth = useAuth();
  const { wallets } = useWallets();
  const { signMessage } = useSignMessage();
  const { connectWallet } = usePrivy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wallet = wallets.find((w) => w.address === auth.solAddress) ?? wallets[0];
  const name = wallet?.standardWallet?.name || "your wallet";

  const sign = async () => {
    if (!wallet) return;
    setBusy(true);
    setError(null);
    try {
      const { signature } = await signMessage({ message: new TextEncoder().encode(message), wallet });
      onSigned({ signer: wallet.address, wallet: name, signature: getBase58Decoder().decode(signature), message, signedAt: Date.now() });
    } catch (err) {
      setError(`Not signed (${reason(err)}). Nothing was opened; sign again or open it unsigned.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack-xs">
      {wallet ? (
        <button type="button" className="btn btn-ink btn-block" disabled={busy} onClick={() => void sign()}>
          {busy ? `Approve the message in ${name}…` : `Sign the ticket in ${name} and open (${left}s)`}
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-ink btn-block"
          onClick={() => connectWallet({ walletChainType: "solana-only", description: "Connect a Solana wallet to sign your practice ticket. Signing a message moves no funds." })}
        >
          Connect a wallet to sign
        </button>
      )}
      {busy && <p className="note">Check the {name} window. You're signing a message, not a transaction: no funds move.</p>}
      {error && <p className="note note-warn">{error}</p>}
      <button type="button" className="link-btn" disabled={busy} onClick={onSkip}>Open without signing</button>
    </div>
  );
}
