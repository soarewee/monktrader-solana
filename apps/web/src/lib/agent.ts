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

export const VENUE_MIN_USD: Record<Rail, number> = { hyperliquid: 10, "jupiter-prediction": 5, prediction: 5, "jupiter-swap": 1 };
/** HL rounds sizes down to its lot; the guide recommends $10.5 or more per leg. */
const HL_SAFE_MIN = 10.5;
export const MAX_NOTIONAL_USD = 1000;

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
  kind: "company" | "token" | "commodity";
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

// The first script whose `match` fits is used, so narrower themes come before broader ones (AI losers before AI).
const SCRIPTS: Script[] = [
  {
    match: /(hurt|lose|loser|threat|replac|disrupt|피해|손해|타격).*(\bai\b|인공지능)|(\bai\b|인공지능).*(hurt|lose|loser|threat|replac|disrupt|피해|손해|타격)/i,
    theme: "Companies AI hurts",
    stance: "mixed",
    links: [
      { entity: "ServiceNow", ticker: "NOW", kind: "company", side: "short", why: "Charges per seat for office workflows. If AI agents do that work, companies need fewer seats.", path: ["AI agents", "replace", "per-seat software"], wiki: "ServiceNow" },
      { entity: "Zoom", ticker: "ZM", kind: "company", side: "short", why: "AI meeting tools come built into Microsoft's and Google's suites, squeezing a standalone video app.", path: ["AI in office suites", "bundles", "video meetings"], wiki: "Zoom_Communications" },
      { entity: "Duolingo", ticker: "DUOL", kind: "company", side: "short", why: "AI tutors now hold real conversations, overlapping paid language apps.", path: ["AI tutors", "compete with", "Duolingo"], wiki: "Duolingo" },
      { entity: "NVIDIA", ticker: "NVDA", kind: "company", side: "long", why: "The other side of the same idea: better AI needs more chips. It also cushions the basket if AI stocks rally.", path: ["AI improves", "runs on", "NVIDIA GPUs"], wiki: "Nvidia" },
    ],
  },
  {
    match: /\bai\b|artificial intel|llm|chatgpt|인공지능/i,
    theme: "AI will keep getting better",
    stance: "mixed",
    links: [
      { entity: "NVIDIA", ticker: "NVDA", kind: "company", side: "long", why: "Training and inference run on its chips, so more AI means more orders.", path: ["AI keeps improving", "runs on", "NVIDIA GPUs"], wiki: "Nvidia" },
      { entity: "Microsoft", ticker: "MSFT", kind: "company", side: "long", why: "Sells AI to businesses through Azure and Copilot.", path: ["AI keeps improving", "sold through", "Microsoft Azure"], wiki: "Microsoft" },
      { entity: "Duolingo", ticker: "DUOL", kind: "company", side: "short", why: "AI tutors now hold real conversations, overlapping paid language apps.", path: ["AI tutors", "compete with", "Duolingo"], wiki: "Duolingo" },
      { entity: "Figma", ticker: "FIG", kind: "company", side: "short", why: "AI tools that draw screens from a sentence overlap its core product.", path: ["AI design tools", "compete with", "Figma"], wiki: "Figma" },
    ],
    prediction: { q: "AI", outcome: "yes", why: "Bets on AI progress itself, not on one company." },
  },
  {
    match: /russia|ukraine|\bwar\b|escalat|전쟁|러시아/i,
    theme: "Russia escalates the war",
    stance: "long",
    links: [
      { entity: "Crude oil", ticker: "CL", kind: "commodity", side: "long", why: "Oil is usually the next thing to move when a war widens.", path: ["War widens", "disrupts", "oil supply"], wiki: "Price_of_oil" },
      { entity: "Gold", ticker: "GOLD", kind: "commodity", side: "long", why: "Money tends to move into gold when conflict risk rises.", path: ["Conflict risk", "lifts demand for", "gold"], wiki: "Gold_as_an_investment" },
      { entity: "Lockheed Martin", ticker: "LMT", kind: "company", side: "long", why: "European governments are buying more of the missiles and jets it builds.", path: ["Rearmament", "orders from", "Lockheed Martin"], wiki: "Lockheed_Martin" },
    ],
    prediction: { q: "Russia NATO", outcome: "yes", why: "Bets on the escalation itself instead of a price." },
  },
  {
    match: /elon|musk|tesla|spacex|일론|머스크/i,
    theme: "Betting on Elon Musk",
    stance: "long",
    links: [
      { entity: "Tesla", ticker: "TSLA", kind: "company", side: "long", why: "Musk is CEO, and the stock trades on his plans.", path: ["Elon Musk", "CEO of", "Tesla"], wiki: "Tesla,_Inc." },
      { entity: "Dogecoin", ticker: "DOGE", kind: "token", side: "long", why: "His favorite memecoin; it tends to move on his posts.", path: ["Elon Musk", "promotes", "Dogecoin"], wiki: "Dogecoin" },
    ],
  },
  {
    match: /nvidia|nvda|jensen|엔비디아|젠슨/i,
    theme: "Nvidia keeps winning",
    stance: "long",
    links: [
      { entity: "NVIDIA", ticker: "NVDA", kind: "company", side: "long", why: "The direct way to back the company.", path: ["Nvidia", "is", "NVIDIA"], wiki: "Nvidia" },
      { entity: "TSMC", ticker: "TSM", kind: "company", side: "long", why: "Manufactures Nvidia's chips, so it grows with Nvidia's orders.", path: ["NVIDIA", "chips made by", "TSMC"], wiki: "TSMC" },
    ],
  },
  {
    match: /bitcoin|\bbtc\b|crypto|비트코인|코인/i,
    theme: "Bitcoin keeps climbing",
    stance: "long",
    links: [
      { entity: "Bitcoin", ticker: "BTC", kind: "token", side: "long", why: "The direct way to back the idea.", path: ["Bitcoin", "is", "BTC"], wiki: "Bitcoin" },
      { entity: "Coinbase", ticker: "COIN", kind: "company", side: "long", why: "Earns more when crypto trading picks up.", path: ["Crypto trading", "runs through", "Coinbase"], wiki: "Coinbase" },
      { entity: "Strategy", ticker: "MSTR", kind: "company", side: "long", why: "Holds bitcoin on its balance sheet, so it moves with the price.", path: ["Bitcoin", "held by", "Strategy"], wiki: "Strategy_Inc." },
    ],
    // Only "reach"/"above" markets: the first search hit can be a "dip to $X" market, the opposite of this take.
    prediction: { q: "Bitcoin", title: /Will (the price of )?Bitcoin (reach|be above|hit) \$/i, outcome: "yes", why: "Bets on a price level directly." },
  },
  {
    match: /\bfed\b|rate cut|interest rate|금리/i,
    theme: "The Fed keeps cutting rates",
    stance: "long",
    links: [
      { entity: "Gold", ticker: "GOLD", kind: "commodity", side: "long", why: "Lower rates make gold, which pays no interest, more attractive.", path: ["Rate cuts", "lift", "gold"], wiki: "Gold_as_an_investment" },
      { entity: "Bitcoin", ticker: "BTC", kind: "token", side: "long", why: "Cheaper money has tended to lift crypto.", path: ["Rate cuts", "lift", "risk assets"], wiki: "Bitcoin" },
    ],
    prediction: { q: "Fed rate cut", outcome: "yes", why: "Bets on the cuts themselves." },
  },
  {
    match: /midterm|trump|republican|democrat|congress|중간선거|트럼프|공화당|민주당/i,
    theme: "Trump's party lost the midterms",
    stance: "mixed",
    links: [
      { entity: "TRUMP memecoin", ticker: "TRUMP", kind: "token", side: "short", why: "Trades on Trump's political standing, so a loss for his party tends to weigh on it.", path: ["Midterm loss", "weakens", "Trump's brand"], wiki: "$Trump" },
      { entity: "Gold", ticker: "GOLD", kind: "commodity", side: "long", why: "A divided government means policy fights and gridlock, and money tends to move into gold when policy is uncertain.", path: ["Divided Congress", "raises", "policy uncertainty"], wiki: "Gold_as_an_investment" },
      { entity: "Long-term US Treasuries", ticker: "TLT", kind: "company", side: "long", why: "Gridlock makes big new tax cuts and spending less likely, which can hold long-term yields down and lift bond prices.", path: ["Gridlock", "limits", "new deficit spending"], wiki: "United_States_Treasury_security" },
    ],
    prediction: { q: "Which party wins 2028 US Presidential Election", title: /Democrats win the 2028 US Presidential/i, outcome: "yes", why: "Bets on the swing carrying on to the next presidential race." },
  },
  {
    match: /birth ?rate|fertility|\baging\b|\bageing\b|korea|저출산|출산율|출생률|고령화|한국/i,
    theme: "Korea's birth rate is too low",
    stance: "mixed",
    links: [
      { entity: "South Korean stocks (MSCI Korea)", ticker: "EWY", kind: "company", side: "short", why: "Fewer young workers and shoppers weigh on Korea's long-run growth, and this fund holds the whole market.", path: ["Low birth rate", "shrinks", "Korea's workforce"], wiki: "Demographics_of_South_Korea" },
      { entity: "Teradyne", ticker: "TER", kind: "company", side: "long", why: "Owns Universal Robots, a maker of factory robot arms. Places short of workers automate more.", path: ["Fewer workers", "drives", "factory automation"], wiki: "Teradyne" },
      { entity: "Eli Lilly", ticker: "LLY", kind: "company", side: "long", why: "An older population spends more on medicine, and Lilly is one of the largest drugmakers.", path: ["Aging population", "spends more on", "medicine"], wiki: "Eli_Lilly_and_Company" },
    ],
  },
  {
    match: /humanoid|robot|optimus|휴머노이드|로봇/i,
    theme: "Humanoid robots go mainstream by 2030",
    stance: "long",
    links: [
      { entity: "Tesla", ticker: "TSLA", kind: "company", side: "long", why: "Is building the Optimus humanoid robot and plans to make it at scale.", path: ["Humanoid robots", "built by", "Tesla (Optimus)"], wiki: "Optimus_(robot)" },
      { entity: "NVIDIA", ticker: "NVDA", kind: "company", side: "long", why: "Sells the chips and software that robot makers train and run their robots on.", path: ["Humanoid robots", "run on", "NVIDIA chips"], wiki: "Nvidia" },
      { entity: "Teradyne", ticker: "TER", kind: "company", side: "long", why: "Owns Universal Robots, one of the largest makers of robot arms that work next to people.", path: ["Robots at work", "made by", "Teradyne"], wiki: "Teradyne" },
    ],
  },
  {
    match: /\bbald\b|founder|대머리|창업자/i,
    theme: "Bald founders",
    stance: "long",
    links: [
      { entity: "Amazon", ticker: "AMZN", kind: "company", side: "long", why: "Jeff Bezos founded it. A haircut says little about returns, so this is a fun basket, not a thesis.", path: ["Bald founder", "Jeff Bezos", "Amazon"], wiki: "Amazon_(company)" },
      { entity: "Coinbase", ticker: "COIN", kind: "company", side: "long", why: "Brian Armstrong co-founded it. It's a crypto exchange, so it also moves with crypto trading.", path: ["Bald founder", "Brian Armstrong", "Coinbase"], wiki: "Coinbase" },
      { entity: "Spotify", ticker: "SPOT", kind: "company", side: "long", why: "Daniel Ek co-founded it.", path: ["Bald founder", "Daniel Ek", "Spotify"], wiki: "Spotify" },
    ],
  },
];

