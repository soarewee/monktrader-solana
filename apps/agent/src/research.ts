import { z } from "zod";
import type { AssetClass, Side } from "./basket.js";
import { type Catalog, FX_PAIRS, type Listing } from "./catalog.js";
import type { Intent } from "./intent.js";
import { type Model, askJson } from "./model.js";
import { sameAsset, shownName } from "./names.js";

/**
 * Step 3 of the flow: expand the theme into people → companies → things one can trade, and keep only the links
 * we can point at a source for. A made-up relationship is a loss for the user, so the rule is mechanical:
 * the quote must be in a page we fetched ourselves, and that page must name the entity. No source, no leg.
 */

export interface Doc {
  url: string;
  title: string;
  text: string;
}

/** Where evidence comes from. Which search provider to use is not decided; anything that returns pages fits. */
export interface Searcher {
  search(query: string, limit?: number): Promise<Doc[]>;
}

const LinkSchema = z.object({
  /** The thing to trade exposure to: a company, a token or a commodity. Not the person the theme is about. */
  entity: z.string().min(1),
  kind: z.enum(["company", "token", "commodity", "macro"]),
  /** Tickers it trades under, most common first, e.g. ["TSLA"] or ["GOLD", "GLD"]. */
  tickers: z.array(z.string()).min(1),
  /** How the theme leads here, as a chain: ["Elon Musk", "CEO of", "Tesla"]. */
  path: z.array(z.string()).min(1),
  side: z.enum(["long", "short"]),
  /** One line the user reads in the basket. */
  why: z.string().min(1),
  /** A search that should find a page stating the relationship. */
  query: z.string().min(1),
});
export type Link = z.infer<typeof LinkSchema> & {
  /** The listing's own name for what this link trades, set once its ticker is checked. The leg is called this. */
  shown?: string;
};

/**
 * One unusable link must not cost the whole answer: models list a private company with no ticker, and the rest of
 * the list is fine. Links that do not fit the shape are left out; the others are kept.
 */
const lenientLinks = <T extends z.ZodTypeAny>(link: T) =>
  z.array(z.unknown()).transform((items, ctx) => {
    const parsed = items.map((item) => link.safeParse(item));
    const kept = parsed.flatMap((p) => (p.success ? [p.data as z.infer<T>] : []));
    // Every link unusable is a wrong answer, not a short one: report it so the model is asked again.
    const firstError = parsed.find((p) => !p.success);
    if (kept.length === 0 && firstError && !firstError.success) {
      for (const issue of firstError.error.issues) ctx.addIssue({ ...issue, path: [0, ...issue.path] });
    }
    return kept.slice(0, 12);
  });

const ExpansionSchema = z.object({ links: lenientLinks(LinkSchema) });

const ReadingSchema = z.object({
  /** What the slang, meme or nickname in the take means, as people use it. Null when there is none. */
  slang: z.string().nullable(),
  /** The take as a plain test a page could confirm. Null when the take needs no reading. */
  reading: z.string().nullable(),
});

const READ_SYSTEM = `A user of a vibe investing app wrote a "take" in internet language. Before any research, say what it means.

1. "slang": if the take uses slang, a meme, an acronym or a nickname, what it means as people actually use it
   (US internet and finance-Twitter usage first). Think of the common meaning; do not invent an expansion.
2. "reading": if the take sets a condition on who or what belongs (a trait, a habit, who someone is married to,
   a kind of person), restate the whole take as one plain sentence whose condition an encyclopedia or news page
   could confirm. Keep what the user meant and decode the slang into facts a page would state: where someone was
   born or their descent, what they do, who they married. Drop the parts no page could confirm (a look, a vibe).

A take that just names a person, a company, an asset or an event needs no reading: both null.

Return JSON: { "slang": string or null, "reading": string or null }`;

/** How we read a take that uses slang or sets a condition. Asked on its own: inside the larger prompt models guessed. */
export async function readTake(model: Model, theme: string): Promise<string | undefined> {
  const { reading } = await askJson(model, ReadingSchema, { system: READ_SYSTEM, user: `Take: ${theme}` });
  return reading?.trim() || undefined;
}

