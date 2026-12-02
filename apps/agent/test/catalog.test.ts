import { describe, expect, it } from "vitest";
import { BackendError, createBackend } from "../src/backend.js";
import { liveCatalog } from "../src/catalog.js";

const NOW = Date.parse("2026-11-25T00:00:00.000Z");

/** Fake venues that answer in the shape the real ones did on 2026-11-25. */
function venues(options: { rateLimitFirst?: boolean } = {}) {
  const calls: string[] = [];
  let limited = options.rateLimitFirst ?? false;
  const fake = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push(body ? `${body.type}:${body.dex ?? ""}` : url.replace("https://lite-api.jup.ag", ""));
    const json = (value: unknown) => new Response(JSON.stringify(value));

    if (body?.type === "perpCategories") return json([["xyz:TSLA", "stocks"], ["xyz:GOLD", "commodities"], ["xyz:EUR", "fx"], ["xyz:SPCX", "preipo"], ["io:TSLA", "stocks"], ["io:ANTH", "preipo"]]);
    if (body?.type === "meta" && !body.dex) return json({ universe: [{ name: "BTC" }, { name: "kPEPE" }, { name: "OLD", isDelisted: true }] });
    if (body?.type === "meta" && body.dex === "io") return json({ universe: [{ name: "io:TSLA" }, { name: "io:ANTH" }] });
    if (body?.type === "meta") return json({ universe: [{ name: "xyz:TSLA" }, { name: "xyz:GOLD" }, { name: "xyz:EUR" }, { name: "xyz:SPCX" }] });
    if (url.includes("/tokens/v2/search")) {
      if (limited) {
        limited = false;
        return new Response("slow down", { status: 429, headers: { "x-ratelimit-reset": String(NOW / 1000 + 4) } });
      }
      const query = new URL(url).searchParams.get("query");
      const token = (symbol: string, name: string, liquidity: number, tags: string[], isVerified = true) => ({ id: `mint-${symbol}-${liquidity}`, symbol, name, liquidity, tags, isVerified });
      if (query === "TSLAx") return json([token("TSLAx", "Tesla xStock", 1_600_000, ["xstocks", "verified"]), token("TSLAX", "Fake Tesla", 9_000_000, [], false)]);
      if (query === "PEPE") return json([token("PEPE", "Pepe (fake)", 300_000, ["verified"]), token("PEPE", "Unverified", 5_000_000, [], false)]);
      if (query === "BONK") return json([token("Bonk", "Bonk", 12_000_000, ["verified"])]);
      return json([]);
    }
    if (url.includes("/prediction/v1/events/search")) {
      const market = (marketId: string, title: string, yes: number, volume: number, status = "open", closeTime = NOW / 1000 + 30 * 86_400) => ({
        marketId, status, title, closeTime, rulesPrimary: `Rules of ${marketId}.`,
        pricing: { buyYesPriceUsd: yes * 1e6, buyNoPriceUsd: (1 - yes + 0.01) * 1e6, volume },
      });
      return json({
        data: [
          { eventId: "POLY-1", isActive: true, metadata: { slug: "musk-out", title: "Musk out as Tesla CEO before 2027?" }, markets: [market("POLY-11", "Yes", 0.08, 24_000)] },
          { eventId: "POLY-2", isActive: true, metadata: { slug: "merger", title: "Tesla and SpaceX merger announced by...?" }, markets: [
            market("POLY-21", "June 30, 2027", 0.3, 90_000),
            market("POLY-22", "Already decided", 0.999, 500_000),
            market("POLY-23", "Thin", 0.4, 50),
            market("POLY-24", "Closed", 0.4, 80_000, "closed"),
            market("POLY-25", "Closes tonight", 0.4, 80_000, "open", NOW / 1000 + 3600),
          ] },
          { eventId: "POLY-3", isActive: false, metadata: { slug: "old", title: "Old event" }, markets: [market("POLY-31", "Yes", 0.5, 70_000)] },
        ],
      });
    }
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  return { fake, calls };
}