export const DEMO_THEMES = [
  "AI will keep getting better", "What if Russia escalates the war?", "I'm betting on Elon Musk", "Bitcoin keeps climbing",
  "Nvidia keeps winning", "The Fed keeps cutting rates", "Which companies get hurt as AI improves?",
  "Trump's party lost the midterms", "Korea's birth rate is way too low", "Humanoid robots go mainstream by 2030", "Bullish on bald founders",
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
  venue: "polymarket" | "limitless" | "opinion";
  marketId: string;
  title: string;
  yesAsk: number;
  noAsk: number;
  url: string;
  executable?: boolean;
  closesAt?: string;
}

/** Markets closing sooner than this are skipped. Polymarket keeps a market open after its end date until it resolves,
 *  and /v1/prediction/candidates still lists those as executable, so the end date has to be checked here. */
const MIN_TIME_LEFT_MS = 24 * 60 * 60 * 1000;

async function topMarket(q: string, outcome: "yes" | "no", title?: RegExp): Promise<Candidate | undefined> {
  // With a title filter, look further down the list (the route allows up to 20).
  const r = await backend<{ candidates: Candidate[] }>(null, `/v1/prediction/candidates?q=${encodeURIComponent(q)}&limit=${title ? 20 : 8}`);
  const cutoff = Date.now() + MIN_TIME_LEFT_MS;
  return (r.candidates ?? []).find((c) => {
    const price = outcome === "yes" ? c.yesAsk : c.noAsk;
    const closes = c.closesAt ? Date.parse(c.closesAt) : NaN;
    if (title && !title.test(c.title)) return false;
    return c.executable !== false && (c.venue === "polymarket" || c.venue === "limitless") && price > 0.03 && price < 0.97 && !(closes < cutoff);
  });
}

