import { checkBasket } from "../src/basket.js";
import { describe, expect, it } from "vitest";
import { propose } from "../src/agent.js";
import { staticCatalog } from "../src/catalog.js";
import type { ReadyIntent } from "../src/intent.js";
import { sameAsset, shownName } from "../src/names.js";
import { fitToMenu, fixKind, menuText, onMenu } from "../src/research.js";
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
    // The model's own ideas that are not listed are not reported: the user never asked for them.
    expect(proposal.dropped.filter((d) => d.reason === "not listed on any venue we trade on")).toEqual([]);
    // The first ask already carries the menu, so ideas start from what can be traded.
    expect(model.calls.find((c) => c.includes("Tradeable tickers:"))).not.toContain("Listed ideas");
    // The refit was shown the menu and what was missing.
    const asked = model.calls.find((c) => c.includes("Listed ideas (keep these):"))!;
    expect(asked).toContain("Stocks and indices: ADBE, IBM, NVDA");
    expect(asked).toContain("- Duolingo (DUOL), short: AI tutors replace language apps");
    expect(asked).toContain("Listed ideas (keep these):\n- NVIDIA (NVDA), long");
  });

  it("reports as not listed only what the user named, and reads a listed ticker under the menu's kind", async () => {
    const menu = await CATALOG.listed();
    const named: ReadyIntent = { ...intent, theme: "Figma eats Adobe" };
    const model = scriptedModel({ intent: () => ({}), links: [], citations: {}, refit: () => [ADOBE] });
    expect((await fitToMenu(model, menu, named, IDEAS)).dropped).toEqual([
      { entity: "Figma", side: "short", reason: "not listed on any venue we trade on" },
    ]);
    // NVDA is listed with the stocks; calling it a token does not make it unlisted.
    const miscalled = { ...IDEAS[2], kind: "token" as const };
    expect(fixKind(miscalled, menu).kind).toBe("company");
    expect(fixKind({ ...miscalled, tickers: ["NOPE"] }, menu).kind).toBe("token");
  });

  it("tells apart a ticker that is two different things, and still matches it as written on the menu", () => {
    const menu = [
      { ticker: "BP", assetClass: "equity" as const },
      { ticker: "BP", assetClass: "crypto" as const, name: "Backpack" },
      { ticker: "NVDA", assetClass: "equity" as const },
    ];
    const text = menuText(menu);
    expect(text).toContain("Stocks and indices: BP (the equity of that ticker), NVDA");
    expect(text).toContain("Crypto: BP (Backpack)");
    expect(onMenu({ tickers: ["BP (Backpack)"], kind: "token" }, menu)).toBe(true);
  });

  it("drops a leg whose ticker is a different asset from its name, and says so only when the user named it", async () => {
    // The model wanted Hedera, which is not listed, and filed it under a ticker that is.
    const hedera = { ...link("Hedera", "DOGE", "long", "banks settle on it"), kind: "token" as const };
    const script = { intent: () => ({}), links: [hedera, IDEAS[2]], citations: { NVIDIA: quote("NVIDIA"), Hedera: quote("Hedera") } };
    const quiet = await propose({ model: scriptedModel(script), searcher: SEARCH, catalog: CATALOG }, intent);
    expect(quiet.legs.map((l) => l.id)).toEqual(["long-nvda"]);
    expect(quiet.dropped).toEqual([]);
    const named = await propose({ model: scriptedModel(script), searcher: SEARCH, catalog: CATALOG }, { ...intent, theme: "Hedera and AI chips" });
    expect(named.legs.map((l) => l.id)).toEqual(["long-nvda"]);
    expect(named.dropped).toContainEqual({ entity: "Hedera", side: "long", reason: "not listed on any venue we trade on" });
  });

  it("tells by the names alone whether a ticker is the thing a leg is called", () => {
    const l = (ticker: string, name?: string, assetClass: "crypto" | "equity" | "commodity" | "fx" = "crypto") => ({ ticker, assetClass, ...(name ? { name } : {}) });
    // What was seen: Hedera filed under HYPE.
    expect(sameAsset("Hedera", l("HYPE", "Hyperliquid"))).toBe(false);
    expect(sameAsset("Hedera", l("HYPE"))).toBe(false);
    expect(sameAsset("Hyperliquid", l("HYPE", "Hyperliquid"))).toBe(true);
    expect(sameAsset("Monero", l("MON", "Monad"))).toBe(false);
    // The venue's name, the ticker itself, a name people also use, or the ticker as the name shortened.
    expect(sameAsset("Stellar", l("XLM", "Stellar"))).toBe(true);
    expect(sameAsset("long-dated US Treasuries", l("TLT", "20+ Year Treasury Bond ETF", "equity"))).toBe(true);
    expect(sameAsset("XRP", l("XRP"))).toBe(true);
    expect(sameAsset("Ripple", l("XRP"))).toBe(true);
    expect(sameAsset("Crude oil", l("WTI", "West Texas Intermediate", "commodity"))).toBe(true);
    expect(sameAsset("US dollar", l("EURUSD", "Euro", "fx"))).toBe(true);
    expect(sameAsset("Nvidia", l("NVDA", undefined, "equity"))).toBe(true);
    expect(sameAsset("Adobe", l("ADBE", undefined, "equity"))).toBe(true);
    expect(sameAsset("Figma", l("ADBE", undefined, "equity"))).toBe(false);
    // A venue name that is only the ticker with a tail says nothing more than the ticker does.
    expect(sameAsset("Advanced Micro Devices", l("AMD", "AMD xStock", "equity"))).toBe(true);
    expect(sameAsset("Anthropic", l("ANT", "Anthropic - Backpack Securities", "equity"))).toBe(true);
    // Names from the generated coin table and the hand-kept list, with no venue name to go on.
    expect(sameAsset("Monero", l("XMR"))).toBe(true);
    expect(sameAsset("Bitcoin Cash", l("BCH"))).toBe(true);
    expect(sameAsset("Bitcoin Cash", l("BTC", "Bitcoin"))).toBe(false);
    expect(sameAsset("Hedera", l("HYPE"))).toBe(false);
    expect(sameAsset("Google", l("GOOGL", "Google", "equity"))).toBe(true);
    expect(sameAsset("Natural gas", l("NATGAS", undefined, "commodity"))).toBe(true);
    // The leg is called what the listing is.
    expect(shownName(l("HYPE", "Hyperliquid"))).toBe("Hyperliquid");
    expect(shownName(l("HYPE"))).toBe("Hyperliquid");
    expect(shownName(l("GOLD", "XAU", "commodity"))).toBe("Gold");
    expect(shownName(l("EURUSD", "Euro", "fx"))).toBe("Euro against the US dollar");
    expect(shownName(l("CRWD", "CrowdStrike xStock", "equity"))).toBe("CrowdStrike");
    expect(shownName(l("NVDA", undefined, "equity"))).toBeUndefined();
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
    const second = model.calls.filter((c) => c.includes("Listed ideas (keep these):"))[1];
    expect(second).toContain("Already tried and rejected, do not propose again:\n- Adobe: no source we could verify for this link");
    expect(round).toBe(2);
  });
});

describe("prediction market search", () => {
  const market = (marketId: string, title: string, keywords: string[]) => ({
    marketId,
    rail: "prediction" as "prediction" | "prediction",
    venue: "jupiter" as "jupiter",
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
    expect(proposal.legs[1]).toMatchObject({ rail: "prediction", outcome: "yes", why: "bets on AI skill itself" });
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

  it("can build a basket from an event alone", async () => {
    const model = scriptedModel({ intent: () => ({}), links: [], citations: {}, queries: ["midterms"], pick: { marketId: "POLY-2", outcome: "no", why: "they lose" } });
    const proposal = await propose({ model, searcher: SEARCH, catalog: EVENTS }, { ...intent, theme: "the midterms go badly" });
    expect(proposal.legs.map((l) => [l.id, l.weight])).toEqual([["no-poly-2", 1]]);
  });
});