const EXPAND_SYSTEM = `You are the research step of Monktrader, a vibe investing app. A user gives a "take": a person, a meme,
a company, an event or a joke. Expand it into things that can be traded: public companies, crypto tokens, commodities.
Follow the chain person → company → asset. Unusual takes are the point of the product; interpret them, don't refuse.

Return JSON: { "links": [ {
  "entity": the company, token or commodity to get exposure to (never a person),
  "kind": "company" | "token" | "commodity" | "macro" (macro = a currency or an interest rate),
  "tickers": tickers it trades under, most common first,
  "path": the chain from the theme to the entity, e.g. ["Elon Musk", "CEO of", "Tesla"],
  "side": "long" or "short" for this entity given the user's stance,
  "why": one sentence the user reads as the reason this is in the basket (see the rules for "why"),
  "query": a web search that finds a page stating this relationship
} ] }

Rules:
- Most important links first, 4 to 10 of them. Prefer large, widely traded names: the next step keeps only
  what our venues list, and small or mid-cap companies usually are not listed.
- Only relationships you expect a public page to state plainly. Each one is checked against a source and dropped without one.
- When a "Read as" line is given, it is the test for who belongs: include only names you know meet it, and never
  guess from a name. Write "path" and "query" in its plain words, never the slang, and point "query" at the page
  that states the condition (the person's own page), not the company's page.
- "side" follows the user's stance: a short take shorts what the theme stands for and may go long what benefits.
- Leave out anything the user excluded.
- "entity" is the name people call it ("long-dated US Treasuries", "Bitcoin", "copper"), never the bare ticker:
  sources are searched and checked by that name.
- A ticker shown with a name in brackets is that thing and nothing else: "BP (Backpack)" under Crypto is the
  Backpack token, not the oil company.
- When a list of tradeable tickers is given, pick from it: write "tickers" exactly as listed and use the kind its
  heading stands for (stocks, funds and indices are "company"). A name that is not on the list goes in only when the
  user named it themselves. A short list of names that fit beats a long one padded with loose connections.

Rules for "why":
- Say what happens to this asset if the take plays out, and through what: who buys or sells more of it, what gets
  repriced, whose costs or sales change. One sentence, in the words you would use with a friend.
- Never define the asset ("gold is a precious metal", "a classic store of value", "a key industrial metal") and
  never restate the take. The user knows what gold is and what they just said.
- No filler: not "poised to", "set to gain", "benefits from the trend", "plays a key role", "a direct play on".
- If the user named the asset themselves, do not justify it: say what would move it most from here.
- "query" must find reporting or data on that mechanism (news, a filing, an analyst note), never an encyclopedia
  entry about the asset.`;

export async function expandTheme(model: Model, intent: Intent, reading?: string, menu?: Listing[]): Promise<Link[]> {
  // Shown the menu up front, the model builds from what can be traded instead of naming eight things we then drop.
  const tradeable = menu?.length ? `\n\nTradeable tickers:\n${menuText(menu)}` : "";
  const { links } = await askJson(model, ExpansionSchema, {
    system: EXPAND_SYSTEM,
    user: `Take: ${intent.theme}\n${reading ? `Read as: ${reading}\n` : ""}Stance: ${intent.stance}\nExclude: ${intent.exclude.join(", ") || "nothing"}${tradeable}`,
  });
  const excluded = intent.exclude.map(normalize);
  return links.filter((link) => !excluded.some((name) => name && normalize(link.entity).includes(name)));
}

export interface Evidence {
  url: string;
  title: string;
  /** Verbatim from the page. */
  quote: string;
}

export interface SourcedLink extends Link {
  evidence: Evidence;
}

export interface DroppedLink {
  entity: string;
  side: Side;
  reason: string;
}

const CitationSchema = z.object({
  /** Index into the pages given, or null when none of them states the relationship. */
  doc: z.number().int().nullable(),
  /** A sentence copied character for character from that page. */
  quote: z.string().nullable(),
  /** A second sentence from the same page, when one sentence cannot show both the relationship and the take's condition. */
  also: z.string().nullish(),
});

const CITE_SYSTEM = `You check one claimed relationship against pages we fetched. Pick the page that states it and copy the one
sentence that does, character for character. If no page states it, say so; a wrong citation costs the user money.
When the user's take sets a condition on who or what belongs (a trait, a habit, a kind of person), copy the sentence
that shows this link meets that condition: that is the part most likely to be wrong. When no single sentence shows
both the relationship and the condition (one says who he married, another says where she is from), give the second
sentence from the same page as "also".

Return JSON: { "doc": index of the page, or null, "quote": the sentence copied exactly from that page, or null,
  "also": a second sentence copied exactly from the same page, or null }`;

