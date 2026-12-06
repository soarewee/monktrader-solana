import { describe, expect, it } from "vitest";
import { checkBasket } from "../src/basket.js";
import { type ProposedLeg, compose, flipLeg, removeLeg, setWeight } from "../src/compose.js";
import type { ReadyIntent } from "../src/intent.js";
import { withDefaults } from "../src/intent.js";
import { DOGE_PERP, MCD_X, TSLA_PERP, TSLA_X } from "./fixture.js";

const intent = (amountUsd: number): ReadyIntent => ({
  theme: "bullish on Elon Musk",
  stance: "long",
  amountUsd,
  horizon: null,
  mode: "paper",
  exclude: [],
});

const leg = (product: typeof TSLA_PERP, entity: string, alternatives = [] as (typeof TSLA_PERP)[]): Omit<ProposedLeg, "weight"> => ({
  id: `long-${product.symbol.toLowerCase()}`,
  entity,
  productId: product.productId,
  rail: product.rail,
  assetClass: product.assetClass,
  side: "long",
  sources: ["https://example.org/source"],
  why: "because",
  path: ["theme", entity],
  evidence: { url: "https://example.org/source", title: "Source", quote: "a sentence that states the relationship" },
  productName: product.name,
  product,
  alternatives,
});

const three = () => [leg(TSLA_PERP, "Tesla", [TSLA_X]), leg(DOGE_PERP, "Dogecoin"), leg(MCD_X, "McDonald's")];

describe("compose", () => {
  it("weights equally and adds up to exactly 1", () => {
    const proposal = compose(intent(100), three());
    expect(proposal.legs.map((l) => l.weight)).toEqual([0.333334, 0.333333, 0.333333]);
    expect(checkBasket(proposal.basket)).toEqual([]);
  });

  it("does not list as left out what made the basket, and lists an asset dropped twice once", () => {
    const proposal = compose(intent(100), three(), [
      { entity: "Tesla", side: "long", reason: "not listed on any venue we trade on" },
      { entity: "Gold", side: "long", reason: "not listed on any venue we trade on" },
      { entity: "Gold", side: "long", reason: "no source we could verify for this link" },
      { entity: "Tesla", side: "short", reason: "can only be shorted through a perp, and none is listed" },
    ]);
    expect(proposal.dropped).toEqual([
      { entity: "Gold", side: "long", reason: "no source we could verify for this link" },
      { entity: "Tesla", side: "short", reason: "can only be shorted through a perp, and none is listed" },
    ]);
  });

  it("moves a long to a venue with a lower minimum before cutting legs", () => {
    // $8 each: under Hyperliquid's $10. Tesla can go to the xStock ($1 minimum); Dogecoin has nowhere to go.
    const proposal = compose(intent(24), [leg(TSLA_PERP, "Tesla", [TSLA_X]), leg(MCD_X, "McDonald's"), leg(DOGE_PERP, "Dogecoin")]);
    expect(proposal.legs.map((l) => [l.entity, l.rail])).toEqual([
      ["Tesla", "spot"],
      ["McDonald's", "spot"],
    ]);
    expect(proposal.dropped).toEqual([{ entity: "Dogecoin", side: "long", reason: "$24 is too small to split this many ways" }]);
    expect(checkBasket(proposal.basket)).toEqual([]);
  });

  it("returns an empty basket rather than an order no venue takes", () => {
    const proposal = compose(intent(5), [leg(DOGE_PERP, "Dogecoin")]);
    expect(proposal.legs).toEqual([]);
    expect(checkBasket(proposal.basket)).toContain("basket has no legs");
  });
});

describe("edits", () => {
  it("removes a leg and gives its weight to the rest", () => {
    const edited = removeLeg(compose(intent(100), three()), "long-doge");
    expect(edited.legs.map((l) => [l.id, l.weight])).toEqual([
      ["long-tsla", 0.5],
      ["long-mcdx", 0.5],
    ]);
    expect(edited.dropped.at(-1)).toEqual({ entity: "Dogecoin", side: "long", reason: "removed by you" });
  });

  it("sets one weight and scales the others", () => {
    const edited = setWeight(compose(intent(100), three()), "long-tsla", 0.6);
    expect(edited.legs.map((l) => l.weight)).toEqual([0.6, 0.2, 0.2]);
    expect(checkBasket(edited.basket)).toEqual([]);
    expect(() => setWeight(edited, "long-tsla", 1.5)).toThrow("between 0 and 1");
    expect(() => setWeight(edited, "nope", 0.5)).toThrow("no leg nope");
  });

  it("takes the other side only where a perp is listed", () => {
    const proposal = compose(intent(100), [leg(TSLA_X, "Tesla", [TSLA_PERP]), leg(MCD_X, "McDonald's")]);
    const flipped = flipLeg(proposal, "long-tslax");
    expect(flipped.legs[0]).toMatchObject({ id: "short-tslax", side: "short", rail: "perp", productId: "xyz:TSLA", alternatives: [] });
    expect(checkBasket(flipped.basket)).toEqual([]);
    expect(() => flipLeg(proposal, "long-mcdx")).toThrow("can't be shorted");
  });
});

describe("intent", () => {
  const base = { theme: "x", stance: "long" as const, horizon: null, exclude: [] };
  it("never defaults to live and clips to the backend cap: high for practice money, low for real", () => {
    expect(withDefaults({ ...base, amountUsd: 5000, mode: null })).toEqual({
      intent: { ...base, amountUsd: 5000, mode: "paper" },
      clipped: false,
    });
    expect(withDefaults({ ...base, amountUsd: 500_000, mode: null })).toEqual({
      intent: { ...base, amountUsd: 100_000, mode: "paper" },
      clipped: true,
    });
    expect(withDefaults({ ...base, amountUsd: 5000, mode: "live" })).toEqual({
      intent: { ...base, amountUsd: 1000, mode: "live" },
      clipped: true,
    });
  });
});
