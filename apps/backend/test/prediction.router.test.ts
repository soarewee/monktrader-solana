import { describe, expect, it } from "vitest";
import type { ExecutableLeg } from "../src/domain/types.js";
import { QuoteRejected } from "../src/rails/errors.js";
import { PredictionRouter } from "../src/rails/prediction/router.js";
import { selectRoute } from "../src/rails/prediction/select.js";
import type { PredictionCandidate, PredictionVenue, VenueQuote } from "../src/rails/prediction/types.js";

const NOW = 1_800_000_000_000;

function candidate(venue: PredictionCandidate["venue"], marketId: string, o: Partial<PredictionCandidate> = {}): PredictionCandidate {
  return {
    venue, marketId, title: `T ${marketId}`, rules: "", yesAsk: 0.4, noAsk: 0.61, liquidityUsd: 1000, volume24hUsd: 5000,
    closesAt: "2027-01-01T00:00:00.000Z", url: `https://x/${marketId}`, matchKeys: [], executable: venue !== "opinion", ...o,
  };
}

function fakeVenue(venue: PredictionCandidate["venue"], o: { executable?: boolean; search?: () => Promise<PredictionCandidate[]>; price?: number; fee?: number } = {}): PredictionVenue {
  const executable = o.executable ?? venue !== "opinion";
  return {
    venue,
    executable,
    search: o.search ?? (async () => [candidate(venue, `${venue}-1`, { executable })]),
    async quote(marketId, outcome, usd): Promise<VenueQuote> {
      const price = o.price ?? 0.4;
      const fee = o.fee ?? 0.1;
      return { venue, marketId, outcome, usd, avgPrice: price, contracts: (usd - fee) / price, feeUsd: fee, slippageBps: 10 };
    },
    async markPrice() {
      return o.price ?? 0.4;
    },
  };
}

const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg => ({
  id: "p1", entity: "Fed cuts", productId: "polymarket-1", rail: "prediction", venue: "polymarket", assetClass: "prediction",
  side: "long", outcome: "yes", weight: 1, sources: [], notionalUsd: 10, ...o,
});

describe("PredictionRouter.candidates", () => {
  it("merges candidates from every venue and keeps the rest when one venue fails", async () => {
    const router = new PredictionRouter({
      venues: [fakeVenue("polymarket"), fakeVenue("limitless", { search: async () => { throw new Error("down"); } }), fakeVenue("opinion")],
      now: () => NOW,
    });
    const r = await router.candidates("fed", 10);
    expect(r.map((c) => c.venue).sort()).toEqual(["opinion", "polymarket"]);
    expect(r.find((c) => c.venue === "opinion")?.executable).toBe(false);
    expect(r.find((c) => c.venue === "polymarket")?.executable).toBe(true);
  });

  it("fails only when every venue fails", async () => {
    const down = fakeVenue("polymarket", { search: async () => { throw new Error("down"); } });
    await expect(new PredictionRouter({ venues: [down], now: () => NOW }).candidates("fed", 10)).rejects.toThrow();
  });
});

describe("PredictionRouter.quote", () => {
  it("quotes on the leg's venue and maps to the backend quote shape", async () => {
    const router = new PredictionRouter({ venues: [fakeVenue("polymarket")], now: () => NOW });
    const q = await router.quote(leg());
    expect(q).toMatchObject({ rail: "prediction", productId: "polymarket-1", expectedPrice: 0.4, feeUsd: 0.1, sponsored: false });
    expect(q.expectedSize).toBeCloseTo(9.9 / 0.4, 10);
    expect((q.venueData as { venue: string }).venue).toBe("polymarket");
  });

  it("rejects a leg on a search-only venue (Opinion)", async () => {
    const router = new PredictionRouter({ venues: [fakeVenue("opinion")], now: () => NOW });
    await expect(router.quote(leg({ venue: "opinion", productId: "op-1" }))).rejects.toBeInstanceOf(QuoteRejected);
  });

  it("rejects a venue that is not connected", async () => {
    const router = new PredictionRouter({ venues: [fakeVenue("polymarket")], now: () => NOW });
    await expect(router.quote(leg({ venue: "limitless" }))).rejects.toThrow(/not connected/);
  });

  it("marks a sponsored venue's quote as sponsored", async () => {
    const router = new PredictionRouter({ venues: [fakeVenue("limitless")], sponsoredVenues: ["limitless"], now: () => NOW });
    expect((await router.quote(leg({ venue: "limitless", productId: "lm-1" }))).sponsored).toBe(true);
  });
});

