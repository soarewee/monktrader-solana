import { describe, expect, it } from "vitest";
import { z } from "zod";
import { askJson } from "../src/model.js";
import { type Link, cite, namedInTake, passages, research, supports, wikipediaSearcher } from "../src/research.js";
import { ELON_CITATIONS, ELON_LINKS, ELON_SEARCH, TESLA_PAGE, scriptedModel } from "./fixture.js";

const tesla = { entity: "Tesla", tickers: ["TSLA"] };

describe("source check", () => {
  it("accepts a quote that is in the page, whatever the spacing or quote marks", () => {
    expect(supports(TESLA_PAGE, "Elon Musk has served  as CEO of Tesla since 2008", tesla)).toBe(true);
    expect(supports({ ...TESLA_PAGE, text: "Musk said “Tesla is my life’s work” in 2020." }, 'Musk said "Tesla is my life\'s work" in 2020.', tesla)).toBe(true);
  });

  it("rejects a quote the page does not contain, or one too short to say anything", () => {
    expect(supports(TESLA_PAGE, "Elon Musk is the secret majority owner of McDonald's Corporation.", tesla)).toBe(false);
    expect(supports(TESLA_PAGE, "CEO of Tesla", tesla)).toBe(false);
  });

  it("rejects a real quote from a page that never names the entity", () => {
    const quote = "Elon Musk has served as CEO of Tesla since 2008 and is its largest shareholder.";
    expect(supports(TESLA_PAGE, quote, { entity: "McDonald's", tickers: ["MCD"] })).toBe(false);
    // A ticker counts, but only as a whole word.
    const page = { url: "https://x.example", title: "Holdings", text: "The fund's largest position is TSLA, held since 2019 by the trust." };
    expect(supports(page, "The fund's largest position is TSLA, held since 2019", tesla)).toBe(true);
    expect(supports(page, "The fund's largest position is TSLA, held since 2019", { entity: "Tessellate", tickers: ["TSL"] })).toBe(false);
  });

  it("drops links without a verified source and keeps the rest", async () => {
    const model = scriptedModel({ intent: () => ({}), links: ELON_LINKS, citations: ELON_CITATIONS });
    const intent = { theme: "bullish on Elon Musk", stance: "long" as const, amountUsd: 100, horizon: null, mode: "paper" as const, exclude: ["Boring"] };
    const { sourced, dropped } = await research({ model, searcher: ELON_SEARCH }, intent);
    // "Boring" was excluded by the user, so it is not even looked up.
    expect(sourced.map((l) => l.entity)).toEqual(["Tesla", "Dogecoin"]);
    expect(sourced[0].evidence).toEqual({ url: TESLA_PAGE.url, title: "Tesla, Inc.", quote: ELON_CITATIONS.Tesla.quote });
    expect(dropped.map((l) => l.entity)).toEqual(["McDonald's"]);
  });
});

describe("fit check", () => {
  it("drops a link whose quote is real but does not show it fits the take", async () => {
    // The sentence is on the page and the page names the asset, yet it says nothing about what the take asks for.
    const model = scriptedModel({ intent: () => ({}), links: ELON_LINKS, citations: ELON_CITATIONS, misfits: ["Dogecoin"], reading: "Companies whose chief executive is reported to sleep at work." });
    const intent = { theme: "companies whose CEO sleeps at the factory", stance: "long" as const, amountUsd: 100, horizon: null, mode: "paper" as const, exclude: ["Boring"] };
    const { sourced, dropped, reading } = await research({ model, searcher: ELON_SEARCH }, intent);
    expect(reading).toBe("Companies whose chief executive is reported to sleep at work.");
    expect(sourced.map((l) => l.entity)).toEqual(["Tesla"]);
    expect(dropped).toContainEqual({ entity: "Dogecoin", side: "long", reason: "the source we found does not show it fits your take" });
    // The citation step is told the take, so it looks for the sentence that shows the condition.
    expect(model.calls.some((user) => user.includes("Read as: Companies whose chief executive is reported to sleep at work.\nClaim:"))).toBe(true);
  });
});

