import { costBps } from "./ads/execution.js";
import type { Quoted } from "./agent.js";
import type { Proposal, ProposedLeg } from "./compose.js";

/**
 * The basket and the quote as text. Sponsorship is disclosed here, in the lines the user and any model read,
 * not only in a field next to them.
 */

const usd = (n: number) => `$${n.toFixed(Math.abs(n) < 1 && n !== 0 ? 4 : 2)}`;

function action(leg: ProposedLeg): string {
  if (leg.rail === "jupiter-prediction") return `Bet ${leg.outcome?.toUpperCase()} on`;
  return leg.side === "long" ? "Buy" : "Short";
}

export function renderProposal(proposal: Proposal, notes: string[] = []): string {
  const { intent, basket } = proposal;
  const lines = [`YOUR ${intent.mode.toUpperCase()} BASKET · ${usd(basket.notionalUsd)} · "${intent.theme}"`];
  if (proposal.reading) lines.push(`Read as: ${proposal.reading}`);
  if (proposal.legs.length === 0) {
    lines.push("Nothing made it into the basket: every link needs a source and a venue that lists it.");
  }
  for (const leg of proposal.legs) {
    lines.push(
      `${Math.round(leg.weight * 100)}%  ${usd(basket.notionalUsd * leg.weight)}  ${action(leg)} ${leg.entity} · ${leg.productName}`,
      `     Why: ${leg.why} (${leg.path.join(" → ")})`,
      `     Source: ${leg.evidence.title}, ${leg.evidence.url}`,
    );
  }
  if (proposal.dropped.length > 0) {
    lines.push("Left out:", ...proposal.dropped.map((d) => `  - ${d.entity} (${d.side}): ${d.reason}`));
  }
  lines.push(...notes);
  return lines.join("\n");
}

export function renderQuote(quoted: Quoted): string {
  const { proposal } = quoted;
  const paper = proposal.intent.mode === "paper";
  const lines: string[] = [];
  for (const { leg, quote, error, sponsored, decision } of quoted.legs) {
    const size = proposal.basket.notionalUsd * leg.weight;
    const head = `${action(leg)} ${leg.entity} ${usd(size)} · ${leg.productName}`;
    if (!quote) {
      lines.push(`${head} · no quote: ${error ?? "venue did not answer"}`);
      continue;
    }
    lines.push(`${head} · price ${usd(quote.expectedPrice)} · fee ${usd(quote.feeUsd)} · slippage ${quote.slippageBps.toFixed(1)} bp`);
    if (!sponsored) continue;
    lines.push(`     ${sponsored.disclosure}${paper ? " Nothing is paid on a paper fill." : ""}`);
    if (sponsored.comparison) {
      const other = costBps(sponsored.comparison, size).toFixed(1);
      lines.push(`     Compared with ${sponsored.comparison.product.name}: ${other} bp all in there, ${sponsored.costBps.toFixed(1)} bp here.`);
    }
    if (decision) lines.push(`     Decision record ${decision.record_hash.slice(0, 18)}…: ${decision.record.candidates.length} venue(s) compared.`);
  }
  const { totals } = quoted;
  const back = totals.userPaybackUsd > 0 && !paper ? ` · you get ${usd(totals.userPaybackUsd)} back` : "";
  lines.push(`Total ${usd(totals.notionalUsd)} · fees ${usd(totals.feeUsd)}${back}`);
  lines.push(...quoted.warnings.map((w) => `Warning: ${w}`));
  lines.push(paper ? "Start the paper trade?" : "Want me to buy it?");
  return lines.join("\n");
}
