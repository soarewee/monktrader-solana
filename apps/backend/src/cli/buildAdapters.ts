import type { Env } from "../config/env.js";
import type { Rail } from "../domain/types.js";
import { JupiterClient } from "../rails/jupiter/client.js";
import { TokenRegistry } from "../rails/jupiter/tokens.js";
import { JupiterLendVenue } from "../rails/earn/jupiterLend.js";
import { KaminoEarnVenue } from "../rails/earn/kamino.js";
import { KaminoLoopVenue } from "../rails/loop/kaminoLend.js";
import { MeteoraLpVenue } from "../rails/lp/meteora.js";
import { PacificaPerpVenue } from "../rails/perp/pacifica.js";
import { PhoenixPerpVenue } from "../rails/perp/phoenix.js";
import { JupiterPredictionVenue } from "../rails/prediction/jupiter.js";
import { CategoryRouter } from "../rails/router/router.js";
import type { Venue } from "../rails/router/venue.js";
import { JupiterSpotVenue } from "../rails/spot/jupiter.js";
import { RaydiumSpotVenue } from "../rails/spot/raydium.js";

/** Every venue for one wallet, by category. Quotes always come from mainnet; paper and live share the same venues. */
export interface VenueFeeds {
  /** Live Phoenix mids (`PhoenixMidFeed.mid`). Only the server starts one; CLIs mark from the order book. */
  phoenixMid?: (symbol: string) => number | undefined;
}

export function buildVenues(env: Env, owner: string, feeds: VenueFeeds = {}): Record<Rail, Venue[]> {
  const client = new JupiterClient(env.JUPITER_API_KEY);
  const tokens = new TokenRegistry(client);
  const jupiterLend = new JupiterLendVenue({ owner, client, rpcUrl: env.HELIUS_RPC_URL });
  const kamino = new KaminoEarnVenue({ owner, vaults: env.KAMINO_VAULTS, rpcUrl: env.HELIUS_RPC_URL });
  const jupiter = new JupiterSpotVenue({
    // Earn receipt tokens belong to their earn venue, not to spot.
    excludeMints: async () => new Set([...(await jupiterLend.shareMints()), ...(await kamino.shareMints())]),
    client,
    tokens,
    owner,
    quoteMint: env.QUOTE_MINT_USDC,
    rpcUrl: env.HELIUS_RPC_URL,
    referral: env.JUPITER_REFERRAL_ACCOUNT ? { account: env.JUPITER_REFERRAL_ACCOUNT, feeBps: 50 } : undefined,
    // Live: only Metis routes, whose program is in the Privy Solana allowlist (RFQ/DFlow/OKX use others).
    excludeRouters: env.EXECUTION_MODE === "live" ? "jupiterz,dflow,okx" : undefined,
  });
  const raydium = new RaydiumSpotVenue({
    owner, quoteMint: env.QUOTE_MINT_USDC, tokens, rpcUrl: env.HELIUS_RPC_URL, mark: (mint) => jupiter.markPrice({ productId: mint }),
  });
  return {
    spot: [jupiter, raydium],
    prediction: [new JupiterPredictionVenue({ client, owner })],
    perp: [
      new PhoenixPerpVenue({ owner, rpcUrl: env.HELIUS_RPC_URL, live: env.EXECUTION_MODE === "live", mid: feeds.phoenixMid }),
      new PacificaPerpVenue({ owner, rpcUrl: env.HELIUS_RPC_URL, live: env.EXECUTION_MODE === "live" }),
    ],
    earn: [jupiterLend, kamino],
    // Practice only: quotes and marks from mainnet data, `buildTx` refuses (like Phoenix isolated markets).
    lp: [new MeteoraLpVenue()],
    loop: [new KaminoLoopVenue({ borrowMint: env.QUOTE_MINT_USDC })],
  };
}

/** One category router per rail, over the venues that serve it. */
export function buildAdapters(env: Env, opts: { solOwner?: string; feeds?: VenueFeeds } = {}): CategoryRouter[] {
  const owner = opts.solOwner ?? env.DEV_SOL_ADDRESS;
  if (!owner) throw new Error("DEV_SOL_ADDRESS is required (the Solana wallet venues quote and build for)");
  const venues = buildVenues(env, owner, opts.feeds);
  return (Object.keys(venues) as Rail[]).map(
    (rail) => new CategoryRouter({ rail, venues: venues[rail], sponsoredVenues: env.SPONSORED_VENUES, maxSponsorPremiumBps: env.MAX_SPONSOR_PREMIUM_BPS }),
  );
}

/** The lp and loop venues' market lists, for the public `/v1/lp/pools` and `/v1/loop/markets` routes. */
export function yieldVenues(adapters: CategoryRouter[]) {
  const lp = adapters.find((a) => a.rail === "lp")?.venue("meteora") as MeteoraLpVenue | undefined;
  const loop = adapters.find((a) => a.rail === "loop")?.venue("kamino-lend") as KaminoLoopVenue | undefined;
  return {
    ...(lp ? { lpPools: (mint: string, limit: number) => lp.poolsFor(mint, limit) } : {}),
    ...(loop ? { loopMarkets: (mint: string) => loop.options(mint), warm: () => loop.warm() } : {}),
  };
}
