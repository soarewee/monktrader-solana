import { describe, expect, it } from "vitest";
// The backend's own validator: what it accepts is the contract, whatever this app's types say.
import { validateBasket } from "../../backend/src/engine/validate.js";
import { takeTurn } from "../src/agent.js";
import { checkBasket } from "../src/basket.js";
import { type ProposedLeg, compose, flipLeg, removeLeg, setWeight } from "../src/compose.js";
import type { ReadyIntent } from "../src/intent.js";
import { CATALOG, DOGE_PERP, ELON_CITATIONS, ELON_LINKS, ELON_SEARCH, TSLA_PERP, TSLA_X, scriptedModel } from "./fixture.js";

const intent = (amountUsd: number): ReadyIntent => ({ theme: "t", stance: "long", amountUsd, horizon: null, mode: "paper", exclude: [] });

const leg = (product: typeof TSLA_PERP, entity: string, alternatives: (typeof TSLA_PERP)[] = []): Omit<ProposedLeg, "weight"> => ({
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

const ANTH = { ...TSLA_PERP, productId: "io:ANTH", symbol: "ANTH", assetClass: "private" as const, name: "ANTH perp (EntropyIO on Hyperliquid)" };
const OAI = { ...ANTH, productId: "io:OAI", symbol: "OAI", name: "OAI perp (EntropyIO on Hyperliquid)" };
const SPCX = { ...ANTH, productId: "xyz:SPCX", symbol: "SPCX", name: "SPCX perp (trade.xyz on Hyperliquid)" };

describe("baskets this app builds pass the backend's validator", () => {
  it("accepts a proposal from a take, with a prediction leg", async () => {
    const model = scriptedModel({
      intent: () => ({ theme: "bullish on Elon Musk", stance: "long", amountUsd: 100, horizon: null, mode: "paper", exclude: [] }),
      links: ELON_LINKS,
      citations: ELON_CITATIONS,
      pick: { marketId: "POLY-79049", outcome: "no", why: "he stays" },
    });
    const turn = await takeTurn({ model, searcher: ELON_SEARCH, catalog: CATALOG }, "I'm bullish on Elon Musk, $100 paper");
    if (turn.kind !== "proposal") throw new Error("expected a proposal");
    const { legs } = validateBasket(turn.proposal.basket);
    expect(legs.map((l) => [l.id, l.notionalUsd])).toEqual([
      ["long-tsla", 33.33],
      ["long-doge", 33.33],
      ["no-poly-79049", 33.33],
    ]);
  });

  it("accepts every edit a user can make", () => {
    const proposal = compose(intent(200), [leg(TSLA_X, "Tesla", [TSLA_PERP]), leg(DOGE_PERP, "Dogecoin"), leg(TSLA_PERP, "Tesla perp")]);
    for (const edited of [proposal, removeLeg(proposal, "long-doge"), setWeight(proposal, "long-doge", 0.55), flipLeg(proposal, "long-tslax")]) {
      expect(() => validateBasket(edited.basket)).not.toThrow();
      expect(checkBasket(edited.basket)).toEqual([]);
    }
  });

  it("accepts a pool and a loop the user made from stock legs, through every edit", () => {
    const base = compose(intent(200), [leg(TSLA_X, "Tesla", [TSLA_PERP]), leg(DOGE_PERP, "Dogecoin"), leg(TSLA_PERP, "Tesla perp")]);
    const POOL = "CaXn3BMd41fCyuCsZQwL5j1Tgsnf9DFjhE75ts4RGfAd";
    const legs = base.legs.map((l) =>
      l.id === "long-tslax" ? { ...l, rail: "loop" as const, venue: "kamino-lend" as const, leverage: 1.5, alternatives: [] } : l,
    );
    const looped = compose(intent(200), legs.map(({ weight: _w, ...l }) => l));
    const pooled = compose(intent(200), [...looped.legs.map(({ weight: _w, ...l }) => l), { ...leg(TSLA_X, "Tesla pool"), id: "long-pool", productId: POOL, rail: "lp" as const, venue: "meteora" as const, alternatives: [] }]);
    for (const edited of [looped, pooled, removeLeg(pooled, "long-doge"), setWeight(pooled, "long-doge", 0.4)]) {
      const { legs: sized } = validateBasket(edited.basket);
      expect(sized.find((l) => l.id === "long-tslax")).toMatchObject({ rail: "loop", venue: "kamino-lend", leverage: 1.5 });
      expect(checkBasket(edited.basket)).toEqual([]);
    }
    expect(validateBasket(pooled.basket).legs.find((l) => l.id === "long-pool")).toMatchObject({ rail: "lp", venue: "meteora" });
    // A pool or a loop has no other side: the user holds it first.
    expect(() => flipLeg(pooled, "long-tslax")).toThrow(/hold it first/);
  });

  it("holds pre-IPO legs to the backend's caps: 10% each, 20% together", () => {
    const one = compose(intent(200), [leg(ANTH, "Anthropic"), leg(TSLA_PERP, "Tesla"), leg(DOGE_PERP, "Dogecoin")]);
    expect(one.legs.map((l) => l.weight)).toEqual([0.1, 0.45, 0.45]);
    expect(validateBasket(one.basket).warnings[0]).toContain("Anthropic: pre-IPO");

    const three = compose(intent(600), [leg(ANTH, "Anthropic"), leg(OAI, "OpenAI"), leg(SPCX, "SpaceX"), leg(TSLA_PERP, "Tesla")]);
    expect(three.legs.map((l) => l.weight)).toEqual([0.066666, 0.066666, 0.066666, 0.800002]);
    expect(() => validateBasket(three.basket)).not.toThrow();
  });

  it("does not build a basket out of pre-IPO legs alone, or one too small for them", () => {
    const only = compose(intent(200), [leg(ANTH, "Anthropic"), leg(OAI, "OpenAI")]);
    expect(only.legs).toEqual([]);
    expect(only.dropped.map((d) => d.reason)).toEqual(Array(2).fill("pre-IPO legs can only be a small part of a basket, and nothing else made it in"));

    // $50: 10% is $5, under Hyperliquid's $10 minimum, so the pre-IPO leg goes and Tesla takes the basket.
    const small = compose(intent(50), [leg(ANTH, "Anthropic"), leg(TSLA_PERP, "Tesla")]);
    expect(small.legs.map((l) => [l.id, l.weight])).toEqual([["long-tsla", 1]]);
    expect(() => validateBasket(small.basket)).not.toThrow();
  });

  it("flags what the backend would reject before it is sent", () => {
    const proposal = compose(intent(200), [leg(ANTH, "Anthropic"), leg(TSLA_PERP, "Tesla")]);
    const pushed = setWeight(proposal, "long-anth", 0.5);
    expect(checkBasket(pushed.basket)).toEqual([
      "long-anth: a pre-IPO leg can be at most 10% of the basket",
      "pre-IPO legs can be at most 20% of the basket together",
    ]);
    expect(() => validateBasket(pushed.basket)).toThrow("private leg long-anth weight 0.5 exceeds 0.1");
  });
});
