import { describe, expect, it } from "vitest";
import type { Take } from "../src/eval/grade.js";
import { comparisonReport, runTakes, summarize } from "../src/eval/run.js";
import type { Model } from "../src/model.js";
import { CATALOG, ELON_CITATIONS, ELON_LINKS, ELON_SEARCH, scriptedModel } from "./fixture.js";

const INTENT = { theme: "bullish on Elon Musk", stance: "long", amountUsd: 100, horizon: null, mode: "paper", exclude: [] };
const TAKES: Take[] = [
  { id: "elon", text: "I'm bullish on Elon Musk. $100, paper.", expect: { anyOf: ["Tesla", "DOGE"], min: 2, sides: { Tesla: "long" } } },
  { id: "elon-event", text: "Musk stays at Tesla. $100, paper.", expect: { prediction: true } },
];

const good = () => scriptedModel({ intent: () => INTENT, links: ELON_LINKS, citations: ELON_CITATIONS });
/** A model that will not play along: prose instead of JSON, every time. */
const refusing: Model = { complete: async () => "I can't help with investment advice." };

describe("grading a model on the demo takes", () => {
  it("scores each take and counts the model's calls", async () => {
    const runs = await runTakes({ model: good(), searcher: ELON_SEARCH, catalog: CATALOG }, TAKES);
    expect(runs[0]).toMatchObject({ take: "elon", legs: ["long-tsla", "long-doge"] });
    expect(runs[0].grade?.score).toBe(1);
    expect(runs[0].modelCalls).toBeGreaterThan(3);
    // The second take wants a prediction leg and the model picked none.
    expect(runs[1].grade?.checks.find((check) => check.name === "has a prediction market leg")?.pass).toBe(false);
  });

  it("records a refusal as a take without a basket and goes on to the next take", async () => {
    const runs = await runTakes({ model: refusing, searcher: ELON_SEARCH, catalog: CATALOG }, TAKES);
    expect(runs.map((run) => run.error)).toEqual([
      expect.stringContaining("did not return the expected JSON"),
      expect.stringContaining("did not return the expected JSON"),
    ]);
    expect(summarize(runs)).toMatchObject({ score: 0, failed: 2 });
  });

  it("puts the models side by side", async () => {
    const deps = { searcher: ELON_SEARCH, catalog: CATALOG };
    const report = comparisonReport([
      { model: "good/model", takes: await runTakes({ ...deps, model: good() }, TAKES) },
      { model: "refusing/model", takes: await runTakes({ ...deps, model: refusing }, TAKES) },
    ]);
    expect(report).toContain("| good/model | 90% | 0 | 0 |");
    expect(report).toContain("| refusing/model | 0% | 2 | 0 |");
    expect(report).toContain("no basket: model did not return the expected JSON");
  });
});

describe("model endpoint options", () => {
  it("merges MONK_LLM_EXTRA_BODY into the request without letting it replace the model", async () => {
    const { openAiCompatible } = await import("../src/model.js");
    let sent: Record<string, unknown> = {};
    const model = openAiCompatible({
      baseUrl: "https://example.test/v1",
      model: "a/b",
      extraBody: { reasoning: { enabled: false }, model: "other" },
      fetch: (async (_url: unknown, init?: { body?: unknown }) => {
        sent = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
      }) as typeof fetch,
    });
    await model.complete({ system: "s", user: "u" });
    expect(sent).toMatchObject({ model: "a/b", reasoning: { enabled: false } });
  });
});
