import { z } from "zod";
import type { AssetClass, Side } from "./basket.js";
import type { Catalog, Listing } from "./catalog.js";
import type { Intent } from "./intent.js";
import { type Model, askJson } from "./model.js";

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
  kind: z.enum(["company", "token", "commodity"]),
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
export type Link = z.infer<typeof LinkSchema>;

const ExpansionSchema = z.object({ links: z.array(LinkSchema).max(12) });

const EXPAND_SYSTEM = `You are the research step of Monktrader, a vibe investing app. A user gives a "take": a person, a meme,
a company, an event or a joke. Expand it into things that can be traded: public companies, crypto tokens, commodities.
Follow the chain person → company → asset. Unusual takes are the point of the product; interpret them, don't refuse.

Return JSON: { "links": [ {
  "entity": the company, token or commodity to get exposure to (never a person),
  "kind": "company" | "token" | "commodity",
  "tickers": tickers it trades under, most common first,
  "path": the chain from the theme to the entity, e.g. ["Elon Musk", "CEO of", "Tesla"],
  "side": "long" or "short" for this entity given the user's stance,
  "why": one short line the user will read as the reason this is in the basket,
  "query": a web search that finds a page stating this relationship
} ] }

Rules:
- Most important links first, 4 to 10 of them. Prefer large, widely traded names: the next step keeps only
  what our venues list, and small or mid-cap companies usually are not listed.
- Only relationships you expect a public page to state plainly. Each one is checked against a source and dropped without one.
- "side" follows the user's stance: a short take shorts what the theme stands for and may go long what benefits.
- Leave out anything the user excluded.`;

