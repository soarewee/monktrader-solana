import { useEffect, useRef, useState } from "react";
import { BasketSummary, QUICK_AMOUNTS, QUICK_AMOUNTS_PRACTICE, Segmented, SidePill, Thinking, useElapsed } from "../components/ui";
import { checkAmount, minimumAmount } from "../lib/agent";
import { isWaiting, send } from "../lib/conversation";
import { count, pct, tickerOf, usd, venueLabel } from "../lib/format";
import { Link, navigate, useTitle } from "../lib/router";
import { takes, useTakes } from "../lib/store";
import type { Take } from "../lib/types";

/** What the agent is doing while it builds, shown as it goes (apps/agent: intent → research → catalog → basket). */
const STAGES = [
  { at: 0, label: "Reading your idea" },
  { at: 2500, label: "Finding the people, companies and events behind it" },
  { at: 7000, label: "Checking each name against what venues list" },
  { at: 12000, label: "Looking for a prediction market on it" },
  { at: 18000, label: "Writing up why each one belongs" },
];

export function Chat({ id }: { id: string }) {
  const take = useTakes().find((t) => t.id === id);
  useTitle(take?.title ?? "Take");
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const waiting = take ? isWaiting(take) : false;

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "end" });
  }, [take?.messages.length, waiting]);

  if (!take) {
    return (
      <div className="empty">
        <p>This conversation isn't on this device.</p>
        <Link to="/" className="btn btn-ink">Start a new take</Link>
      </div>
    );
  }

  const last = take.messages[take.messages.length - 1];
  const reply = (m: string) => {
    if (m === "Try again") {
      const lastUser = [...take.messages].reverse().find((x) => x.role === "user");
      if (lastUser) void send(take.id, lastUser.text, false);
      return;
    }
    void send(take.id, m);
  };

  return (
    <div className="chat">
      <div className="chat-log">
        {take.messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="bubble-user enter">{m.text}</div>
          ) : (
            <div key={i} className="bubble-agent enter">
              <img src="/mark.png" alt="" className="avatar" width={28} height={25} />
              <div className="stack-sm">
                <p className={m.kind === "error" ? "bad" : ""}>{m.text}</p>
                {m.kind === "proposal" && take.proposal && i === take.messages.length - 1 && <ProposalCard take={take} />}
                {m.options && i === take.messages.length - 1 && !waiting && (
                  <div className="chips">
                    {m.options.map((o) => <button key={o} className="chip" onClick={() => reply(o)}>{o}</button>)}
                  </div>
                )}
              </div>
            </div>
          ),
        )}
        {waiting && <Building take={take} />}
        {!waiting && take.pending && last.role === "user" && (
          <div className="bubble-agent enter">
            <img src="/mark.png" alt="" className="avatar" width={28} height={25} />
            <div className="stack-sm"><p className="muted">The reply got lost when the page reloaded.</p><div className="chips"><button className="chip" onClick={() => reply("Try again")}>Try again</button></div></div>
          </div>
        )}
        <div ref={end} />
      </div>

      <form className="composer composer-dock" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !waiting) { reply(text.trim()); setText(""); } }}>
        <input id="reply-input" value={text} onChange={(e) => setText(e.target.value)} placeholder={take.proposal ? "Ask for a change…" : "Reply…"} aria-label="Reply" autoComplete="off" />
        <button className="btn btn-ink" type="submit" disabled={!text.trim() || waiting}>Send</button>
      </form>
    </div>
  );
}

function Building({ take }: { take: Take }) {
  const elapsed = useElapsed(take.pending);
  // A question comes back fast; only show the build card once it's clearly building.
  if (elapsed < 1800) return <div className="bubble-agent enter"><img src="/mark.png" alt="" className="avatar" width={28} height={25} /><Thinking /></div>;
  const current = STAGES.filter((s) => elapsed >= s.at).length - 1;
  return (
    <div className="build-card enter" role="status" aria-live="polite">
      <p className="build-title"><span className="pulse" /> Building your strategy</p>
      <ol className="build-steps">
        {STAGES.map((s, i) => (
          <li key={s.label} className={i < current ? "done" : i === current ? "now" : ""}>{s.label}{i === current ? "…" : ""}</li>
        ))}
      </ol>
      <p className="fine">Every pick gets a source and a reason. This can take a few minutes; you can leave this page and come back.</p>
    </div>
  );
}

