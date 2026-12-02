import { type AgentDeps, takeTurn } from "../agent.js";
import type { Model } from "../model.js";
import { type Grade, type Take, grade } from "./grade.js";

/**
 * Runs the demo takes on a model and keeps what we need to choose one: how good the baskets are, how long the
 * user waits on the model, and how often the model would not or could not answer.
 */

export interface TakeRun {
  take: string;
  /** Missing when the take did not get as far as a basket. */
  grade?: Grade;
  legs: string[];
  /** Why there is no basket: the model refused, answered in the wrong shape, or the endpoint failed. */
  error?: string;
  modelCalls: number;
  /** Time spent waiting on the model only. Search and venue time is the same whichever model runs. */
  modelSeconds: number;
}

export interface ModelRun {
  model: string;
  takes: TakeRun[];
}

/** Counts calls and the time spent in them. Calls in flight at the same time each count their own wait. */
export function metered(model: Model): Model & { calls: number; seconds: number } {
  const meter = {
    calls: 0,
    seconds: 0,
    async complete(request: { system: string; user: string }) {
      const started = performance.now();
      meter.calls++;
      try {
        return await model.complete(request);
      } finally {
        meter.seconds += (performance.now() - started) / 1000;
      }
    },
  };
  return meter;
}

/** One model failing one take must not end the run: the failure is the measurement. */
export async function runTakes(
  deps: AgentDeps,
  takes: Take[],
  onTake: (run: TakeRun) => void = () => {},
): Promise<TakeRun[]> {
  const runs: TakeRun[] = [];
  for (const take of takes) {
    const model = metered(deps.model);
    const agent = { ...deps, model };
    let run: TakeRun;
    try {
      const turn = await takeTurn(agent, take.text);
      const done = turn.kind === "question" ? await takeTurn(agent, "defaults are fine", turn.state) : turn;
      if (done.kind !== "proposal") throw new Error("agent asked twice");
      run = {
        take: take.id,
        grade: grade(take, done.proposal),
        legs: done.proposal.legs.map((leg) => leg.id),
        modelCalls: model.calls,
        modelSeconds: model.seconds,
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      run = { take: take.id, legs: [], error, modelCalls: model.calls, modelSeconds: model.seconds };
    }
    runs.push(run);
    onTake(run);
  }
  return runs;
}

export interface Summary {
  /** Average score over all takes, 0–1. A take with no basket scores 0. */
  score: number;
  /** Takes that ended without a basket. */
  failed: number;
  /** Takes that produced a basket with no legs. */
  empty: number;
  callsPerTake: number;
  modelSecondsPerTake: number;
  slowestTakeSeconds: number;
}

export function summarize(takes: TakeRun[]): Summary {
  const n = Math.max(takes.length, 1);
  const sum = (pick: (run: TakeRun) => number) => takes.reduce((total, run) => total + pick(run), 0);
  return {
    score: sum((run) => run.grade?.score ?? 0) / n,
    failed: takes.filter((run) => run.error).length,
    empty: takes.filter((run) => !run.error && run.legs.length === 0).length,
    callsPerTake: sum((run) => run.modelCalls) / n,
    modelSecondsPerTake: sum((run) => run.modelSeconds) / n,
    slowestTakeSeconds: Math.max(0, ...takes.map((run) => run.modelSeconds)),
  };
}

/** A Markdown report: one row per model, then every take per model, so it can be pasted into the meeting notes. */
export function comparisonReport(runs: ModelRun[]): string {
  const pct = (score: number) => `${(score * 100).toFixed(0)}%`;
  const lines = [
    "| Model | Score | No basket | Empty basket | Model calls / take | Model wait / take | Slowest take |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const run of runs) {
    const s = summarize(run.takes);
    lines.push(
      `| ${run.model} | ${pct(s.score)} | ${s.failed} | ${s.empty} | ${s.callsPerTake.toFixed(1)} | ${s.modelSecondsPerTake.toFixed(1)}s | ${s.slowestTakeSeconds.toFixed(1)}s |`,
    );
  }
  for (const run of runs) {
    lines.push("", `### ${run.model}`, "", "| Take | Score | Legs | Failed checks |", "| --- | --- | --- | --- |");
    for (const take of run.takes) {
      const failed = take.error
        ? `no basket: ${take.error.slice(0, 120)}`
        : (take.grade?.checks ?? [])
            .filter((check) => !check.pass)
            .map((check) => (check.detail ? `${check.name} (${check.detail})` : check.name))
            .join("; ");
      const cell = (text: string) => text.replace(/\|/g, "/").replace(/\s+/g, " ");
      lines.push(`| ${take.take} | ${pct(take.grade?.score ?? 0)} | ${take.legs.join(", ") || "none"} | ${cell(failed)} |`);
    }
  }
  return lines.join("\n");
}
