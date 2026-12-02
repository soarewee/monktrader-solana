import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { validateBasket } from "../../backend/src/engine/validate.js";
import { verifyDelivery } from "../src/ads/adfi.js";
import { type DecisionRecord, canonicalize, checkRecord, seal, universeHash, universeManifest } from "../src/ads/decision.js";
import { type HlFill, checkHyperliquidFill, settlementTx } from "../src/ads/hyperliquid.js";
import { type AdfiConfig, quote, takeTurn } from "../src/agent.js";
import { renderQuote } from "../src/render.js";
import { CATALOG, ELON_CITATIONS, ELON_LINKS, ELON_SEARCH, NOW, TSLA_X, campaign, fakeBackend, scriptedModel } from "./fixture.js";

const PUBLISHER = privateKeyToAccount(`0x${"22".repeat(32)}`);
const USER = "0x51c7000000000000000000000000000000008ee0" as const;
const TARGET = { chainId: 8453, contract: "0x00000000000000000000000000000000000000ad" as const };
const MANIFEST = universeManifest(PUBLISHER.address, "2026-11-27T00:00:00.000Z");
const ADFI: AdfiConfig = { publisher: PUBLISHER.address, manifest: MANIFEST, signer: PUBLISHER, target: TARGET };

async function elonProposal() {
  const model = scriptedModel({
    intent: () => ({ theme: "bullish on Elon Musk", stance: "long", amountUsd: 100, horizon: null, mode: "live", exclude: [] }),
    links: ELON_LINKS,
    citations: ELON_CITATIONS,
  });
  const turn = await takeTurn({ model, searcher: ELON_SEARCH, catalog: CATALOG }, "I'm bullish on Elon Musk, $100 live");
  if (turn.kind !== "proposal") throw new Error("expected a proposal");
  return turn.proposal;
}

// Tesla: the perp costs 2 bp all in, the xStock 3 bp.
const COSTS = {
  "xyz:TSLA": { slippageBps: 1, feeBps: 1 },
  [TSLA_X.productId]: { slippageBps: 3, feeBps: 0 },
  DOGE: { slippageBps: 1, feeBps: 4.5 },
};

async function sponsoredTesla(campaigns = [campaign({ id: "tradexyz", rail: "hyperliquid", target: { assetClasses: ["equity"] } })]) {
  const quoted = await quote({ backend: fakeBackend(COSTS), campaigns, userShareBps: 7000, now: NOW, adfi: ADFI }, "tok", await elonProposal(), USER);
  const decision = quoted.legs[0].decision;
  if (!decision) throw new Error("expected a decision record on the Tesla leg");
  return { quoted, decision };
}

describe("canonical JSON", () => {
  it("sorts keys, drops whitespace and undefined, and keeps arrays in order", () => {
    expect(canonicalize({ b: [3, { z: 1, a: "x" }], a: 1.5, c: undefined, d: null })).toBe('{"a":1.5,"b":[3,{"a":"x","z":1}],"d":null}');
    expect(() => canonicalize({ a: Number.NaN })).toThrow();
  });
});

