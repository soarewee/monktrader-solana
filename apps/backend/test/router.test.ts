import { describe, expect, it } from "vitest";
import type { ExecutableLeg, VenueId } from "../src/domain/types.js";
import { CategoryRouter } from "../src/rails/router/router.js";
import { selectRoute } from "../src/rails/router/select.js";
import type { Venue } from "../src/rails/router/venue.js";
import { fakeVenue, NOW } from "./_venue.js";
import { QuoteRejected } from "../src/rails/errors.js";
import type { Signer } from "../src/rails/RailAdapter.js";

const leg = (o: Partial<ExecutableLeg> = {}): ExecutableLeg =>
  ({ id: "l1", entity: "Solana", productId: "MINT", rail: "spot", assetClass: "crypto", side: "long", weight: 1, sources: [], notionalUsd: 20, ...o }) as ExecutableLeg;

const router = (venues: Venue[], o: { sponsored?: VenueId[]; premium?: number } = {}) =>
  new CategoryRouter({ rail: "spot", venues, sponsoredVenues: o.sponsored ?? [], maxSponsorPremiumBps: o.premium ?? 0, now: () => NOW });

describe("selectRoute", () => {
  it("lowest score wins; ties go to the earlier venue", () => {
    expect(selectRoute([{ venue: "jupiter", score: 100 }, { venue: "raydium", score: 100 }], { sponsoredVenues: [], maxSponsorPremiumBps: 0 }).venue).toBe("jupiter");
  });
  it("works for negative scores (short proceeds, earn APY) with the premium on |best|", () => {
    const qs = [{ venue: "phoenix" as const, score: -100 }, { venue: "pacifica" as const, score: -99.6 }];
    expect(selectRoute(qs, { sponsoredVenues: ["pacifica"], maxSponsorPremiumBps: 50 }).venue).toBe("pacifica");
    expect(selectRoute(qs, { sponsoredVenues: ["pacifica"], maxSponsorPremiumBps: 30 }).venue).toBe("phoenix");
  });
});

describe("CategoryRouter.quote", () => {
  it("picks the lowest score", async () => {
    const q = await router([fakeVenue("jupiter", 101), fakeVenue("raydium", 100)]).quote(leg());
    expect(q.venue).toBe("raydium");
    expect(q.rail).toBe("spot");
    expect(q.sponsored).toBe(false);
    expect(q.alternatives).toEqual([expect.objectContaining({ venue: "jupiter", score: 101 })]);
  });

  it("sponsor within premium wins", async () => {
    const q = await router([fakeVenue("jupiter", 100), fakeVenue("raydium", 100.4)], { sponsored: ["raydium"], premium: 50 }).quote(leg());
    expect(q.venue).toBe("raydium");
    expect(q.sponsored).toBe(true);
  });

  it("sponsor beyond premium loses", async () => {
    const q = await router([fakeVenue("jupiter", 100), fakeVenue("raydium", 100.6)], { sponsored: ["raydium"], premium: 50 }).quote(leg());
    expect(q.venue).toBe("jupiter");
    expect(q.sponsored).toBe(false);
  });

  it("router.quote picks the healthy venue when another throws", async () => {
    const q = await router([fakeVenue("jupiter", () => { throw new Error("timeout"); }), fakeVenue("raydium", 100)]).quote(leg());
    expect(q.venue).toBe("raydium");
    expect(q.alternatives).toEqual([{ venue: "jupiter", error: "timeout" }]);
  });

  it("pinned venue is the only candidate", async () => {
    const a = fakeVenue("jupiter", 100);
    const b = fakeVenue("raydium", 50);
    const q = await router([a, b]).quote(leg({ venue: "jupiter" }));
    expect(q.venue).toBe("jupiter");
    expect(b.quote).not.toHaveBeenCalled();
  });

  it("no venue serves", async () => {
    const off = (id: VenueId) => fakeVenue(id, 100, { lists: async () => false });
    await expect(router([off("jupiter"), off("raydium")]).quote(leg())).rejects.toThrow(QuoteRejected);
    await expect(router([off("jupiter")]).quote(leg())).rejects.toThrow("no venue serves spot MINT");
  });

  it("all venues failing rethrows the first reason", async () => {
    const bad = (id: VenueId, msg: string) => fakeVenue(id, () => { throw new Error(msg); });
    await expect(router([bad("jupiter", "first"), bad("raydium", "second")]).quote(leg())).rejects.toThrow("first");
  });

  it("an unknown pinned venue is rejected", async () => {
    await expect(router([fakeVenue("jupiter", 100)]).quote(leg({ venue: "raydium" }))).rejects.toThrow(/raydium/);
  });
});

describe("CategoryRouter execution", () => {
  const signer = { kind: "solana", address: "Owner", sign: async () => null } as Signer;

  it("buildTx + submit go to the pinned venue with the owner from the signer", async () => {
    const a = fakeVenue("jupiter", 101);
    const b = fakeVenue("raydium", 100);
    const r = router([a, b]);
    const q = await r.quote(leg());
    const prepared = await r.buildTx(leg(), q);
    expect(prepared.signer).toBe("solana");
    const fill = await r.submit(prepared, signer);
    expect(b.submit).toHaveBeenCalledWith({ tx: "raydium-TX" }, expect.objectContaining({ venue: "raydium" }), { owner: "Owner", signer });
    expect(a.submit).not.toHaveBeenCalled();
    expect(fill).toMatchObject({ status: "filled", rail: "spot", mode: "live", ref: "raydium-sig" });
  });

  it("simulateFill fills from the quote and names the venue in the ref", async () => {
    const r = router([fakeVenue("raydium", 100)]);
    const q = await r.quote(leg());
    const f = await r.simulateFill(await r.buildTx(leg(), q));
    expect(f).toMatchObject({ mode: "paper", status: "filled", ref: `paper-spot-raydium-l1-${NOW}` });
  });

  it("positions tags venue", async () => {
    const ps = await router([fakeVenue("jupiter", 100), fakeVenue("raydium", 100)]).positions("Owner");
    expect(ps.map((p) => p.venue)).toEqual(["jupiter", "raydium"]);
  });

  it("markPrice uses the position's venue", async () => {
    const a = fakeVenue("jupiter", 100, { markPrice: async () => 1 });
    const b = fakeVenue("raydium", 100, { markPrice: async () => 2 });
    expect(await router([a, b]).markPrice({ productId: "MINT", venue: "raydium" })).toBe(2);
    expect(await router([a, b]).markPrice({ productId: "MINT" })).toBe(1);
  });

  it("closeAll isolates venue failures", async () => {
    const a = fakeVenue("jupiter", 100, { closeAll: async () => { throw new Error("rpc down"); } });
    const b = fakeVenue("raydium", 100, { closeAll: async () => [{ rail: "spot", productId: "MINT", status: "closed" }] });
    const rs = await router([a, b]).closeAll!({ owner: "Owner", signer });
    expect(rs).toEqual([
      { rail: "spot", productId: "jupiter:*", status: "unknown", reason: "rpc down" },
      { rail: "spot", productId: "MINT", status: "closed" },
    ]);
  });
});
