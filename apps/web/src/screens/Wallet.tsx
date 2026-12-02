import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { useSigners, useWallets } from "@privy-io/react-auth";
import { useCallback, useEffect, useState } from "react";
import { createWalletClient, custom } from "viem";
import { arbitrum } from "viem/chains";
import { CopyButton, ErrorNote, Modal } from "../components/ui";
import { ApiError, LIMITLESS_ENABLED, backend, explain } from "../lib/api";
import { useAuth } from "../lib/auth";
import { signedUsd, usd } from "../lib/format";
import { Link, query, useTitle } from "../lib/router";
import type { LivePosition, Onboarding } from "../lib/types";

/** Hyperliquid steps from frontend-guide.md §6, in order. Polymarket rides along with the signature step (§6-1). */
const STEPS = [
  { stage: "needs_signer", label: "Let Monktrader place orders for you", sub: "It can place and close orders. It can never withdraw or send your money." },
  { stage: "needs_funding", label: "Add USDC to your wallet", sub: "Your money stays in your own Solana wallet." },
  { stage: "needs_deposit", label: "Open your trading account", sub: "Moves $10 to Hyperliquid to create your account." },
  { stage: "deposit_pending", label: "Wait for the account to open", sub: "Usually under a minute." },
  { stage: "needs_signature", label: "Turn on trading", sub: "One signature for Hyperliquid, plus two for Polymarket if you trade predictions." },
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
  const { wallets } = useWallets();
  const [ob, setOb] = useState<Onboarding | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const back = query("return");

  const token = () => auth.getToken();
  const refresh = useCallback(async () => {
    setLoadErr(null);
    try {
      setOb(await backend<Onboarding>(await auth.getToken(), "/v1/onboarding"));
    } catch (e) {
      setLoadErr(explain(e));
    }
  }, [auth.getToken, auth.authenticated, auth.evmAddress]);
  useEffect(() => {
    if (auth.walletsReady) void refresh();
  }, [refresh, auth.walletsReady]);

  const run = async (fn: () => Promise<string>) => {
    setWorking(true);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? explain(e) : (e as Error).message });
    } finally {
      setWorking(false);
      await refresh();
    }
  };

  const evmWallet = () => {
    const w = wallets.find((x) => x.address.toLowerCase() === String(ob?.hyperliquid.address).toLowerCase());
    if (!w) throw new Error("Your embedded wallet isn't loaded yet. Wait a moment and try again.");
    return w;
  };

  /** The two Polymarket signatures (session key, exchange approvals), sent in one request (W48 frontend task 2). */
  const signPolymarket = async (): Promise<boolean> => {
    const pm = ob?.polymarket;
    if (!pm || pm.stage !== "sign" || !pm.signatures?.length) return false;
    const w = evmWallet();
    const provider = await w.getEthereumProvider();
    const signatures = [];
    for (const s of pm.signatures) {
      const signature = (await provider.request({ method: "eth_signTypedData_v4", params: [w.address, JSON.stringify(s.typedData)] })) as string;
      signatures.push({ kind: s.kind, signature });
    }
    await backend(await token(), "/v1/onboarding/polymarket", { deadline: pm.deadline, signatures });
    return true;
  };

  const delegate = () =>
    run(async () => {
      const b = ob!;
      if (!b.signers.evm) await addSigners({ address: b.hyperliquid.address, signers: [{ signerId: b.next.signerId, policyIds: [b.next.policyIds.evm] }] });
      if (!b.signers.solana) await addSigners({ address: b.solana.address, signers: [{ signerId: b.next.signerId, policyIds: [b.next.policyIds.solana] }] });
      return "Done. Monktrader can now place orders for you, and nothing else.";
    });

  const deposit = () =>
    run(async () => {
      const r = await backend<{ outcome: any }>(await token(), "/v1/onboarding/deposit", {});
      const o = r.outcome;
      if (o.status === "done") return `Account opened with ${usd(o.credited)}.`;
      if (o.status === "failed") throw new Error("The transfer didn't go through and nothing moved. You can try again.");
      return "The money is on its way. Check again in a minute; don't press deposit again.";
    });

  const turnOn = () =>
    run(async () => {
      const b = ob!;
      const w = evmWallet();
      const wallet = createWalletClient({ account: w.address as `0x${string}`, chain: arbitrum, transport: custom(await w.getEthereumProvider()) });
      const exchange = new ExchangeClient({ transport: new HttpTransport({ isTestnet: b.next.network === "testnet" }), wallet });
      await exchange.userSetAbstraction(b.next.params);
      const pm = await signPolymarket();
      return pm ? "Trading is on for Hyperliquid and Polymarket." : "Trading is on.";
    });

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
          {ob.stage === "unsupported_account" ? (
            <p className="note note-bad">{ob.next?.message ?? "This account type isn't supported. Contact support."}</p>
          ) : (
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
          )}
          {msg && <p className={`note ${msg.ok ? "note-ok" : "note-bad"}`}>{msg.text}</p>}
          <p className="fine">
            Solana {ob.solana.usdc !== undefined ? `${ob.solana.usdc} USDC` : ""}{ob.solana.sol !== undefined ? ` · ${ob.solana.sol} SOL` : ""} · Hyperliquid account {ob.hyperliquid.role}
          </p>
        </section>
      )}

      {ob && <PolymarketCard ob={ob} working={working} onSign={() => run(async () => ((await signPolymarket()) ? "Polymarket is ready." : "Nothing to sign."))} refresh={refresh} />}
      {ob && <LimitlessCard />}
      <LivePositionsCard />
    </div>
  );

  function stageAction() {
    const b = ob!;
    switch (b.stage) {
      case "needs_signer":
        return <button className="btn btn-ink btn-sm" disabled={working} onClick={delegate}>{working ? "Waiting for approval…" : "Allow"}</button>;
      case "needs_funding":
        return (
          <span className="stack-xs">
            <span className="small">Send at least <b>{b.next.minUsd} USDC</b> and <b>{b.next.minSol ?? 0.01} SOL</b> (network fee) on Solana to:</span>
            <span className="addr-row"><code className="addr">{b.next.address}</code><CopyButton text={b.next.address} /></span>
            <button className="btn btn-line btn-sm" disabled={working} onClick={() => run(async () => "Checked your balance.")}>I sent it, check again</button>
          </span>
        );
      case "needs_deposit":
        return <button className="btn btn-ink btn-sm" disabled={working} onClick={deposit}>{working ? "Moving $10… (about 15s)" : "Open account with $10"}</button>;
      case "deposit_pending":
        return <button className="btn btn-line btn-sm" disabled={working} onClick={() => run(async () => "Checked again.")}>Check again</button>;
      case "needs_signature":
        return <button className="btn btn-ink btn-sm" disabled={working} onClick={turnOn}>{working ? "Waiting for your signature…" : "Sign and turn on trading"}</button>;
      default:
        return null;
    }
  }
}

