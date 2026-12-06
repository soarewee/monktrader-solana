import { AGENT_URL, backend, call } from "./api";
import type {
  AssetClass,
  Basket,
  DroppedLink,
  EditOp,
  Intent,
  Product,
  Proposal,
  ProposedLeg,
  QuoteView,
  Rail,
  Side,
  TakeState,
  TakeTurn,
} from "./types";

/**
 * The agent API (apps/agent/README.md, "API for the web app"). The server keeps no conversation:
 * the client holds `state` and the proposal and sends them back.
 */
export interface AgentClient {
  readonly demo: boolean;
  turn(message: string, state?: TakeState): Promise<TakeTurn>;
  edit(proposal: Proposal, op: EditOp): Promise<Proposal>;
  quote(proposal: Proposal, token: string, user?: string): Promise<QuoteView>;
}

/** Smallest order per rail: Pacifica's minimum is $10 and Phoenix rounds down to whole lots, hence $10.5 for perps. */
export const VENUE_MIN_USD: Record<Rail, number> = { perp: 10.5, prediction: 5, spot: 1, earn: 1, lp: 1, loop: 1 };
export const MAX_NOTIONAL_USD = 1000;
/** Practice money moves no funds, so a practice take can be far larger. */
export const MAX_PAPER_NOTIONAL_USD = 100_000;
export const maxNotionalUsd = (fund: "practice" | "real"): number => (fund === "real" ? MAX_NOTIONAL_USD : MAX_PAPER_NOTIONAL_USD);
const capText = (cap: number) => "$" + cap.toLocaleString("en-US");

// --- the real agent -------------------------------------------------------------------------------

const realAgent: AgentClient = {
  demo: false,
  async turn(message, state) {
    return call<TakeTurn>(AGENT_URL, "/v1/takes", null, { message, state });
  },
  async edit(proposal, op) {
    const r = await call<{ proposal: Proposal }>(AGENT_URL, "/v1/takes/edit", null, { proposal, op });
    return r.proposal;
  },
  async quote(proposal, token, user) {
    const r = await call<any>(AGENT_URL, "/v1/takes/quote", token, { proposal, user });
    return {
      basket: r.proposal?.basket,
      warnings: r.warnings ?? [],
      totals: r.totals ?? { notionalUsd: proposal.basket.notionalUsd, feeUsd: 0 },
      legs: (r.legs ?? []).map((q: any) => ({
        legId: q.leg.id,
        quote: q.quote,
        error: q.error,
        sponsored: q.sponsored
          ? { sponsored: true, advertiser: q.sponsored.advertiser, disclosure: q.sponsored.disclosure, userPaybackUsd: q.sponsored.userPaybackUsd }
          : undefined,
      })),
    };
  },
};

/** Quotes straight from the finance backend, for the demo agent (no sponsored slot there). */
export async function quoteFromBackend(basket: Basket, token: string): Promise<QuoteView> {
  const r = await backend<any>(token, "/v1/baskets/quote", basket);
  return { legs: r.legs ?? [], warnings: r.warnings ?? [], totals: r.totals ?? { notionalUsd: basket.notionalUsd, feeUsd: 0 } };
}

// --- the demo agent -------------------------------------------------------------------------------
// Used when VITE_AGENT_URL is empty. The reasoning is scripted per theme, but every product comes from the
// backend's live catalog and every prediction market from its live candidates, so the basket really quotes and
// fills on paper. Names a venue doesn't list are dropped with the same reasons the real agent gives.

interface ScriptLink {
  entity: string;
  ticker: string;
  /** The catalog's kind: `macro` is a currency pair, `cash` is USDC savings (Jupiter Lend or Kamino). */
  kind: "company" | "token" | "commodity" | "macro" | "cash";
  side: Side;
  why: string;
  path: string[];
  wiki: string;
}

interface Script {
  match: RegExp;
  theme: string;
  stance: Intent["stance"];
  links: ScriptLink[];
  /** Searched live; the first executable market whose `outcome` price is between 3¢ and 97¢ (and whose title matches
   *  `title`, when given) is used. */
  prediction?: { q: string; title?: RegExp; outcome: "yes" | "no"; why: string };
}

