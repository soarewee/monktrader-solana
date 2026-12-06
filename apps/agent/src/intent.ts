import { z } from "zod";
import { maxNotionalUsd } from "./basket.js";
import { type Model, askJson } from "./model.js";

/**
 * Step 2 of the flow: one sentence in, a structured intent out. Anything the user did not say stays null,
 * so a default is never mistaken for something they chose.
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

/** `prior` is what we already know; the new message can fill in or override it (e.g. "leave out Tesla"). */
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

export const DEFAULT_AMOUNT_USD = 100;

export interface ReadyIntent extends Intent {
  amountUsd: number;
  mode: "paper" | "live";
}

/**
 * The basket is built before anyone is asked about money, so whatever the line did not say takes the safe
 * default: virtual money, a small amount. The user sets both on the basket screen, after seeing what they would
 * own. Live is never a default. The amount is clipped to the backend cap and `clipped` says so.
 */
export function withDefaults(intent: Intent): { intent: ReadyIntent; clipped: boolean } {
  const asked = intent.amountUsd ?? DEFAULT_AMOUNT_USD;
  const amountUsd = Math.min(asked, maxNotionalUsd(intent.mode));
  return { intent: { ...intent, amountUsd, mode: intent.mode ?? "paper" }, clipped: amountUsd < asked };
}
