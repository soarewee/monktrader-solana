import { agent } from "./agent";
import { explain } from "./api";
import { newId, takes } from "./store";
import type { Proposal, Take, TakeState } from "./types";

/** A take older than this with `pending` set lost its request (page reload); offer a retry instead of a spinner. */
export const STALE_MS = 10 * 60_000;

const inflight = new Set<string>();

export function startTake(message: string): Take {
  const take: Take = {
    id: newId(),
    createdAt: Date.now(),
    title: message.length > 60 ? `${message.slice(0, 57)}…` : message,
    messages: [{ role: "user", text: message, at: Date.now() }],
    amountUsd: 100,
    fund: "practice",
    status: "draft",
  };
  takes.save(take);
  void send(take.id, message, false);
  return take;
}

/**
 * Sends one user line to the agent and stores the answer on the take. Runs outside React so leaving the page
 * doesn't drop a reply that takes minutes.
 */
export async function send(takeId: string, message: string, appendUser = true) {
  if (inflight.has(takeId)) return;
  const take = takes.get(takeId);
  if (!take) return;
  inflight.add(takeId);
  takes.update(takeId, (t) => ({
    pending: Date.now(),
    messages: appendUser ? [...t.messages, { role: "user", text: message, at: Date.now() }] : t.messages,
  }));
  try {
    // The amount and practice or real money the user set on the basket are part of what we know, so a follow-up
    // line keeps them instead of falling back to the defaults.
    const state: TakeState | undefined =
      take.state && take.proposal
        ? { intent: { ...take.state.intent, amountUsd: take.amountUsd, mode: take.fund === "real" ? "live" : "paper" } }
        : take.state;
    const turn = await agent.turn(message, state);
    if (turn.kind === "question") {
      takes.update(takeId, (t) => ({
        state: turn.state,
        messages: [...t.messages, { role: "agent", kind: "question", text: turn.question, options: turn.options, at: Date.now() }],
      }));
    } else {
      takes.update(takeId, (t) => ({
        // Kept so the next line ("leave out Tesla") changes this take instead of starting a new one.
        state: { intent: turn.proposal.intent },
        proposal: turn.proposal,
        notes: turn.notes,
        title: titleFor(turn.proposal),
        amountUsd: turn.proposal.basket.notionalUsd,
        fund: turn.proposal.intent.mode === "live" ? "real" : "practice",
        messages: [...t.messages, { role: "agent", kind: "proposal", text: turn.text ?? summarize(turn.proposal), at: Date.now() }],
      }));
    }
  } catch (err) {
    takes.update(takeId, (t) => ({
      messages: [...t.messages, { role: "agent", kind: "error", text: `I couldn't finish that: ${explain(err)}`, options: ["Try again"], at: Date.now() }],
    }));
  } finally {
    inflight.delete(takeId);
    takes.update(takeId, { pending: undefined });
  }
}

export const isWaiting = (t: Take) => !!t.pending && (inflight.has(t.id) || Date.now() - t.pending < STALE_MS);

export function titleFor(p: Proposal): string {
  const theme = p.intent.theme.trim();
  return theme ? theme.charAt(0).toUpperCase() + theme.slice(1) : "Untitled take";
}

/** The agent's own text when it sends one; otherwise a plain summary in the same voice. */
export function summarize(p: Proposal): string {
  const KIND: Record<string, string> = { perp: "perps", spot: "tokens", earn: "savings", prediction: "prediction markets", lp: "pools", loop: "loops" };
  const kinds = [...new Set(p.legs.map((l) => KIND[l.rail] ?? l.rail))];
  const longs = p.legs.filter((l) => l.side === "long" && !l.outcome).length;
  const shorts = p.legs.filter((l) => l.side === "short").length;
  const preds = p.legs.filter((l) => l.outcome).length;
  const parts = [longs && `${longs} long`, shorts && `${shorts} short`, preds && `${preds} prediction`].filter(Boolean).join(", ");
  return `Here's how I'd put “${p.intent.theme}” to work: ${p.legs.length} positions (${parts}) across ${kinds.join(" and ")}. Each one has a reason and a source. Nothing is bought until you confirm.`;
}