function PolymarketCard({ ob, working, onSign, refresh }: { ob: Onboarding; working: boolean; onSign: () => void; refresh: () => void }) {
  const auth = useAuth();
  const [amount, setAmount] = useState("10");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const pm = ob.polymarket;

  /** Solana USDC → the user's Polymarket deposit wallet, server-signed, 1–2 minutes (W48 frontend task 3). */
  const fundPm = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await backend<{ status: string; expectedUsd?: number; reason?: string }>(await auth.getToken(), "/v1/funding/polymarket", { amountUsd: Number(amount) });
      if (r.status === "done") setMsg({ ok: true, text: `Sent. About ${usd(r.expectedUsd ?? Number(amount))} will show in your Polymarket balance within 1–2 minutes.` });
      else if (r.status === "pending") setMsg({ ok: true, text: "On its way. It usually lands within 1–2 minutes; don't send it again." });
      else setMsg({ ok: false, text: `Nothing moved${r.reason ? ` (${r.reason})` : ""}. You can try again.` });
    } catch (e) {
      setMsg({ ok: false, text: explain(e) });
    } finally {
      setBusy(false);
      refresh();
    }
  };

  return (
    <section className="card stack">
      <div className="row-between">
        <h2>Polymarket</h2>
        <span className={`pill ${pm?.stage === "ready" ? "pill-long" : "pill-soft"}`}>{pm?.stage === "ready" ? "Ready" : pm ? "Needs setup" : "Not started"}</span>
      </div>
      <p className="muted small">Prediction positions on Polymarket are bought from your Polymarket balance. The signatures stay in this app; you never need to visit Polymarket.</p>
      {!pm && <p className="small">This unlocks after step 1 above.</p>}
      {pm?.stage === "sign" && ob.stage !== "needs_signature" && (
        <button className="btn btn-ink btn-sm" disabled={working} onClick={onSign}>Sign 2 Polymarket permissions</button>
      )}
      {pm?.stage === "sign" && ob.stage === "needs_signature" && <p className="small">You'll sign these together with “Turn on trading” above.</p>}
      {pm?.stage === "ready" && (
        <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); void fundPm(); }}>
          <label htmlFor="pm-amount" className="small"><b>Add to your Polymarket balance</b> from your Solana USDC</label>
          <div className="row-gap">
            <div className="money"><span>$</span><input id="pm-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
            <button className="btn btn-ink" type="submit" disabled={busy || !(Number(amount) > 0)}>{busy ? "Sending… (1–2 min)" : "Add funds"}</button>
          </div>
          <p className="fine">At least about $2.60 has to arrive after fees. Up to $1,000.</p>
        </form>
      )}
      {msg && <p className={`note ${msg.ok ? "note-ok" : "note-bad"}`}>{msg.text}</p>}
    </section>
  );
}

