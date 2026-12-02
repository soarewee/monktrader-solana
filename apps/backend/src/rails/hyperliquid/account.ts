import type { ExecutableLeg } from "../../domain/types.js";
import { dexOf } from "./dexMargin.js";

/** Hyperliquid account abstraction mode (info `userAbstraction`). "default" = standard. */
export type UserAbstraction = "unifiedAccount" | "portfolioMargin" | "disabled" | "default";

export type InfoFn = (body: Record<string, unknown>) => Promise<unknown>;

export async function getAbstraction(user: string, info: InfoFn): Promise<UserAbstraction> {
  return (await info({ type: "userAbstraction", user })) as UserAbstraction;
}

/** Unified (and portfolio margin, which builds on it): one balance is collateral for every perp dex incl. HIP-3. */
export const isUnified = (a: UserAbstraction) => a === "unifiedAccount" || a === "portfolioMargin";

/** Standard accounts keep HIP-3 (e.g. trade.xyz) margin separate from the main dex. */
export const needsUnifiedAccount = (legs: Pick<ExecutableLeg, "rail" | "productId">[]) =>
  legs.some((l) => l.rail === "hyperliquid" && dexOf(l.productId) !== "");

/**
 * The single user-signed action the frontend asks the user to sign once at onboarding
 * (main embedded wallet, HL SDK: `exchange.userSetAbstraction(params)`). Our server key can't sign it.
 */
export const enableUnifiedAction = (user: string) => ({
  method: "userSetAbstraction" as const,
  params: { user, abstraction: "unifiedAccount" as const },
});

/** New accounts deposit this much to Hyperliquid at onboarding (creates the HL account; HL min order is $10). */
export const ONBOARDING_DEPOSIT_USD = 10;

/** "missing" until the address has deposited; "user" afterwards (also "agent", "vault", "subAccount"). */
/** Throws on anything unexpected — guessing "missing" would make the server send a deposit. */
export async function getUserRole(user: string, info: InfoFn): Promise<string> {
  const r = (await info({ type: "userRole", user })) as { role?: unknown } | null;
  if (!r || typeof r.role !== "string") throw new Error(`unexpected userRole response for ${user}`);
  return r.role;
}

/** SOL the user's wallet needs for the deposit tx fee + CCTP event-account rent. */
export const ONBOARDING_MIN_SOL = 0.01;

export type OnboardingStage =
  | "needs_signer"
  | "needs_funding"
  | "needs_deposit"
  | "deposit_pending"
  | "needs_signature"
  | "ready"
  | "unsupported_account";

/**
 * First unmet step wins. HL rejects every action (incl. the unified switch) until the account has a deposit,
 * so the signature step only appears once the account exists.
 */
export function onboardingStage(s: {
  signers: { evm: boolean; solana: boolean };
  hlRole: string;
  abstraction: UserAbstraction;
  solanaUsdc: number;
  requiredSolanaUsdc: number;
  solanaSol: number;
  /** An onboarding deposit was already sent and HL hasn't registered the account yet. */
  depositPending: boolean;
}): OnboardingStage {
  if (!s.signers.evm || !s.signers.solana) return "needs_signer";
  if (s.hlRole === "missing") {
    if (s.depositPending) return "deposit_pending";
    const funded = s.solanaUsdc + 1e-9 >= s.requiredSolanaUsdc && s.solanaSol + 1e-12 >= ONBOARDING_MIN_SOL;
    return funded ? "needs_deposit" : "needs_funding";
  }
  // The embedded EOA must be a plain HL user (an agent/vault/sub-account can't switch modes or hold the basket).
  if (s.hlRole !== "user") return "unsupported_account";
  if (!isUnified(s.abstraction)) return "needs_signature";
  return "ready";
}
