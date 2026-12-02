import { describe, expect, it } from "vitest";
import { QuoteRejected } from "../src/rails/errors.js";
import { walkAsks } from "../src/rails/prediction/book.js";
import { LimitlessVenue } from "../src/rails/prediction/venues/limitless.js";
import { OpinionVenue } from "../src/rails/prediction/venues/opinion.js";
import { PolymarketVenue } from "../src/rails/prediction/venues/polymarket.js";

type Get = (url: string) => Promise<unknown>;
const router = (routes: Record<string, unknown>): Get => async (url) => {
  for (const [k, v] of Object.entries(routes)) if (url.includes(k)) return typeof v === "function" ? (v as (u: string) => unknown)(url) : v;
  throw new Error(`unexpected ${url}`);
};

describe("walkAsks", () => {
  it("spends the budget across levels, fees included, best level first", () => {
    const r = walkAsks([{ price: 0.4, size: 10 }, { price: 0.5, size: 100 }], 10, () => 0);
    // 10 @ 0.40 = $4, then $6 @ 0.50 = 12
    expect(r.contracts).toBeCloseTo(22, 10);
    expect(r.avgPrice).toBeCloseTo(10 / 22, 10);
    expect(r.feeUsd).toBe(0);
  });
  it("charges the per-contract fee and keeps price excluding fees", () => {
    const r = walkAsks([{ price: 0.5, size: 1000 }], 10.5, () => 0.025); // cost per contract 0.525
    expect(r.contracts).toBeCloseTo(20, 10);
    expect(r.avgPrice).toBeCloseTo(0.5, 10);
    expect(r.feeUsd).toBeCloseTo(0.5, 10);
  });
  it("throws QuoteRejected when the book cannot absorb the budget", () => {
    expect(() => walkAsks([{ price: 0.5, size: 2 }], 10, () => 0)).toThrow(QuoteRejected);
  });
});

// Shapes recorded live 2026-11-28 (gamma public-search, clob /book).
const pmMarket = {
  id: "616902", question: "Will no Fed rate cuts happen in 2026?", description: "<p>Resolves Yes if the Fed makes no cuts in 2026.</p>", slug: "will-no-fed-rate-cuts-happen-in-2026",
  conditionId: "0xd4e7", clobTokenIds: JSON.stringify(["YES_TOKEN", "NO_TOKEN"]), outcomes: '["Yes", "No"]',
  bestAsk: 0.4, bestBid: 0.39, active: true, closed: false, endDate: "2027-01-01T04:59:00Z", liquidityNum: 147518, volume24hr: 33810,
  feeSchedule: { exponent: 1, rate: 0.01, takerOnly: true, rebateRate: 0.25 },
};
const pmEvent = { slug: "how-many-fed-rate-cuts-in-2026", title: "How many Fed rate cuts in 2026?", markets: [pmMarket, { ...pmMarket, conditionId: "0xclosed", closed: true }] };
// clob /book: asks best LAST (descending), bids best LAST (ascending).
const pmBook = { asks: [{ price: "0.5", size: "100" }, { price: "0.4", size: "10" }], bids: [{ price: "0.38", size: "50" }, { price: "0.39", size: "20" }] };

