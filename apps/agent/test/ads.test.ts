import { verifyDelivery } from "../src/ads/adfi.js";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { toSponsoredOffer } from "../src/ads/offer.js";
import { targets } from "../src/ads/campaign.js";
import { type Bid, type LegOrder, type Route, costBps, runAuction, selectSponsored } from "../src/ads/execution.js";
import { rankStaticSlots } from "../src/ads/static.js";
import { DOGE_PERP, NOW, TSLA_PERP, TSLA_X, campaign } from "./fixture.js";

const route = (product: Route["product"], slippageBps: number, feeUsd = 0): Route => ({
  product,
  quote: { expectedPrice: 100, expectedSize: 1, feeUsd, slippageBps },
});

/** $100 of Tesla, long: the perp costs 6.5 bp all in, the xStock 3 bp. */
const TESLA: LegOrder = {
  legId: "long-tsla",
  side: "long",
  assetClass: "equity",
  notionalUsd: 100,
  routes: [route(TSLA_PERP, 2, 0.045), route(TSLA_X, 3)],
};
const options = { userShareBps: 7000, now: NOW };

describe("sponsored execution slot (phase 1)", () => {
  it("counts venue fee and slippage as the user's cost", () => {
    expect(costBps(TESLA.routes[0], 100)).toBeCloseTo(6.5);
    expect(costBps(TESLA.routes[1], 100)).toBeCloseTo(3);
  });

  it("drops a sponsor that is not the best route, however much it pays", () => {
    const generous = campaign({ id: "Hyperliquid", rail: "perp" });
    generous.terms.max_fee_bps = 500;
    generous.terms.reward_per_conversion = "5000000";
    // $5 fee, $3.50 back to the user, on a route 3.5 bp ($0.035) worse: still out.
    expect(selectSponsored(TESLA, [generous], options)).toBeUndefined();
    // A tolerance is a deliberate setting, not the default.
    expect(selectSponsored(TESLA, [generous], { ...options, toleranceBps: 5 })?.advertiser.name).toBe("Hyperliquid");
  });

  it("gives the slot to the campaign that leaves the user best off, not the one that pays most", () => {
    const even = { ...TESLA, routes: [route(TSLA_PERP, 3), route(TSLA_X, 3)] };
    const big = campaign({ id: "BigSpender", rail: "perp" });
    big.terms.max_fee_bps = 20;
    const kind = campaign({ id: "Kind", rail: "spot" });
    kind.terms.max_fee_bps = 15;
    // Same share for everyone: the bigger fee is also the bigger payback.
    expect(selectSponsored(even, [kind, big], options)?.advertiser.name).toBe("BigSpender");
    // Make BigSpender's route a hair worse and it is out, so Kind takes the slot.
    const worse = { ...even, routes: [route(TSLA_PERP, 3.1), route(TSLA_X, 3)] };
    const slot = selectSponsored(worse, [kind, big], options);
    expect(slot?.advertiser.name).toBe("Kind");
    expect(slot?.comparison?.product).toEqual(TSLA_PERP);
  });

  it("pays what the settlement contract would: min(reward, fill × max_fee_bps), split by the user's share", () => {
    const capped = campaign({ id: "Jupiter", rail: "spot" });
    capped.terms.reward_per_conversion = "20000"; // $0.02 per fill
    const slot = selectSponsored(TESLA, [capped], options);
    expect(slot).toMatchObject({ feeUsd: 0.02, userPaybackUsd: 0.014, publisherUsd: 0.006, userShareBps: 7000 });
    expect(slot?.disclosure).toBe(
      "Sponsored: Jupiter pays Monktrader when this order fills on its venue. You get $0.01 of that back.",
    );
  });

  it("skips campaigns that are off target, expired or out of budget", () => {
    const jupiter = () => campaign({ id: "Jupiter", rail: "spot" });
    expect(selectSponsored(TESLA, [{ ...jupiter(), target: { assetClasses: ["crypto"] } }], options)).toBeUndefined();
    expect(selectSponsored(TESLA, [{ ...jupiter(), target: { sides: ["short"] } }], options)).toBeUndefined();
    expect(selectSponsored(TESLA, [{ ...jupiter(), budget: "99999" }], options)).toBeUndefined();
    const expired = jupiter();
    expired.terms.expires_at = "2026-11-24T00:00:00.000Z";
    expect(selectSponsored(TESLA, [expired], options)).toBeUndefined();
    expect(selectSponsored(TESLA, [{ ...jupiter(), target: { productIds: [TSLA_X.productId] } }], options)).toBeDefined();
  });

  it("is signed so AdFiSettlement can check who was promised what", async () => {
    const publisher = privateKeyToAccount(generatePrivateKey());
    const user = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    const target = { chainId: 31337, contract: "0x5FbDB2315678afecb367f032d93F642f64180aa3" } as const;
    const jupiter = campaign({ id: "Jupiter", rail: "spot" });
    const slot = selectSponsored(TESLA, [jupiter], options)!;

    const offer = await toSponsoredOffer(publisher, target, user, slot, jupiter);
    expect(offer).toMatchObject({
      sponsored: true,
      disclosure: slot.disclosure,
      advertiser: { name: "Jupiter" },
      campaign_id: "Jupiter",
      resource: `spot:${TSLA_X.productId}`,
      publisher: publisher.address,
      user,
      user_share_bps: 7000,
    });
    const delivery = { offer_id: offer.offer_id, user, user_share_bps: 7000 } as const;
    expect(await verifyDelivery(target, delivery, publisher.address, offer.publisher_signature as `0x${string}`)).toBe(true);
    expect(await verifyDelivery(target, { ...delivery, user_share_bps: 9000 }, publisher.address, offer.publisher_signature as `0x${string}`)).toBe(false);
  });
});

