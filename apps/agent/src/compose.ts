import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type Basket,
  type BasketLeg,
  type Outcome,
  PRIVATE_LEG_MAX_WEIGHT,
  PRIVATE_TOTAL_MAX_WEIGHT,
  VENUE_MIN_USD,
  isYieldRail,
} from "./basket.js";
import type { Catalog, PredictionMarket, Product } from "./catalog.js";
import type { ReadyIntent } from "./intent.js";
import { type Model, askJson } from "./model.js";
import type { DroppedLink, Evidence, SourcedLink } from "./research.js";

/** Steps 4–5: sourced links → products the backend can execute → a weighted basket the user can edit. */

export interface ProposedLeg extends BasketLeg {
  /** The one-line reason shown next to the leg. */
  why: string;
  /** How the take leads here, e.g. ["Elon Musk", "CEO of", "Tesla"]. */
  path: string[];
  evidence: Evidence;
  /** Display name of the product, e.g. "TSLA perp (trade.xyz on Hyperliquid)". */
  productName: string;
  /** The listed product behind the leg. Prediction legs have none: a market is not interchangeable across venues. */
  product?: Product;
  /** Other venues listing the same exposure in the same direction. The sponsored execution slot picks among these. */
  alternatives: Product[];
}

export interface Proposal {
  intent: ReadyIntent;
  basket: Basket;
  legs: ProposedLeg[];
  /** What we left out and why; the user sees this too. */
  dropped: DroppedLink[];
  /** How we read a take that used slang or set a condition; the user sees it, so a wrong reading is theirs to correct. */
  reading?: string;
}

export const MAX_LEGS = 6;

/** Maps each sourced link to a listed product. Links with nothing tradeable in their direction are dropped with a reason. */
export async function mapToProducts(
  catalog: Catalog,
  links: SourcedLink[],
): Promise<{ legs: Omit<ProposedLeg, "weight">[]; dropped: DroppedLink[] }> {
  const legs: Omit<ProposedLeg, "weight">[] = [];
  const dropped: DroppedLink[] = [];
  const taken = new Set<string>();
  const listed = await Promise.all(links.map((link) => catalog.products(link.tickers, link.kind).catch(() => [])));

  links.forEach((link, i) => {
    const drop = (reason: string) => dropped.push({ entity: link.entity, side: link.side, reason });
    const all = listed[i];
    if (all.length === 0) return drop("not listed on any venue we trade on");
    const usable = link.side === "short" ? all.filter((p) => p.shortable) : all;
    if (usable.length === 0) return drop("can only be shorted through a perp, and none is listed");
    // Perps first: one collateral account covers most of a long-short basket.
    const [product, ...alternatives] = [...usable].sort((a, b) => Number(b.kind === "perp") - Number(a.kind === "perp"));
    if (taken.has(product.productId)) return drop("already in the basket through another link");
    taken.add(product.productId);
    legs.push({
      id: `${link.side}-${product.symbol.toLowerCase()}`,
      entity: link.shown ?? link.entity,
      ...(link.shown && link.shown !== link.entity ? { askedAs: link.entity } : {}),
      productId: product.productId,
      rail: product.rail,
      assetClass: product.assetClass,
      side: link.side,
      sources: [link.evidence.url],
      why: link.why,
      path: link.path,
      evidence: link.evidence,
      productName: product.name,
      product,
      alternatives,
    });
  });
  return { legs, dropped };
}

const venueLabel = (_m: PredictionMarket): string => "Polymarket, via Jupiter";

const PickSchema = z.object({
  marketId: z.string().nullable(),
  outcome: z.enum(["yes", "no"]).nullable(),
  why: z.string().nullable(),
});

const PICK_SYSTEM = `You pick at most one prediction market for a user's investing take. Choose a market only if one of its
outcomes pays out when the take turns out right. Many takes have no such market; then answer null.
The same question can be listed on more than one venue (shown in brackets). Then pick the venue whose price for the
outcome you want is lower.

Return JSON: { "marketId": an id from the list, or null, "outcome": "yes" | "no" | null, "why": one short line for the user, or null }`;

const QueriesSchema = z.object({ queries: z.array(z.string()).max(6) });

const QUERIES_SYSTEM = `You help find prediction markets for a user's investing take. Give short search keywords, the way one
would type them into a prediction market's search box: a person, a company, an event, a number being bet on.
Think one step past the take: a view on AI can be bet through "AI model", "OpenAI", "Nvidia market cap".

Return JSON: { "queries": [ up to 4 keywords, 1 to 3 words each ] }. Keywords only: never a sentence, and never
anything about the user.`;