describe("decision record for a sponsored leg", () => {
  it("records every venue quoted, the floor, the choice and what the user gets back", async () => {
    const { quoted, decision } = await sponsoredTesla();
    const { record } = decision;
    expect(record).toMatchObject({
      adfi_version: 2,
      domain: "order",
      publisher: PUBLISHER.address,
      user: USER,
      issued_at: "2026-11-25T00:00:00.000Z",
      expires_at: "2026-11-25T00:02:00.000Z",
      subject: { exposure: "equity:TSLA", side: "long", amount: { amount: "50000000", asset: "USDC", decimals: 6 } },
      floor_bps: 2,
      chosen: 0,
      max_slippage_bps: 50,
    });
    expect(record.candidates.map((c) => [c.route.binding, c.route.venue, c.quote.cost_bps])).toEqual([
      ["hyperliquid", "xyz", 2],
      ["solana-jupiter", "jupiter", 3],
    ]);
    // $50 × 10 bps = $0.05 from the venue, 70% of it to the user: 7 bp of the order, so the net cost is negative.
    expect(record.sponsored).toMatchObject({ campaign_id: "tradexyz", expected_fee: "50000", expected_user_amount: "35000", net_cost_bps: -5 });
    expect(record.sponsored?.disclosure).toBe(quoted.legs[0].sponsored?.disclosure);
    // Every venue we publish is accounted for: quoted, or named with the reason it was not.
    expect(record.unquoted).toEqual([
      { binding: "hyperliquid", network: "hyperliquid:mainnet", venue: "", reason: "not_listed" },
      { binding: "hyperliquid", network: "hyperliquid:mainnet", venue: "io", reason: "not_listed" },
      { binding: "jupiter-prediction", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", venue: "jupiter", reason: "not_listed" },
    ]);
    expect(record.universe).toBe(universeHash(MANIFEST));
    expect(checkRecord(record, MANIFEST)).toBeUndefined();
    // The user's words are nowhere in what we sign.
    expect(JSON.stringify(record)).not.toContain("Elon");
  });

  it("hashes to an offer id and a 16-byte tag, and the tag rides on the basket leg the backend accepts", async () => {
    const { quoted, decision } = await sponsoredTesla();
    expect(decision.offer_id).toBe(`dr:${decision.record_hash}`);
    expect(decision.decision_tag).toBe(decision.record_hash.slice(0, 34));
    expect(seal(structuredClone(decision.record)).record_hash).toBe(decision.record_hash);
    expect(quoted.proposal.basket.legs[0].decisionTag).toBe(decision.decision_tag);
    expect(quoted.proposal.basket.legs[1].decisionTag).toBeUndefined();
    expect(validateBasket(quoted.proposal.basket).legs[0].decisionTag).toBe(decision.decision_tag);
    expect(renderQuote(quoted)).toContain("Decision record 0x");
  });

  it("is signed by the publisher over the whole record: change one quote and the signature no longer fits", async () => {
    const { decision } = await sponsoredTesla();
    const delivery = { offer_id: decision.offer_id, user: USER, user_share_bps: 7000 };
    expect(await verifyDelivery(TARGET, delivery, PUBLISHER.address, decision.publisher_signature!)).toBe(true);

    const forged: DecisionRecord = structuredClone(decision.record);
    forged.candidates[1].quote.cost_bps = 9;
    const resealed = seal(forged);
    expect(resealed.record_hash).not.toBe(decision.record_hash);
    expect(await verifyDelivery(TARGET, { ...delivery, offer_id: resealed.offer_id }, PUBLISHER.address, decision.publisher_signature!)).toBe(false);
  });

  it("names the campaigns that wanted the leg and did not get it", async () => {
    const { decision } = await sponsoredTesla([
      campaign({ id: "tradexyz", rail: "hyperliquid", target: { assetClasses: ["equity"] } }),
      campaign({ id: "jupiter", rail: "jupiter-swap" }),
      campaign({ id: "broke", rail: "hyperliquid", budget: "10" }),
    ]);
    expect(decision.record.declined).toEqual([
      { campaign_id: "broke", reason: "insufficient_budget" },
      { campaign_id: "jupiter", reason: "not_harmless" },
    ]);
  });

  it("is not written without the user's address or without a publisher", async () => {
    const proposal = await elonProposal();
    const campaigns = [campaign({ id: "tradexyz", rail: "hyperliquid" })];
    const noUser = await quote({ backend: fakeBackend(COSTS), campaigns, userShareBps: 7000, now: NOW, adfi: ADFI }, "tok", proposal);
    expect(noUser.legs[0].sponsored).toBeDefined();
    expect(noUser.legs[0].decision).toBeUndefined();
    expect(noUser.proposal.basket.legs[0].decisionTag).toBeUndefined();
  });
});

describe("checking a record on its own", () => {
  it("catches a floor that is not the minimum, a sponsor that costs more than the floor, and a missing venue", async () => {
    const { record } = (await sponsoredTesla()).decision;
    const edit = (change: (r: DecisionRecord) => void) => {
      const copy = structuredClone(record);
      change(copy);
      return copy;
    };
    expect(checkRecord(edit((r) => (r.floor_bps = 1)))).toBe("floor_mismatch");
    expect(checkRecord(edit((r) => (r.sponsored!.net_cost_bps = -9)))).toBe("net_cost_mismatch");
    // The sponsored route made 10 bp dearer than the other one, with the payback left at 7 bp.
    const dear = edit((r) => {
      r.candidates[0].quote.cost_bps = 13;
      r.floor_bps = 3;
      r.sponsored!.net_cost_bps = 6;
    });
    expect(checkRecord(dear)).toBe("not_harmless");
    // No sponsor, and the order still went to the dearer venue.
    expect(checkRecord(edit((r) => { r.sponsored = undefined; r.chosen = 1; }))).toBe("not_cheapest_unsponsored");
    expect(checkRecord(edit((r) => r.unquoted.pop()), MANIFEST)).toBe("missing_venue");
  });
});

describe("Hyperliquid binding: the fill against the record", () => {
  const OID = 284193377201;
  const HASH = `0x${"ab".repeat(32)}` as const;

  async function setup(change: (fill: HlFill) => Partial<HlFill> = () => ({}), withCloid = true) {
    const { decision } = await sponsoredTesla();
    const base: HlFill = { coin: "xyz:TSLA", px: "100.02", sz: "0.25", side: "B", time: NOW + 20_000, hash: HASH, oid: OID, fee: "0.0025" };
    const fills: HlFill[] = [base, { ...base, px: "100.04" }].map((fill) => ({ ...fill, ...(withCloid ? { cloid: decision.decision_tag } : {}) }));
    const edited = fills.map((fill) => ({ ...fill, ...change(fill) }));
    const asked: Record<string, unknown>[] = [];
    const info = async (body: Record<string, unknown>) => {
      asked.push(body);
      if (body.type === "userFillsByTime") return [...edited, { ...base, oid: 1, coin: "DOGE" }];
      if (body.type === "orderStatus") return { status: "order", order: { order: { oid: body.oid === decision.decision_tag ? OID : 7 } } };
      return undefined;
    };
    const check = await checkHyperliquidFill(decision, { network: "hyperliquid:mainnet", user: USER, oid: OID }, info);
    return { check, decision, asked };
  }

  it("accepts a fill that carries the tag, and gives the amount and the settlement reference", async () => {
    const { check } = await setup();
    // Two fills of 0.25 at 100.02 and 100.04: $50.015, with half a cent of fees.
    expect(check).toMatchObject({ ok: true, amount: "50015000", fills: 2, hash: HASH, settlementTx: settlementTx(HASH, OID) });
    if (check.ok) expect(check.realizedCostBps).toBeGreaterThan(0);
  });

  it("looks the order up by the tag when fills do not carry it", async () => {
    const { check, asked, decision } = await setup(() => ({}), false);
    expect(check.ok).toBe(true);
    expect(asked[1]).toEqual({ type: "orderStatus", user: USER, oid: decision.decision_tag });
  });

  it.each([
    ["tag_mismatch", { cloid: `0x${"00".repeat(16)}` }],
    ["wrong_subject", { coin: "io:TSLA" }],
    ["wrong_subject", { side: "A" as const }],
    ["outside_window", { time: NOW + 121_000 }],
    // Filled 1% above the reference: far past the 2 bp quoted plus the 50 bp the record allows.
    ["worse_than_quoted", { px: "101.0" }],
    ["outcome_not_found", { oid: 5 }],
  ])("rejects with %s", async (problem, change) => {
    const { check } = await setup(() => change);
    expect(check).toMatchObject({ ok: false, problem });
  });

  it("rejects an order under another account", async () => {
    const { decision } = await sponsoredTesla();
    const check = await checkHyperliquidFill(decision, { network: "hyperliquid:mainnet", user: `0x${"99".repeat(20)}`, oid: OID }, async () => []);
    expect(check).toMatchObject({ ok: false, problem: "wrong_user" });
  });
});