function ProposalCard({ take }: { take: Take }) {
  const p = take.proposal!;
  const [all, setAll] = useState(false);
  const shown = all ? p.legs : p.legs.slice(0, 3);
  return (
    <div className="proposal">
      <p className="eyebrow">Proposed basket</p>
      <h2 className="proposal-title">“{take.title}”</h2>
      <BasketSummary legs={p.basket.legs} />
      <ul className="legs-compact">
        {shown.map((l) => (
          <li key={l.id}>
            <span className="leg-line">
              <b className="grow">{l.entity}</b>
              <SidePill leg={l} />
              <span className="mono">{pct(l.weight)}</span>
            </span>
            <span className="muted small"><span className="mono tk">{tickerOf(l)}</span> · {venueLabel(l)}</span>
            <span className="muted small">{l.why}</span>
          </li>
        ))}
      </ul>
      {p.legs.length > 3 && (
        <button className="link-btn" onClick={() => setAll(!all)}>{all ? "Hide positions" : `Show all ${count(p.legs.length, "position")}`}</button>
      )}
      {p.dropped.length > 0 && (
        <div className="dropped">
          <p className="small"><b>Left out</b></p>
          <ul>{p.dropped.map((d) => <li key={d.entity} className="small muted">{d.entity} ({d.side}): {d.reason}</li>)}</ul>
        </div>
      )}
      {take.notes?.map((n) => <p key={n} className="fine">{n}</p>)}
      {take.status === "active" ? (
        <button className="btn btn-ink btn-block" onClick={() => navigate(`/take/${take.id}`)}>See how it's doing</button>
      ) : (
        <AskMoney take={take} />
      )}
    </div>
  );
}

/**
 * The one thing the agent asks, and it asks it here: after the basket is on screen, not before. How much, and
 * practice or real money. Practice is what's selected until the user picks otherwise.
 */
function AskMoney({ take }: { take: Take }) {
  const p = take.proposal!;
  const [amountText, setAmountText] = useState(String(take.amountUsd));
  const amount = Number(amountText.replace(/[^0-9.]/g, ""));
  const problems = checkAmount(p, amount, take.fund);
  const setAmount = (text: string) => {
    setAmountText(text);
    const n = Number(text.replace(/[^0-9.]/g, ""));
    if (n > 0) takes.update(take.id, { amountUsd: n });
  };
  return (
    <div className="ask-money">
      <p className="ask-q">How much do you want to put in, and with what?</p>
      <div className="ask-row">
        <div className="money">
          <span>$</span>
          <input inputMode="decimal" aria-label="Amount in dollars" value={amountText} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="chips" role="group" aria-label="Common amounts">
          {(take.fund === "real" ? QUICK_AMOUNTS : QUICK_AMOUNTS_PRACTICE).map((a) => (
            <button key={a} type="button" className={`chip chip-pick ${amount === a ? "on" : ""}`} aria-pressed={amount === a} onClick={() => setAmount(String(a))}>{usd(a, 0)}</button>
          ))}
        </div>
      </div>
      <Segmented label="Fund it with" value={take.fund} onChange={(fund) => takes.update(take.id, { fund })} options={[{ value: "practice", label: "Practice money" }, { value: "real", label: "Real money" }]} />
      {amountText && problems.length > 0 && (
        <p className="note note-warn">
          {amount >= 1 && amount < minimumAmount(p) ? `This basket needs at least ${usd(minimumAmount(p), 0)} so every position clears its venue minimum.` : problems[0]}
        </p>
      )}
      <button className="btn btn-ink btn-block" onClick={() => navigate(`/take/${take.id}`)}>
        {problems.length === 0 ? `Continue with ${usd(amount, amount % 1 ? 2 : 0)} of ${take.fund === "real" ? "real money" : "practice money"}` : "Continue"}
      </button>
      <p className="fine">Next you can change how it's split between positions. Nothing is bought until you confirm.</p>
    </div>
  );
}
