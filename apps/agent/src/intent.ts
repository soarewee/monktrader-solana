import { z } from "zod";
import { MAX_NOTIONAL_USD } from "./basket.js";
import { type Model, askJson } from "./model.js";

/**
 * Step 2 of the flow: one sentence in, a structured intent out. Anything the user did not say stays null,
 * so we know what to ask instead of guessing an amount for them.
 */
export const IntentSchema = z.object({
  /** The idea itself, in the user's words, without amount or mode. */
  theme: z.string().min(1),
  /** "long": back the theme. "short": bet against it. "mixed": the take names both sides. */
  stance: z.enum(["long", "short", "mixed"]),
  amountUsd: z.number().positive().nullable(),
  /** As the user put it, e.g. "3 months". Not enforced yet. */
  horizon: z.string().nullable(),
  mode: z.enum(["paper", "live"]).nullable(),
  /** Names the user said to leave out. */
  exclude: z.array(z.string()).default([]),
});
export type Intent = z.infer<typeof IntentSchema>;

const SYSTEM = `You read one investing "take" from a user of Monktrader, a vibe investing app, and structure it.
The take can be about a person, a meme, a company, an event or a joke. Never refuse or judge it; only structure it.

Return JSON:
{
  "theme": the idea itself, in the user's words, without the amount, horizon or paper/live part,
  "stance": "long" if they want to back it, "short" if they want to bet against it, "mixed" if they name both sides,
  "amountUsd": number in USD, or null if they did not say,
  "horizon": how long they want to hold as they said it, or null,
  "mode": "paper" or "live", or null if they did not say,
  "exclude": names they asked to leave out, [] if none
}
Never invent an amount, a horizon or a mode. If earlier answers are given, merge them in.`;

/** `prior` is what we already know; the new message can fill in or override it (e.g. the answer to our question). */
export async function parseIntent(model: Model, message: string, prior?: Intent): Promise<Intent> {
  const user = prior
    ? `What we know so far: ${JSON.stringify(prior)}\nThe user now says: ${message}`
    : `The user says: ${message}`;
  const intent = await askJson(model, IntentSchema, { system: SYSTEM, user });
  // The model may not drop what the user already told us.
  return prior
    ? {
        ...intent,
        theme: prior.theme,
        amountUsd: intent.amountUsd ?? prior.amountUsd,
        horizon: intent.horizon ?? prior.horizon,
        mode: intent.mode ?? prior.mode,
        exclude: [...new Set([...prior.exclude, ...intent.exclude])],
      }
    : intent;
}

/**
 * The single follow-up question, or null when nothing is missing. We ask once, for everything at once:
 * a no-brainer app does not interview its user.
 */
export function followUp(intent: Intent): string | null {
  const missing: string[] = [];
  if (intent.amountUsd === null) missing.push("what budget");
  if (intent.mode === null) missing.push("paper or live");
  if (missing.length === 0) return null;
  const line = missing.join(", and ");
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}?`;
}

export const DEFAULT_AMOUNT_USD = 100;

export interface ReadyIntent extends Intent {
  amountUsd: number;
  mode: "paper" | "live";
}

/**
 * After the one question, whatever is still missing takes the safe default: virtual money, a small amount.
 * Live is never a default. The amount is clipped to the backend cap and `clipped` says so.
 */
export function withDefaults(intent: Intent): { intent: ReadyIntent; clipped: boolean } {
  const asked = intent.amountUsd ?? DEFAULT_AMOUNT_USD;
  const amountUsd = Math.min(asked, MAX_NOTIONAL_USD);
  return { intent: { ...intent, amountUsd, mode: intent.mode ?? "paper" }, clipped: amountUsd < asked };
}
