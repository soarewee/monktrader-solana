import type { Env } from "../config/env.js";
import { HyperliquidAdapter } from "../rails/hyperliquid/adapter.js";
import { HlMarkets } from "../rails/hyperliquid/markets.js";
import { JupiterClient } from "../rails/jupiter/client.js";
import { JupiterPredictionAdapter } from "../rails/jupiter/prediction.js";
import { JupiterSwapAdapter } from "../rails/jupiter/swap.js";
import { TokenRegistry } from "../rails/jupiter/tokens.js";
import type { RailAdapter } from "../rails/RailAdapter.js";
import { PredictionRouter } from "../rails/prediction/router.js";
import { LimitlessVenue, type LimitlessVenueOptions } from "../rails/prediction/venues/limitless.js";
import type { Signer } from "../rails/RailAdapter.js";
import { OpinionVenue } from "../rails/prediction/venues/opinion.js";
import { PolymarketVenue, type PolymarketVenueOptions } from "../rails/prediction/venues/polymarket.js";

/**
 * Wires all rails from env.
 * Paper mode prices off MAINNET (real prices); live mode prices off HL_NETWORK so testnet orders
 * are priced against the testnet book they execute on.
 */
export interface PredictionLiveHooks {
  userId: string;
  polymarket?: Pick<PolymarketVenueOptions, "submit" | "positions" | "closeAll">;
  limitless?: Pick<LimitlessVenueOptions, "submit" | "positions" | "closeAll">;
}

export function buildAdapters(env: Env, opts: { solOwner?: string; prediction?: PredictionLiveHooks } = {}): RailAdapter[] {
  const liveMarkets = new HlMarkets(env.HL_NETWORK);
  const paperMarkets = env.EXECUTION_MODE === "paper" ? new HlMarkets("mainnet") : liveMarkets;
  const builder =
    env.HL_BUILDER_ADDRESS && env.HL_BUILDER_FEE_TENTHS_BP !== undefined
      ? { address: env.HL_BUILDER_ADDRESS as `0x${string}`, feeTenthsBp: env.HL_BUILDER_FEE_TENTHS_BP }
      : undefined;

  const owner = opts.solOwner ?? env.DEV_SOL_ADDRESS;
  if (!owner) throw new Error("DEV_SOL_ADDRESS is required for Jupiter rails (taker pubkey)");
  const client = new JupiterClient(env.JUPITER_API_KEY);

  return [
    new HyperliquidAdapter({ paperMarkets, liveMarkets, network: env.HL_NETWORK, builder, allowedDexes: env.HL_ALLOWED_DEXES }),
    new JupiterSwapAdapter({
      client,
      tokens: new TokenRegistry(client),
      owner,
      quoteMint: env.QUOTE_MINT_USDC,
      rpcUrl: env.HELIUS_RPC_URL,
      referral: env.JUPITER_REFERRAL_ACCOUNT ? { account: env.JUPITER_REFERRAL_ACCOUNT, feeBps: 50 } : undefined,
      // Live: only Metis routes, whose program is in the Privy Solana allowlist (RFQ/DFlow/OKX use others).
      excludeRouters: env.EXECUTION_MODE === "live" ? "jupiterz,dflow,okx" : undefined,
    }),
    new JupiterPredictionAdapter({ client, owner }),
    new PredictionRouter({
      venues: [new PolymarketVenue({ builderFeeBps: env.POLYMARKET_BUILDER_FEE_BPS, ...(opts.prediction?.polymarket ?? {}) }), new LimitlessVenue({ executable: Boolean(env.LIMITLESS_TOKEN_ID && env.LIMITLESS_TOKEN_SECRET), ...(opts.prediction?.limitless ?? {}) }), ...(env.OPINION_API_KEY ? [new OpinionVenue({ apiKey: env.OPINION_API_KEY })] : [])],
      sponsoredVenues: env.PREDICTION_SPONSORED_VENUES,
      maxSponsorPremiumBps: env.PREDICTION_MAX_SPONSOR_PREMIUM_BPS,
      ...(opts.prediction ? { execContext: (signer: Signer) => ({ userId: opts.prediction!.userId, owner: {}, signers: { [signer.kind]: signer } }) } : {}),
    }),
  ];
}