/** A search box keyword: one to three words, no sentence. Anything longer may be the user's own words. */
const isKeyword = (q: string): boolean => q.length > 1 && q.length <= 40 && q.split(/\s+/).length <= 3 && !/[.?!,]/.test(q);

/**
 * What to type into the prediction venue's search. The venue sees these, so they are held to bare keywords
 * (a few words, no sentence): the user's own words never go out. The names of the assets in the basket are the
 * fallback, held to the same rule. A link's chain is not: it starts at the take, which is the user's sentence.
 */
export async function marketQueries(model: Model, intent: ReadyIntent, links: SourcedLink[]): Promise<string[]> {
  const names = links.map((link) => link.entity.trim());
  const answer = await askJson(model, QueriesSchema, {
    system: QUERIES_SYSTEM,
    user: `Take: ${intent.theme}\nStance: ${intent.stance}\nAlready in the basket: ${links.map((l) => l.entity).join(", ") || "nothing"}`,
  }).catch(() => undefined);
  const keywords = (answer?.queries ?? []).map((q) => q.trim());
  // A short take ("AI gets good") passes as a keyword, so it is held out by name. A one-word take is just a name.
  const theme = intent.theme.trim().toLowerCase();
  const said = (q: string) => /\s/.test(theme) && q.toLowerCase() === theme;
  return [...new Set([...keywords, ...names])].filter((q) => isKeyword(q) && !said(q)).slice(0, 4);
}

/**
 * Looks for one prediction market that expresses the take. The model chooses from markets the catalog returned,
 * never from memory, and the market's own rules are the source.
 */
export async function pickPrediction(
  deps: { model: Model; catalog: Catalog },
  intent: ReadyIntent,
  links: SourcedLink[],
): Promise<Omit<ProposedLeg, "weight"> | undefined> {
  const queries = await marketQueries(deps.model, intent, links);
  const found = await Promise.all(queries.map((query) => deps.catalog.predictions(query, 4).catch(() => [])));
  const markets = new Map<string, PredictionMarket>();
  const keyOf = (m: PredictionMarket) => m.marketId;
  for (const market of found.flat()) markets.set(keyOf(market), market);
  if (markets.size === 0) return undefined;

  const list = [...markets.values()]
    .map((m) => `${keyOf(m)}: ${m.title} [${venueLabel(m)}] (yes $${m.yesPriceUsd.toFixed(2)}, no $${m.noPriceUsd.toFixed(2)}, closes ${m.closesAt.slice(0, 10)})\n  ${m.rules}`)
    .join("\n");
  const pick = await askJson(deps.model, PickSchema, {
    system: PICK_SYSTEM,
    user: `Take: ${intent.theme}\nStance: ${intent.stance}\n\nMarkets:\n${list}`,
  });
  const market = pick.marketId ? markets.get(pick.marketId) : undefined;
  if (!market || !pick.outcome) return undefined;
  const outcome: Outcome = pick.outcome;
  return {
    id: `${outcome}-${market.marketId.toLowerCase()}`,
    entity: market.title,
    productId: market.marketId,
    rail: market.rail,
    assetClass: "prediction",
    side: "long",
    outcome,
    sources: [market.url],
    why: pick.why ?? `pays out if "${market.title}" resolves ${outcome}`,
    path: [intent.theme, "prediction market", market.title],
    evidence: { url: market.url, title: market.title, quote: market.rules },
    productName: `${market.title} (${venueLabel(market)})`,
    alternatives: [],
  };
}

/**
 * Equal weights, most important legs first. When the amount is too small for every leg to clear its venue's
 * minimum, the least important legs go first, and a long leg moves to a venue with a lower minimum before it is cut.
 */
