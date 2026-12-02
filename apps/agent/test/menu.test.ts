import { checkBasket } from "../src/basket.js";
import { describe, expect, it } from "vitest";
import { propose } from "../src/agent.js";
import { staticCatalog } from "../src/catalog.js";
import type { ReadyIntent } from "../src/intent.js";
import { fitToMenu, menuText, onMenu } from "../src/research.js";
import { TSLA_PERP, pages, scriptedModel } from "./fixture.js";

/** "AI will get too good": the model's first ideas are mid-caps no venue lists. */
const perp = (symbol: string, assetClass: "equity" | "private" | "crypto" = "equity") => ({
  ...TSLA_PERP,
  productId: assetClass === "crypto" ? symbol : `xyz:${symbol}`,
  symbol,
  assetClass,
  name: `${symbol} perp`,
  tickers: [symbol],
  entityKind: assetClass === "crypto" ? ("token" as const) : ("company" as const),
});
const CATALOG = staticCatalog([perp("NVDA"), perp("ADBE"), perp("IBM"), perp("ANTH", "private"), perp("DOGE", "crypto")]);

const link = (entity: string, ticker: string, side: "long" | "short", why: string) => ({
  entity,
  kind: "company" as const,
  tickers: [ticker],
  path: ["AI gets too good", side === "short" ? "replaces" : "needs", entity],
  side,
  why,
  query: entity,
});
const IDEAS = [
  link("Duolingo", "DUOL", "short", "AI tutors replace language apps"),
  link("Figma", "FIG", "short", "AI design tools replace design software"),
  link("NVIDIA", "NVDA", "long", "more AI needs more chips"),
];
const ADOBE = link("Adobe", "ADBE", "short", "stands in for Figma: AI image and design tools hit creative software");
const page = (entity: string) => ({
  url: `https://en.wikipedia.org/wiki/${entity}`,
  title: entity,
  text: `${entity} is a company whose business is directly affected by progress in artificial intelligence.`,
});
const SEARCH = pages({ NVIDIA: [page("NVIDIA")], Adobe: [page("Adobe")], IBM: [page("IBM")] });
const quote = (entity: string) => ({ doc: 0, quote: `${entity} is a company whose business is directly affected by progress in artificial intelligence.` });
const intent: ReadyIntent = { theme: "AI gets too good", stance: "mixed", amountUsd: 100, horizon: null, mode: "paper", exclude: [] };

describe("the model is held to what we can trade", () => {
  it("shows the menu grouped by kind and matches tickers to the right kind", async () => {
    const menu = await CATALOG.listed();
    expect(menuText(menu)).toBe("Stocks and indices: ADBE, IBM, NVDA\nPrivate companies (pre-IPO): ANTH\nCrypto: DOGE");
    expect(onMenu({ tickers: ["$nvda"], kind: "company" }, menu)).toBe(true);
    expect(onMenu({ tickers: ["ANTH"], kind: "company" }, menu)).toBe(true);
    // A company that happens to share a crypto ticker is not on the menu.
    expect(onMenu({ tickers: ["DOGE"], kind: "company" }, menu)).toBe(false);
    expect(onMenu({ tickers: ["DUOL"], kind: "company" }, menu)).toBe(false);
  });

  it("replaces ideas no venue lists with ones from the menu, and tells the user what went", async () => {
    const model = scriptedModel({
      intent: () => ({}),
      links: IDEAS,
      citations: { NVIDIA: quote("NVIDIA"), Adobe: quote("Adobe") },
      refit: () => [ADOBE, IDEAS[2]],
    });
    const proposal = await propose({ model, searcher: SEARCH, catalog: CATALOG }, intent);
    expect(proposal.legs.map((l) => [l.id, l.why])).toEqual([
      ["short-adbe", "stands in for Figma: AI image and design tools hit creative software"],
      ["long-nvda", "more AI needs more chips"],
    ]);
    expect(proposal.dropped.slice(0, 2)).toEqual([
      { entity: "Duolingo", side: "short", reason: "not listed on any venue we trade on" },
      { entity: "Figma", side: "short", reason: "not listed on any venue we trade on" },
    ]);
    // The model was shown the menu and what was missing.
    const asked = model.calls.find((c) => c.includes("Tradeable tickers:"))!;
    expect(asked).toContain("Stocks and indices: ADBE, IBM, NVDA");
    expect(asked).toContain("- Duolingo (DUOL), short: AI tutors replace language apps");
    expect(asked).toContain("Listed ideas (keep these):\n- NVIDIA (NVDA), long");
  });

  it("lets nothing through that is not on the menu, whatever the model answers", async () => {
    const menu = await CATALOG.listed();
    const invented = link("Chegg", "CHGG", "short", "also not listed");
    const model = scriptedModel({ intent: () => ({}), links: [], citations: {}, refit: () => [invented, IDEAS[0], ADOBE] });
    const fitted = await fitToMenu(model, menu, intent, IDEAS);
    expect(fitted.links.map((l) => l.entity)).toEqual(["Adobe"]);

    // An unusable answer keeps the ideas that were fine to begin with.
    const silent = scriptedModel({ intent: () => ({}), links: [], citations: {}, refit: () => [invented] });
    expect((await fitToMenu(silent, menu, intent, IDEAS)).links.map((l) => l.entity)).toEqual(["NVIDIA"]);
  });

  it("asks once more when the source check leaves the basket thin, and never re-proposes what failed", async () => {
    let round = 0;
    const model = scriptedModel({
      intent: () => ({}),
      links: IDEAS,
      // Adobe's source cannot be verified; IBM's can.
      citations: { NVIDIA: quote("NVIDIA"), Adobe: { doc: 0, quote: "Adobe is doomed, everybody knows it, trust this sentence." }, IBM: quote("IBM") },
      refit: () => (round++ === 0 ? [ADOBE, IDEAS[2]] : [ADOBE, IDEAS[2], link("IBM", "IBM", "long", "sells AI to enterprises")]),
    });
    const proposal = await propose({ model, searcher: SEARCH, catalog: CATALOG }, intent);
    expect(proposal.legs.map((l) => l.id)).toEqual(["long-nvda", "long-ibm"]);
    expect(proposal.dropped.map((d) => [d.entity, d.reason])).toContainEqual(["Adobe", "no source we could verify for this link"]);
    const second = model.calls.filter((c) => c.includes("Tradeable tickers:"))[1];
    expect(second).toContain("Already tried and rejected, do not propose again:\n- Adobe: no source we could verify for this link");
    expect(round).toBe(2);
  });
});

