import "../../landing.css";
import "./home.css";
import { useEffect, useState } from "react";
import { startTake } from "../lib/conversation";
import { Link, navigate, useTitle } from "../lib/router";
import { useTakes } from "../lib/store";

/**
 * Home, the first screen: what Monktrader is, with the take box on top. Typing a take starts it for real (→ /c/:id).
 * The "Try" chips only play a sample conversation on the right; the "Try this take" cards start a real take.
 * Returning visitors also see their recent takes under the box. Styles: /landing.css (shared) and ./home.css.
 */
export function Home() {
  useTitle("");
  // Coming back to Home starts from the first sample, shown whole, with an empty take box.
  useEffect(() => () => { playing = { key: "ai", run: 0 }; }, []);
  const takes = useTakes();
  const recent = takes.slice(0, 3);

  const go = (message: string, replace = false) => {
    const m = message.trim();
    if (!m) return;
    const take = startTake(m);
    navigate(`/c/${take.id}`, replace);
  };

  // A link elsewhere (the partner page, a shared link) can hand over a take as ?take=… ; start it straight away.
  useEffect(() => {
    const handed = new URLSearchParams(location.search).get("take");
    if (handed) go(handed.slice(0, 500), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="landing cq">
      <section className="hero">
        <div className="wrap">
          <div className="hero-copy">
            <p className="eyebrow hero-eyebrow">Vibe investing <span className="built-on"><img src="/logos/solana-mark.svg" alt="" width={14} height={14} />Built on Solana</span></p>
            <h1>Your idea. <span className="robe">Your next move.</span></h1>
            <p className="lede">Say what you believe. Monktrader turns it into positions across stocks, crypto and prediction markets.</p>
            <TakeBox id="take" onSubmit={go} rotate />
            <SampleChips />
            <p className="fine">Nothing is bought until you answer “Buy as is?”</p>
            {recent.length > 0 && (
              <div className="recent">
                <p className="eyebrow">Pick up where you left off</p>
                <div className="recent-list">
                  {recent.map((t) => (
                    <Link key={t.id} to={t.proposal ? `/take/${t.id}` : `/c/${t.id}`}>
                      <span>
                        <b>{t.title}</b>
                        <small>{t.status === "active" ? `Active · ${t.fund === "real" ? "Real money" : "Practice money"}` : t.proposal ? "Draft basket" : "Conversation"}</small>
                      </span>
                      <span aria-hidden="true">→</span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
          <SampleChat onBuild={go} />
        </div>
      </section>

      <section className="block" id="why" data-group="why">
        <div className="wrap split">
          <div>
            <div className="sec-head" style={{ marginBottom: "1.5rem" }}>
              <p className="eyebrow">I notice a lot</p>
              <h2>You spot it first. Investing in it is the hard part.</h2>
            </div>
            <div className="prose">
              <p>Everyone has things they love and a sense of where the world is going. Often you notice the shift before the experts do.</p>
              <p>But turning that into an investment is hard. Which assets does the idea connect to? Where do you even buy them?</p>
              <p>So most people pick one of two paths: put money into the same index fund as everyone else, or buy whatever the community is hyping without really knowing why. And when the idea turns out right but you never took a position, all you’re left with is <strong>“I told you so.”</strong></p>
            </div>
          </div>
          <div>
            <div className="bubbles">
              <div className="bubble"><p className="eyebrow">AI tutor</p><p>My friends are learning English with AI these days.</p></div>
              <div className="bubble"><p className="eyebrow">Group chat</p><p>Prediction market links keep popping up in our group chat.</p></div>
              <div className="bubble"><p className="eyebrow">Run club</p><p>Everyone I know joined a running crew.</p></div>
            </div>
            <div className="frame ask">
              <h3>So what should I buy?</h3>
              <div className="ask-opts"><span>Stocks?</span><span>Crypto?</span><span>Predictions?</span></div>
              <p className="fine">Hard to pick, so it stays a thought.</p>
            </div>
          </div>
        </div>
      </section>

      <section className="block" id="vibe" data-group="why">
        <div className="wrap split">
          <div>
            <div className="sec-head" style={{ marginBottom: "1.5rem" }}>
              <p className="eyebrow">Vibe investing</p>
              <h2>You bring the idea. AI handles the numbers, research and strategy.</h2>
            </div>
            <div className="prose">
              <p>Intuition matters more than ever. AI now does the analysis for anyone, and exchanges and prediction markets accept orders from other apps. When everyone has the same analysis, the edge is noticing first.</p>
              <p>Tell Monktrader your idea. It researches the people, companies and events behind it, builds the strategy, and finds the venue that fits best by checking fees, liquidity and which assets each one supports.</p>
            </div>
          </div>
          <div className="frame flow" aria-label="Example routing flow">
            <p className="eyebrow">Your idea</p>
            <div className="idea-in">“AI will keep getting better.”</div>
            <div className="ai-node">
              <img src="/brand/monk.png" alt="" width={44} height={40} />
              <b>Monktrader AI</b>
              <div className="tags"><span className="pill pill-ink">Research</span><span className="pill pill-ink">Strategy</span><span className="pill pill-ink">Best rate</span></div>
            </div>
            <p className="eyebrow">Where to trade it · checks fees, liquidity and asset support</p>
            <div className="venues">
              {VENUES.map(([name, kind, picked, logo]) => (
                <div key={name} className={`venue ${picked ? "picked" : ""}`}><span className="venue-name"><Logo src={logo} /><span><b>{name}</b> · {kind}</span></span>{picked && <span className="pill pill-long">Picked</span>}</div>
              ))}
            </div>
            <p className="fine">Example flow. Venues, rates and asset support not verified.</p>
          </div>
        </div>
      </section>

      <section className="block" id="how" data-group="how">
        <div className="wrap">
          <div className="sec-head">
            <p className="eyebrow">How it works</p>
            <h2>From one sentence to a basket</h2>
            <p>You don’t need a ticker or an exchange name. You need an opinion.</p>
          </div>
          <ol className="steps">
            <li className="step"><span className="step-n">01</span><h3>Say it</h3><p>Type the idea as it comes to you. No tickers, no exchange names.</p><span className="quote">“The Fed isn’t done hiking.”</span></li>
            <li className="step"><span className="step-n">02</span><h3>Dig in together</h3><p>See the people, companies and events tied to your idea, with the evidence behind each.</p></li>
            <li className="step"><span className="step-n">03</span><h3>See the basket</h3><p>Every asset shows its direction, amount, the reason it’s there, and where to buy it.</p></li>
            <li className="step"><span className="step-n">04</span><h3>One tap</h3><p>Answer “Buy as is?” once, and orders go out to every venue at the same time.</p></li>
            <li className="step"><span className="step-n">05</span><h3>Keep watch</h3><p>Follow it all as one basket. We’ll tell you when signals say your idea is turning wrong.</p></li>
          </ol>
          <p className="steps-note">Crypto, prediction markets, stocks, even pre-IPO companies can sit inside one idea.</p>
        </div>
      </section>

      <section className="block" id="ideas" data-group="how">
        <div className="wrap">
          <div className="sec-head">
            <p className="eyebrow">Say it your way</p>
            <h2>What if you could just say it?</h2>
            <p>Any thought about the world works. Tap one to start it.</p>
          </div>
          <div className="ideas">
            {SAYINGS.map(({ say, topic, img, query, picks }) => (
              <article key={say} className="idea">
                <div className="idea-photo">
                  <img className="idea-img" src={img} alt="" width={800} height={500} loading="lazy" decoding="async" />
                  <span className="idea-scan" aria-hidden="true" />
                  <span className="idea-search" aria-hidden="true"><i />Searching: {query}…</span>
                  <ul className="idea-picks" aria-label="Sample picks">
                    {picks.map(([t, side], k) => (
                      <li key={t} className={`pill pill-${side}`} style={{ "--k": k } as React.CSSProperties}>{side === "short" ? "↓" : "↑"} {t}</li>
                    ))}
                  </ul>
                  <img className="idea-monk" src="/ideas/monk-search-sm.png" alt="" width={116} height={120} loading="lazy" />
                </div>
                <span className="say">“{say}”</span>
                <p className="eyebrow">{topic}</p>
                <button className="btn btn-line" type="button" onClick={() => go(say)}>Try this take →</button>
              </article>
            ))}
          </div>
          <p className="fine idea-credits">Photos via Wikimedia Commons: The White House (public domain), NASA (public domain), 极客湾Geekerwan (CC BY 3.0), Sikander (CC BY-SA 4.0). Picks are from the demo agent.</p>
        </div>
      </section>

      <section className="block" id="ways" data-group="how">
        <div className="wrap split">
          <div>
            <div className="sec-head" style={{ marginBottom: "1.5rem" }}>
              <p className="eyebrow">One idea. Different ways to act.</p>
              <h2>Predict it, trade it, or protect your cash</h2>
              <p>Monktrader doesn’t stop at buying one stock or one ETF. It follows every path that branches out from your idea.</p>
            </div>
            <ul className="ways">
              <li><b>Follow the ripple</b><span>It looks one step further. If a war might grow, it also looks at the oil price that would move next.</span></li>
              <li><b>Trade both directions</b><span>Go long on what should rise and short on what should fall.</span></li>
              <li><b>Predict the event</b><span>Bet on whether the thing happens at all, not on a price.</span></li>
              <li><b>Hold cash in stablecoins</b><span>Whatever you’re less sure about stays in stablecoins, earning a deposit rate.</span></li>
              <li><b>Make it yours</b><span>Drop a company, change the weights, or flip a side. If you think it won’t happen, take the “No.”</span></li>
            </ul>
          </div>
          <div className="legs-stack" aria-label="Example: one idea split three ways">
            <div className="q-head">“What if Russia escalates the war?”</div>
            <div className="frame legcard">
              <div className="legcard-top"><b className="with-logo"><Logo src="/logos/jupiter.png" />Jupiter Prediction</b><span className="pill pill-yes">Predict</span></div>
              <p className="legcard-text">NATO x Russia military clash by Dec 31, 2026?</p>
              <div className="odds"><span className="track"><i style={{ width: "14%" }} /></span><span className="mono">Yes 14%</span><span className="muted">Dec 6</span></div>
            </div>
            <div className="frame legcard">
              <div className="legcard-top"><b className="with-logo"><Logo src="/logos/phoenix.png" />Phoenix</b><span className="pill pill-long">Long</span></div>
              <p className="legcard-text">WTI crude oil · WTIOIL perp</p>
            </div>
            <div className="frame legcard">
              <div className="legcard-top"><b className="with-logo"><Logo src="/logos/kamino.png" />Kamino</b><span className="pill pill-deposit">Deposit</span></div>
              <p className="legcard-text">Deposit USDC · keep cash stable and earning</p>
            </div>
            <p className="fine">Jupiter Prediction odds as of Dec 6, 2026. Example only. Rates and availability not verified.</p>
          </div>
        </div>
      </section>

      <section className="block" id="compare" data-group="how">
        <div className="wrap">
          <div className="sec-head">
            <p className="eyebrow">One tap and done</p>
            <h2>Doing it yourself vs. doing it on Monktrader</h2>
          </div>
          <div className="compare-wrap">
            <table className="compare">
              <thead><tr><th scope="col" /><th scope="col">On your own</th><th scope="col">On Monktrader</th></tr></thead>
              <tbody>
                <tr><th scope="row">Find</th><td>Search exchanges and prediction markets one by one</td><td>One sentence</td></tr>
                <tr><th scope="row">Prepare</th><td>Sign up at each venue and move money around</td><td>Pick from connected venues</td></tr>
                <tr><th scope="row">Build</th><td>Work out the weights and place order after order</td><td>See it on one screen, tap once</td></tr>
                <tr><th scope="row">Watch</th><td>Open each position separately</td><td>Watch one basket</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="block" id="features" data-group="features">
        <div className="wrap">
          <div className="sec-head">
            <p className="eyebrow">There’s more inside</p>
            <h2>Every feature, one tap away</h2>
          </div>
          <ul className="tiles">
            {FEATURES.map((f) => (
              <li key={f.tag} className="tile">
                <div className="tile-art" style={{ background: f.color }}>
                  <svg viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">{f.art}</svg>
                </div>
                <div className="tile-body"><p className="eyebrow">{f.tag}</p><h3>{f.title}</h3><p>{f.body}</p></div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="block" id="practice" data-group="features">
        <div className="wrap split">
          <div>
            <div className="sec-head" style={{ marginBottom: "1.5rem" }}>
              <p className="eyebrow">Practice first. Real money asks first.</p>
              <h2>Your call, on the record</h2>
              <p>Practice with virtual money on real market prices. Every idea you back is saved as a timestamped card, so when you turn out right you have proof.</p>
            </div>
            <ul className="ways">
              <li><b>Real prices, virtual money</b><span>Practice mode follows the live market, so you see how your idea would really have done.</span></li>
              <li><b>We ask every time</b><span>With real money, nothing goes out until you answer “Buy as is?”</span></li>
              <li><b>Your wallet, your assets</b><span>Sign in with Privy and fund with USDC. What you buy stays in your wallet.</span></li>
            </ul>
          </div>
          <div className="frame receipt" aria-label="Example call receipt">
            <div className="receipt-head">
              <div><p className="eyebrow">My call · Nov 25, 2026</p><h3>AI will keep getting better.</h3></div>
              <span className="stamp">Called it</span>
            </div>
            <div className="receipt-top">
              <small>Practice amount</small>
              <span className="big mono">$100.00</span>
              <small>Virtual money · 2 long, 1 short, 1 prediction</small>
            </div>
            <div>
              {RECEIPT.map(([name, ticker, side, label]) => (
                <div key={name} className="row"><span className="with-logo"><Logo src={LOGO[name]} /><span>{name} <span className="muted mono ticker">{ticker}</span></span></span><span className={`pill pill-${side}`}>{label}</span></div>
              ))}
            </div>
            <p className="fine">Sample card. Not a real user or result.</p>
          </div>
        </div>
      </section>

      <section className="block" id="faq" data-group="faq">
        <div className="wrap">
          <div className="sec-head"><p className="eyebrow">FAQ</p><h2>Questions people ask</h2></div>
          <div className="faq">
            {FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
          </div>
        </div>
      </section>

      <section className="block closing">
        <div className="wrap">
          <img className="monk-big" src="/brand/monk.png" alt="The Monktrader monk" width={150} height={134} />
          <div className="stack">
            <p>For a hundred years, investing meant picking assets. Now it means backing ideas.</p>
            <h2>One good idea is enough. What’s your vibe?</h2>
            <TakeBox id="take-2" onSubmit={go} />
          </div>
        </div>
      </section>

      <footer>
        <div className="wrap">
          <div className="foot-top">
            <img src="/brand/logo.png" alt="monktrader" width={121} height={22} />
            <nav aria-label="Footer">
              <a href="#why" onClick={jump("why")}>Why Monktrader</a>
              <a href="#how" onClick={jump("how")}>How it works</a>
              <a href="#features" onClick={jump("features")}>Features</a>
              <a href="#faq" onClick={jump("faq")}>FAQ</a>
              <a href="/partners">For partners</a>
              <a href="#terms">Terms</a>
              <a href="#privacy">Privacy</a>
            </nav>
          </div>
          <p className="disclaimer">Monktrader is not a registered investment adviser, and nothing on this site is investment advice. Screens and baskets shown are samples. Venues, rates, asset support and availability are not verified, and venues named are not necessarily partners. Practice mode uses virtual money. Real trading involves risk, including loss of principal, may involve leverage, and may not be available in every country. Past performance does not predict future results.</p>
          <p className="disclaimer">© 2026 Monktrader</p>
        </div>
      </footer>
    </div>
  );
}

const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Scrolls to a section of Home without touching the URL (the app's router owns it). */
const jump = (id: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  document.getElementById(id)?.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth" });
};

const PLACEHOLDERS = ["What do you think will happen?", "AI will keep getting better", "The Fed isn’t done hiking", "Humanoid robots by 2030"];

/**
 * The take box. With `rotate`, the placeholder cycles through example takes (index 0 is the prompt, the rest are
 * examples), and Tab in the empty box fills in the example being shown. Once there's text, Tab moves on as usual.
 */
function TakeBox({ id, onSubmit, rotate }: { id: string; onSubmit: (text: string) => void; rotate?: boolean }) {
  const [text, setText] = useState("");
  const [ph, setPh] = useState(0);
  const [focused, setFocused] = useState(false);
  // A "Try" chip (or Replay) puts its sentence in the box too, so "Build my basket" starts that take.
  const { key, run } = usePlaying();
  useEffect(() => {
    if (rotate && run > 0) setText(SAMPLES[key].say);
  }, [rotate, key, run]);
  useEffect(() => {
    if (!rotate || focused || text || reduceMotion()) return;
    const t = setInterval(() => setPh((i) => (i + 1) % PLACEHOLDERS.length), 3200);
    return () => clearInterval(t);
  }, [rotate, focused, text]);
  const example = rotate && ph > 0 && !text ? PLACEHOLDERS[ph] : null;
  return (
    <form className="take-form" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onSubmit(text); else document.getElementById(id)?.focus(); }}>
      <label className="take-field" htmlFor={id}>
        <input
          id={id}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => { setFocused(true); if (rotate && ph === 0) setPh(1); }}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === "Tab" && !e.shiftKey && example) {
              e.preventDefault();
              setText(example);
            }
          }}
          placeholder={PLACEHOLDERS[ph]}
          aria-label="Your take"
          aria-describedby={example ? `${id}-tab` : undefined}
        />
        {example && focused && <kbd className="tab-hint" id={`${id}-tab`} aria-label="Press Tab to use this example">Tab</kbd>}
        <button className="btn btn-ink" type="submit">Build my basket</button>
      </label>
    </form>
  );
}

/* ---- Sample conversation: the chips pick one, the frame on the right plays it ---- */

type Side = "long" | "short" | "yes" | "no" | "deposit";
type Sample = { say: string; reply: string; answer?: string; title: string; legs: [string, string, Side, number, string][]; note: string };
type SampleKey = "ai" | "russia" | "jensen" | "fed";

// Every sample mixes the three ways to act: a Jupiter Prediction market, a long or short on a Phoenix perp, and USDC
// on Kamino or Jupiter Lend. Tickers are Phoenix's active markets and odds are Jupiter's ask, both read on Dec 6, 2026.
const SAMPLES: Record<SampleKey, Sample> = {
  ai: {
    say: "AI will keep getting better. What do you recommend?",
    reply: "Here’s my take. Better models need more memory chips, and Anthropic itself now trades. Software that charges per seat is exposed to AI agents. I’d also bet the boom doesn’t pop this year.",
    title: "Here’s my take.",
    legs: [
      ["Anthropic", "ANT · Phoenix perp", "long", 25, "Makes Claude. Better models, more customers."],
      ["SK hynix", "SKHY · Phoenix perp", "long", 20, "Every new model needs more high-bandwidth memory."],
      ["Salesforce", "CRM · Phoenix perp", "short", 20, "AI agents do the work its per-seat software charges for."],
      ["AI bubble bursts by Dec 31?", "Jupiter Prediction · No 72%", "no", 15, "Bets the boom holds through year-end."],
      ["Cash", "USDC · Kamino deposit", "deposit", 20, "Kept stable and earning while you watch."],
    ],
    note: "Sample. Phoenix markets and Jupiter Prediction odds as of Dec 6, 2026. Example weights. Rates and availability not verified.",
  },
  russia: {
    say: "What if Russia escalates the war?",
    reply: "One idea, three ways to act: predict the clash itself, trade the oil and gold that would move next, and keep the rest of your cash stable.",
    title: "One idea. Different ways to act.",
    legs: [
      ["NATO x Russia clash", "Jupiter Prediction · Dec 31 · Yes 14%", "yes", 25, "Bets on the event itself, not a price."],
      ["WTI crude oil", "WTIOIL · Phoenix perp", "long", 30, "Oil is usually the next thing to move when a war widens."],
      ["Gold", "GOLD · Phoenix perp", "long", 15, "Money tends to move into gold when conflict risk rises."],
      ["Cash", "USDC · Kamino deposit", "deposit", 30, "Keeps the rest stable and earning."],
    ],
    note: "Sample. Phoenix markets and Jupiter Prediction odds as of Dec 6, 2026. Example weights. Rates and availability not verified.",
  },
  jensen: {
    say: "Nvidia bounces back now that Jensen is back",
    reply: "Jensen Huang resigned as CEO on Nov 12, and the board reinstated him on Nov 23. Government inquiries are still open, so the story may not be over. I’d go long, bet that he stays, and hold a cash cushion.",
    title: "Jensen’s comeback",
    legs: [
      ["NVIDIA", "NVDA · Phoenix perp", "long", 50, "Rebound bet on the company."],
      ["Jensen out again by Mar 31?", "Jupiter Prediction · No 67%", "no", 20, "Bets that he stays in the job."],
      ["Cash", "USDC · Jupiter Lend deposit", "deposit", 30, "Cushion while inquiries continue."],
    ],
    note: "Sample. Phoenix markets and Jupiter Prediction odds as of Dec 6, 2026. Example weights. Rates and availability not verified.",
  },
  fed: {
    say: "The Fed hikes again in January",
    reply: "A December hike is nearly priced in, so January is the open question. Jupiter puts it at about 54%. I’d bet on the decision and short long-term Treasuries, which usually fall when rates rise. Add the dollar against the yen too?",
    answer: "Add it",
    title: "One more hike",
    legs: [
      ["Fed hikes in January", "Jupiter Prediction · Jan 27 · Yes 54%", "yes", 25, "Bets on the decision itself, not a price."],
      ["Long-term Treasuries", "TLT · Phoenix perp", "short", 25, "Long bonds usually fall when rates rise."],
      ["US dollar vs. yen", "USDJPY · Phoenix perp", "long", 15, "A wider rate gap tends to lift the dollar."],
      ["Cash", "USDC · Jupiter Lend deposit", "deposit", 35, "Most of it stays stable and earning while you wait."],
    ],
    note: "Sample. Phoenix markets and Jupiter Prediction odds as of Dec 6, 2026. Example weights. Rates and availability not verified.",
  },
};
const CHIPS: [SampleKey, string][] = [["ai", "AI keeps getting better"], ["russia", "Russia escalates the war"], ["jensen", "Jensen’s back at Nvidia"], ["fed", "The Fed hikes again"]];
const COLORS = ["var(--b1)", "var(--b2)", "var(--b3)", "var(--b4)", "var(--b5)"];

/** Logos for the names in the samples, the venue list and the receipt (files in /public/logos; the asset icons are
 *  Phoenix's own). Prediction legs show the Jupiter mark. Anything not listed keeps its colour dot. */
const JUP = "/logos/jupiter.png";
const LOGO: Record<string, string> = {
  Anthropic: "/logos/anthropic.svg", "SK hynix": "/logos/skhynix.svg", Salesforce: "/logos/salesforce.svg", NVIDIA: "/logos/nvidia.svg",
  "WTI crude oil": "/logos/wti.svg", Gold: "/logos/gold.svg", "Long-term Treasuries": "/logos/tlt.svg", "US dollar vs. yen": "/logos/usdjpy.svg",
  "AI bubble bursts by Dec 31?": JUP, "NATO x Russia clash": JUP, "Jensen out again by Mar 31?": JUP, "Fed hikes in January": JUP,
  Cash: "/logos/usdc.png",
};

/** A round logo. `ring` draws the leg's colour around it, so the logo still points to its slice of the bar. */
function Logo({ src, ring }: { src?: string; ring?: string }) {
  if (!src) return null;
  const style = ring ? ({ "--ring": ring } as React.CSSProperties) : undefined;
  return <img className={`logo ${ring ? "ringed" : ""}`} src={src} alt="" width={20} height={20} loading="lazy" style={style} />;
}

// The chips sit in the hero copy and the frame in the other column, so they share the playing sample through here.
let playing: { key: SampleKey; run: number } = { key: "ai", run: 0 };
const chipListeners = new Set<() => void>();
function play(key: SampleKey) {
  playing = { key, run: playing.run + 1 };
  chipListeners.forEach((l) => l());
}
function usePlaying() {
  const [p, setP] = useState(playing);
  useEffect(() => {
    const on = () => setP(playing);
    chipListeners.add(on);
    return () => void chipListeners.delete(on);
  }, []);
  return p;
}

function SampleChips() {
  const { key } = usePlaying();
  return (
    <div className="chips" role="group" aria-label="Sample conversations">
      <span>Try</span>
      {CHIPS.map(([k, label]) => (
        <button key={k} className="chip" type="button" aria-pressed={k === key} onClick={() => play(k)}>{label}</button>
      ))}
    </div>
  );
}

type Line = { kind: "user" | "ai" | "think" | "basket"; text?: string };

function SampleChat({ onBuild }: { onBuild: (text: string) => void }) {
  const { key, run } = usePlaying();
  const s = SAMPLES[key];
  const [lines, setLines] = useState<Line[]>([]);

  useEffect(() => {
    const user: Line = { kind: "user", text: s.say };
    const ai: Line = { kind: "ai", text: s.reply };
    const answer: Line[] = s.answer ? [{ kind: "user", text: s.answer }] : [];
    const full: Line[] = [user, ai, ...answer, { kind: "basket" }];
    // The first sample is shown whole; one picked from the chips plays out like a conversation.
    if (run === 0 || reduceMotion()) { setLines(full); return; }
    const think: Line = { kind: "think" };
    const frames: [number, Line[]][] = [
      [0, [user]],
      [450, [user, think]],
      [1350, [user, ai]],
      ...(s.answer ? ([[2150, [user, ai, ...answer]]] as [number, Line[]][]) : []),
      [s.answer ? 2600 : 2150, [user, ai, ...answer, think]],
      [s.answer ? 3300 : 2850, full],
    ];
    const timers = frames.map(([ms, l]) => setTimeout(() => setLines(l), ms));
    return () => timers.forEach(clearTimeout);
  }, [key, run, s]);

  const counts = { long: 0, short: 0, yes: 0, no: 0, deposit: 0 };
  s.legs.forEach((l) => counts[l[2]]++);
  const summary = [
    counts.short && `${counts.short} short`,
    counts.yes + counts.no && `${counts.yes + counts.no} prediction`,
    counts.long && `${counts.long} long`,
    counts.deposit && `${counts.deposit} deposit`,
  ].filter(Boolean).join(", ");
  const color = (side: Side, k: number) => (side === "deposit" ? "var(--cash)" : COLORS[k % COLORS.length]);

  return (
    <div className="demo-stage">
      <img className="monk" src="/brand/monk.png" alt="" width={118} height={106} />
      <div className="demo frame" aria-live="polite">
        <div className="demo-bar"><img src="/brand/logo.png" alt="monktrader" width={99} height={18} /><span className="pill pill-soft">Sample</span></div>
        <div className="demo-body">
          {lines.map((line, i) => {
            if (line.kind === "user") return <div key={i} className="msg-user fade-in">{line.text}</div>;
            if (line.kind === "think") return <div key={i} className="msg-ai fade-in"><img src="/brand/mark.png" alt="" width={28} height={25} /><span className="thinking" aria-label="Thinking"><i /><i /><i /></span></div>;
            if (line.kind === "ai") return <div key={i} className="msg-ai fade-in"><img src="/brand/mark.png" alt="" width={28} height={25} /><p>{line.text}</p></div>;
            return (
              <div key={i} className="basket fade-in">
                <div><h3>{s.title}</h3><p className="fine" style={{ marginTop: ".25rem" }}>{summary} · $100 practice</p></div>
                <div className="bar">{s.legs.map((l, k) => <i key={k} style={{ flexGrow: l[3], background: color(l[2], k) }} />)}</div>
                <div>
                  {s.legs.map((l, k) => (
                    <div key={k} className="leg">
                      <span className="leg-name">
                        <span className="leg-mark">
                          {LOGO[l[0]]
                            ? <Logo src={LOGO[l[0]]} ring={color(l[2], k)} />
                            : <span className="dot" style={{ background: color(l[2], k) }} />}
                        </span>
                        {l[0]}
                      </span>
                      <span className="leg-side"><span className="mono">{l[3]}%</span><span className={`pill pill-${l[2]}`}>{l[2]}</span></span>
                      <span className="leg-meta"><span className="mono">{l[1]}</span><br />{l[4]}</span>
                    </div>
                  ))}
                </div>
                <div className="basket-foot">
                  <button className="btn btn-ink" type="button" onClick={() => onBuild(s.say)}>Build this take</button>
                  <button className="btn btn-line" type="button" onClick={() => play(key)}>Replay</button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <p className="fine demo-note">{s.note}</p>
    </div>
  );
}

/* ---- Static content ---- */

const VENUES: [string, string, boolean, string][] = [
  ["Phoenix", "Perp DEX", true, "/logos/phoenix.png"], ["Pacifica", "Perp DEX", false, "/logos/pacifica.png"],
  ["Jupiter", "Swap aggregator", false, "/logos/jupiter.png"], ["Raydium", "Spot DEX", false, "/logos/raydium.png"],
  ["Jupiter Lend", "Stablecoin savings", false, "/logos/jupiter.png"], ["Kamino", "Stablecoin savings", false, "/logos/kamino.png"],
];

/* Each idea card has a photo the monk searches. On hover a scan passes over it and the picks from the demo agent's
   basket for that idea (lib/agent.ts) come up as chips. Photo credits are in the fine print under the cards. */
const SAYINGS: { say: string; topic: string; img: string; query: string; picks: [string, Side][] }[] = [
  { say: "Trump’s party lost the midterms. Which assets move?", topic: "Politics", img: "/ideas/politics.jpg", query: "midterms",
    picks: [["TRUMP", "short"], ["GOLD", "long"], ["TLT", "long"]] },
  { say: "Which companies get hurt as AI improves?", topic: "AI", img: "/ideas/ai.jpg", query: "AI agents",
    picks: [["CRM", "short"], ["IBM", "short"], ["NVDA", "long"]] },
  { say: "Oil hits a record if Hormuz doesn’t reopen.", topic: "Energy", img: "/ideas/energy.jpg", query: "Strait of Hormuz",
    picks: [["WTI", "long"], ["GOLD", "long"]] },
  { say: "If humanoid robots go mainstream by 2030, what should I buy?", topic: "Robotics", img: "/ideas/robotics.jpg", query: "humanoid robots",
    picks: [["TSLA", "long"], ["NVDA", "long"]] },
];

const FEATURES: { tag: string; title: string; body: string; color: string; art: React.ReactNode }[] = [
  { tag: "Practice", title: "Practice first", body: "Try a basket with virtual money before using real funds.", color: "var(--t1)",
    art: <><circle cx="32" cy="32" r="22" /><path d="M38 24c-1.5-2-4-3-6.5-3-4 0-6.5 2-6.5 5s3 4.5 7 5.5 7 2.5 7 5.5-3 5-7 5c-3 0-5.5-1-7-3M32 17v30" /></> },
  { tag: "Receipt", title: "“I told you” receipt", body: "Your call is saved with a timestamp. Share it with one link.", color: "var(--t2)",
    art: <><path d="M18 10h28v44l-5-3-4 3-5-3-5 3-4-3-5 3z" /><path d="M24 22h16M24 30h16M24 38h9" /><circle cx="44" cy="44" r="7" /></> },
  { tag: "Social", title: "See friends’ ideas", body: "See what friends believe and how they positioned it.", color: "var(--t3)",
    art: <><circle cx="20" cy="40" r="7" /><circle cx="32" cy="44" r="7" /><circle cx="44" cy="40" r="7" /><path d="M14 12h36v14H30l-6 5v-5H14z" /></> },
  { tag: "Copy", title: "Copy in one tap", body: "Like a friend’s basket? Copy it as is, or tweak it first.", color: "var(--t4)",
    art: <><rect x="14" y="18" width="26" height="32" rx="3" /><path d="M24 18v-4a2 2 0 0 1 2-2h22a2 2 0 0 1 2 2v28a2 2 0 0 1-2 2h-8" /></> },
  { tag: "Track", title: "Track it together", body: "Follow the whole basket on one screen after you buy.", color: "var(--t5)",
    art: <><rect x="10" y="14" width="44" height="36" rx="3" /><path d="M16 42l10-10 7 6 13-14" /><circle cx="46" cy="24" r="2.5" fill="currentColor" /></> },
  { tag: "Edit", title: "Make it yours", body: "Drop a pick, change weights, or flip the direction.", color: "var(--t6)",
    art: <><path d="M12 20h40M12 32h40M12 44h40" /><circle cx="24" cy="20" r="4" fill="currentColor" /><circle cx="40" cy="32" r="4" fill="currentColor" /><circle cx="30" cy="44" r="4" fill="currentColor" /></> },
];

const RECEIPT: [string, string, Side, string][] = [
  ["Anthropic", "ANT", "long", "Long"], ["SK hynix", "SKHY", "long", "Long"],
  ["Salesforce", "CRM", "short", "Short"], ["AI bubble bursts by Dec 31?", "Jupiter", "no", "No"],
];

const FAQ: [string, string][] = [
  ["Do I need to know how to invest?", "No. You don’t need credentials, Wall Street connections or a big starting balance. You don’t even need to know what a derivative is or what a ticker means. Describe what you believe, and Monktrader asks if anything is unclear."],
  ["What can I trade?", "Crypto, stocks as tokenized shares and perps, commodities like oil and gold, prediction markets, and stablecoin deposits. One idea can mix them in a single basket."],
  ["What’s a basket?", "All the positions that come out of one idea, shown together: what to buy or sell, how much, why, and where. You watch it as one thing instead of a dozen separate positions."],
  ["Can I bet against something?", "Yes. If you think something will fall, the basket can short it. If you think an event won’t happen, it can take “No” on a prediction market."],
  ["Will anything be bought without me knowing?", "No. With real money, Monktrader asks “Buy as is?” every time, and no order goes out until you answer."],
];