export function compose(
  intent: ReadyIntent,
  candidates: Omit<ProposedLeg, "weight">[],
  dropped: DroppedLink[] = [],
): Proposal {
  let legs = candidates.slice(0, MAX_LEGS);
  const cut = [...dropped];
  for (const leg of candidates.slice(MAX_LEGS)) {
    cut.push({ entity: leg.entity, side: leg.side, reason: `a basket holds at most ${MAX_LEGS} legs` });
  }

  // Pre-IPO legs are capped, so they can never fill a basket on their own.
  if (legs.length > 0 && legs.every((leg) => leg.assetClass === "private")) {
    for (const leg of legs) {
      cut.push({ entity: leg.entity, side: leg.side, reason: "pre-IPO legs can only be a small part of a basket, and nothing else made it in" });
    }
    legs = [];
  }

  let weighted = weigh(legs);
  while (weighted.length > 0) {
    const usd = (leg: ProposedLeg) => intent.amountUsd * leg.weight;
    weighted = weighted.map((leg) => (usd(leg) < VENUE_MIN_USD[leg.rail] ? cheaperVenue(leg, usd(leg)) ?? leg : leg));
    if (weighted.every((leg) => usd(leg) >= VENUE_MIN_USD[leg.rail])) break;
    // Cutting the least important leg gives the others more room. A capped pre-IPO leg gains nothing from
    // that, so when only those are short, it is one of them that goes.
    const short = weighted.filter((leg) => usd(leg) < VENUE_MIN_USD[leg.rail]);
    const last = short.every((leg) => leg.assetClass === "private") ? short.at(-1)! : weighted.at(-1)!;
    cut.push({ entity: last.entity, side: last.side, reason: `$${intent.amountUsd} is too small to split this many ways` });
    const rest = weighted.filter((leg) => leg.id !== last.id);
    weighted = rest.every((leg) => leg.assetClass === "private") ? [] : weigh(rest);
  }
  return build(intent, weighted, cut);
}

function cheaperVenue<L extends Omit<ProposedLeg, "weight">>(leg: L, usd: number): L | undefined {
  const index = leg.alternatives.findIndex((alt) => usd >= VENUE_MIN_USD[alt.rail]);
  if (index === -1) return undefined;
  return routeTo(leg, leg.alternatives[index]);
}

/** Moves a leg to another venue's product for the same exposure; the product it leaves becomes an alternative. */
export function routeTo<L extends Omit<ProposedLeg, "weight">>(leg: L, product: Product): L {
  if (product.productId === leg.productId) return leg;
  const others = leg.alternatives.filter((alt) => alt.productId !== product.productId);
  return {
    ...leg,
    productId: product.productId,
    rail: product.rail,
    assetClass: product.assetClass,
    productName: product.name,
    product,
    alternatives: leg.product ? [leg.product, ...others] : others,
  };
}

/**
 * Equal weights, except that pre-IPO legs are held to the backend's caps (each and together) and the rest
 * share what is left.
 */
function weigh(legs: Omit<ProposedLeg, "weight">[]): ProposedLeg[] {
  if (legs.length === 0) return [];
  const units = 1_000_000;
  const privateCount = legs.filter((leg) => leg.assetClass === "private").length;
  const others = legs.length - privateCount;
  const privateEach =
    privateCount === 0
      ? 0
      : Math.floor(Math.min(1 / legs.length, PRIVATE_LEG_MAX_WEIGHT, PRIVATE_TOTAL_MAX_WEIGHT / privateCount) * units);
  const otherEach = others === 0 ? 0 : Math.floor((units - privateEach * privateCount) / others);
  const weights = legs.map((leg) => (leg.assetClass === "private" ? privateEach : otherEach));
  // The first uncapped leg absorbs the rounding so the weights add up to exactly 1.
  const first = legs.findIndex((leg) => leg.assetClass !== "private");
  if (first !== -1) weights[first] += units - weights.reduce((sum, w) => sum + w, 0);
  return legs.map((leg, i) => ({ ...leg, weight: weights[i] / units }));
}

function build(intent: ReadyIntent, legs: ProposedLeg[], dropped: DroppedLink[], id?: string): Proposal {
  const slug = intent.theme.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "take";
  return {
    intent,
    basket: {
      id: id ?? `${slug}-${randomUUID().slice(0, 8)}`,
      notionalUsd: intent.amountUsd,
      legs: legs.map(toBasketLeg),
    },
    legs,
    dropped: leftOut(legs, dropped),
  };
}

/**
 * What the user reads under "Left out". An idea can be dropped under one ticker ("XAU: not listed") and then come
 * back from the menu under another and make the basket, so anything that is in the basket is not left out. An
 * asset dropped twice is listed once, with the later (more specific) reason.
 */
function leftOut(legs: ProposedLeg[], dropped: DroppedLink[]): DroppedLink[] {
  const key = (entity: string, side: string) => `${entity.trim().toLowerCase()}|${side}`;
  const held = new Set(legs.flatMap((leg) => [key(leg.entity, leg.side), ...(leg.askedAs ? [key(leg.askedAs, leg.side)] : [])]));
  const last = new Map<string, DroppedLink>();
  for (const d of dropped) {
    const k = key(d.entity, d.side);
    last.delete(k);
    if (!held.has(k)) last.set(k, d);
  }
  return [...last.values()];
}