describe("live catalog", () => {
  it("finds a company on every venue that lists it and ignores look-alike tokens", async () => {
    const { fake } = venues();
    const products = await liveCatalog({ fetch: fake, now: () => NOW }).products(["$tsla"], "company");
    // Two Hyperliquid dexes list the same perp: each is a route of its own.
    expect(products.map((p) => [p.rail, p.productId, p.assetClass, p.kind, p.shortable])).toEqual([
      ["hyperliquid", "xyz:TSLA", "equity", "perp", true],
      ["hyperliquid", "io:TSLA", "equity", "perp", true],
      ["jupiter-swap", "mint-TSLAx-1600000", "equity", "spot", false],
    ]);
    expect(products.map((p) => p.name)).toEqual([
      "TSLA perp (trade.xyz on Hyperliquid)",
      "TSLA perp (EntropyIO on Hyperliquid)",
      "Tesla xStock (Solana, via Jupiter)",
    ]);
  });

  it("maps tokens to Hyperliquid's own perps and only to deep, verified Solana tokens", async () => {
    const { fake } = venues();
    const catalog = liveCatalog({ fetch: fake, now: () => NOW });
    // kPEPE is PEPE per thousand; the Solana "PEPE"s are too thin or unverified.
    expect((await catalog.products(["PEPE"], "token")).map((p) => p.productId)).toEqual(["kPEPE"]);
    expect((await catalog.products(["BONK"], "token")).map((p) => [p.productId, p.assetClass])).toEqual([["mint-Bonk-12000000", "crypto"]]);
    // A company ticker never lands on a crypto perp, a delisted perp is gone, and FX has no asset class we send.
    expect(await catalog.products(["BTC", "OLD", "EUR"], "company")).toEqual([]);
    expect((await catalog.products(["GOLD"], "commodity")).map((p) => p.assetClass)).toEqual(["commodity"]);
    // A stock-wrapped fund keeps its equity class: the swap rail rejects "commodity" on a stock token.
    expect((await catalog.products(["TSLA"], "commodity")).filter((p) => p.rail === "jupiter-swap").map((p) => p.assetClass)).toEqual(["equity"]);
    // Pre-IPO perps are their own asset class, which the backend caps.
    expect((await catalog.products(["SPCX", "ANTH"], "company")).map((p) => [p.productId, p.assetClass])).toEqual([
      ["xyz:SPCX", "private"],
      ["io:ANTH", "private"],
    ]);
  });

  it("loads the perp universe once and waits out a rate limit", async () => {
    const { fake, calls } = venues({ rateLimitFirst: true });
    const slept: number[] = [];
    const catalog = liveCatalog({ fetch: fake, now: () => NOW, sleep: async (ms) => void slept.push(ms) });
    await catalog.products(["TSLA"], "company");
    await catalog.products(["TSLA"], "company");
    expect(calls).toEqual(["perpCategories:", "meta:", "meta:xyz", "meta:io", "meta:para", "/tokens/v2/search?query=TSLAx", "/tokens/v2/search?query=TSLAx"]);
    expect(slept).toEqual([4000]);
  });

  it("lists only prediction markets that are open, undecided, liquid and not about to close", async () => {
    const { fake } = venues();
    const markets = await liveCatalog({ fetch: fake, now: () => NOW }).predictions("tesla");
    expect(markets.every((m) => m.rail === "jupiter-prediction" && m.venue === "polymarket")).toBe(true);
    expect(markets.map((m) => [m.marketId, m.title, m.url])).toEqual([
      ["POLY-21", "Tesla and SpaceX merger announced by...? — June 30, 2027", "https://polymarket.com/event/merger"],
      ["POLY-11", "Musk out as Tesla CEO before 2027?", "https://polymarket.com/event/musk-out"],
    ]);
    expect(markets[1]).toMatchObject({ yesPriceUsd: 0.08, volumeUsd: 24_000, rules: "Rules of POLY-11." });
  });
});

