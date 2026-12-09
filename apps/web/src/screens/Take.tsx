import { useEffect, useMemo, useState } from "react";
import { AssetLogo, legSubject, legVenue } from "../components/AssetLogo";
import { TakePerformance } from "../components/Performance";
import { BasketSummary, ErrorNote, Modal, QUICK_AMOUNTS, QUICK_AMOUNTS_PRACTICE, Segmented, SidePill, useElapsed } from "../components/ui";
import { agent, checkAmount, maxNotionalUsd, minimumAmount, venueMinimum } from "../lib/agent";
import { ApiError, backend, explain } from "../lib/api";
import { useAuth } from "../lib/auth";
import { type Started, useWalletSigning } from "../lib/signing";
import { PALETTE, apy, count, pct, railKind, shortDate, tickerOf, times, usd, venueLabel } from "../lib/format";
import { DEFAULT_LOOP_LEVERAGE, type LpPool, MIN_LOOP_LEVERAGE, canPutToWork, loopMarkets, lpPools, maxLoopLeverage, toHold, toLoop, toLp, useYieldRails } from "../lib/putToWork";
import { Link, navigate, useTitle } from "../lib/router";
import { takes, useTakes } from "../lib/store";
import type { Basket, ExecResult, LegTerms, Onboarding, Proposal, ProposedLeg, QuoteRow, QuoteView, Take as TakeT } from "../lib/types";
import { isEvenSplit, setWeight, splitEvenly, weightRange, withWeights } from "../lib/weights";

type Approval = QuoteView & { approvalId: string; expiresAt: number; maxDriftBps?: number };
type Done = { mode: "practice" | "real"; results: ExecResult[]; basket: Basket };

export function Take({ id }: { id: string }) {
  const take = useTakes().find((t) => t.id === id);
  useTitle(take?.title ?? "Take");
  if (!take?.proposal) {
    return (
      <div className="empty">
        <p>{take ? "This take doesn't have a basket yet." : "This take isn't on this device."}</p>
        <Link to={take ? `/c/${take.id}` : "/"} className="btn btn-ink">{take ? "Back to the conversation" : "Start a new take"}</Link>
      </div>
    );
  }
  return <TakeView take={take} proposal={take.proposal} />;
}

