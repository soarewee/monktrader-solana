import { describe, expect, it } from "vitest";
import { quote, takeTurn } from "../src/agent.js";
import { checkBasket } from "../src/basket.js";
import { renderProposal, renderQuote } from "../src/render.js";
import {
  CATALOG,
  ELON_CITATIONS,
  ELON_LINKS,
  ELON_SEARCH,
  NOW,
  TSLA_PERP,
  TSLA_X,
  campaign,
  fakeBackend,
  scriptedModel,
} from "./fixture.js";

function elonAgent(pick?: unknown) {
  const model = scriptedModel({
    intent: (user) =>
      user.includes("$100")
        ? { theme: "ignored on the second turn", stance: "long", amountUsd: 100, horizon: null, mode: "paper", exclude: [] }
        : { theme: "bullish on Elon Musk", stance: "long", amountUsd: null, horizon: null, mode: null, exclude: [] },
    links: ELON_LINKS,
    citations: ELON_CITATIONS,
    pick,
  });
  return { model, searcher: ELON_SEARCH, catalog: CATALOG };
}

async function elonProposal(pick?: unknown) {
  const agent = elonAgent(pick);
  const first = await takeTurn(agent, "I'm bullish on Elon Musk");
  if (first.kind !== "question") throw new Error("expected a question");
  const second = await takeTurn(agent, "$100, paper for now", first.state);
  if (second.kind !== "proposal") throw new Error("expected a proposal");
  return { first, proposal: second.proposal, notes: second.notes };
}

describe("take → basket", () => {
  it("asks once for what is missing, then proposes", async () => {
    const { first, proposal } = await elonProposal();
    expect(first.question).toBe("What budget, and paper or live?");
    expect(proposal.intent).toMatchObject({ theme: "bullish on Elon Musk", amountUsd: 100, mode: "paper" });
  });

  it("keeps only legs with a source we fetched and a venue that lists them", async () => {
    const { proposal } = await elonProposal();
    expect(proposal.legs.map((leg) => leg.id)).toEqual(["long-tsla", "long-doge"]);
    // The unlisted company goes before any source is looked up; the made-up link fails the source check.
    expect(proposal.dropped).toEqual([
      { entity: "The Boring Company", side: "long", reason: "not listed on any venue we trade on" },
      { entity: "McDonald's", side: "long", reason: "no source we could verify for this link" },
    ]);
    expect(proposal.basket.legs[0]).toEqual({
      id: "long-tsla",
      entity: "Tesla",
      productId: "xyz:TSLA",
      rail: "perp",
      assetClass: "equity",
      side: "long",
      weight: 0.5,
      sources: ["https://en.wikipedia.org/wiki/Tesla,_Inc."],
    });
    expect(checkBasket(proposal.basket)).toEqual([]);
    // The other venue for the same exposure is kept for the execution slot.
    expect(proposal.legs[0].alternatives).toEqual([TSLA_X]);
  });

  it("does not ask twice: defaults are paper and a small amount", async () => {
    const agent = elonAgent();
    const first = await takeTurn(agent, "I'm bullish on Elon Musk");
    if (first.kind !== "question") throw new Error("expected a question");
    const second = await takeTurn(agent, "idk you choose", first.state);
    if (second.kind !== "proposal") throw new Error("expected a proposal");
    expect(second.proposal.intent).toMatchObject({ amountUsd: 100, mode: "paper" });
    expect(second.notes).toEqual(["No budget given, so this uses $100.", "No mode given, so this is a paper basket."]);
  });

  it("adds a prediction market only from the ones the catalog returned", async () => {
    const real = await elonProposal({ marketId: "POLY-79049", outcome: "no", why: "he stays in charge" });
    const leg = real.proposal.legs.find((l) => l.rail === "prediction");
    expect(leg).toMatchObject({ id: "no-poly-79049", side: "long", outcome: "no", productId: "POLY-79049" });
    expect(leg?.sources).toEqual(["https://polymarket.com/event/musk-out-as-tesla-ceo-before-2027"]);
    expect(checkBasket(real.proposal.basket)).toEqual([]);

    const invented = await elonProposal({ marketId: "POLY-0000001", outcome: "yes", why: "trust me" });
    expect(invented.proposal.legs.some((l) => l.rail === "prediction")).toBe(false);
  });

  it("shows the reason, the chain and the source for every leg", async () => {
    const { proposal, notes } = await elonProposal();
    const text = renderProposal(proposal, notes);
    expect(text).toContain('YOUR PAPER BASKET · $100.00 · "bullish on Elon Musk"');
    expect(text).toContain("50%  $50.00  Buy Tesla · TSLA perp (trade.xyz on Hyperliquid)");
    expect(text).toContain("Why: the company he runs (Elon Musk → CEO of → Tesla)");
    expect(text).toContain("Source: Tesla, Inc., https://en.wikipedia.org/wiki/Tesla,_Inc.");
    expect(text).toContain("- McDonald's (long): no source we could verify for this link");
  });
});

