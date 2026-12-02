import { type Side, checkBasket } from "../basket.js";
import type { Proposal } from "../compose.js";

/**
 * Grades what the agent made of a demo take. The first four checks hold for every basket we would ever show;
 * the rest are per take. Run weekly (`pnpm monk grade`) so a model or prompt change that hurts shows up as a number.
 */

export interface Take {
  id: string;
  text: string;
  expect: {
    /** Entities or tickers we expect; at least `min` of them (default 1) must be in the basket. */
    anyOf?: string[];
    min?: number;
    /** Entity or ticker → the side it must be on, when it appears. */
    sides?: Record<string, Side>;
    /** Entities or tickers that must not appear. */
    never?: string[];
    /** The take is about an event, so a good basket carries a prediction market leg. */
    prediction?: boolean;
  };
}

export interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface Grade {
  take: string;
  checks: Check[];
  /** Share of checks passed, 0–1. A basket with an unsourced leg scores 0 whatever else it got right. */
  score: number;
}

export function grade(take: Take, proposal: Proposal): Grade {
  const { legs } = proposal;
  const names = (leg: (typeof legs)[number]) =>
    [leg.entity, leg.productName, leg.product?.symbol ?? "", leg.id].map((s) => s.toLowerCase());
  const has = (wanted: string) => legs.find((leg) => names(leg).some((n) => n.includes(wanted.toLowerCase())));

  const unsourced = legs.filter((leg) => !/^https?:\/\//.test(leg.evidence.url) || !leg.evidence.quote.trim());
  const problems = checkBasket(proposal.basket);
  const badShorts = legs.filter((leg) => leg.side === "short" && leg.rail !== "hyperliquid");
  const checks: Check[] = [
    { name: "has legs", pass: legs.length > 0 },
    { name: "every leg sourced", pass: unsourced.length === 0, detail: unsourced.map((l) => l.id).join(", ") },
    { name: "backend would accept it", pass: problems.length === 0, detail: problems.join("; ") },
    { name: "shorts are on perps", pass: badShorts.length === 0, detail: badShorts.map((l) => l.id).join(", ") },
  ];

  const { anyOf, min = 1, sides = {}, never = [], prediction } = take.expect;
  if (anyOf) {
    const hit = anyOf.filter((name) => has(name));
    checks.push({ name: `found ${min} of the expected names`, pass: hit.length >= min, detail: `found: ${hit.join(", ") || "none"}` });
  }
  for (const [name, side] of Object.entries(sides)) {
    const leg = has(name);
    if (leg) checks.push({ name: `${name} is ${side}`, pass: leg.side === side });
  }
  for (const name of never) {
    checks.push({ name: `no ${name}`, pass: !has(name) });
  }
  if (prediction) checks.push({ name: "has a prediction market leg", pass: legs.some((leg) => leg.assetClass === "prediction") });

  const passed = checks.filter((c) => c.pass).length;
  return { take: take.id, checks, score: unsourced.length > 0 ? 0 : passed / checks.length };
}
