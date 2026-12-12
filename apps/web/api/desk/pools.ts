/**
 * GET /api/desk/pools?mint=<stock mint>: the stock's largest Meteora DLMM pools, each with its last 30 days of
 * CoinGecko onchain candles: the stock's USD close and volume, and its close in the pool's other token.
 */
import type { DeskPool, DeskPoolDay, DeskPoolsResponse } from "../../src/lib/deskTypes.js";
import { poolDays } from "../_lib/coingecko.js";
import { BASE58, fail, json } from "../_lib/http.js";
import { poolsFor } from "../_lib/meteora.js";

const DAYS = 31;

export async function GET(request: Request): Promise<Response> {
  const mint = new URL(request.url).searchParams.get("mint") ?? "";
  if (!BASE58.test(mint)) return json({ error: "mint must be a Solana address" }, 0, 400);
  try {
    const missing: string[] = [];
    const pools = await poolsFor(mint);
    const out: DeskPool[] = await Promise.all(
      pools.map(async (p) => {
        const other = p.token_x.address === mint ? p.token_y : p.token_x;
        let days: DeskPoolDay[] | null = null;
        try {
          const [usd, inPair] = await Promise.all([poolDays(p.address, mint, "usd", DAYS), poolDays(p.address, mint, "token", DAYS).catch(() => [])]);
          const pairClose = new Map(inPair.map((c) => [c[0], c[4]]));
          days = usd.map((c) => ({ time: c[0] * 1000, closeUsd: c[4], closeInPair: pairClose.get(c[0]) ?? null, volumeUsd: c[5] }));
        } catch (err) {
          missing.push(`CoinGecko candles for ${p.name} (${err instanceof Error ? err.message.slice(0, 120) : "failed"})`);
        }
        return {
          address: p.address,
          name: p.name,
          pairSymbol: other.symbol,
          pairMint: other.address,
          tvlUsd: Number(p.tvl) || 0,
          volume24hUsd: Number(p.volume?.["24h"]) || 0,
          fees24hUsd: Number(p.fees?.["24h"]) || 0,
          baseFee: (Number(p.pool_config?.base_fee_pct) || 0) / 100,
          protocolShare: (Number(p.pool_config?.protocol_fee_pct) || 0) / 100,
          binStep: Number(p.pool_config?.bin_step) || 0,
          days,
        };
      }),
    );
    const body: DeskPoolsResponse = { mint, pools: out, missing };
    return json(body, 600);
  } catch (err) {
    return fail(err);
  }
}