/** Finds a page that states the link and a verbatim quote from it. Undefined when we could not verify one. */
export async function cite(model: Model, searcher: Searcher, link: Link, take?: string, named = false): Promise<Evidence | undefined> {
  // An asset the user named themselves ("gold is the only real money") has no relationship to prove. Its source is
  // the page that says what it is, so that page is what we look for and the sentence we ask for.
  const docs = await searcher.search(named ? link.entity : link.query, 3);
  if (docs.length === 0) return undefined;
  const terms = [link.entity, ...link.tickers, ...link.path];
  // A condition on a person (descent, upbringing, habits) is stated in the first paragraphs of their page, which
  // rarely repeat the names in the claim, so with a take to check the opening is shown more generously.
  const pages = docs.map((doc, i) => `[${i}] ${doc.title} (${doc.url})\n${passages(doc.text, terms, 3000, take ? 6 : 1)}`).join("\n\n");
  const citation = await askJson(model, CitationSchema, {
    system: CITE_SYSTEM,
    user: named
      ? `Claim: ${link.entity} is what the user asked for by name. Copy the sentence that says what ${link.entity} is.\n\nPages:\n${pages}`
      : `${take ? `Take: ${take}\n` : ""}Claim: ${link.path.join(" → ")}. ${link.why}\n\nPages:\n${pages}`,
  });
  const doc = citation.doc === null ? undefined : docs[citation.doc];
  if (!doc || !citation.quote || !supports(doc, citation.quote, link)) return undefined;
  // The second sentence is held to the same rule: on the page, word for word. One that is not is left out.
  const also = citation.also?.trim();
  const second = also && also.length >= 20 && normalize(doc.text).includes(normalize(also)) && normalize(also) !== normalize(citation.quote);
  return { url: doc.url, title: doc.title, quote: second ? `${citation.quote.trim()} […] ${also}` : citation.quote.trim() };
}

/** Does the user's own sentence name this asset, by its name or one of its tickers, as a whole word? */
export function namedInTake(theme: string, link: Pick<Link, "entity" | "tickers">): boolean {
  const text = normalize(theme);
  return [link.entity, ...link.tickers]
    .map((name) => normalize(name).replace(/^\$/, ""))
    .filter((name) => name.length > 1)
    .some((name) => new RegExp(`(^|[^\\p{L}\\p{N}])\\$?${escapeRegExp(name)}($|[^\\p{L}\\p{N}])`, "u").test(text));
}

const HoldsSchema = z.object({
  /** What the sentence itself says, in a few words. Asked first so the verdict follows from the sentence. */
  shows: z.string(),
  holds: z.boolean(),
});

const HOLDS_SYSTEM = `You are the last check before an asset goes into a user's basket. The user's take says who or what belongs
in it. You get the take, the chain that is claimed to connect it to one asset, and one sentence quoted from a page.

Decide whether the quoted text (one sentence, or two joined by […]) shows that this chain meets the take. Use only
what it says. What plainly follows from the words counts (parents who were Chinese immigrants: of Asian descent);
a guess does not (from a surname, a look, a job), and neither does something only you know. Slang in the take
means what people use it to mean; when a "Read as" line is given, that is the test, and the sentence has to state
it in its own plain words. The sentence does not have
to mention the asset when the chain's subject is a person; it has to show the part of the take that singles them out.

Return JSON: { "shows": what the sentence states, in a few words, "holds": true or false }`;

/**
 * Whether the quote shows the link belongs in this take. `supports` proves the sentence is on the page; this asks
 * whether the sentence says the thing. Without it "Short companies whose CEO has X" kept any CEO whose page had a
 * sentence in it.
 */
export async function holds(model: Model, take: string, link: Link, evidence: Evidence): Promise<boolean> {
  const verdict = await askJson(model, HoldsSchema, {
    system: HOLDS_SYSTEM,
    user: `Take: ${take}\nChain: ${link.path.join(" → ")} → ${link.entity}\nSentence (from "${evidence.title}"): ${evidence.quote}`,
  });
  return verdict.holds;
}

/**
 * The parts of a page worth showing the model: the opening, then the paragraphs that mention the most of the
 * names in the claim. A relationship is often stated deep in a long article.
 */