describe("two-sentence citation", () => {
  const link = ELON_LINKS[0] as Link;
  const twoPart = (also: string) =>
    scriptedModel({ intent: () => ({}), links: [link], citations: { Tesla: { doc: 0, quote: "Elon Musk has served as CEO of Tesla since 2008", also } as never } });

  it("keeps a second sentence only when it is on the page too", async () => {
    const search = { search: async () => [TESLA_PAGE] };
    const real = await cite(twoPart("Tesla, Inc. is an American multinational automotive and clean energy company."), search, link, "a take");
    expect(real?.quote).toBe("Elon Musk has served as CEO of Tesla since 2008 […] Tesla, Inc. is an American multinational automotive and clean energy company.");
    const invented = await cite(twoPart("Tesla is secretly owned by a rival carmaker in Germany."), search, link, "a take");
    expect(invented?.quote).toBe("Elon Musk has served as CEO of Tesla since 2008");
  });

  it("shows the opening paragraphs of a page when there is a take to check", () => {
    const text = ["Opening line.", "Born to parents who came from elsewhere.", "Unrelated third paragraph.", "Tesla is mentioned here."].join("\n");
    expect(passages(text, ["Tesla"])).toBe("Opening line.\nTesla is mentioned here.");
    expect(passages(text, ["Tesla"], 3000, 2)).toBe("Opening line.\nBorn to parents who came from elsewhere.\nTesla is mentioned here.");
  });
});

describe("an asset the user named", () => {
  it("is recognised by name or ticker as a whole word", () => {
    expect(namedInTake("Gold is the only real money", { entity: "Gold", tickers: ["GOLD"] })).toBe(true);
    expect(namedInTake("$BTC over everything", { entity: "Bitcoin", tickers: ["BTC"] })).toBe(true);
    expect(namedInTake("The metaverse is dead", { entity: "Meta", tickers: ["META"] })).toBe(false);
    expect(namedInTake("I'm bullish on Elon Musk", { entity: "Tesla", tickers: ["TSLA"] })).toBe(false);
  });

  it("is sourced from the page that says what it is, not from a claim about it", async () => {
    const gold = { entity: "Gold", kind: "commodity", tickers: ["GOLD"], path: ["Gold is the only real money", "Gold"], side: "long", why: "You asked for gold.", query: "gold as real money long exposure" };
    const page = { url: "https://en.wikipedia.org/wiki/Gold", title: "Gold", text: "Gold is a chemical element and a precious metal that has been used as money throughout history." };
    const asked: string[] = [];
    const searcher = { search: async (query: string) => (asked.push(query), query === "Gold" ? [page] : []) };
    const model = scriptedModel({ intent: () => ({}), links: [gold], citations: {} });
    const answer = model.complete.bind(model);
    model.complete = async (req) =>
      req.system.includes("check one claimed relationship") && req.user.includes("asked for by name")
        ? JSON.stringify({ doc: 0, quote: "Gold is a chemical element and a precious metal that has been used as money throughout history." })
        : answer(req);
    const intent = { theme: "Gold is the only real money", stance: "long" as const, amountUsd: 100, horizon: null, mode: "paper" as const, exclude: [] };
    const { sourced } = await research({ model, searcher }, intent);
    expect(sourced.map((l) => l.entity)).toEqual(["Gold"]);
    expect(asked).toEqual(["Gold"]);
  });
});

describe("search first", () => {
  const LIST_PAGE = {
    url: "https://en.wikipedia.org/wiki/PayPal_Mafia",
    title: "PayPal Mafia",
    text: "The PayPal Mafia is a group of former PayPal employees and founders.\nPeter Thiel, a PayPal co-founder, went on to co-found Palantir Technologies in 2003.\nMax Levchin later founded Affirm.",
  };
  const palantir = { entity: "Palantir", kind: "company", tickers: ["PLTR"], path: ["PayPal Mafia", "Peter Thiel", "co-founded", "Palantir"], side: "long", why: "Thiel co-founded it.", query: "Peter Thiel co-founded Palantir" };
  const intent = { theme: "Back the PayPal mafia", stance: "long" as const, amountUsd: 100, horizon: null, mode: "paper" as const, exclude: [] };

  it("takes candidates from a page that gathers the answer, with the sentence that states each", async () => {
    const asked: string[] = [];
    const searcher = { search: async (query: string) => (asked.push(query), query === "PayPal Mafia members companies founded" ? [LIST_PAGE] : []) };
    const model = scriptedModel({
      intent: () => ({}),
      links: [],
      citations: {},
      plan: ["PayPal Mafia members companies founded"],
      found: [
        { ...palantir, doc: 0, quote: "Peter Thiel, a PayPal co-founder, went on to co-found Palantir Technologies in 2003." },
        // Not on the page: the model added it from memory, so it is left out.
        { ...palantir, entity: "Tesla", tickers: ["TSLA"], doc: 0, quote: "Elon Musk, another member, became chief executive of Tesla." },
      ],
    });
    const { sourced } = await research({ model, searcher }, intent);
    expect(sourced.map((l) => l.entity)).toEqual(["Palantir"]);
    expect(sourced[0].evidence).toEqual({ url: LIST_PAGE.url, title: "PayPal Mafia", quote: "Peter Thiel, a PayPal co-founder, went on to co-found Palantir Technologies in 2003." });
    // The sentence came with the candidate, so no second search was needed for it.
    expect(asked).toEqual(["PayPal Mafia members companies founded"]);
  });

  it("goes on with what the model knows when the search is down", async () => {
    const down = { search: async () => Promise.reject(new Error("503")) };
    const model = scriptedModel({ intent: () => ({}), links: ELON_LINKS, citations: ELON_CITATIONS, plan: ["anything"] });
    const { sourced, dropped } = await research({ model, searcher: down }, intent);
    expect(sourced).toEqual([]);
    expect(dropped.every((d) => d.reason === "could not reach a source to check this link")).toBe(true);
  });
});