/** Ready for when the partner token lands (W48 frontend task 6). Hidden behind VITE_ENABLE_LIMITLESS until then. */
function LimitlessCard() {
  const auth = useAuth();
  const { wallets } = useWallets();
  const [state, setState] = useState<any>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!LIMITLESS_ENABLED) return;
    try {
      setState(await backend(await auth.getToken(), "/v1/limitless/onboarding"));
    } catch (e) {
      setMsg({ ok: false, text: explain(e) });
    }
  }, [auth.getToken, auth.authenticated, auth.evmAddress]);
  useEffect(() => {
    if (auth.walletsReady) void load();
  }, [load, auth.walletsReady]);

  const wallet = () => {
    const w = wallets.find((x) => x.walletClientType === "privy");
    if (!w) throw new Error("Your embedded wallet isn't loaded yet.");
    return w;
  };
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? explain(e) : (e as Error).message });
    } finally {
      setBusy(false);
      void load();
    }
  };

  if (!LIMITLESS_ENABLED) {
    return (
      <section className="card stack-sm muted-card">
        <div className="row-between"><h2>Limitless</h2><span className="pill pill-soft">Coming soon</span></div>
        <p className="muted small">Prediction markets on Limitless open here once the partner connection is live. Until then, prediction positions go to Polymarket.</p>
      </section>
    );
  }
  return (
    <section className="card stack-sm">
      <div className="row-between"><h2>Limitless</h2><span className={`pill ${state?.stage === "ready" ? "pill-long" : "pill-soft"}`}>{state?.stage === "ready" ? "Ready" : "Needs setup"}</span></div>
      {state?.stage === "sign_message" && (
        <button className="btn btn-ink btn-sm" disabled={busy} onClick={() => act(async () => {
          const w = wallet();
          const provider = await w.getEthereumProvider();
          const signature = await provider.request({ method: "personal_sign", params: [state.message, w.address] });
          await backend(await auth.getToken(), "/v1/limitless/onboarding", { message: state.message, signature });
          return "Your wallet is registered with Limitless.";
        })}>Sign in to Limitless</button>
      )}
      {state?.stage === "ready" && state.approvals?.length > 0 && (
        <>
          <p className="small">Approve trading on Base ({state.approvals.length} transactions). Needs a little ETH on Base for gas.</p>
          <button className="btn btn-ink btn-sm" disabled={busy} onClick={() => act(async () => {
            const w = wallet();
            const provider = await w.getEthereumProvider();
            for (const tx of state.approvals as { chainId: number; to: string; value: string; data: string }[]) {
              await w.switchChain(tx.chainId);
              await provider.request({ method: "eth_sendTransaction", params: [{ from: w.address, to: tx.to, value: tx.value, data: tx.data }] });
            }
            return "Approvals sent.";
          })}>Send approvals</button>
        </>
      )}
      {msg && <p className={`note ${msg.ok ? "note-ok" : "note-bad"}`}>{msg.text}</p>}
    </section>
  );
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
  }, [auth.getToken, auth.authenticated, auth.evmAddress]);
  useEffect(() => {
    if (auth.walletsReady) void load();
  }, [load, auth.walletsReady]);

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
      {rows && rows.length > 0 && (
        <>
          <ul className="list">
            {rows.map((p) => (
              <li key={`${p.rail}-${p.productId}`} className="list-row">
                <span><b className="mono">{p.productId.length > 16 ? `${p.productId.slice(0, 8)}…` : p.productId}</b><span className="muted small block">{p.rail} · {p.side} · {p.size}</span></span>
                <span className={`mono ${p.unrealizedPnlUsd >= 0 ? "ok" : "bad"}`}>{signedUsd(p.unrealizedPnlUsd)}</span>
              </li>
            ))}
          </ul>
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
        <p>This sells <b>every position on every venue at market price</b>, and sells <b>every token in your Solana wallet to USDC</b>, including tokens you had before Monktrader. SOL for fees is kept.</p>
        <p className="muted small">It can take up to a minute and a half.</p>
        <div className="row-gap">
          <button className="btn btn-ink grow danger-fill" disabled={closing} onClick={closeAll}>{closing ? "Closing…" : "Close everything"}</button>
          <button className="btn btn-line" disabled={closing} onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      </Modal>
    </section>
  );
}