function TakeView({ take, proposal }: { take: TakeT; proposal: Proposal }) {
  const auth = useAuth();
  const [amountText, setAmountText] = useState(String(take.amountUsd));
  const amount = Number(amountText.replace(/[^0-9.]/g, ""));
  const fund = take.fund;
  const problems = checkAmount(proposal, amount, fund);
  const locked = take.status === "active" && !take.again;

  const [quote, setQuote] = useState<QuoteView | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [step, setStep] = useState<"idle" | "confirm" | "working">("idle");
  const [actionErr, setActionErr] = useState<{ text: string; code?: string } | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [onboarding, setOnboarding] = useState<Onboarding | null>(null);
  const [inWallet, setInWallet] = useState(false);
  const signInWallet = useWalletSigning();

  const sized: Proposal = useMemo(
    () => ({ ...proposal, intent: { ...proposal.intent, amountUsd: amount || proposal.intent.amountUsd }, basket: { ...proposal.basket, notionalUsd: amount || proposal.basket.notionalUsd } }),
    [proposal, amount],
  );

  // Live quotes once logged in (the backend's quote route needs a token). Debounced while the amount is typed.
  // The old quote is dropped at once: execBasket() prefers quote.basket, and after a flip or remove that would
  // still be the previous basket until the new quote arrives.
  useEffect(() => {
    setQuote(null);
    if (!auth.authenticated || problems.length) return;
    let stale = false;
    const t = setTimeout(async () => {
      setQuoting(true);
      setQuoteErr(null);
      try {
        const token = await auth.getToken();
        if (!token) return;
        const q = await agent.quote(sized, token, auth.solAddress);
        if (!stale) setQuote(q);
      } catch (e) {
        if (!stale) setQuoteErr(explain(e));
      } finally {
        if (!stale) setQuoting(false);
      }
    }, 600);
    return () => {
      stale = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.authenticated, sized, problems.length]);

  // Real money needs the wallet set up; show where the user stands.
  useEffect(() => {
    if (fund !== "real" || !auth.authenticated || !auth.walletsReady) return;
    let stale = false;
    (async () => {
      try {
        const o = await backend<Onboarding>(await auth.getToken(), "/v1/onboarding");
        if (!stale) setOnboarding(o);
      } catch {
        if (!stale) setOnboarding(null);
      }
    })();
    return () => {
      stale = true;
    };
  }, [fund, auth.getToken, auth.authenticated, auth.walletsReady, auth.solAddress]);

  const setFund = (f: "practice" | "real") => takes.update(take.id, { fund: f });
  const commitAmount = () => amount > 0 && takes.update(take.id, { amountUsd: amount });
  const pickAmount = (a: number) => {
    setAmountText(String(a));
    takes.update(take.id, { amountUsd: a });
  };

  // The split between positions. It starts equal; here the user moves one and the rest follow, so it always adds
  // up to 100%. Done on this device (lib/weights.ts): a slider can't wait for a round trip on every step.
  const [adjusting, setAdjusting] = useState(false);
  const reweigh = (weights: number[]) => takes.update(take.id, { proposal: withWeights(proposal, weights) });
  // Loop or LP a stock, or turn it back into a plain holding: on this device, like the split.
  const change = (f: (p: Proposal) => Proposal) => takes.update(take.id, { proposal: f(proposal) });
  const quoteFor = (legId: string) => quote?.legs.find((q) => q.legId === legId);
  const execBasket = (): Basket => ({ ...(quote?.basket ?? sized.basket), notionalUsd: amount });

  const edit = async (op: Parameters<typeof agent.edit>[1]) => {
    setEditErr(null);
    try {
      const next = await agent.edit(proposal, op);
      takes.update(take.id, { proposal: next });
    } catch (e) {
      setEditErr(explain(e));
    }
  };

  const needLogin = () => {
    if (!auth.configured) {
      setActionErr({ text: "Login is off on this build, so orders can't be placed. Set VITE_PRIVY_APP_ID." });
      return true;
    }
    if (!auth.authenticated) {
      auth.login();
      return true;
    }
    return false;
  };

  const activate = async () => {
    setActionErr(null);
    if (problems.length || needLogin()) return;
    if (step === "idle" && fund === "practice") return setStep("confirm");
    setStep("working");
    try {
      const token = await auth.getToken();
      if (fund === "practice") {
        const basket = execBasket();
        const r = await backend<{ results: ExecResult[] }>(token, "/v1/baskets/paper", basket);
        takes.update(take.id, { status: "active", again: false, activatedAt: Date.now(), amountUsd: amount, proposal: { ...sized, basket } });
        setDone({ mode: "practice", results: r.results ?? [], basket });
      } else {
        const r = await backend<any>(token, "/v1/baskets/approve", execBasket());
        // /approve sends no totals (only /quote does), so they're added up from the legs it priced.
        const legs: QuoteRow[] = r.legs ?? [];
        const totals = {
          notionalUsd: legs.reduce((s, l) => s + (l.notionalUsd ?? 0), 0),
          feeUsd: legs.reduce((s, l) => s + (l.quote?.feeUsd ?? 0), 0),
        };
        setApproval({ legs, warnings: r.warnings ?? [], totals, approvalId: r.approvalId, expiresAt: Number(r.expiresAt) || Date.now() + 60_000, maxDriftBps: r.maxDriftBps });
      }
    } catch (e) {
      setActionErr({ text: explain(e), code: e instanceof ApiError ? e.code : undefined });
    } finally {
      setStep("idle");
    }
  };

  const execute = async () => {
    if (!approval) return;
    setStep("working");
    try {
      const token = await auth.getToken();
      // The user signs each order in their own wallet; the server only builds, checks and sends them.
      const started = await backend<Started>(token, "/v1/baskets/execute", { approvalId: approval.approvalId });
      const r = await signInWallet<{ results: ExecResult[] }>(started, setInWallet);
      const basket = execBasket();
      takes.update(take.id, { status: "active", again: false, activatedAt: Date.now(), amountUsd: amount, fund: "real", proposal: { ...sized, basket } });
      setApproval(null);
      setDone({ mode: "real", results: r.results ?? [], basket });
    } catch (e) {
      setApproval(null);
      setActionErr({ text: explain(e), code: e instanceof ApiError ? e.code : undefined });
    } finally {
      setStep("idle");
    }
  };

  const walletReady = onboarding?.stage === "ready";

  return (
    <div className={`take take-grid ${locked ? "is-active" : ""}`}>
      <header className="take-head stack-sm">
        <p className="eyebrow">{locked ? `Active · ${fund === "real" ? "Real money" : "Practice money"}` : "Draft"}</p>
        <h1 className="take-title">{take.title}</h1>
        <p className="lede">A basket built from your idea: {count(proposal.legs.length, "position")}, each with a reason and a source.</p>
        <Link to={`/c/${take.id}`} className="link-btn">The chat that built it →</Link>
      </header>

      {locked && <div className="take-perf-area"><TakePerformance take={take} /></div>}

      <aside className="take-side stack">
      {!locked && (
        <section className="card stack">
          <h2>Invest in this take</h2>
          <p className="muted">
            {fund === "practice"
              ? "Monktrader places these positions with practice money at real market prices. Nothing leaves your wallet."
              : `You'll hold ${count(proposal.legs.length, "position")} in your own wallet, in your name. Nothing trades without your OK.`}
          </p>

          <div className="field">
            <label htmlFor="amount" className="field-label"><span className="num">1</span> How much</label>
            <div className="money">
              <span>$</span>
              <input id="amount" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} onBlur={commitAmount} />
            </div>
            <div className="chips" role="group" aria-label="Common amounts">
              {(fund === "real" ? QUICK_AMOUNTS : QUICK_AMOUNTS_PRACTICE).map((a) => (
                <button key={a} type="button" className={`chip chip-pick ${amount === a ? "on" : ""}`} aria-pressed={amount === a} onClick={() => pickAmount(a)}>{usd(a, 0)}</button>
              ))}
            </div>
            <p className="fine">At least {usd(minimumAmount(proposal), 0)} so every position clears its venue minimum. Up to {usd(maxNotionalUsd(fund), 0)}{fund === "real" ? " for now" : " of practice money"}.</p>
            {amountText && problems.length > 0 && <ul className="note note-warn">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          </div>

          <div className="field">
            <span className="field-label"><span className="num">2</span> Fund it with</span>
            <Segmented label="Fund it with" value={fund} onChange={setFund} options={[{ value: "practice", label: "Practice money" }, { value: "real", label: "Real money" }]} />
            {fund === "real" && (
              <p className="small">
                {!auth.authenticated
                  ? "Log in to check your wallet."
                  : walletReady
                    ? <span className="ok">Wallet ready for real money.</span>
                    : <Link to={`/wallet?return=/take/${take.id}`} className="link-btn">Set up your wallet →</Link>}
              </p>
            )}
          </div>
        </section>
      )}
      {locked && (
        <section className="card stack-sm">
          <h2>It's running</h2>
          <p className="muted">
            {usd(take.amountUsd)} of {fund === "real" ? "real money" : "practice money"}{take.activatedAt ? `, since ${shortDate(take.activatedAt)}` : ""}.
            {fund === "real" ? " Closing positions is done from your wallet." : ""}
          </p>
          <div className="row-gap wrap">
            <Link to="/takes" className="btn btn-ink">All your takes</Link>
            {fund === "real" && <Link to="/wallet" className="btn btn-line">Wallet</Link>}
            <button className="btn btn-line" onClick={() => takes.update(take.id, { again: true })}>Invest again</button>
          </div>
        </section>
      )}
      {!locked && <ActivateBar />}
      </aside>

      <section className="take-own stack">
        <div className="row-between">
          <h2>{locked ? "What you own" : "What you'd own"}</h2>
          {!locked && proposal.legs.length > 1 && (
            <button type="button" className="btn btn-line btn-sm" aria-pressed={adjusting} onClick={() => setAdjusting(!adjusting)}>{adjusting ? "Done" : "Change the split"}</button>
          )}
        </div>
        <BasketSummary legs={proposal.basket.legs} />
        {adjusting && !locked && (
          <div className="split-bar enter">
            <p className="small muted grow">Drag a slider, or tap − and +. The other positions move with it, so the total stays 100%.</p>
            <button type="button" className="link-btn" disabled={isEvenSplit(proposal.legs)} onClick={() => reweigh(splitEvenly(proposal.legs))}>Split evenly</button>
          </div>
        )}
        <ul className="legs">
          {proposal.legs.map((leg, i) => (
            <LegRow
              key={leg.id}
              leg={leg}
              color={PALETTE[i % PALETTE.length]}
              amount={amount}
              quote={quoteFor(leg.id)}
              editable={!locked}
              onEdit={edit}
              onChange={change}
              split={adjusting && !locked && proposal.legs.length > 1 ? { ...weightRange(proposal.legs, i), set: (w) => reweigh(setWeight(proposal.legs, i, w)) } : undefined}
            />
          ))}
        </ul>
        <ErrorNote>{editErr}</ErrorNote>
        {!auth.authenticated && auth.configured && <p className="fine">Log in to see live prices and fees for each position.</p>}
        {quoteErr && <p className="note note-warn">Prices aren't available right now: {quoteErr}</p>}
        {quote?.warnings.map((w) => <p key={w} className="note note-warn">{w}</p>)}
        {quoting && !quote && <p className="small muted">Checking prices…</p>}
        {quote && (
          <p className="small muted">
            Live prices · estimated fees {usd(quote.totals.feeUsd)}
            {quote.totals.userPaybackUsd ? ` · you get ${usd(quote.totals.userPaybackUsd)} back from sponsored venues` : ""}
          </p>
        )}
        {proposal.dropped.length > 0 && (
          <details className="dropped">
            <summary className="small">Left out ({proposal.dropped.length})</summary>
            <ul>{proposal.dropped.map((d) => <li key={d.entity} className="small muted">{d.entity} ({d.side}): {d.reason}</li>)}</ul>
          </details>
        )}
      </section>

      <ApprovalModal approval={approval} proposal={proposal} working={step === "working"} inWallet={inWallet} onCancel={() => setApproval(null)} onConfirm={execute} />
      <DoneModal done={done} take={take} onClose={() => setDone(null)} />
    </div>
  );

  // On a phone this is the bar fixed to the bottom of the screen; on a computer it sits under the invest panel.
  function ActivateBar() {
    return (
        <div className="dock">
          {actionErr && (
            <div className="note note-bad">
              {actionErr.text}{" "}
              {actionErr.code === "onboarding_required" && <Link to={`/wallet?return=/take/${take.id}`} className="link-btn">Set up your wallet →</Link>}
              {(actionErr.code === "live_disabled" || actionErr.code === "practice_only") && <button className="link-btn" onClick={() => { setFund("practice"); setActionErr(null); }}>Use practice money</button>}
            </div>
          )}
          {step === "confirm" ? (
            <div className="stack-sm">
              <p className="small">This will place {count(proposal.legs.length, "practice order")}, {usd(amount)} in all. Continue?</p>
              <div className="row-gap">
                <button className="btn btn-ink grow" onClick={activate}>Place practice orders</button>
                <button className="btn btn-line" onClick={() => setStep("idle")}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="dock-row">
              <span className="dock-amount mono">{amount > 0 ? usd(amount, 0) : "$—"}</span>
              <button className="btn btn-ink grow" disabled={step === "working" || problems.length > 0} onClick={activate}>
                {step === "working" ? (fund === "practice" ? "Placing your orders…" : "Checking prices…") : fund === "practice" ? "Activate with practice money" : "Review real-money orders"}
              </button>
            </div>
          )}
          <p className="fine">{fund === "practice" ? "Practice money · real prices · nothing leaves your wallet" : "Real money · you'll see every price before anything is bought"}</p>
        </div>
    );
  }
}

/** What the split controls need for one position: the range it can take and how to set it. */
interface Split {
  min: number;
  max: number;
  set(weight: number): void;
}

function LegRow({ leg, color, amount, quote, editable, onEdit, onChange, split }: { leg: ProposedLeg; color: string; amount: number; quote?: QuoteRow; editable: boolean; onEdit: (op: any) => void; onChange: (f: (p: Proposal) => Proposal) => void; split?: Split }) {
  const [open, setOpen] = useState(false);
  const yieldLeg = leg.rail === "lp" || leg.rail === "loop";
  const yieldRails = useYieldRails();
  const q = quote?.quote;
  const share = Math.round(leg.weight * 100);
  const legUsd = amount * leg.weight;
  const floor = venueMinimum(leg);
  return (
    <li className={`leg ${open ? "open" : ""}`}>
      <button className="leg-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <AssetLogo subject={legSubject(leg)} venue={legVenue(leg)} ring={color} size={36} />
        <span className="grow">
          <b>{leg.entity}</b>
          <span className="muted small block"><span className="mono">{tickerOf(leg)}</span> · {railKind(leg.rail)} · {venueLabel(leg)}</span>
        </span>
        <SidePill leg={leg} />
        <span className="leg-num mono">{pct(leg.weight)}<span className="muted small block">{amount > 0 ? usd(legUsd) : ""}</span></span>
      </button>
      {split && (
        <div className="leg-split">
          <div className="leg-split-row">
            <button type="button" className="step-btn" aria-label={`Less in ${leg.entity}`} disabled={leg.weight <= split.min + 0.0001} onClick={() => split.set((Math.ceil(leg.weight * 100 - 0.001) - 1) / 100)}>−</button>
            <input
              type="range"
              className="split-slider"
              min={0}
              max={100}
              step={1}
              value={share}
              style={{ "--f": leg.weight, "--fill-color": color } as React.CSSProperties}
              aria-label={`Share of the basket in ${leg.entity}`}
              aria-valuetext={`${pct(leg.weight)}${amount > 0 ? `, ${usd(legUsd)}` : ""}`}
              onChange={(e) => split.set(Number(e.target.value) / 100)}
            />
            <button type="button" className="step-btn" aria-label={`More in ${leg.entity}`} disabled={leg.weight >= split.max - 0.0001} onClick={() => split.set((Math.floor(leg.weight * 100 + 0.001) + 1) / 100)}>+</button>
          </div>
          {amount > 0 && legUsd < floor && <p className="small bad">{usd(legUsd)} is under this venue's {usd(floor)} minimum. Give it more, raise the amount, or remove it.</p>}
          {leg.assetClass === "private" && <p className="fine">Pre-IPO positions are held to {pct(split.max)} of a basket.</p>}
        </div>
      )}
      {quote?.sponsored && (
        <p className="sponsor"><span className="pill pill-soft">Sponsored · {quote.sponsored.advertiser.name}</span> {quote.sponsored.disclosure}</p>
      )}
      {open && (
        <div className="leg-body stack-sm enter">
          <p>{leg.why}</p>
          {leg.path.length > 0 && <p className="path small">{leg.path.join(" → ")}</p>}
          {leg.evidence?.url && (
            <p className="small">
              Source: <a href={leg.evidence.url} target="_blank" rel="noreferrer">{leg.evidence.title || leg.evidence.url}</a>
              {leg.evidence.quote && <q className="muted block">{leg.evidence.quote}</q>}
            </p>
          )}
          {q?.terms && <TermsLine rail={leg.rail} terms={q.terms} legUsd={legUsd} />}
          {q && !q.terms && (
            <p className="small mono">
              {leg.outcome ? `${Math.round(q.expectedPrice * 1000) / 10}¢ per share` : `~${usd(q.expectedPrice, q.expectedPrice < 1 ? 4 : 2)}`} · size {q.expectedSize.toPrecision(4)} · fee {usd(q.feeUsd, 3)}
            </p>
          )}
          {quote?.error && <p className="small bad">Can't price this one: {quote.error}</p>}
          {editable && leg.rail === "loop" && <LeverageChoice leg={leg} terms={q?.terms} onChange={onChange} />}
          {editable && ((yieldRails && canPutToWork(leg)) || leg.held) && <PutToWork leg={leg} onChange={onChange} />}
          {editable && (
            <div className="row-gap">
              {!yieldLeg && <button className="btn btn-line btn-sm" onClick={() => onEdit({ type: "flip", legId: leg.id })}>{leg.outcome ? `Switch to ${leg.outcome === "yes" ? "No" : "Yes"}` : leg.side === "long" ? "Bet against it" : "Bet on it"}</button>}
              <button className="btn btn-line btn-sm" onClick={() => onEdit({ type: "remove", legId: leg.id })}>Remove</button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** What an lp or loop position runs on, from its quote. */
function TermsLine({ rail, terms: t, legUsd }: { rail: ProposedLeg["rail"]; terms: LegTerms; legUsd: number }) {
  if (rail === "lp") {
    return (
      <p className="small mono">
        {t.pair?.join(" + ")} · fees {apy(t.carryApy)}{t.tvlUsd !== undefined ? ` · ${usd(t.tvlUsd, 0)} in the pool` : ""}
      </p>
    );
  }
  const L = t.leverage ?? 1;
  return (
    <p className="small mono">
      {usd(legUsd * L, 0)} of the stock on {usd(legUsd, 0)} · borrows {usd(legUsd * (L - 1), 0)} USDC at {apy(t.borrowApy ?? 0)} on {t.market}
      {" "}· net {apy(t.carryApy, true)}{t.maxLtv ? ` · loan ${pct(t.ltv ?? 0)} of the stock, ${pct(t.maxLtv)} max` : ""}
    </p>
  );
}

/** Loop leverage, up to what the market allows. */
function LeverageChoice({ leg, terms, onChange }: { leg: ProposedLeg; terms?: LegTerms; onChange: (f: (p: Proposal) => Proposal) => void }) {
  const most = terms?.maxLtv ? maxLoopLeverage(terms.maxLtv) : undefined;
  const steps = [1.25, 1.5, 2, 2.5, 3].filter((l) => most === undefined || l <= most + 1e-9);
  if (most !== undefined && !steps.includes(most) && most >= MIN_LOOP_LEVERAGE) steps.push(most);
  const now = leg.leverage ?? DEFAULT_LOOP_LEVERAGE;
  return (
    <div className="chips" role="group" aria-label="Loop leverage">
      {steps.map((l) => (
        <button key={l} type="button" className={`chip chip-pick ${Math.abs(now - l) < 1e-9 ? "on" : ""}`} aria-pressed={Math.abs(now - l) < 1e-9} onClick={() => onChange((p) => toLoop(p, leg.id, l))}>{times(l)}</button>
      ))}
    </div>
  );
}

/** Loop the stock on Kamino, put it in a Meteora pool, or go back to just holding it. */
function PutToWork({ leg, onChange }: { leg: ProposedLeg; onChange: (f: (p: Proposal) => Proposal) => void }) {
  const [busy, setBusy] = useState<"loop" | "lp" | null>(null);
  const [pools, setPools] = useState<LpPool[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const mint = leg.held?.productId ?? leg.productId;
  const name = leg.held?.product?.symbol ?? tickerOf(leg);

  const loop = async () => {
    setNote(null);
    setPools(null);
    setBusy("loop");
    try {
      const [best] = await loopMarkets(mint);
      if (!best) return setNote(`Kamino doesn't lend against ${name} yet.`);
      if (best.maxLeverage < MIN_LOOP_LEVERAGE) return setNote(`Kamino lends only ${pct(best.maxLtv)} against ${name}, too little to loop.`);
      onChange((p) => toLoop(p, leg.id, Math.min(DEFAULT_LOOP_LEVERAGE, best.maxLeverage)));
    } catch (e) {
      setNote(explain(e));
    } finally {
      setBusy(null);
    }
  };
  const lp = async () => {
    setNote(null);
    setBusy("lp");
    try {
      const found = await lpPools(mint);
      if (!found.length) return setNote(`No Meteora pool holds enough ${name} yet.`);
      setPools(found);
    } catch (e) {
      setNote(explain(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack-sm">
      <div className="row-gap wrap">
        {leg.rail !== "loop" && <button className="btn btn-line btn-sm" disabled={!!busy} onClick={loop}>{busy === "loop" ? "Finding a market…" : "Loop it on Kamino"}</button>}
        {leg.rail !== "lp" && <button className="btn btn-line btn-sm" disabled={!!busy} onClick={lp}>{busy === "lp" ? "Finding pools…" : "Put it in a Meteora pool"}</button>}
        {leg.rail === "lp" && <button className="btn btn-line btn-sm" disabled={!!busy} onClick={lp}>{busy === "lp" ? "Finding pools…" : "Another pool"}</button>}
        {leg.held && <button className="btn btn-line btn-sm" onClick={() => { setPools(null); onChange((p) => toHold(p, leg.id)); }}>Just hold it</button>}
      </div>
      {pools && (
        <ul className="pool-list" aria-label={`Meteora pools with ${name}`}>
          {pools.map((pool) => (
            <li key={pool.address}>
              <button type="button" className={`pool-pick ${leg.productId === pool.address ? "on" : ""}`} aria-pressed={leg.productId === pool.address} onClick={() => { setPools(null); onChange((p) => toLp(p, leg.id, pool)); }}>
                <b>{pool.name}</b>
                {pool.stockPair && <span className="pill pill-lp">Stock pair</span>}
                <span className="muted small mono grow right">fees {apy(pool.feeApy)} · {usd(pool.tvlUsd, 0)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {note && <p className="small bad">{note}</p>}
    </div>
  );
}

function ApprovalModal({ approval, proposal, working, inWallet, onCancel, onConfirm }: { approval: Approval | null; proposal: Proposal; working: boolean; inWallet: boolean; onCancel: () => void; onConfirm: () => void }) {
  const elapsed = useElapsed(approval ? approval.expiresAt - 60_000 : undefined);
  const left = approval ? Math.max(0, Math.round((approval.expiresAt - Date.now()) / 1000)) : 0;
  void elapsed;
  if (!approval) return null;
  const name = (legId: string) => proposal.legs.find((l) => l.id === legId);
  return (
    <Modal open label="Confirm real-money orders" onClose={working ? undefined : onCancel}>
      <h2>Confirm your orders</h2>
      <p className="muted small">These are live prices. If any price moves against you by more than {((approval.maxDriftBps ?? 100) / 100).toFixed(0)}% before it fills, nothing is placed. You sign each order in your own wallet; Monktrader can't sign for you.</p>
      <ul className="confirm-list">
        {approval.legs.map((r) => {
          const leg = name(r.legId);
          return (
            <li key={r.legId}>
              {leg && <AssetLogo subject={legSubject(leg)} venue={legVenue(leg)} size={28} />}
              <span className="grow">
                <b>{leg?.entity ?? r.legId}</b>
                <span className="muted small block">{leg ? venueLabel(leg) : ""}</span>
              </span>
              {leg && <SidePill leg={leg} />}
              <span className="mono small right">
                {r.notionalUsd !== undefined ? usd(r.notionalUsd) : ""}
                {r.quote && <span className="muted block">fee {usd(r.quote.feeUsd, 3)}</span>}
                {r.error && <span className="bad block">{r.error}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="small">Total {usd(approval.totals.notionalUsd)} · fees {usd(approval.totals.feeUsd)}</p>
      {approval.warnings.map((w) => <p key={w} className="note note-warn">{w}</p>)}
      <div className="row-gap">
        <button className="btn btn-ink grow" disabled={working || left === 0} onClick={onConfirm}>{inWallet ? "Approve in your wallet…" : working ? "Placing your orders…" : left === 0 ? "Prices expired" : `Buy as is (${left}s)`}</button>
        <button className="btn btn-line" disabled={working} onClick={onCancel}>Cancel</button>
      </div>
      {left === 0 && !working && <p className="fine">Close this and review again to get fresh prices.</p>}
      {inWallet && <p className="note">Approve the orders in the wallet window. An order you decline or leave for 2 minutes is not sent.</p>}
    </Modal>
  );
}

const STATUS_TEXT: Record<string, string> = {
  filled: "Filled",
  partial: "Partly filled",
  pending: "Waiting for the market to fill it",
  rejected: "The venue turned it down. Nothing was bought.",
  unknown: "Sent, but not confirmed yet. Check your positions before trying again.",
  error: "Didn't go through",
};

function DoneModal({ done, take, onClose }: { done: Done | null; take: TakeT; onClose: () => void }) {
  if (!done) return null;
  const ok = done.results.filter((r) => r.status === "filled" || r.status === "partial" || r.status === "pending");
  const legName = (id: string) => take.proposal?.legs.find((l) => l.id === id);
  return (
    <Modal open label="Orders placed" onClose={onClose}>
      <div className="its-yours">
        <img src="/monk.png" alt="" width="84" height="76" />
        <h2>It's yours.</h2>
        <p>
          You just put <b>{usd(done.basket.notionalUsd)}</b> of {done.mode === "practice" ? "practice money" : "real money"} behind “{take.title}”. {ok.length} of {count(done.results.length, "order")} went through.
        </p>
        <div className="chips center">
          {done.results.map((r) => {
            const leg = legName(r.legId);
            return (
              <span key={r.legId} className={`chip-static chip-logo ${r.status === "filled" ? "" : "chip-warn"}`}>
                {leg && <AssetLogo subject={legSubject(leg)} size={18} />}
                {leg ? tickerOf(leg) : r.legId}
              </span>
            );
          })}
        </div>
        {done.results.some((r) => r.status !== "filled") && (
          <ul className="status-list">
            {done.results.filter((r) => r.status !== "filled").map((r) => (
              <li key={r.legId} className="small"><b>{legName(r.legId)?.entity ?? r.legId}</b>: {STATUS_TEXT[r.status] ?? r.status}{r.error ? ` (${r.error})` : ""}</li>
            ))}
          </ul>
        )}
        <button className="btn btn-ink btn-block" onClick={() => navigate("/takes")}>See how it's doing →</button>
        <button className="link-btn" onClick={onClose}>Stay here</button>
      </div>
    </Modal>
  );
}