describe("PolymarketVenue", () => {
  const venue = () =>
    new PolymarketVenue({
      get: router({ "public-search": { events: [pmEvent] }, "/markets?condition_ids=0xd4e7": [pmMarket], "/markets?condition_ids=0xclosed": [{ ...pmMarket, closed: true }], "/book?token_id=YES_TOKEN": pmBook }),
    });

  it("search maps open markets to candidates with match keys", async () => {
    const c = await venue().search("fed", 5);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ venue: "polymarket", marketId: "0xd4e7", yesAsk: 0.4, executable: true, url: "https://polymarket.com/event/how-many-fed-rate-cuts-in-2026" });
    expect(c[0]!.noAsk).toBeCloseTo(0.61, 10);
    expect(c[0]!.matchKeys).toContain("pm:will-no-fed-rate-cuts-happen-in-2026");
    expect(c[0]!.title).toBe("How many Fed rate cuts in 2026? — Will no Fed rate cuts happen in 2026?");
    expect(c[0]!.rules).toBe("Resolves Yes if the Fed makes no cuts in 2026.");
  });

  // `limit` is per venue. Gamma returns events with many markets each (one "What price will Bitcoin hit" event has
  // dozens of brackets), so take the busiest market of each event first, then the next, until `limit`.
  it("search returns at most `limit` markets, spread across events (busiest first within each)", async () => {
    const mk = (id: string, vol: number) => ({ ...pmMarket, conditionId: id, slug: id, volume24hr: vol });
    const big = { slug: "btc", title: "Bitcoin price", markets: [mk("b1", 10), mk("b2", 500), mk("b3", 50), mk("b4", 5)] };
    const small = { slug: "fed", title: "Fed", markets: [mk("f1", 1), mk("f2", 7)] };
    const v = new PolymarketVenue({ now: () => Date.parse("2026-12-02T00:00:00Z"), get: router({ "public-search": { events: [big, small] } }) });
    expect((await v.search("x", 3)).map((c) => c.marketId)).toEqual(["b2", "f2", "b3"]);
    expect(await v.search("x", 20)).toHaveLength(6);
  });

  it("quote walks the outcome token's asks and applies the market fee schedule", async () => {
    const q = await venue().quote("0xd4e7", "yes", 10);
    // per-contract fee at p: 0.01·p(1−p) → 0.0024 @0.4, 0.0025 @0.5
    const c1 = 10, spent1 = 10 * (0.4 + 0.0024);
    const c2 = (10 - spent1) / (0.5 + 0.0025);
    expect(q.contracts).toBeCloseTo(c1 + c2, 8);
    expect(q.feeUsd).toBeCloseTo(c1 * 0.0024 + c2 * 0.0025, 8);
    expect((q.venueData as { tokenId: string }).tokenId).toBe("YES_TOKEN");
  });

  it("rejects closed markets", async () => {
    await expect(venue().quote("0xclosed", "yes", 10)).rejects.toBeInstanceOf(QuoteRejected);
  });

  // Gamma keeps markets active/not-closed past their endDate until resolution; the catalog drops them, so do we.
  const NOW = Date.parse("2026-12-02T00:00:00Z");
  const past = { ...pmMarket, conditionId: "0xpast", endDate: "2026-12-01T00:00:00Z" };
  const soon = { ...pmMarket, conditionId: "0xsoon", endDate: "2026-12-02T00:30:00Z" };
  const timed = () =>
    new PolymarketVenue({
      now: () => NOW,
      get: router({
        "public-search": { events: [{ ...pmEvent, markets: [pmMarket, past, soon] }] },
        "/markets?condition_ids=0xpast": [past], "/markets?condition_ids=0xsoon": [soon],
        "/markets?condition_ids=0xd4e7": [pmMarket], "/book?token_id=YES_TOKEN": pmBook,
      }),
    });

  it("search drops markets past or within 1h of their endDate", async () => {
    expect((await timed().search("fed", 5)).map((c) => c.marketId)).toEqual(["0xd4e7"]);
  });

  it("quote rejects markets past or within 1h of their endDate", async () => {
    await expect(timed().quote("0xpast", "yes", 10)).rejects.toThrow(/closes|ended/);
    await expect(timed().quote("0xsoon", "yes", 10)).rejects.toBeInstanceOf(QuoteRejected);
    await expect(timed().quote("0xd4e7", "yes", 10)).resolves.toMatchObject({ marketId: "0xd4e7" });
  });

  it("markPrice still reads an ended market (open positions keep a mark)", async () => {
    await expect(timed().markPrice("0xpast", "yes")).resolves.toBe(0.39);
  });

  it("adds our builder fee (flat % of notional) to the per-contract fee", async () => {
    const v = new PolymarketVenue({ builderFeeBps: 10, get: router({ "/markets?condition_ids=0xd4e7": [pmMarket], "/book?token_id=YES_TOKEN": { asks: [{ price: "0.4", size: "1000" }] } }) });
    const q = await v.quote("0xd4e7", "yes", 10);
    const fpc = 0.01 * 0.4 * 0.6 + 0.4 * 0.001;
    expect(q.contracts).toBeCloseTo(10 / (0.4 + fpc), 8);
    expect(q.feeUsd).toBeCloseTo(q.contracts * fpc, 8);
  });
});