const wiki = (page: string) => `https://en.wikipedia.org/wiki/${page}`;

/** USDC savings. The router picks the better rate of Jupiter Lend and Kamino. */
const cash = (why: string, path: string[] = ["The rest of the money", "stays in", "USDC savings"]): ScriptLink =>
  ({ entity: "Cash", ticker: "USDC", kind: "cash", side: "long", why, path, wiki: "USDC_(cryptocurrency)" });

// Every script mixes the three ways to act: a long or short on a name Phoenix lists, a Jupiter Prediction market, and
// USDC savings. The first script whose `match` fits is used, so narrower themes come before broader ones (AI losers
// before AI, rate cuts before the Fed in general).
const SCRIPTS: Script[] = [
  {
    match: /(hurt|lose|loser|threat|replac|disrupt|피해|손해|타격).*(\bai\b|인공지능)|(\bai\b|인공지능).*(hurt|lose|loser|threat|replac|disrupt|피해|손해|타격)/i,
    theme: "Companies AI hurts",
    stance: "mixed",
    links: [
      { entity: "Salesforce", ticker: "CRM", kind: "company", side: "short", why: "Charges per seat for sales and support software. If AI agents do that work, companies need fewer seats.", path: ["AI agents", "replace", "per-seat software"], wiki: "Salesforce" },
      { entity: "IBM", ticker: "IBM", kind: "company", side: "short", why: "Much of its revenue is consulting and IT services, the kind of work AI agents now take on.", path: ["AI agents", "take on", "IT services"], wiki: "IBM" },
      { entity: "NVIDIA", ticker: "NVDA", kind: "company", side: "long", why: "The other side of the same idea: better AI needs more chips. It also cushions the basket if AI stocks rally.", path: ["AI improves", "runs on", "NVIDIA GPUs"], wiki: "Nvidia" },
      cash("Kept stable and earning while the shift plays out."),
    ],
    prediction: { q: "AI bubble", title: /AI bubble burst/i, outcome: "no", why: "Bets the AI boom holds, which is what squeezes these companies." },
  },
  {
    match: /\bai\b|artificial intel|llm|chatgpt|anthropic|claude|인공지능/i,
    theme: "AI will keep getting better",
    stance: "mixed",
    links: [
      { entity: "Anthropic", ticker: "ANT", kind: "company", side: "long", why: "Makes Claude. Better models bring more business customers.", path: ["AI keeps improving", "built by", "Anthropic"], wiki: "Anthropic" },
      { entity: "SK hynix", ticker: "SKHY", kind: "company", side: "long", why: "Every new model needs more of its high-bandwidth memory.", path: ["AI keeps improving", "needs", "high-bandwidth memory"], wiki: "SK_Hynix" },
      { entity: "Salesforce", ticker: "CRM", kind: "company", side: "short", why: "AI agents do the work its per-seat software charges for.", path: ["AI agents", "replace", "per-seat software"], wiki: "Salesforce" },
      cash("Kept stable and earning while you watch."),
    ],
    prediction: { q: "AI bubble", title: /AI bubble burst/i, outcome: "no", why: "Bets the boom doesn't pop this year." },
  },
  {
    match: /hormuz|\boil\b|crude|유가|원유|석유|호르무즈/i,
    theme: "Oil hits a record if Hormuz doesn't reopen",
    stance: "long",
    links: [
      { entity: "WTI crude oil", ticker: "WTI", kind: "commodity", side: "long", why: "A fifth of the world's oil passes through the Strait of Hormuz, so a long closure squeezes supply.", path: ["Hormuz stays shut", "cuts", "oil supply"], wiki: "Strait_of_Hormuz" },
      { entity: "Gold", ticker: "GOLD", kind: "commodity", side: "long", why: "Money tends to move into gold when conflict risk rises.", path: ["Conflict risk", "lifts demand for", "gold"], wiki: "Gold_as_an_investment" },
      cash("Keeps the rest stable and earning."),
    ],
    prediction: { q: "Crude Oil all time high", title: /2027/, outcome: "yes", why: "Bets on the record itself, not just a higher price." },
  },
  {
    match: /russia|ukraine|nato|\bwar\b|escalat|전쟁|러시아/i,
    theme: "Russia escalates the war",
    stance: "long",
    links: [
      { entity: "WTI crude oil", ticker: "WTI", kind: "commodity", side: "long", why: "Oil is usually the next thing to move when a war widens.", path: ["War widens", "disrupts", "oil supply"], wiki: "Price_of_oil" },
      { entity: "Gold", ticker: "GOLD", kind: "commodity", side: "long", why: "Money tends to move into gold when conflict risk rises.", path: ["Conflict risk", "lifts demand for", "gold"], wiki: "Gold_as_an_investment" },
      cash("Keeps the rest stable and earning."),
    ],
    prediction: { q: "Russia NATO", title: /NATO x Russia/i, outcome: "yes", why: "Bets on the escalation itself instead of a price." },
  },
  {
    match: /elon|musk|tesla|spacex|일론|머스크/i,
    theme: "Betting on Elon Musk",
    stance: "long",
    links: [
      { entity: "Tesla", ticker: "TSLA", kind: "company", side: "long", why: "Musk is CEO, and the stock trades on his plans.", path: ["Elon Musk", "CEO of", "Tesla"], wiki: "Tesla,_Inc." },
      { entity: "SpaceX", ticker: "SPCX", kind: "company", side: "long", why: "His rocket and Starlink company, which also owns xAI since February 2026.", path: ["Elon Musk", "CEO of", "SpaceX"], wiki: "SpaceX" },
      { entity: "Dogecoin", ticker: "DOGE", kind: "token", side: "long", why: "His favorite memecoin; it tends to move on his posts.", path: ["Elon Musk", "promotes", "Dogecoin"], wiki: "Dogecoin" },
      cash("Kept stable while you watch."),
    ],
    prediction: { q: "Tesla SpaceX merger", title: /June 30, 2027/, outcome: "yes", why: "Bets on him folding his companies together." },
  },
  {
    match: /nvidia|nvda|jensen|엔비디아|젠슨/i,
    theme: "Nvidia bounces back now that Jensen is back",
    stance: "long",
    links: [
      { entity: "NVIDIA", ticker: "NVDA", kind: "company", side: "long", why: "The direct way to back the rebound.", path: ["Jensen returns", "leads", "NVIDIA"], wiki: "Nvidia" },
      { entity: "TSMC", ticker: "TSM", kind: "company", side: "long", why: "Manufactures Nvidia's chips, so it grows with Nvidia's orders.", path: ["NVIDIA", "chips made by", "TSMC"], wiki: "TSMC" },
      cash("A cushion while government inquiries continue."),
    ],
    prediction: { q: "Jensen Huang out as NVIDIA CEO again", title: /March 31, 2027/, outcome: "no", why: "Bets that he stays in the job." },
  },
  {
    match: /bitcoin|\bbtc\b|crypto|비트코인|코인/i,
    theme: "Bitcoin keeps climbing",
    stance: "long",
    links: [
      { entity: "Bitcoin", ticker: "BTC", kind: "token", side: "long", why: "The direct way to back the idea.", path: ["Bitcoin", "is", "BTC"], wiki: "Bitcoin" },
      { entity: "Coinbase", ticker: "COIN", kind: "company", side: "long", why: "Earns more when crypto trading picks up.", path: ["Crypto trading", "runs through", "Coinbase"], wiki: "Coinbase" },
      { entity: "Strategy", ticker: "MSTR", kind: "company", side: "long", why: "Holds bitcoin on its balance sheet, so it moves with the price.", path: ["Bitcoin", "held by", "Strategy"], wiki: "Strategy_Inc." },
      cash("Kept stable in case the climb takes a while."),
    ],
    prediction: { q: "When will Bitcoin hit", title: /December 31, 2027/, outcome: "yes", why: "Bets on a price level directly." },
  },
  {
    match: /rate cuts?|cut(ting|s)? rates|금리 ?인하/i,
    theme: "The Fed starts cutting rates",
    stance: "long",
    links: [
      { entity: "Long-term Treasuries", ticker: "TLT", kind: "company", side: "long", why: "Bond prices rise when rates fall, and long bonds move the most.", path: ["Rate cuts", "lift", "bond prices"], wiki: "United_States_Treasury_security" },
      { entity: "Gold", ticker: "GOLD", kind: "commodity", side: "long", why: "Lower rates make gold, which pays no interest, more attractive.", path: ["Rate cuts", "lift", "gold"], wiki: "Gold_as_an_investment" },
      { entity: "Bitcoin", ticker: "BTC", kind: "token", side: "long", why: "Cheaper money has tended to lift crypto.", path: ["Rate cuts", "lift", "risk assets"], wiki: "Bitcoin" },
      cash("Kept stable while you wait for the decision."),
    ],
    prediction: { q: "Fed Decision in January", title: /25 bps decrease/i, outcome: "yes", why: "Bets on the cut itself." },
  },
  {
    match: /\bfed\b|interest rate|rate hike|hikes? rates|금리|연준/i,
    theme: "The Fed hikes again in January",
    stance: "mixed",
    links: [
      { entity: "Long-term Treasuries", ticker: "TLT", kind: "company", side: "short", why: "Long bonds usually fall when rates rise.", path: ["Rate hike", "pushes down", "bond prices"], wiki: "United_States_Treasury_security" },
      { entity: "US dollar vs. yen", ticker: "USDJPY", kind: "macro", side: "long", why: "A wider rate gap with Japan tends to lift the dollar.", path: ["US rates rise", "widen the gap with", "Japan"], wiki: "Carry_(investment)" },
      cash("Most of it stays stable and earning while you wait."),
    ],
    prediction: { q: "Fed Decision in January", title: /25 bps increase/i, outcome: "yes", why: "Bets on the decision itself, not a price." },
  },
  {
    match: /midterm|trump|republican|democrat|congress|중간선거|트럼프|공화당|민주당/i,
    theme: "Trump's party lost the midterms",
    stance: "mixed",
    links: [
      { entity: "TRUMP memecoin", ticker: "TRUMP", kind: "token", side: "short", why: "Trades on Trump's political standing, so a loss for his party tends to weigh on it.", path: ["Midterm loss", "weakens", "Trump's brand"], wiki: "$Trump" },
      { entity: "Gold", ticker: "GOLD", kind: "commodity", side: "long", why: "A divided government means policy fights and gridlock, and money tends to move into gold when policy is uncertain.", path: ["Divided Congress", "raises", "policy uncertainty"], wiki: "Gold_as_an_investment" },
      { entity: "Long-term US Treasuries", ticker: "TLT", kind: "company", side: "long", why: "Gridlock makes big new tax cuts and spending less likely, which can hold long-term yields down and lift bond prices.", path: ["Gridlock", "limits", "new deficit spending"], wiki: "United_States_Treasury_security" },
      cash("Kept stable while Washington sorts itself out."),
    ],
    prediction: { q: "Which party wins 2028 US Presidential Election", title: /Democrat/i, outcome: "yes", why: "Bets on the swing carrying on to the next presidential race." },
  },
  {
    match: /humanoid|robot|optimus|휴머노이드|로봇/i,
    theme: "Humanoid robots go mainstream by 2030",
    stance: "long",
    links: [
      { entity: "Tesla", ticker: "TSLA", kind: "company", side: "long", why: "Is building the Optimus humanoid robot and plans to make it at scale.", path: ["Humanoid robots", "built by", "Tesla (Optimus)"], wiki: "Optimus_(robot)" },
      { entity: "NVIDIA", ticker: "NVDA", kind: "company", side: "long", why: "Sells the chips and software that robot makers train and run their robots on.", path: ["Humanoid robots", "run on", "NVIDIA chips"], wiki: "Nvidia" },
      cash("2030 is a long way off, so part of it stays stable."),
    ],
  },
  {
    match: /\bbald\b|founder|대머리|창업자/i,
    theme: "Bald founders",
    stance: "long",
    links: [
      { entity: "Amazon", ticker: "AMZN", kind: "company", side: "long", why: "Jeff Bezos founded it. A haircut says little about returns, so this is a fun basket, not a thesis.", path: ["Bald founder", "Jeff Bezos", "Amazon"], wiki: "Amazon_(company)" },
      { entity: "Coinbase", ticker: "COIN", kind: "company", side: "long", why: "Brian Armstrong co-founded it. It's a crypto exchange, so it also moves with crypto trading.", path: ["Bald founder", "Brian Armstrong", "Coinbase"], wiki: "Coinbase" },
      cash("Kept stable, since this one is for fun."),
    ],
  },
];

