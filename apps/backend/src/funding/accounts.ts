import type { ExecutableLeg, Quote } from "../domain/types.js";

/**
 * Where a user's USDC must sit to execute each leg. Funds always stay in the user's own wallets; Solana is the hub
 * every other account is topped up from (CLAUDE.md: pre-split balances, only fill the short side).
 * - solana: Jupiter swap/prediction (USDC ATA)
 * - hypercore: Hyperliquid (unified account)
 * - polygon: Polymarket Deposit Wallet (pUSD)
 * - base: Limitless (USDC in the user's EVM wallet on Base)
 */
export type FundingAccount = "solana" | "hypercore" | "polygon" | "base";
export type AccountAmounts = Record<FundingAccount, number>;

export const ACCOUNTS: FundingAccount[] = ["solana", "hypercore", "polygon", "base"];
const HUB: FundingAccount = "solana";

export function accountForLeg(leg: Pick<ExecutableLeg, "rail" | "venue">): FundingAccount {
  if (leg.rail === "hyperliquid") return "hypercore";
  if (leg.rail === "prediction") return leg.venue === "limitless" ? "base" : "polygon";
  return "solana";
}

export function requiredByAccount(
  legs: ExecutableLeg[],
  quotes: Map<string, Pick<Quote, "feeUsd">>,
  opts: { hlMarginRatio: number; bufferPct: number } = { hlMarginRatio: 1, bufferPct: 0.02 },
): AccountAmounts {
  const need: AccountAmounts = { solana: 0, hypercore: 0, polygon: 0, base: 0 };
  for (const l of legs) {
    const a = accountForLeg(l);
    const base = a === "hypercore" ? l.notionalUsd * opts.hlMarginRatio : l.notionalUsd;
    need[a] += base + (quotes.get(l.id)?.feeUsd ?? 0);
  }
  for (const a of ACCOUNTS) need[a] = round6(need[a] * (1 + opts.bufferPct));
  return need;
}

/** One way to move USDC between two accounts. `signer: "user"` steps are returned for the app to sign. */
export interface FundingRoute {
  from: FundingAccount;
  to: FundingAccount;
  via: "cctp" | "hypercore-withdraw" | "polymarket-bridge";
  feeUsd: number;
  minUsd: number;
  signer: "server" | "user";
}

export interface FundingStep extends FundingRoute {
  /** USDC leaving `from` (fee included). */
  amountUsd: number;
  reason: string;
}

export interface FundingPlan {
  steps: FundingStep[];
  /** Set when the user's total balance can't cover the basket; no partial plan is returned then. */
  unfunded?: string;
}

/**
 * Routes from the hub. Solana→EVM chains are server-signed CCTP burns whose mint recipient is checked server-side
 * (the user's own EVM wallet / Polymarket deposit address); HyperCore→Solana is user-signed (no server key can withdraw).
 */
export const DEFAULT_ROUTES = (fees: { cctpToHyperCoreUsd: number; cctpToEvmUsd: number; hyperCoreToSolanaUsd: number }): FundingRoute[] => [
  { from: "solana", to: "hypercore", via: "cctp", feeUsd: fees.cctpToHyperCoreUsd, minUsd: 1, signer: "server" },
  { from: "solana", to: "polygon", via: "cctp", feeUsd: fees.cctpToEvmUsd, minUsd: 1, signer: "server" },
  { from: "solana", to: "base", via: "cctp", feeUsd: fees.cctpToEvmUsd, minUsd: 1, signer: "server" },
  { from: "hypercore", to: "solana", via: "hypercore-withdraw", feeUsd: fees.hyperCoreToSolanaUsd, minUsd: 1, signer: "user" },
];

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Plans transfers so every account covers its need: spokes are filled from the Solana hub; if the hub can't cover the
 * outflows, HyperCore's surplus is pulled into Solana first. Polygon/Base surpluses are never auto-withdrawn (user-
 * signed withdrawals with a timelock/approval). All-or-nothing: an underfunded basket gets `unfunded`, no steps.
 */
export function planFunding(need: AccountAmounts, have: AccountAmounts, routes: FundingRoute[]): FundingPlan {
  const route = (from: FundingAccount, to: FundingAccount) => routes.find((r) => r.from === from && r.to === to);
  const out: FundingStep[] = [];
  let hubOutflow = 0;
  for (const to of ACCOUNTS) {
    if (to === HUB) continue;
    const short = round6(need[to] - have[to]);
    if (short <= 0) continue;
    const r = route(HUB, to);
    if (!r) return { steps: [], unfunded: `no route to fund ${to}` };
    const amount = round6(Math.max(short + r.feeUsd, r.minUsd));
    out.push({ ...r, amountUsd: amount, reason: `${to} short $${short.toFixed(2)}` });
    hubOutflow += amount;
  }
  const hubShort = round6(need[HUB] + hubOutflow - have[HUB]);
  if (hubShort > 0) {
    const pull = route("hypercore", HUB);
    const hcSurplus = have.hypercore - need.hypercore;
    const amount = pull ? round6(Math.max(hubShort + pull.feeUsd, pull.minUsd)) : Infinity;
    if (!pull || hcSurplus < amount) {
      return { steps: [], unfunded: `insufficient total funds: short $${hubShort.toFixed(2)} on ${HUB} after transfers` };
    }
    out.unshift({ ...pull, amountUsd: amount, reason: `${HUB} short $${hubShort.toFixed(2)} for top-ups` });
  }
  return out.length ? { steps: out } : { steps: [] };
}