export function passages(text: string, terms: string[], budget = 3000, lead = 1): string {
  const paragraphs = text.split(/\n+/).filter((p) => p.trim().length > 0);
  const wanted = terms.map(normalize).filter((term) => term.length > 1);
  const ranked = paragraphs
    .map((paragraph, index) => {
      const lower = normalize(paragraph);
      return { paragraph, index, hits: wanted.filter((term) => lower.includes(term)).length };
    })
    .sort((a, b) => Number(b.index < lead) - Number(a.index < lead) || (a.index < lead && b.index < lead ? a.index - b.index : 0) || b.hits - a.hits || a.index - b.index);
  const kept: typeof ranked = [];
  let used = 0;
  for (const item of ranked) {
    if (item.index >= lead && item.hits === 0) break;
    const room = budget - used;
    if (room < 200) break;
    kept.push({ ...item, paragraph: item.paragraph.slice(0, room) });
    used += Math.min(item.paragraph.length, room);
  }
  return kept
    .sort((a, b) => a.index - b.index)
    .map((item) => item.paragraph)
    .join("\n");
}

/**
 * The check the model cannot talk its way past: the quote is really in the page, it is long enough to say
 * something, and the page names the entity (or one of its tickers).
 */
export function supports(doc: Doc, quote: string, link: Pick<Link, "entity" | "tickers">): boolean {
  const text = normalize(doc.text);
  const wanted = normalize(quote);
  if (wanted.length < 20 || !text.includes(wanted)) return false;
  const page = `${normalize(doc.title)} ${text}`;
  const tickerNamed = link.tickers.some((ticker) => new RegExp(`\\b${escapeRegExp(ticker.toLowerCase())}\\b`).test(page));
  return page.includes(normalize(link.entity)) || tickerNamed;
}

// --- holding the model to what we can actually trade ---

const CLASSES_FOR_KIND: Record<Link["kind"], AssetClass[]> = {
  company: ["equity", "private"],
  token: ["crypto"],
  commodity: ["commodity"],
  macro: ["fx", "rates"],
};

const MENU_HEADINGS: [AssetClass, string][] = [
  ["equity", "Stocks and indices"],
  ["private", "Private companies (pre-IPO)"],
  ["commodity", "Commodities"],
  ["crypto", "Crypto"],
  // These two trade the rate itself, so the direction is not the one a stock picker assumes.
  ["fx", "Currencies, kind \"macro\" (each ticker is the pair in brackets; long means the first currency of the pair rises)"],
  ["rates", "US Treasury yields, kind \"macro\" (the ticker is the yield: long 10Y = yields rise; expecting rate cuts is short)"],
];

/** The menu as the model reads it: tickers grouped by what they are. */
export function menuText(menu: Listing[]): string {
  return MENU_HEADINGS.map(([assetClass, heading]) => {
    // A ticker is shown with the venue's name for it: "HYPE (Hyperliquid)", "BP (Backpack)".
    const named = new Map(menu.filter((l) => l.assetClass === assetClass && l.name).map((l) => [l.ticker, l.name!]));
    const sameTicker = (ticker: string) => menu.filter((l) => l.ticker === ticker).length > 1;
    const tickers = menu
      .filter((l) => l.assetClass === assetClass)
      .map((l) => l.ticker)
      .sort()
      .map((ticker) => (named.has(ticker) ? `${ticker} (${named.get(ticker)})` : sameTicker(ticker) ? `${ticker} (the ${assetClass === "crypto" ? "token" : assetClass} of that ticker)` : ticker))
      // A currency ticker is shown with its pair and what going long means: "JPY" alone reads the wrong way round.
      .map((ticker) => (assetClass === "fx" && FX_PAIRS[ticker] ? `${ticker} [${FX_PAIRS[ticker].pair}: long = ${FX_PAIRS[ticker].long}]` : ticker));
    return tickers.length ? `${heading}: ${tickers.join(", ")}` : "";
  })
    .filter(Boolean)
    .join("\n");
}