describe("source lookup", () => {
  it("says so when the source could not be reached, and searches a shared page once", async () => {
    const model = scriptedModel({ intent: () => ({}), links: ELON_LINKS.slice(0, 2).map((l) => ({ ...l, query: "same page" })), citations: ELON_CITATIONS });
    const intent = { theme: "t", stance: "long" as const, amountUsd: 100, horizon: null, mode: "paper" as const, exclude: [] };
    let searches = 0;
    const down = { search: async () => (searches++, Promise.reject(new Error("503"))) };
    const { sourced, dropped } = await research({ model, searcher: down }, intent);
    expect(sourced).toEqual([]);
    expect(dropped.map((d) => d.reason)).toEqual(Array(2).fill("could not reach a source to check this link"));
    expect(searches).toBe(1);
  });
});

describe("passages", () => {
  it("keeps the opening and the paragraphs that name the claim, within the budget", () => {
    const filler = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} is about factories and batteries and nothing else at all.`);
    const text = ["Tesla, Inc. is a company.", ...filler, "In 2008 Elon Musk became CEO of Tesla.", ...filler].join("\n");
    const shown = passages(text, ["Tesla", "Elon Musk", "CEO of"], 400);
    expect(shown.split("\n")).toEqual(["Tesla, Inc. is a company.", "In 2008 Elon Musk became CEO of Tesla."]);
  });
});

describe("wikipedia searcher", () => {
  it("searches, then fetches each page's text", async () => {
    const asked: string[] = [];
    const fake = (async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      asked.push(url.searchParams.get("list") ?? url.searchParams.get("titles") ?? "");
      const body = url.searchParams.has("list")
        ? { query: { search: [{ title: "PayPal Mafia" }, { title: "Empty" }] } }
        : url.searchParams.get("titles") === "PayPal Mafia"
          ? { query: { pages: { "1": { title: "PayPal Mafia", extract: "The PayPal Mafia is a group.", fullurl: "https://en.wikipedia.org/wiki/PayPal_Mafia" } } } }
          : { query: { pages: { "-1": { title: "Empty" } } } };
      return new Response(JSON.stringify(body));
    }) as typeof fetch;
    const searcher = wikipediaSearcher(fake);
    const docs = await searcher.search("PayPal mafia members", 2);
    expect(asked).toEqual(["search", "PayPal Mafia", "Empty"]);
    // A second search that lands on the same pages fetches none of them again.
    await searcher.search("PayPal mafia founders", 2);
    expect(asked).toEqual(["search", "PayPal Mafia", "Empty", "search"]);
    expect(docs).toEqual([{ url: "https://en.wikipedia.org/wiki/PayPal_Mafia", title: "PayPal Mafia", text: "The PayPal Mafia is a group." }]);
  });
});

describe("wikipedia rate limit", () => {
  it("waits as long as it is told and tries again", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      if (calls === 1) return new Response("slow down", { status: 429, headers: { "retry-after": "3" } });
      if (calls === 2) return new Response("slow down", { status: 429 });
      return new Response(JSON.stringify({ query: { search: [] } }));
    }) as typeof fetch;
    const slept: number[] = [];
    expect(await wikipediaSearcher(fake, async (ms) => void slept.push(ms)).search("anything")).toEqual([]);
    expect(slept).toEqual([3000, 4000]);
  });
});

describe("askJson", () => {
  const schema = z.object({ n: z.number() });
  it("reads JSON out of a chatty reply and retries once on the wrong shape", async () => {
    const replies = ['Sure! {"n": "seven"}', '```json\n{"n": 7}\n```'];
    const seen: string[] = [];
    const model = { complete: async ({ user }: { user: string }) => (seen.push(user), replies.shift()!) };
    expect(await askJson(model, schema, { system: "s", user: "u" })).toEqual({ n: 7 });
    expect(seen[1]).toContain("Your previous answer was rejected: n: Expected number, received string");
  });
  it("gives up after the second bad answer", async () => {
    const model = { complete: async () => "no json here" };
    await expect(askJson(model, schema, { system: "s", user: "u" })).rejects.toThrow("did not return the expected JSON");
  });
});