describe("prediction market search", () => {
  const market = (marketId: string, title: string, keywords: string[]) => ({
    marketId,
    rail: "jupiter-prediction" as "prediction" | "jupiter-prediction",
    venue: "polymarket" as "polymarket" | "limitless",
    title,
    rules: `Rules of ${marketId}.`,
    url: `https://polymarket.com/event/${marketId.toLowerCase()}`,
    closesAt: "2026-12-31T00:00:00.000Z",
    yesPriceUsd: 0.4,
    noPriceUsd: 0.61,
    volumeUsd: 50_000,
    keywords,
  });
  const EVENTS = staticCatalog([perp("NVDA")], [market("POLY-1", "Which company has the best AI coding model in December?", ["ai model", "ai coding"]), market("POLY-2", "Democrats win the House?", ["midterms"])]);

  it("searches by the model's keywords, so a take can reach a market its legs never name", async () => {
    const model = scriptedModel({
      intent: () => ({}),
      links: [IDEAS[2]],
      citations: { NVIDIA: quote("NVIDIA") },
      queries: ["AI coding", "OpenAI", "Will AI replace designers and should I sell everything I own?", "nvidia market cap this year maybe"],
      pick: { marketId: "POLY-1", outcome: "yes", why: "bets on AI skill itself" },
    });
    const proposal = await propose({ model, searcher: SEARCH, catalog: EVENTS }, intent);
    expect(proposal.legs.map((l) => l.id)).toEqual(["long-nvda", "yes-poly-1"]);
    expect(proposal.legs[1]).toMatchObject({ rail: "jupiter-prediction", outcome: "yes", why: "bets on AI skill itself" });
  });

  it("sends the venue bare keywords only, never a sentence", async () => {
    const { marketQueries } = await import("../src/compose.js");
    const model = scriptedModel({
      intent: () => ({}),
      links: [],
      citations: {},
      queries: ["AI coding", "Will AI replace designers and should I sell everything I own?", "one two three four", "midterms"],
    });
    expect(await marketQueries(model, intent, [])).toEqual(["AI coding", "midterms"]);
  });

  it("a router market becomes a `prediction` leg on its venue, named after that venue", async () => {
    const limitless = staticCatalog([], [{ ...market("lm-house", "Democrats win the House?", ["midterms"]), rail: "prediction" as const, venue: "limitless" as const }]);
    const model = scriptedModel({ intent: () => ({}), links: [], citations: {}, queries: ["midterms"], pick: { marketId: "limitless:lm-house", outcome: "yes", why: "they win" } });
    const proposal = await propose({ model, searcher: SEARCH, catalog: limitless }, { ...intent, theme: "the midterms go well" });
    expect(proposal.legs[0]).toMatchObject({ rail: "prediction", venue: "limitless", productId: "lm-house", productName: "Democrats win the House? (Limitless)" });
    // The basket the backend receives carries the venue too; without it the router rejects the leg.
    expect(proposal.basket.legs[0]).toMatchObject({ rail: "prediction", venue: "limitless" });
    expect(checkBasket(proposal.basket)).toEqual([]);
  });

  it("can build a basket from an event alone", async () => {
    const model = scriptedModel({ intent: () => ({}), links: [], citations: {}, queries: ["midterms"], pick: { marketId: "POLY-2", outcome: "no", why: "they lose" } });
    const proposal = await propose({ model, searcher: SEARCH, catalog: EVENTS }, { ...intent, theme: "the midterms go badly" });
    expect(proposal.legs.map((l) => [l.id, l.weight])).toEqual([["no-poly-2", 1]]);
  });
});
