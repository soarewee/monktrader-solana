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
  it("when the backend is down, finds a company's Solana token and ignores look-alike tokens (perps come from the backend only)", async () => {
    const { fake } = venues();
    const products = await liveCatalog({ fetch: fake, now: () => NOW }).products(["$tsla"], "company");
    expect(products.map((p) => [p.rail, p.productId, p.assetClass, p.kind, p.shortable])).toEqual([["spot", "mint-TSLAx-1600000", "equity", "spot", false]]);
    expect(products.map((p) => p.name)).toEqual(["Tesla xStock (Solana, via Jupiter)"]);
  });

  it("maps tokens only to deep, verified Solana tokens", async () => {
    const { fake } = venues();
    const catalog = liveCatalog({ fetch: fake, now: () => NOW });
    // The Solana "PEPE"s are too thin or unverified.
    expect((await catalog.products(["PEPE"], "token")).map((p) => p.productId)).toEqual([]);
    expect((await catalog.products(["BONK"], "token")).map((p) => [p.productId, p.assetClass])).toEqual([["mint-Bonk-12000000", "crypto"]]);
    // A stock-wrapped fund keeps its equity class: the spot rail rejects "commodity" on a stock token.
    expect((await catalog.products(["TSLA"], "commodity")).filter((p) => p.rail === "spot").map((p) => p.assetClass)).toEqual(["equity"]);
  });

  it("loads the perp universe once and waits out a rate limit", async () => {
    const { fake, calls } = venues({ rateLimitFirst: true });
    const slept: number[] = [];
    const catalog = liveCatalog({ fetch: fake, now: () => NOW, sleep: async (ms) => void slept.push(ms) });
    await catalog.products(["TSLA"], "company");
    await catalog.products(["TSLA"], "company");
    expect(calls).toEqual(["/tokens/v2/search?query=TSLAx", "/tokens/v2/search?query=TSLAx"]);
    expect(slept).toEqual([4000]);
  });

  it("lists only prediction markets that are open, undecided, liquid and not about to close", async () => {
    const { fake } = venues();
    const markets = await liveCatalog({ fetch: fake, now: () => NOW }).predictions("tesla");
    expect(markets.every((m) => m.rail === "prediction" && m.venue === "jupiter")).toBe(true);
    expect(markets.map((m) => [m.marketId, m.title, m.url])).toEqual([
      ["POLY-21", "Tesla and SpaceX merger announced by...? — June 30, 2027", "https://polymarket.com/event/merger"],
      ["POLY-11", "Musk out as Tesla CEO before 2027?", "https://polymarket.com/event/musk-out"],
    ]);
    expect(markets[1]).toMatchObject({ yesPriceUsd: 0.08, volumeUsd: 24_000, rules: "Rules of POLY-11." });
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