export const DEMO_THEMES = [
  "AI will keep getting better", "What if Russia escalates the war?", "The Fed hikes again in January", "Nvidia bounces back now that Jensen is back",
  "Oil hits a record if Hormuz doesn't reopen", "Which companies get hurt as AI improves?", "I'm betting on Elon Musk", "Bitcoin keeps climbing",
  "Trump's party lost the midterms", "Humanoid robots go mainstream by 2030", "Bullish on bald founders",
];

const findScript = (text: string) => SCRIPTS.find((s) => s.match.test(text));

function parseAmount(text: string): number | null {
  const m = /\$\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(?:dollars|usd|달러)/i.exec(text);
  const v = m ? Number((m[1] ?? m[2]).replace(/,/g, "")) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}
function parseMode(text: string): "paper" | "live" | null {
  if (/real money|\blive\b|실전|실제/i.test(text)) return "live";
  if (/practice|paper|virtual|연습|모의/i.test(text)) return "paper";
  return null;
}

async function catalogProducts(ticker: string, kind: ScriptLink["kind"]): Promise<Product[]> {
  const r = await backend<{ products: (Product & { entityKey?: string })[] }>(null, `/v1/catalog/products?tickers=${encodeURIComponent(ticker)}&kind=${kind}`);
  return (r.products ?? []).filter((p) => (p.entityKey ?? p.symbol).toUpperCase() === ticker);
}