export async function expandTheme(model: Model, intent: Intent): Promise<Link[]> {
  const { links } = await askJson(model, ExpansionSchema, {
    system: EXPAND_SYSTEM,
    user: `Take: ${intent.theme}\nStance: ${intent.stance}\nExclude: ${intent.exclude.join(", ") || "nothing"}`,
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
});

const CITE_SYSTEM = `You check one claimed relationship against pages we fetched. Pick the page that states it and copy the one
sentence that does, character for character. If no page states it, say so; a wrong citation costs the user money.

Return JSON: { "doc": index of the page, or null, "quote": the sentence copied exactly from that page, or null }`;

/** Finds a page that states the link and a verbatim quote from it. Undefined when we could not verify one. */
export async function cite(model: Model, searcher: Searcher, link: Link): Promise<Evidence | undefined> {
  const docs = await searcher.search(link.query, 3);
  if (docs.length === 0) return undefined;
  const terms = [link.entity, ...link.tickers, ...link.path];
  const pages = docs.map((doc, i) => `[${i}] ${doc.title} (${doc.url})\n${passages(doc.text, terms)}`).join("\n\n");
  const citation = await askJson(model, CitationSchema, {
    system: CITE_SYSTEM,
    user: `Claim: ${link.path.join(" → ")}. ${link.why}\n\nPages:\n${pages}`,
  });
  const doc = citation.doc === null ? undefined : docs[citation.doc];
  if (!doc || !citation.quote || !supports(doc, citation.quote, link)) return undefined;
  return { url: doc.url, title: doc.title, quote: citation.quote.trim() };
}

/**
 * The parts of a page worth showing the model: the opening, then the paragraphs that mention the most of the
 * names in the claim. A relationship is often stated deep in a long article.
 */
export function passages(text: string, terms: string[], budget = 3000): string {
  const paragraphs = text.split(/\n+/).filter((p) => p.trim().length > 0);
  const wanted = terms.map(normalize).filter((term) => term.length > 1);
  const ranked = paragraphs
    .map((paragraph, index) => {
      const lower = normalize(paragraph);
      return { paragraph, index, hits: wanted.filter((term) => lower.includes(term)).length };
    })
    .sort((a, b) => Number(b.index === 0) - Number(a.index === 0) || b.hits - a.hits || a.index - b.index);
  const kept: typeof ranked = [];
  let used = 0;
  for (const item of ranked) {
    if (item.index !== 0 && item.hits === 0) break;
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
};

const MENU_HEADINGS: [AssetClass, string][] = [
  ["equity", "Stocks and indices"],
  ["private", "Private companies (pre-IPO)"],
  ["commodity", "Commodities"],
  ["crypto", "Crypto"],
];

/** The menu as the model reads it: tickers grouped by what they are. */
export function menuText(menu: Listing[]): string {
  return MENU_HEADINGS.map(([assetClass, heading]) => {
    const tickers = menu.filter((l) => l.assetClass === assetClass).map((l) => l.ticker).sort();
    return tickers.length ? `${heading}: ${tickers.join(", ")}` : "";
  })
    .filter(Boolean)
    .join("\n");
}

/** Is the link something on the menu, as the kind of thing the model says it is? */
export function onMenu(link: Pick<Link, "tickers" | "kind">, menu: Listing[]): boolean {
  const wanted = new Set(link.tickers.map((t) => t.trim().replace(/^\$/, "").toUpperCase()));
  return menu.some((l) => wanted.has(l.ticker.toUpperCase()) && CLASSES_FOR_KIND[link.kind].includes(l.assetClass));
}

const REFIT_SYSTEM = `You are fitting an investing basket to what can actually be traded. Some of the ideas below are not
listed on our venues. Build the final list choosing only from the list of tradeable tickers given.

Keep the ideas that are listed. For each idea that is not, look for the closest thing on the list that still
expresses the user's take, and say honestly why it stands in. If nothing on the list fits, leave it out: a smaller
basket that is true to the take beats a padded one. You may also add something from the list that fits the take
and was missed.

Return JSON: { "links": [ { "entity", "kind", "tickers", "path", "side", "why", "query" } ] } in the same format as the
ideas, most important first, at most 8. "tickers" must come from the list. Every link is still checked against a
source, so "query" must find a page that states the relationship in "path".`;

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
  const listed = ideas.filter((idea) => onMenu(idea, menu));
  const missing = ideas.filter((idea) => !onMenu(idea, menu));
  const dropped: DroppedLink[] = missing.map((idea) => ({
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
    .filter((link) => onMenu(link, menu))
    .filter((link) => !excluded.some((name) => name && normalize(link.entity).includes(name)));
  // An empty or unusable answer must not cost us the ideas that were fine to begin with.
  return { links: fitted.length > 0 ? fitted : listed, dropped };
}

class SourceUnreachable extends Error {}

/** Below this many sourced links we ask the model once more for replacements from the menu. */
export const ENOUGH_LINKS = 3;

export async function research(
  deps: { model: Model; searcher: Searcher; catalog?: Catalog },
  intent: Intent,
): Promise<{ sourced: SourcedLink[]; dropped: DroppedLink[] }> {
  const ideas = await expandTheme(deps.model, intent);
  // Without a menu (venue data unreachable) the ideas go through as they are and product mapping drops what is not listed.
  const menu = deps.catalog ? await deps.catalog.listed().catch(() => undefined) : undefined;
  const fitted = menu ? await fitToMenu(deps.model, menu, intent, ideas) : { links: ideas, dropped: [] };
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
    // One link at a time: search providers rate-limit bursts, and order is the model's ranking.
    for (const link of links) {
      if (sourced.some((done) => done.entity === link.entity)) continue;
      const drop = (reason: string) => dropped.push({ entity: link.entity, side: link.side, reason });
      try {
        const evidence = await cite(deps.model, searcher, link);
        if (evidence) sourced.push({ ...link, evidence });
        else drop("no source we could verify for this link");
      } catch (err) {
        // A search that failed is not the same as "no source": the link may be true, we just could not check it.
        // A model that could not produce a citation counts as no source. Either way, no leg.
        drop(err instanceof SourceUnreachable ? "could not reach a source to check this link" : "no source we could verify for this link");
      }
    }
  };
  await check(fitted.links);

  // Too thin after the source check: one more round, telling the model what failed so it looks elsewhere on the menu.
  if (menu && sourced.length < ENOUGH_LINKS) {
    const tried = dropped.filter((d) => d.reason !== "not listed on any venue we trade on");
    const again = await fitToMenu(deps.model, menu, intent, sourced, tried.map((d) => ({ entity: d.entity, reason: d.reason })));
    await check(again.links);
  }
  return { sourced, dropped };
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
 * alumni and company facts are there. News and social posts are not, so recent events need another searcher.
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