describe("quote with the sponsored execution slot", () => {
  const costs = {
    "xyz:TSLA": { slippageBps: 2, feeBps: 4.5 },
    [TSLA_X.productId]: { slippageBps: 3, feeBps: 0 },
    DOGE: { slippageBps: 1, feeBps: 4.5 },
  };

  it("quotes every venue for a leg and never sends the user's words to the backend", async () => {
    const { proposal } = await elonProposal();
    const backend = fakeBackend(costs);
    await quote({ backend, campaigns: [], userShareBps: 7000, now: NOW }, "tok", proposal);
    expect(backend.quoted).toHaveLength(2);
    expect(backend.quoted[1].legs.map((leg) => leg.productId)).toEqual([TSLA_X.productId, "DOGE"]);
    expect(JSON.stringify(backend.quoted)).not.toContain("bullish on Elon Musk");
  });

  it("moves a leg to its sponsor when the sponsor is the cheapest route, and says so", async () => {
    const { proposal } = await elonProposal();
    const jupiter = campaign({ id: "Jupiter", rail: "spot" });
    const quoted = await quote({ backend: fakeBackend(costs), campaigns: [jupiter], userShareBps: 7000, now: NOW }, "tok", proposal);

    // Tesla: xStock costs 3 bp all in, the perp 6.5 bp, so the sponsor is also the best route.
    const tesla = quoted.legs[0];
    expect(tesla.leg).toMatchObject({ productId: TSLA_X.productId, rail: "spot" });
    expect(tesla.leg.alternatives).toEqual([TSLA_PERP]);
    expect(tesla.sponsored).toMatchObject({ sponsored: true, advertiser: { name: "Jupiter" }, costBps: 3, floorBps: 3 });
    // $50 fill × 10 bps = $0.05 fee; 70% back to the user.
    expect(tesla.sponsored?.feeUsd).toBeCloseTo(0.05);
    expect(tesla.sponsored?.userPaybackUsd).toBeCloseTo(0.035);
    expect(quoted.proposal.basket.legs[0]).toMatchObject({ productId: TSLA_X.productId, rail: "spot" });
    expect(checkBasket(quoted.proposal.basket)).toEqual([]);
    // Dogecoin has no Jupiter route, so no sponsor.
    expect(quoted.legs[1].sponsored).toBeUndefined();

    const text = renderQuote(quoted);
    expect(text).toContain("Sponsored: Jupiter pays Monktrader when this order fills on its venue. You get $0.04 of that back.");
    expect(text).toContain("Nothing is paid on a paper fill.");
    expect(text).toContain("Compared with TSLA perp (trade.xyz on Hyperliquid): 6.5 bp all in there, 3.0 bp here.");
    expect(text).toContain("Start the paper trade?");
  });

  it("pins the sponsored leg to the campaign's venue, so the backend fills where the sponsor pays", async () => {
    const { proposal } = await elonProposal();
    const raydium = campaign({ id: "Raydium", rail: "spot", venue: "raydium" });
    const quoted = await quote({ backend: fakeBackend(costs), campaigns: [raydium], userShareBps: 7000, now: NOW }, "tok", proposal);
    expect(quoted.legs[0].sponsored).toBeDefined();
    expect(quoted.legs[0].leg.venue).toBe("raydium");
    expect(quoted.proposal.basket.legs[0]).toMatchObject({ productId: TSLA_X.productId, venue: "raydium" });
  });

  it("leaves the leg where it is when the sponsor would cost the user more", async () => {
    const { proposal } = await elonProposal();
    const pricey = { ...costs, [TSLA_X.productId]: { slippageBps: 40, feeBps: 0 } };
    const jupiter = campaign({ id: "Jupiter", rail: "spot" });
    const quoted = await quote({ backend: fakeBackend(pricey), campaigns: [jupiter], userShareBps: 7000, now: NOW }, "tok", proposal);
    expect(quoted.legs[0].leg.productId).toBe("xyz:TSLA");
    expect(quoted.legs[0].sponsored).toBeUndefined();
    expect(renderQuote(quoted)).not.toContain("Sponsored");
  });

  it("reports a leg the venue could not quote", async () => {
    const { proposal } = await elonProposal();
    const broken = { ...costs, DOGE: { slippageBps: 0, feeBps: 0, error: "market closed" } };
    const quoted = await quote({ backend: fakeBackend(broken), campaigns: [], userShareBps: 7000, now: NOW }, "tok", proposal);
    expect(quoted.legs[1]).toMatchObject({ error: "market closed" });
    expect(renderQuote(quoted)).toContain("no quote: market closed");
  });
});