const minFor = (leg: { rail: Rail }) => (leg.rail === "hyperliquid" ? HL_SAFE_MIN : VENUE_MIN_USD[leg.rail]);

/** Equal weights that add up to exactly 1. Drops the last legs until every leg clears its venue minimum. */
function weigh<T extends { rail: Rail }>(legs: T[], amount: number): { kept: (T & { weight: number })[]; cut: T[] } {
  const kept = [...legs];
  const cut: T[] = [];
  while (kept.length > 1 && kept.some((l) => (amount / kept.length) < minFor(l))) cut.unshift(kept.pop()!);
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
        venue: market.venue as "polymarket" | "limitless",
        assetClass: "prediction",
        side: "long",
        outcome,
        sources: [market.url],
        why: `${script.prediction.why} ${outcome === "yes" ? "Yes" : "No"} costs ${Math.round((outcome === "yes" ? market.yesAsk : market.noAsk) * 100)}¢ now.`,
        path: [script.theme, "decided by", market.title],
        evidence: { url: market.url, title: `${market.venue === "polymarket" ? "Polymarket" : "Limitless"} market`, quote: "" },
        productName: `${market.venue === "polymarket" ? "Polymarket" : "Limitless"} · ${outcome.toUpperCase()}`,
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
          "I'm the demo agent, so I only know a few themes so far: AI and the companies it hurts, a wider war, Elon Musk, Nvidia, bitcoin, Fed rate cuts, the midterms, Korea's birth rate, humanoid robots and bald founders. Pick one to see a full basket. The real agent takes any idea once it's connected.",
        state: { intent: { theme: message, stance: "long", amountUsd: null, horizon: null, mode: null, exclude: [] }, asked: false },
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
    if (!state?.asked && (intent.amountUsd === null || intent.mode === null)) {
      return {
        kind: "question",
        question: "Got it. How much do you want to put in, and practice or real money? If you'd rather just see it, I'll use $100 of practice money.",
        state: { intent, asked: true },
        options: ["$100, practice money", "$250, practice money", "Build it now"],
      };
    }
    const notes: string[] = [];
    if (intent.amountUsd === null) notes.push("No budget given, so this uses $100.");
    const asked = intent.amountUsd ?? 100;
    const amountUsd = Math.min(asked, MAX_NOTIONAL_USD);
    if (amountUsd < asked) notes.push(`Baskets are capped at $${MAX_NOTIONAL_USD} for now.`);
    if (intent.mode === null) notes.push("No mode given, so this starts with practice money.");
    const proposal = await buildProposal(script, { ...intent, amountUsd, mode: intent.mode ?? "paper" });
    if (proposal.legs.length === 0) {
      return { kind: "question", question: "I couldn't find anything we can trade for that right now. Try another angle.", state: { intent, asked: false }, options: DEMO_THEMES.slice(0, 3) };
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
export function checkAmount(proposal: Proposal, amount: number): string[] {
  const problems: string[] = [];
  if (!(amount >= 1)) problems.push("Enter an amount.");
  if (amount > MAX_NOTIONAL_USD) problems.push(`Baskets are capped at $${MAX_NOTIONAL_USD} for now.`);
  for (const leg of proposal.legs) {
    const usd = amount * leg.weight;
    const min = leg.rail === "hyperliquid" ? HL_SAFE_MIN : VENUE_MIN_USD[leg.rail];
    if (usd < min) problems.push(`${leg.entity} gets $${usd.toFixed(2)}, under its venue minimum of $${min}.`);
  }
  return problems;
}

/** The smallest amount at which every leg clears its venue minimum. */
export function minimumAmount(proposal: Proposal): number {
  return Math.ceil(Math.max(...proposal.legs.map((l) => (l.rail === "hyperliquid" ? HL_SAFE_MIN : VENUE_MIN_USD[l.rail]) / l.weight)));
}