/** Is the link something on the menu, as the kind of thing the model says it is? */
export function onMenu(link: Pick<Link, "tickers" | "kind">, menu: Listing[]): boolean {
  const wanted = new Set(link.tickers.map((t) => t.trim().replace(/^\$/, "").replace(/\s*\(.*$/, "").toUpperCase()));
  return menu.some((l) => wanted.has(l.ticker.toUpperCase()) && CLASSES_FOR_KIND[link.kind].includes(l.assetClass));
}

/**
 * The model picks tickers from the menu, and it can file one under the wrong name: it wanted Hedera, we do not list
 * HBAR, and it wrote HYPE (seen 2026-12-06: a leg called "Hedera" that bought Hyperliquid). Every other check reads
 * the name, so nothing caught it. Here each listed ticker is compared with the name it sits under (`sameAsset`, no
 * model involved); a ticker that is something else is taken off the link, and a link left with nothing we list is
 * dropped.
 */
export function rightTickers(menu: Listing[], intent: Intent, fit: { links: Link[]; dropped: DroppedLink[] }): { links: Link[]; dropped: DroppedLink[] } {
  const bare = (t: string) => t.trim().replace(/^\$/, "").replace(/\s*\(.*$/, "").toUpperCase();
  const listing = (link: Link, ticker: string) =>
    menu.find((l) => l.ticker.toUpperCase() === bare(ticker) && CLASSES_FOR_KIND[link.kind].includes(l.assetClass));
  const links: Link[] = [];
  const dropped = [...fit.dropped];
  for (const link of fit.links) {
    const tickers = link.tickers.filter((t) => {
      const l = listing(link, t);
      return !l || sameAsset(link.entity, l);
    });
    // The leg is named after what is listed, so the name the user reads and the thing bought cannot differ.
    const first = tickers.map((t) => listing(link, t)).find((l) => l);
    const shown = first && shownName(first);
    if (onMenu({ ...link, tickers }, menu) || tickers.length === link.tickers.length) links.push({ ...link, tickers, ...(shown ? { shown } : {}) });
    // What the model wanted is not listed. The user hears about it only when they asked for it by name.
    else if (namedInTake(intent.theme, { ...link, tickers }) && !dropped.some((d) => d.entity === link.entity)) {
      dropped.push({ entity: link.entity, side: link.side, reason: "not listed on any venue we trade on" });
    }
  }
  return { links, dropped };
}

/**
 * A ticker that is on the menu under another kind (the model calls TLT "macro"; we list it with the stocks) is still
 * the thing we list, so the link takes the kind the menu has it under instead of being dropped as "not listed".
 */
export function fixKind<T extends Pick<Link, "tickers" | "kind">>(link: T, menu: Listing[]): T {
  if (onMenu(link, menu)) return link;
  const wanted = new Set(link.tickers.map((t) => t.trim().replace(/^\$/, "").replace(/\s*\(.*$/, "").toUpperCase()));
  const listing = menu.find((l) => wanted.has(l.ticker.toUpperCase()));
  const kind = listing && (Object.keys(CLASSES_FOR_KIND) as Link["kind"][]).find((k) => CLASSES_FOR_KIND[k].includes(listing.assetClass));
  return kind ? { ...link, kind } : link;
}

const REFIT_SYSTEM = `You are fitting an investing basket to what can actually be traded. Some of the ideas below are not
listed on our venues. Build the final list choosing only from the list of tradeable tickers given.

Keep the ideas that are listed. For each idea that is not, look for the closest thing on the list that still
expresses the user's take, and say honestly why it stands in. If nothing on the list fits, leave it out: a smaller
basket that is true to the take beats a padded one. You may also add something from the list that fits the take
and was missed.

Return JSON: { "links": [ { "entity", "kind", "tickers", "path", "side", "why", "query" } ] } in the same format as the
ideas, most important first, at most 8. "tickers" must come from the list. Every link is still checked against a
source, so "query" must find a page that states the relationship in "path".

"why" is one sentence the user reads: what happens to this asset if the take plays out, and through what. Never
define the asset or restate the take, and no filler ("poised to", "set to gain", "a direct play on"). For a stand-in,
say plainly what it stands in for.`;

/**
 * Keeps the model inside the menu. Ideas that are listed stay; for the rest the model gets one chance to pick
 * substitutes from the menu. Whatever it answers, only tickers that are really on the menu get through.
 */
export async function fitToMenu(
  model: Model,
  menu: Listing[],
  intent: Intent,
  ideas: Link[],
  tried: { entity: string; reason: string }[] = [],
): Promise<{ links: Link[]; dropped: DroppedLink[] }> {
  ideas = ideas.map((idea) => fixKind(idea, menu));
  const listed = ideas.filter((idea) => onMenu(idea, menu));
  const missing = ideas.filter((idea) => !onMenu(idea, menu));
  // Only what the user asked for by name is reported as not listed. The model's own ideas that we cannot trade
  // were never promised to anyone, and a list of them reads as a list of failures.
  const dropped: DroppedLink[] = missing
    .filter((idea) => namedInTake(intent.theme, idea))
    .map((idea) => ({
      entity: idea.entity,
      side: idea.side,
      reason: "not listed on any venue we trade on",
    }));
  if (missing.length === 0 && tried.length === 0) return { links: listed, dropped };

  const brief = (idea: Link) => `- ${idea.entity} (${idea.tickers.join("/")}), ${idea.side}: ${idea.why}`;
  const user = [
    `Take: ${intent.theme}`,
    `Stance: ${intent.stance}`,
    `Exclude: ${intent.exclude.join(", ") || "nothing"}`,
    `\nListed ideas (keep these):\n${listed.map(brief).join("\n") || "(none)"}`,
    `\nIdeas that are NOT listed (replace from the list, or leave out):\n${missing.map(brief).join("\n") || "(none)"}`,
    tried.length ? `\nAlready tried and rejected, do not propose again:\n${tried.map((t) => `- ${t.entity}: ${t.reason}`).join("\n")}` : "",
    `\nTradeable tickers:\n${menuText(menu)}`,
  ].join("\n");

  const answer = await askJson(model, ExpansionSchema, { system: REFIT_SYSTEM, user }).catch(() => undefined);
  const excluded = [...intent.exclude, ...tried.map((t) => t.entity)].map(normalize);
  const fitted = (answer?.links ?? [])
    .map((link) => fixKind(link, menu))
    .filter((link) => onMenu(link, menu))
    .filter((link) => !excluded.some((name) => name && normalize(link.entity).includes(name)));
  // An empty or unusable answer must not cost us the ideas that were fine to begin with.
  return { links: fitted.length > 0 ? fitted : listed, dropped };
}

/**
 * Several sources as one: each is asked, the pages come back in the order the sources are given. One source being
 * down does not hide the others; all of them down is an error.
 */
export function anySource(...sources: Searcher[]): Searcher {
  return {
    async search(query, limit) {
      const results = await Promise.allSettled(sources.map((source) => source.search(query, limit)));
      if (results.length > 0 && results.every((r) => r.status === "rejected")) throw (results[0] as PromiseRejectedResult).reason;
      return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    },
  };
}

// --- search first: find the page that already gathers the answer, and take the candidates from it ---

const SearchPlanSchema = z.object({ queries: z.array(z.string().min(1)).max(4) });

const PLAN_SYSTEM = `You plan the web searches for one investing "take". The best evidence is a page that already gathers the
answer: a list, a profile of the group, an article naming who belongs and what they went on to found, run or fund.

Write up to 3 searches a person would type to find such pages. Keep them short. Spell names out: put a firm's full
name next to its initials or nickname. Vary the angle: the group's own page, "alumni" or "former employees who
founded", "companies founded by". When the take is not about a group of people or companies (one asset, a price
view, a macro event), return no queries.

Return JSON: { "queries": [ ... ] }`;

const FoundSchema = z.object({ links: lenientLinks(LinkSchema.extend({ doc: z.number().int(), quote: z.string().min(1) })) });

const EXTRACT_SYSTEM = `You are the research step of Monktrader, a vibe investing app. You get a user's "take" and pages found for it.
From what these pages state, and only from that, list the things one can trade that the take leads to: public
companies, crypto tokens, commodities. Do not add a name from memory; a name no page states is left out.

Return JSON: { "links": [ {
  "entity": the company, token or commodity (never a person),
  "kind": "company" | "token" | "commodity" | "macro" (macro = a currency or an interest rate),
  "tickers": tickers it trades under, most common first,
  "path": the chain from the take to the entity, e.g. ["PayPal Mafia", "Peter Thiel", "co-founded", "Palantir"],
  "side": "long" or "short" for this entity given the user's stance,
  "why": one short line the user will read as the reason this is in the basket,
  "query": a short web search that would confirm this one relationship, e.g. "Peter Thiel co-founded Palantir",
  "doc": the index of the page that states it,
  "quote": one sentence copied character for character from that page that states the relationship and names the entity
} ] }

Most important first, at most 10. Prefer large, widely traded names: the next step keeps only what our venues list.`;

/** How much of each found page the model reads. Lists of members sit in the body, so this is generous. */
const PAGE_BUDGET = 7000;

/**
 * Candidates taken from pages instead of the model's memory, each already carrying the sentence that states it.
 * Empty when the take is not about a group, when nothing was found, or when the search is down: the caller then
 * goes on with what the model knows.
 */
export async function discover(model: Model, searcher: Searcher, intent: Intent, reading?: string): Promise<SourcedLink[]> {
  const take = `Take: ${intent.theme}\n${reading ? `Read as: ${reading}\n` : ""}Stance: ${intent.stance}`;
  const { queries } = await askJson(model, SearchPlanSchema, { system: PLAN_SYSTEM, user: take });
  if (queries.length === 0) return [];
  const results = await Promise.allSettled(queries.slice(0, 3).map((query) => searcher.search(query, 3)));
  const pages: Doc[] = [];
  for (const doc of results.flatMap((r) => (r.status === "fulfilled" ? r.value : []))) {
    if (pages.length < 6 && !pages.some((seen) => seen.url === doc.url)) pages.push(doc);
  }
  if (pages.length === 0) return [];
  const shown = pages.map((doc, i) => `[${i}] ${doc.title} (${doc.url})\n${doc.text.slice(0, PAGE_BUDGET)}`).join("\n\n");
  const { links } = await askJson(model, FoundSchema, {
    system: EXTRACT_SYSTEM,
    user: `${take}\nExclude: ${intent.exclude.join(", ") || "nothing"}\n\nPages:\n${shown}`,
  });
  const excluded = intent.exclude.map(normalize);
  const found: SourcedLink[] = [];
  for (const { doc: index, quote, ...link } of links) {
    const doc = pages[index];
    // Same rule as any citation: the sentence is on the page, word for word, and the page names the entity.
    if (!doc || !supports(doc, quote, link)) continue;
    if (excluded.some((name) => name && normalize(link.entity).includes(name))) continue;
    if (found.some((seen) => normalize(seen.entity) === normalize(link.entity))) continue;
    found.push({ ...link, evidence: { url: doc.url, title: doc.title, quote: quote.trim() } });
  }
  return found;
}

/** How many links are checked against sources at once. Each check is a search and a model call. */
const CHECKS_AT_ONCE = 4;

class SourceUnreachable extends Error {}

/** Below this many sourced links we ask the model once more for replacements from the menu. */
export const ENOUGH_LINKS = 3;

export async function research(
  deps: { model: Model; searcher: Searcher; catalog?: Catalog },
  intent: Intent,
): Promise<{ sourced: SourcedLink[]; dropped: DroppedLink[]; reading?: string }> {
  // A reading we could not get is not a reason to stop: the take is then checked in its own words.
  // Without a menu (venue data unreachable) the ideas go through as they are and product mapping drops what is not listed.
  const [reading, menu] = await Promise.all([
    readTake(deps.model, intent.theme).catch(() => undefined),
    deps.catalog ? deps.catalog.listed().catch(() => undefined) : undefined,
  ]);
  // Two ways to candidates, side by side: pages that already gather the answer, and what the model knows.
  const [found, recalled] = await Promise.all([
    discover(deps.model, deps.searcher, intent, reading).catch(() => [] as SourcedLink[]),
    expandTheme(deps.model, intent, reading, menu),
  ]);
  // What a page stated comes first; the model's own ideas fill in behind it.
  const proven = new Map(found.map((link) => [normalize(link.entity), link.evidence]));
  const ideas: Link[] = [...found.map(({ evidence: _evidence, ...link }) => link), ...recalled.filter((link) => !proven.has(normalize(link.entity)))];
  // What the source has to show: the take, and how we read it when it needed reading.
  const take = reading ? `${intent.theme}\nRead as: ${reading}` : intent.theme;
  const fitted = menu ? rightTickers(menu, intent, await fitToMenu(deps.model, menu, intent, ideas)) : { links: ideas, dropped: [] };
  // Several links often share a search (the same "X mafia" page), so each query runs once.
  const searches = new Map<string, Promise<Doc[]>>();
  const searcher: Searcher = {
    search(query, limit) {
      const key = `${limit}:${query}`;
      if (!searches.has(key)) {
        searches.set(
          key,
          deps.searcher.search(query, limit).catch((err) => {
            throw new SourceUnreachable(String(err));
          }),
        );
      }
      return searches.get(key)!;
    },
  };

  const sourced: SourcedLink[] = [];
  const dropped: DroppedLink[] = [...fitted.dropped];
  const check = async (links: Link[]) => {
    const fresh = links.filter((link, i) => !sourced.some((done) => done.entity === link.entity) && links.findIndex((l) => l.entity === link.entity) === i);
    // Each link is its own question ("did X found Y?"), so they are asked side by side, a few at a time, and
    // the results are kept in the model's order.
    const verdicts: (Evidence | string)[] = new Array(fresh.length);
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < fresh.length; i = next++) {
        const link = fresh[i];
        try {
          // A candidate that came from a page already has its sentence; the others are searched for.
          const named = namedInTake(intent.theme, link);
          const evidence = proven.get(normalize(link.entity)) ?? (await cite(deps.model, searcher, link, take, named));
          if (!evidence) verdicts[i] = "no source we could verify for this link";
          // Only a take that sets a condition has something more to show than the relationship itself, and an
          // asset the user named is in the take by definition.
          else if (reading && !named && !(await holds(deps.model, take, link, evidence))) verdicts[i] = "the source we found does not show it fits your take";
          else verdicts[i] = evidence;
        } catch (err) {
          // A search that failed is not the same as "no source": the link may be true, we just could not check it.
          // A model that could not produce a citation counts as no source. Either way, no leg.
          verdicts[i] = err instanceof SourceUnreachable ? "could not reach a source to check this link" : "no source we could verify for this link";
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHECKS_AT_ONCE, fresh.length) }, worker));
    fresh.forEach((link, i) => {
      const verdict = verdicts[i];
      if (typeof verdict === "string") dropped.push({ entity: link.entity, side: link.side, reason: verdict });
      else sourced.push({ ...link, evidence: verdict });
    });
  };
  await check(fitted.links);

  // Too thin after the source check: one more round, telling the model what failed so it looks elsewhere on the menu.
  if (menu && sourced.length < ENOUGH_LINKS) {
    const tried = dropped.filter((d) => d.reason !== "not listed on any venue we trade on");
    const again = rightTickers(menu, intent, await fitToMenu(deps.model, menu, intent, sourced, tried.map((d) => ({ entity: d.entity, reason: d.reason }))));
    await check(again.links);
  }
  return { sourced, dropped, ...(reading ? { reading } : {}) };
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A keyless searcher over English Wikipedia, enough to run the pipeline today: founders, executives, "X mafia"
 * alumni and company facts are there. News and what people said are not; `tavily.ts` searches the web for those.
 */
export function wikipediaSearcher(
  fetchFn: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Searcher {
  // Baskets on one theme keep landing on the same few pages; fetch each once.
  const pagesByTitle = new Map<string, Doc | undefined>();
  const api = async (params: Record<string, string>): Promise<unknown> => {
    const url = new URL("https://en.wikipedia.org/w/api.php");
    url.search = new URLSearchParams({ action: "query", format: "json", ...params }).toString();
    for (let attempt = 0; ; attempt++) {
      const res = await fetchFn(url, { headers: { "user-agent": "monktrader-research/0.0" } });
      if (res.ok) return res.json();
      if (res.status !== 429 || attempt === 3) throw new Error(`wikipedia answered ${res.status}`);
      // Rate limited. Wait as long as it asks, or back off 2, 4, 8 seconds.
      const asked = Number(res.headers.get("retry-after"));
      await sleep(Math.min(asked > 0 ? asked * 1000 : 2000 * 2 ** attempt, 10_000));
    }
  };
  return {
    async search(query, limit = 3) {
      const hits = (await api({ list: "search", srsearch: query, srlimit: String(limit) })) as {
        query?: { search?: { title: string }[] };
      };
      // The API returns one full-text extract per request, so each page is its own call.
      const pages = [];
      for (const { title } of hits.query?.search ?? []) {
        if (!pagesByTitle.has(title)) {
          const body = (await api({ prop: "extracts|info", explaintext: "1", inprop: "url", redirects: "1", titles: title })) as {
            query?: { pages?: Record<string, { title: string; extract?: string; fullurl?: string }> };
          };
          const page = Object.values(body.query?.pages ?? {})[0];
          pagesByTitle.set(title, page?.extract && page.fullurl ? { url: page.fullurl, title: page.title, text: page.extract } : undefined);
        }
        pages.push(pagesByTitle.get(title));
      }
      return pages.filter((page): page is Doc => page !== undefined);
    },
  };
}
