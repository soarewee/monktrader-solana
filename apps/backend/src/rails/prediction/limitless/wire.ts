import type { VenueExecContext, VenueQuote } from "../types.js";
import type { LimitlessAccounts } from "./client.js";
import { limitlessSubmit, type TypedDataSigner } from "./trade.js";

type Fill = Awaited<ReturnType<typeof limitlessSubmit>>;

/**
 * Live Limitless hooks for one user: orders are signed by the user's own Privy EVM wallet (policy-pinned to Limitless
 * `Order` on Base) and posted on behalf of their registered sub-account. Not registered → rejected.
 */
export function limitlessLiveFor(
  userId: string,
  deps: { accounts: LimitlessAccounts; postOrder: (body: Record<string, unknown>) => Promise<{ order?: { id?: string }; execution?: Record<string, unknown> }>; maxSlippageBps?: number },
) {
  return {
    async submit(quote: VenueQuote, ctx: VenueExecContext): Promise<Fill> {
      const reject = (reason: string): Fill => ({ status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason });
      const acct = await deps.accounts.get(userId);
      if (!acct) return reject("limitless onboarding required (GET /v1/limitless/onboarding)");
      const evm = ctx.signers.evm as { address?: string; wallet?: TypedDataSigner } | undefined;
      if (!evm?.wallet?.signTypedData) return reject("no EVM server signer delegated for this user");
      if (evm.address && evm.address.toLowerCase() !== acct.eoa.toLowerCase()) return reject("server signer does not match the registered Limitless wallet");
      return limitlessSubmit(quote, {
        profileId: acct.profileId,
        signer: { address: acct.eoa, signTypedData: (td) => evm.wallet!.signTypedData(td) },
        maxSlippageBps: deps.maxSlippageBps ?? 100,
        postOrder: deps.postOrder as never,
      });
    },
  };
}
