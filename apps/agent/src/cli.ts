import { writeFileSync } from "node:fs";
import { quote, takeTurn } from "./agent.js";
import { type EntityKind, liveCatalog } from "./catalog.js";
import { agentFromEnv, quoteDepsFromEnv } from "./config.js";
import { type ModelRun, comparisonReport, runTakes, summarize } from "./eval/run.js";
import { DEMO_TAKES } from "./eval/takes.js";
import { modelFromEnv } from "./model.js";
import { renderProposal, renderQuote } from "./render.js";

const USAGE = `pnpm monk <command>

  products <ticker...> [--kind company|token|commodity]   what the venues list for a ticker (no model needed)
  markets <keywords>                                      open prediction markets for a keyword (no model needed)
  take "<one sentence>" [--answer "<reply>"] [--paper]    run the agent; quotes if MONK_BACKEND_TOKEN is set,
                                                          --paper also places the paper trade
  grade [--models a,b,c] [--only take-id,...] [--runs n] [--out f.md]  run the demo takes and score the baskets. --models runs
                                                          each model id on the same endpoint and compares score,
                                                          failures and model wait; --out saves the table`;

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i === -1 ? undefined : rest.splice(i, 2)[1];
  };
  const has = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    if (i !== -1) rest.splice(i, 1);
    return i !== -1;
  };

  if (command === "products") {
    const kind = (flag("kind") ?? "company") as EntityKind;
    console.table(await liveCatalog().products(rest, kind));
  } else if (command === "markets") {
    const markets = await liveCatalog().predictions(rest.join(" "));
    console.table(markets.map(({ rules: _rules, ...market }) => market));
  } else if (command === "take") {
    const answer = flag("answer");
    const paper = has("paper");
    const agent = agentFromEnv();
    let turn = await takeTurn(agent, rest.join(" "));
    if (turn.kind === "question") {
      console.log(`MONK: ${turn.question}`);
      // With no --answer we go on with the defaults, the way the app does when the user just taps through.
      console.log(`YOU: ${answer ?? "(no answer)"}`);
      turn = await takeTurn(agent, answer ?? "go ahead with the defaults", turn.state);
    }
    if (turn.kind !== "proposal") throw new Error("agent asked twice");
    console.log(renderProposal(turn.proposal, turn.notes));

    // A dev-auth backend ignores the token and reads x-dev-user, which the client adds.
    const token = process.env.MONK_BACKEND_TOKEN || (process.env.MONK_BACKEND_DEV_USER ? "dev" : undefined);
    if (!token || turn.proposal.legs.length === 0) {
      if (!token) console.log("\n(set MONK_BACKEND_TOKEN to a Privy access token to quote this basket)");
      return;
    }
    const deps = quoteDepsFromEnv();
    // MONK_USER_ADDRESS is the wallet the paybacks go to; with it, sponsored legs get a Decision Record.
    const quoted = await quote(deps, token, turn.proposal, process.env.MONK_USER_ADDRESS as `0x${string}` | undefined);
    console.log(`\n${renderQuote(quoted)}`);
    if (paper) console.log(JSON.stringify(await deps.backend.paper(token, quoted.proposal.basket), null, 2));
  } else if (command === "grade") {
    const models = flag("models")?.split(",").map((m) => m.trim()).filter(Boolean);
    const only = flag("only")?.split(",");
    const out = flag("out");
    const picked = only ? DEMO_TAKES.filter((take) => only.includes(take.id)) : DEMO_TAKES;
    // --runs 3 asks each take three times: one run cannot tell a better model or prompt from luck.
    const repeat = Math.max(1, Math.min(10, Number(flag("runs") ?? 1) || 1));
    const takes = Array.from({ length: repeat }, () => picked).flat();
    // One searcher and one catalog for every model: pages and listings are fetched once and each model sees the same ones.
    const base = agentFromEnv({ ...process.env, MONK_LLM_MODEL: models?.[0] ?? process.env.MONK_LLM_MODEL });
    const runs: ModelRun[] = [];
    for (const id of models ?? [process.env.MONK_LLM_MODEL ?? "model"]) {
      console.log(`\n== ${id}`);
      const model = models ? modelFromEnv({ ...process.env, MONK_LLM_MODEL: id }) : base.model;
      const done = await runTakes({ ...base, model }, takes, (run) => {
        const score = `${((run.grade?.score ?? 0) * 100).toFixed(0)}%`;
        console.log(`${run.take}: ${score}  ${run.modelSeconds.toFixed(1)}s in ${run.modelCalls} calls  (${run.legs.join(", ") || "no legs"})`);
        if (run.error) console.log(`  ✗ no basket: ${run.error}`);
        for (const check of run.grade?.checks.filter((c) => !c.pass) ?? []) console.log(`  ✗ ${check.name}${check.detail ? `: ${check.detail}` : ""}`);
      });
      runs.push({ model: id, takes: done });
      const s = summarize(done);
      console.log(`average ${(s.score * 100).toFixed(0)}% over ${done.length} takes, ${s.failed} without a basket, ${s.modelSecondsPerTake.toFixed(1)}s of model wait per take`);
    }
    const report = comparisonReport(runs);
    if (runs.length > 1) console.log(`\n${report}`);
    if (out) writeFileSync(out, `${report}\n`);
  } else {
    console.log(USAGE);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