// Limitless: search → {markets}; orderbook is the YES token, sizes in micro shares, asks best FIRST.
const lmMarket = {
  id: 36814, slug: "trump-out-2027", title: "Trump out as President before 2027?", status: "FUNDED", expired: false,
  expirationTimestamp: 1798779540000, tradeType: "clob", prices: [0.02, 0.98], volumeFormatted: "7126.08",
  tokens: { yes: "LY", no: "LN" }, venue: { exchange: "0xEX", adapter: null, feeModule: "0xFEE" },
  metadata: { externalProvider: "polymarket", externalSlug: "trump-out-as-president-before-2027", fee: true },
};
const lmBook = { asks: [{ price: 0.025, size: 100_000_000 }, { price: 0.03, size: 1_000_000_000 }], bids: [{ price: 0.015, size: 1_000_000_000 }], tokenId: "LY" };

describe("LimitlessVenue", () => {
  const venue = () => new LimitlessVenue({ get: router({ "/markets/search": { markets: [lmMarket, { ...lmMarket, slug: "amm-one", tradeType: "amm" }] }, "/markets/trump-out-2027/orderbook": lmBook, "/markets/trump-out-2027": lmMarket }) });

  it("search keeps order-book markets and keys them to their Polymarket source", async () => {
    const c = await venue().search("trump", 5);
    expect(c.map((x) => x.marketId)).toEqual(["trump-out-2027"]);
    expect(c[0]).toMatchObject({ venue: "limitless", executable: true, url: "https://limitless.exchange/markets/trump-out-2027" });
    expect(c[0]!.matchKeys).toContain("pm:trump-out-as-president-before-2027");
  });

  it("quote: YES walks asks (micro sizes); new-venue fee is 5%·(1−p) of notional", async () => {
    const q = await venue().quote("trump-out-2027", "yes", 5);
    // 100 shares @0.025: cost/contract 0.025 + 0.05·0.975·0.025 = 0.02621875 → $2.621875; rest @0.03
    const fpc = (p: number) => 0.05 * (1 - p) * p;
    const c1 = 100, rest = 5 - c1 * (0.025 + fpc(0.025));
    expect(q.contracts).toBeCloseTo(c1 + rest / (0.03 + fpc(0.03)), 8);
    expect((q.venueData as { exchange: string }).exchange).toBe("0xEX");
  });

  it("quote: NO walks 1 − YES bids", async () => {
    const q = await venue().quote("trump-out-2027", "no", 5);
    expect(q.avgPrice).toBeCloseTo(0.985, 10);
  });
});

describe("OpinionVenue", () => {
  const list = { code: 0, result: { total: 2, list: [
    { marketId: 11, marketTitle: "How many Fed rate cuts in 2026?", status: 2, marketType: 0, yesTokenId: "OY", noTokenId: "ON", volume24h: "1200", cutoffAt: 1798779540 },
    { marketId: 12, marketTitle: "Something else", status: 2, marketType: 0, yesTokenId: "XY", noTokenId: "XN", volume24h: "5", cutoffAt: 1798779540 },
  ] } };

  it("is search-only and filters its market list by the query locally", async () => {
    const v = new OpinionVenue({ apiKey: "k", get: router({ "/market?": list, "/token/orderbook?token_id=OY": { code: 0, result: { asks: [{ price: "0.42", size: "10" }], bids: [{ price: "0.40", size: "5" }] } } }) });
    expect(v.executable).toBe(false);
    const c = await v.search("fed rate", 5);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ venue: "opinion", marketId: "11", executable: false, yesAsk: 0.42 });
    expect(c[0]!.matchKeys[0]).toMatch(/^t:how many fed rate cuts in 2026/);
    await expect(v.quote("11", "yes", 10)).rejects.toBeInstanceOf(QuoteRejected);
  });
});
