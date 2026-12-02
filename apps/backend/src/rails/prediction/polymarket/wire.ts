import type { Position } from "../../../domain/types.js";
import type { CloseResult } from "../../RailAdapter.js";
import type { VenueExecContext, VenueQuote } from "../types.js";
import { decryptSecret, type PolymarketAccounts } from "./accounts.js";
import { polymarketCloseAll, polymarketPositions, sessionTrader } from "./live.js";
import { polymarketSubmit, type PolymarketTrader } from "./trade.js";

type Fill = Awaited<ReturnType<typeof polymarketSubmit>>;

/**
 * Live Polymarket hooks for one user. Orders go out only with that user's authorized session key (trade-only);
 * until onboarding reaches `ready` every submit is rejected — there is no fallback to owner signing.
 */
export function polymarketLiveFor(
  userId: string,
  deps: {
    accounts: PolymarketAccounts;
    encKey: string;
    builderCode?: string;
    maxSlippageBps?: number;
    nowSec?: () => number;
    traderFor?: (sessionKey: string, depositWallet: string) => Promise<PolymarketTrader>;
  },
) {
  const traderFor = deps.traderFor ?? sessionTrader;
  const now = deps.nowSec ?? (() => Date.now() / 1000);
  // A key expiring within a day is treated as not ready: renew via onboarding instead of trading on a dying key.
  const ready = async () => {
    const a = await deps.accounts.get(userId);
    return a && a.stage === "ready" && a.validUntil != null && a.validUntil - now() > 86_400 ? a : undefined;
  };
  return {
    async submit(quote: VenueQuote, _ctx: VenueExecContext): Promise<Fill> {
      const a = await ready();
      if (!a) return { status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason: "polymarket onboarding required (GET /v1/polymarket/onboarding)" };
      const trader = await traderFor(decryptSecret(a.sessionKeyEnc, deps.encKey), a.depositWallet);
      return polymarketSubmit(quote, { trader, builderCode: deps.builderCode, maxSlippageBps: deps.maxSlippageBps ?? 100 });
    },
    async positions(): Promise<Position[]> {
      const a = await deps.accounts.get(userId);
      return a ? polymarketPositions(a.depositWallet) : [];
    },
    async closeAll(_ctx: VenueExecContext): Promise<CloseResult[]> {
      const a = await ready();
      if (!a) return [];
      const trader = await traderFor(decryptSecret(a.sessionKeyEnc, deps.encKey), a.depositWallet);
      return polymarketCloseAll(a.depositWallet, { trader, builderCode: deps.builderCode });
    },
  };
}