describe("live catalog with the backend prediction router", () => {
  const candidates = [
    { venue: "polymarket", marketId: "0xpm", title: "Trump out as President before 2027?", rules: "Resolves yes if...", yesAsk: 0.22, noAsk: 0.79, liquidityUsd: 9e5, volume24hUsd: 40_000, closesAt: "2027-01-01T00:00:00.000Z", url: "https://polymarket.com/event/trump-out", matchKeys: ["pm:trump-out"], executable: true },
    { venue: "limitless", marketId: "trump-out-2027", title: "Trump out as President before 2027?", rules: "Same question.", yesAsk: 0.25, noAsk: 0.76, liquidityUsd: 0, volume24hUsd: 50, closesAt: "2027-01-01T00:00:00.000Z", url: "https://limitless.exchange/markets/trump-out-2027", matchKeys: ["pm:trump-out"], executable: true },
    { venue: "polymarket", marketId: "0xthin", title: "Thin market", rules: "r", yesAsk: 0.4, noAsk: 0.61, liquidityUsd: 1, volume24hUsd: 10, closesAt: "2027-01-01T00:00:00.000Z", url: "u", matchKeys: [], executable: true },
    { venue: "polymarket", marketId: "0xquiet", title: "Quiet day, deep book", rules: "r", yesAsk: 0.17, noAsk: 0.84, liquidityUsd: 42_000, volume24hUsd: 9_965, closesAt: "2027-07-01T00:00:00.000Z", url: "u", matchKeys: [], executable: true },
    { venue: "polymarket", marketId: "0xdone", title: "Decided", rules: "r", yesAsk: 0.995, noAsk: 0.006, liquidityUsd: 1, volume24hUsd: 90_000, closesAt: "2027-01-01T00:00:00.000Z", url: "u", matchKeys: [], executable: true },
  ];
  const fake = (async (input: URL | RequestInfo) => {
    const url = String(input);
    if (url.startsWith("https://backend.example/v1/prediction/candidates?q=trump")) return new Response(JSON.stringify({ candidates }));
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;

  it("lists router candidates from every executable venue, tagged with rail and venue", async () => {
    const markets = await liveCatalog({ fetch: fake, now: () => NOW, backendUrl: "https://backend.example" }).predictions("trump");
    expect(markets.map((m) => [m.rail, m.venue, m.marketId])).toEqual([
      ["prediction", "polymarket", "0xpm"],
      ["prediction", "limitless", "trump-out-2027"],
      // Under the volume floor that day, kept for its resting liquidity.
      ["prediction", "polymarket", "0xquiet"],
    ]);
    expect(markets[1]).toMatchObject({ yesPriceUsd: 0.25, rules: "Same question.", url: "https://limitless.exchange/markets/trump-out-2027" });
  });

  it("falls back to Jupiter search when the backend is unreachable", async () => {
    const { fake: jup } = venues();
    const failingBackend = (async (input: URL | RequestInfo, init?: RequestInit) => {
      if (String(input).includes("backend.example")) throw new Error("down");
      return jup(input, init);
    }) as typeof fetch;
    const markets = await liveCatalog({ fetch: failingBackend, now: () => NOW, backendUrl: "https://backend.example" }).predictions("tesla");
    expect(markets.map((m) => m.rail)).toEqual(["jupiter-prediction", "jupiter-prediction"]);
  });
});

describe("backend client", () => {
  it("sends the user's token and surfaces the backend's error code", async () => {
    const seen: { url: string; auth: string | null; body: unknown }[] = [];
    const fake = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(input), auth: headers.get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (String(input).endsWith("/execute")) {
        return new Response(JSON.stringify({ error: { code: "live_disabled", message: "server is in paper mode" } }), { status: 403 });
      }
      return new Response(JSON.stringify({ approvalId: "apr_1" }));
    }) as typeof fetch;
    const backend = createBackend("https://backend.example", fake);
    const basket = { id: "b", notionalUsd: 10, legs: [] };
    expect(await backend.approve("privy-token", basket)).toEqual({ approvalId: "apr_1" });
    const error = await backend.execute("privy-token", "apr_1").catch((e) => e);
    expect(error).toBeInstanceOf(BackendError);
    expect(error).toMatchObject({ status: 403, code: "live_disabled" });
    expect(seen).toEqual([
      { url: "https://backend.example/v1/baskets/approve", auth: "Bearer privy-token", body: basket },
      { url: "https://backend.example/v1/baskets/execute", auth: "Bearer privy-token", body: { approvalId: "apr_1" } },
    ]);
  });
});