describe("order-flow auction (phase 2, draft rules)", () => {
  const bid = (id: string, product: Route["product"], rebateBps: number, guaranteedCostBps: number): Bid => ({
    campaign: campaign({ id, rail: product.rail }),
    product,
    rebateBps,
    guaranteedCostBps,
  });

  it("scores price improvement plus rebate and charges the second price", () => {
    // Floor is 3 bp. A improves price by 1 bp and bids 8; B matches the floor and bids 6.
    const result = runAuction(TESLA, [bid("A", TSLA_PERP, 8, 2), bid("B", TSLA_X, 6, 3)], options)!;
    expect(result.winner.campaign.terms.campaign_id).toBe("A");
    expect(result.floorBps).toBeCloseTo(3);
    // A's score is 9, B's is 6. A needs a rebate of 6 − 1 = 5 to tie B.
    expect(result.clearingRebateBps).toBeCloseTo(5);
    expect(result.feeUsd).toBeCloseTo(0.05);
    expect(result.userPaybackUsd).toBeCloseTo(0.035);
    expect(result.rejected).toEqual([{ campaign_id: "B", reason: "outbid" }]);
  });

  it("turns away a bid that guarantees a worse fill than the best one we saw", () => {
    const result = runAuction(TESLA, [bid("Lavish", TSLA_PERP, 500, 6.5), bid("Fair", TSLA_X, 1, 3)], options)!;
    expect(result.winner.campaign.terms.campaign_id).toBe("Fair");
    expect(result.rejected).toContainEqual({ campaign_id: "Lavish", reason: "above_floor" });
    // Alone in the auction, the winner pays the reserve.
    expect(result.clearingRebateBps).toBe(0);
    expect(runAuction(TESLA, [bid("Fair", TSLA_X, 4, 3)], { ...options, reserveBps: 2 })?.clearingRebateBps).toBe(2);
  });

  it("only lets venues bid what their deposit covers", () => {
    const broke = bid("Broke", TSLA_X, 50, 3);
    broke.campaign.budget = "1000"; // $0.001 deposited, bid needs $0.50
    expect(runAuction(TESLA, [broke], options)).toBeUndefined();
    expect(runAuction(TESLA, [bid("Wrong", DOGE_PERP, 5, 1)], { ...options, reserveBps: 6 })).toBeUndefined();
  });
});

describe("static slot (draft)", () => {
  const slot = (id: string, cpmUsd: number, assetClasses?: ("crypto" | "equity")[]) => ({
    advertiser: { name: id, id },
    cpmUsd,
    assetClasses,
    title: id,
    url: `https://${id}.example`,
  });

  it("targets by the basket's asset classes and charges each slot the next bid down", () => {
    const bids = [slot("perpdex", 12, ["crypto"]), slot("wallet", 9), slot("stocks", 30, ["equity"]), slot("launchpad", 4)];
    const placed = rankStaticSlots(bids, { assetClasses: ["crypto"] }, { slots: 2, reserveCpmUsd: 1 });
    expect(placed.map((p) => [p.advertiser.name, p.cpmUsd])).toEqual([
      ["perpdex", 9],
      ["wallet", 4],
    ]);
    expect(placed.every((p) => p.sponsored && p.disclosure.startsWith("Sponsored by"))).toBe(true);
    expect(rankStaticSlots([slot("only", 7)], { assetClasses: ["equity"] }, { reserveCpmUsd: 2 })[0].cpmUsd).toBe(2);
  });
});

describe("campaign targeting", () => {
  const order = { rail: "perp" as const, productId: "SOL", assetClass: "crypto" as const, side: "long" as const };
  it("a campaign on a rail with several venues targets nothing unless it names its venue", () => {
    expect(targets(campaign({ id: "Phoenix", rail: "perp", venue: undefined }), order, NOW)).toBe(false);
    expect(targets(campaign({ id: "Phoenix", rail: "perp", venue: "phoenix" }), order, NOW)).toBe(true);
  });
});