interface Candidate {
  venue: "jupiter";
  marketId: string;
  title: string;
  yesAsk: number;
  noAsk: number;
  url: string;
  executable?: boolean;
  closesAt?: string | null;
}

/** Markets closing sooner than this are skipped. Polymarket keeps a market open after its end date until it resolves,
 *  and the catalog still lists those as executable, so the end date has to be checked here. */
const MIN_TIME_LEFT_MS = 24 * 60 * 60 * 1000;

async function topMarket(q: string, outcome: "yes" | "no", title?: RegExp): Promise<Candidate | undefined> {
  // The backend's catalog of Jupiter prediction markets (no live prices: the quote prices the leg).
  const r = await backend<{ markets: { marketId: string; title: string; url: string; closesAt: string | null; executable: boolean }[] }>(
    null, `/v1/catalog/predictions?q=${encodeURIComponent(q)}&limit=${title ? 40 : 10}&executableOnly=true`,
  );
  const cutoff = Date.now() + MIN_TIME_LEFT_MS;
  void outcome;
  const m = (r.markets ?? []).find((c) => !(title && !title.test(c.title)) && !(c.closesAt && Date.parse(c.closesAt) < cutoff));
  return m ? { ...m, venue: "jupiter", yesAsk: NaN, noAsk: NaN, executable: true } : undefined;
}

