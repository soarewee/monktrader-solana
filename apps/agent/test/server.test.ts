import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grade } from "../src/eval/grade.js";
import { DEMO_TAKES } from "../src/eval/takes.js";
import { createMonktraderServer } from "../src/server.js";
import { CATALOG, ELON_CITATIONS, ELON_LINKS, ELON_SEARCH, NOW, TSLA_X, campaign, fakeBackend, scriptedModel } from "./fixture.js";

const model = scriptedModel({
  intent: () => ({ theme: "bullish on Elon Musk", stance: "long", amountUsd: 100, horizon: null, mode: "live", exclude: [] }),
  links: ELON_LINKS,
  citations: ELON_CITATIONS,
});
const backend = fakeBackend({
  "xyz:TSLA": { slippageBps: 2, feeBps: 4.5 },
  [TSLA_X.productId]: { slippageBps: 3, feeBps: 0 },
  DOGE: { slippageBps: 1, feeBps: 4.5 },
});
const server = createMonktraderServer({
  agent: { model, searcher: ELON_SEARCH, catalog: CATALOG },
  quote: { backend, campaigns: [campaign({ id: "Jupiter", rail: "spot" })], userShareBps: 7000, now: NOW },
});
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const post = async (path: string, body: unknown, token?: string) => {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

describe("monktrader server", () => {
  it("takes a sentence to a proposal, an edit and a disclosed quote", async () => {
    const take = await post("/v1/takes", { message: "I'm bullish on Elon Musk, $100 live" });
    expect(take.status).toBe(200);
    expect(take.body.kind).toBe("proposal");
    expect(take.body.text).toContain('YOUR LIVE BASKET · $100.00 · "bullish on Elon Musk"');

    const edit = await post("/v1/takes/edit", { proposal: take.body.proposal, op: { type: "weight", legId: "long-tsla", weight: 0.7 } });
    expect(edit.body.proposal.basket.legs.map((l: any) => l.weight)).toEqual([0.7, 0.3]);
    const bad = await post("/v1/takes/edit", { proposal: take.body.proposal, op: { type: "flip", legId: "nope" } });
    expect(bad).toMatchObject({ status: 422, body: { error: "cannot_edit" } });

    expect((await post("/v1/takes/quote", { proposal: edit.body.proposal })).status).toBe(401);
    const quoted = await post("/v1/takes/quote", { proposal: edit.body.proposal }, "privy-token");
    expect(quoted.status).toBe(200);
    expect(quoted.body.legs[0].sponsored).toMatchObject({ sponsored: true, advertiser: { name: "Jupiter" } });
    // Live mode: the payback is real, and the last line is the button.
    expect(quoted.body.text).toContain("You get $0.05 of that back.");
    expect(quoted.body.text).not.toContain("paper fill");
    expect(quoted.body.text.endsWith("Want me to buy it?")).toBe(true);
    expect(quoted.body.totals.userPaybackUsd).toBeCloseTo(0.049);

    // The web app sends the user's Solana address. It is not an EVM address, and the quote still comes.
    const solana = await post("/v1/takes/quote", { proposal: edit.body.proposal, user: "AEyuNr1P5jWr3WcFH6XpdNVCpXWqj9fE567WyHA8QC8a" }, "privy-token");
    expect(solana.status).toBe(200);
    expect(solana.body.legs).toHaveLength(quoted.body.legs.length);
    expect((await post("/v1/takes/quote", { proposal: edit.body.proposal, user: 42 }, "privy-token")).body.error).toBe("bad_user");

    // The same proposal through the weekly grader.
    const result = grade(DEMO_TAKES.find((t) => t.id === "bullish-elon")!, take.body.proposal);
    expect(result.score).toBe(1);
    expect(result.checks.map((c) => c.name)).toContain("Tesla is long");
  });

  it("answers 400 without a message and passes backend errors through", async () => {
    expect(await post("/v1/takes", {})).toMatchObject({ status: 400, body: { error: "no_message" } });
    expect(await post("/v1/takes/quote", { proposal: { legs: "x" } }, "tok")).toMatchObject({ status: 400, body: { error: "bad_proposal" } });
    expect((await fetch(`${base}/v1/health`).then((r) => r.json())) as unknown).toEqual({ ok: true, campaigns: 1 });
  });
});

describe("grader", () => {
  it("scores zero when any leg has no source, whatever else is right", async () => {
    const take = await post("/v1/takes", { message: "I'm bullish on Elon Musk, $100 live" });
    const proposal = take.body.proposal;
    proposal.legs[0].evidence = { url: "", title: "", quote: "" };
    const result = grade(DEMO_TAKES[0], proposal);
    expect(result.score).toBe(0);
    expect(result.checks.find((c) => c.name === "every leg sourced")).toMatchObject({ pass: false, detail: "long-tsla" });
  });

  it("fails a take whose expected side is wrong", async () => {
    const take = await post("/v1/takes", { message: "I'm bullish on Elon Musk, $100 live" });
    const result = grade({ id: "t", text: "", expect: { anyOf: ["Tesla"], sides: { Tesla: "short" }, never: ["Dogecoin"] } }, take.body.proposal);
    expect(result.checks.filter((c) => !c.pass).map((c) => c.name)).toEqual(["Tesla is short", "no Dogecoin"]);
    expect(result.score).toBeCloseTo(5 / 7);
  });
});