describe("selectRoute (best execution before sponsorship)", () => {
  const q = (venue: VenueQuote["venue"], avgPrice: number, feeUsd: number): VenueQuote => ({
    venue, marketId: `${venue}-1`, outcome: "yes", usd: 10, avgPrice, contracts: (10 - feeUsd) / avgPrice, feeUsd, slippageBps: 0,
  });

  it("picks the route that gives the most contracts for the money when nothing is sponsored", () => {
    expect(selectRoute([q("limitless", 0.42, 0.1), q("polymarket", 0.4, 0.1)], { sponsoredVenues: [], maxSponsorPremiumBps: 0 }).venue).toBe("polymarket");
  });

  it("prefers the sponsored venue when it costs the user no more than the best route (X = 0)", () => {
    expect(selectRoute([q("polymarket", 0.4, 0.1), q("limitless", 0.4, 0.1)], { sponsoredVenues: ["limitless"], maxSponsorPremiumBps: 0 }).venue).toBe("limitless");
  });

  it("drops a sponsored venue that costs the user more than the allowed premium", () => {
    const quotes = [q("polymarket", 0.4, 0.1), q("limitless", 0.401, 0.1)];
    expect(selectRoute(quotes, { sponsoredVenues: ["limitless"], maxSponsorPremiumBps: 0 }).venue).toBe("polymarket");
    // 0.401 vs 0.4 is a 25 bps worse unit cost; a 30 bps allowance lets the sponsor through.
    expect(selectRoute(quotes, { sponsoredVenues: ["limitless"], maxSponsorPremiumBps: 30 }).venue).toBe("limitless");
  });

  it("never picks a non-executable venue", () => {
    expect(() => selectRoute([], { sponsoredVenues: [], maxSponsorPremiumBps: 0 })).toThrow();
  });
});

describe("review fixes — sponsor rule enforced at quote time", () => {
  const venueWith = (venue: "polymarket" | "limitless", price: number) =>
    fakeVenue(venue, { price, fee: 0, search: async () => [candidate(venue, `${venue}-1`, { matchKeys: ["pm:same"] })] });

  it("rejects a sponsored leg that costs more than the same market elsewhere; allows it at equal cost (boundary)", async () => {
    const worse = new PredictionRouter({ venues: [venueWith("polymarket", 0.4), venueWith("limitless", 0.41)], sponsoredVenues: ["limitless"], maxSponsorPremiumBps: 0, now: () => NOW });
    await worse.candidates("q", 5);
    await expect(worse.quote(leg({ venue: "limitless", productId: "limitless-1" }))).rejects.toThrow(/costs more than polymarket/);

    const equal = new PredictionRouter({ venues: [venueWith("polymarket", 0.4), venueWith("limitless", 0.4)], sponsoredVenues: ["limitless"], maxSponsorPremiumBps: 0, now: () => NOW });
    await equal.candidates("q", 5);
    expect((await equal.quote(leg({ venue: "limitless", productId: "limitless-1" }))).sponsored).toBe(true);
  });

  // The same-market map lives in memory: after a restart it's empty until the agent searches again.
  it("rejects a sponsored leg it can't compare (no candidate search since restart) when another executable venue exists", async () => {
    const r = new PredictionRouter({ venues: [venueWith("polymarket", 0.4), venueWith("limitless", 0.4)], sponsoredVenues: ["limitless"], maxSponsorPremiumBps: 0, now: () => NOW });
    await expect(r.quote(leg({ venue: "limitless", productId: "limitless-1" }))).rejects.toThrow(/search candidates again/);
    await r.candidates("q", 5);
    expect((await r.quote(leg({ venue: "limitless", productId: "limitless-1" }))).sponsored).toBe(true);
  });
  it("a sponsored venue that is the only executable venue has nothing to lose to", async () => {
    const r = new PredictionRouter({ venues: [venueWith("limitless", 0.4), fakeVenue("polymarket", { executable: false })], sponsoredVenues: ["limitless"], maxSponsorPremiumBps: 0, now: () => NOW });
    expect((await r.quote(leg({ venue: "limitless", productId: "limitless-1" }))).sponsored).toBe(true);
  });
});