/** The least a leg can be, in dollars, for its venue to take the order. */
export const venueMinimum = (leg: { rail: Rail }) => VENUE_MIN_USD[leg.rail];

/** Equal weights that add up to exactly 1. Drops the last legs until every leg clears its venue minimum. */
function weigh<T extends { rail: Rail }>(legs: T[], amount: number): { kept: (T & { weight: number })[]; cut: T[] } {
  const kept = [...legs];
  const cut: T[] = [];
  while (kept.length > 1 && kept.some((l) => (amount / kept.length) < venueMinimum(l))) cut.unshift(kept.pop()!);
  const each = Math.floor((1 / kept.length) * 10_000) / 10_000;
  return {
    kept: kept.map((l, i) => ({ ...l, weight: i === kept.length - 1 ? Number((1 - each * (kept.length - 1)).toFixed(4)) : each })),
    cut,
  };
}

async function buildProposal(script: Script, intent: Proposal["intent"]): Promise<Proposal> {
  const dropped: DroppedLink[] = [];
  const legs: Omit<ProposedLeg, "weight">[] = [];
  const found = await Promise.all(script.links.map((l) => catalogProducts(l.ticker, l.kind).catch(() => null)));
  script.links.forEach((link, i) => {
    const all = found[i];
    if (all === null) return dropped.push({ entity: link.entity, side: link.side, reason: "the source could not be reached" });
    if (all.length === 0) return dropped.push({ entity: link.entity, side: link.side, reason: "not listed on any venue we trade on" });
    const usable = link.side === "short" ? all.filter((p) => p.shortable) : all;
    if (usable.length === 0) return dropped.push({ entity: link.entity, side: link.side, reason: "can only be shorted through a perp, and none is listed" });
    const [product, ...alternatives] = [...usable].sort((a, b) => Number(b.kind === "perp") - Number(a.kind === "perp"));
    legs.push({
      id: `${link.side}-${product.symbol.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
      entity: link.entity,
      productId: product.productId,
      rail: product.rail,
      assetClass: product.assetClass as AssetClass,
      side: link.side,
      sources: [wiki(link.wiki)],
      why: link.why,
      path: link.path,
      evidence: { url: wiki(link.wiki), title: `Wikipedia: ${link.entity}`, quote: "" },
      productName: product.name,
      product,
      alternatives,
    });
  });

  if (script.prediction) {
    const { outcome } = script.prediction;
    const market = await topMarket(script.prediction.q, outcome, script.prediction.title).catch(() => undefined);
    if (market) {
      legs.push({
        id: `${outcome}-${market.marketId.slice(2, 10)}`,
        entity: market.title,
        productId: market.marketId,
        rail: "prediction",
        venue: "jupiter",
        assetClass: "prediction",
        side: "long",
        outcome,
        sources: [market.url],
        why: script.prediction.why,
        path: [script.theme, "decided by", market.title],
        evidence: { url: market.url, title: "Jupiter Prediction market", quote: "" },
        productName: `Jupiter Prediction · ${outcome.toUpperCase()}`,
        alternatives: [],
      });
    }
  }

  const { kept, cut } = weigh(legs, intent.amountUsd);
  for (const leg of cut) dropped.push({ entity: leg.entity, side: leg.side, reason: `$${intent.amountUsd} is too small to also cover this one at the venue minimum` });
  return {
    intent,
    basket: { id: `take-${Date.now().toString(36)}`, notionalUsd: intent.amountUsd, legs: kept.map(({ id, entity, productId, rail, assetClass, side, outcome, venue, weight, sources }) => ({ id, entity, productId, rail, assetClass, side, weight, sources, ...(outcome ? { outcome } : {}), ...(venue ? { venue } : {}) })) },
    legs: kept as ProposedLeg[],
    dropped,
  };
}

function renormalize(proposal: Proposal, legs: ProposedLeg[]): Proposal {
  const total = legs.reduce((s, l) => s + l.weight, 0);
  let acc = 0;
  const next = legs.map((l, i) => {
    const w = i === legs.length - 1 ? Number((1 - acc).toFixed(4)) : Math.floor((l.weight / total) * 10_000) / 10_000;
    acc += w;
    return { ...l, weight: w };
  });
  return {
    ...proposal,
    legs: next,
    basket: { ...proposal.basket, legs: next.map(({ id, entity, productId, rail, assetClass, side, outcome, venue, weight, sources }) => ({ id, entity, productId, rail, assetClass, side, weight, sources, ...(outcome ? { outcome } : {}), ...(venue ? { venue } : {}) })) },
  };
}

const demoAgent: AgentClient = {
  demo: true,
  async turn(message, state) {
    await new Promise((r) => setTimeout(r, 700));
    const prior = state?.intent;
    const script = findScript(message) ?? (prior ? findScript(prior.theme) : undefined);
    if (!script) {
      return {
        kind: "question",
        question:
          "I'm the demo agent, so I only know a few themes so far: AI and the companies it hurts, a wider war, oil and Hormuz, Elon Musk, Nvidia, bitcoin, the Fed, the midterms, humanoid robots and bald founders. Pick one to see a full basket. The real agent takes any idea once it's connected.",
        state: { intent: { theme: message, stance: "long", amountUsd: null, horizon: null, mode: null, exclude: [] } },
        options: DEMO_THEMES.slice(0, 4),
      };
    }
    const intent: Intent = {
      theme: prior?.theme && findScript(prior.theme) === script ? prior.theme : script.theme,
      stance: script.stance,
      amountUsd: parseAmount(message) ?? prior?.amountUsd ?? null,
      horizon: null,
      mode: parseMode(message) ?? prior?.mode ?? null,
      exclude: [],
    };
    // Nothing is asked about money here: the amount and practice or real money are chosen once the basket is on
    // screen. Until then it carries the safe defaults ($100, practice money).
    const notes: string[] = [];
    const asked = intent.amountUsd ?? 100;
    const cap = intent.mode === "live" ? MAX_NOTIONAL_USD : MAX_PAPER_NOTIONAL_USD;
    const amountUsd = Math.min(asked, cap);
    if (amountUsd < asked) notes.push(`Baskets are capped at ${capText(cap)} for now.`);
    const proposal = await buildProposal(script, { ...intent, amountUsd, mode: intent.mode ?? "paper" });
    if (proposal.legs.length === 0) {
      return { kind: "question", question: "I couldn't find anything we can trade for that right now. Try another angle.", state: { intent }, options: DEMO_THEMES.slice(0, 3) };
    }
    return { kind: "proposal", proposal, notes };
  },
  async edit(proposal, op) {
    const legs = proposal.legs.map((l) => ({ ...l }));
    const i = legs.findIndex((l) => l.id === op.legId);
    if (i < 0) throw new Error("That position isn't in the basket anymore.");
    if (op.type === "remove") {
      if (legs.length === 1) throw new Error("A basket needs at least one position.");
      legs.splice(i, 1);
    } else if (op.type === "flip") {
      const leg = legs[i];
      if (leg.outcome) leg.outcome = leg.outcome === "yes" ? "no" : "yes";
      else if (leg.side === "long") {
        if (!leg.product?.shortable) {
          const perp = leg.alternatives.find((a) => a.shortable);
          if (!perp) throw new Error(`${leg.entity} can only be shorted through a perp, and none is listed.`);
          Object.assign(leg, { product: perp, productId: perp.productId, rail: perp.rail, productName: perp.name });
        }
        leg.side = "short";
      } else leg.side = "long";
      leg.id = `${leg.outcome ?? leg.side}-${leg.id.split("-").slice(1).join("-")}`;
    } else if (op.type === "weight") {
      legs[i].weight = Math.max(0.01, Math.min(0.99, op.weight));
    }
    return renormalize(proposal, legs);
  },
  async quote(proposal, token) {
    return quoteFromBackend(proposal.basket, token);
  },
};

export const agent: AgentClient = AGENT_URL ? realAgent : demoAgent;

/** Client-side check before sending (the backend re-checks). Returns problems a person can act on. */
export function checkAmount(proposal: Proposal, amount: number, fund: "practice" | "real" = "practice"): string[] {
  const problems: string[] = [];
  if (!(amount >= 1)) problems.push("Enter an amount.");
  const cap = maxNotionalUsd(fund);
  if (amount > cap) problems.push(fund === "real" ? `Real-money takes are capped at ${capText(cap)} for now.` : `Practice takes are capped at ${capText(cap)}.`);
  for (const leg of proposal.legs) {
    const usd = amount * leg.weight;
    const min = venueMinimum(leg);
    if (usd < min) problems.push(`${leg.entity} gets $${usd.toFixed(2)}, under its venue minimum of $${min}.`);
  }
  return problems;
}

/** The smallest amount at which every leg clears its venue minimum. */
export function minimumAmount(proposal: Proposal): number {
  return Math.ceil(Math.max(...proposal.legs.map((l) => venueMinimum(l) / l.weight)));
}