/** An edit keeps how the take was read. */
const carry = (from: Proposal, to: Proposal): Proposal => (from.reading ? { ...to, reading: from.reading } : to);

function toBasketLeg(leg: ProposedLeg): BasketLeg {
  const { id, entity, productId, rail, venue, leverage, assetClass, side, outcome, weight, sources } = leg;
  return {
    id, entity, productId, rail, ...(venue ? { venue } : {}), ...(leverage !== undefined ? { leverage } : {}),
    assetClass, side, ...(outcome ? { outcome } : {}), weight, sources,
  };
}

// --- edits the user can make to a proposal (step 5: drop a name, change a weight, take the other side) ---

export function removeLeg(proposal: Proposal, legId: string): Proposal {
  const leg = find(proposal, legId);
  const rest = proposal.legs.filter((l) => l.id !== legId);
  const scale = 1 - leg.weight;
  const legs = scale > 0 ? normalize(rest.map((l) => ({ ...l, weight: l.weight / scale }))) : [];
  const dropped = [...proposal.dropped, { entity: leg.entity, side: leg.side, reason: "removed by you" }];
  return carry(proposal, build(proposal.intent, legs, dropped, proposal.basket.id));
}

/** Sets one leg's weight and scales the others to fill the rest. */
export function setWeight(proposal: Proposal, legId: string, weight: number): Proposal {
  find(proposal, legId);
  if (!(weight > 0 && weight < 1) && !(weight === 1 && proposal.legs.length === 1)) {
    throw new Error(`weight must be between 0 and 1, got ${weight}`);
  }
  const others = proposal.legs.filter((l) => l.id !== legId).reduce((sum, l) => sum + l.weight, 0);
  const legs = normalize(
    proposal.legs.map((l) => (l.id === legId ? { ...l, weight } : { ...l, weight: (l.weight / others) * (1 - weight) })),
  );
  return carry(proposal, build(proposal.intent, legs, proposal.dropped, proposal.basket.id));
}

/** Takes the other side of one leg. A long can only become a short where a perp is listed. */
export function flipLeg(proposal: Proposal, legId: string): Proposal {
  const leg = find(proposal, legId);
  if (isYieldRail(leg.rail)) throw new Error(`${leg.entity} is in a pool or a loop: hold it first, then bet against it`);
  let flipped: ProposedLeg;
  if (leg.rail === "prediction") {
    const outcome: Outcome = leg.outcome === "yes" ? "no" : "yes";
    flipped = { ...leg, outcome, id: leg.id.replace(/^(yes|no)-/, `${outcome}-`) };
  } else {
    const side = leg.side === "long" ? "short" : "long";
    let next = leg;
    if (side === "short" && !leg.product?.shortable) {
      const perp = leg.alternatives.find((alt) => alt.shortable);
      if (!perp) throw new Error(`${leg.entity} can't be shorted: no perp is listed for it`);
      next = routeTo(leg, perp);
    }
    // A short has nowhere else to go, so spot alternatives no longer apply.
    const alternatives = side === "short" ? next.alternatives.filter((alt) => alt.shortable) : next.alternatives;
    flipped = { ...next, side, alternatives, id: next.id.replace(/^(long|short)-/, `${side}-`) };
  }
  const legs = proposal.legs.map((l) => (l.id === legId ? flipped : l));
  return carry(proposal, build(proposal.intent, legs, proposal.dropped, proposal.basket.id));
}

function find(proposal: Proposal, legId: string): ProposedLeg {
  const leg = proposal.legs.find((l) => l.id === legId);
  if (!leg) throw new Error(`no leg ${legId} in this basket`);
  return leg;
}

/** Rounds weights to 0.01% so they add up to exactly 1; the leftover goes to the legs that lost most to rounding. */
function normalize(legs: ProposedLeg[]): ProposedLeg[] {
  const total = legs.reduce((sum, leg) => sum + leg.weight, 0);
  const exact = legs.map((leg) => (leg.weight / total) * 10_000);
  const units = exact.map(Math.floor);
  const left = 10_000 - units.reduce((sum, u) => sum + u, 0);
  const byLoss = exact.map((x, i) => ({ i, lost: x - units[i] })).sort((a, b) => b.lost - a.lost || a.i - b.i);
  for (const { i } of byLoss.slice(0, left)) units[i] += 1;
  return legs.map((leg, i) => ({ ...leg, weight: units[i] / 10_000 }));
}
