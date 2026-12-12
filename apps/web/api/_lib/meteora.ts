/** Meteora DLMM pools that hold a given token, from Meteora's public data API, largest first. */
import { cached, fetchJson } from "./http.js";

const METEORA_DLMM_API = "https://dlmm.datapi.meteora.ag";
/** Below this a pool is too thin for a deposit anyone would make. */
const MIN_TVL_USD = 1_000;

interface Token {
  address: string;
  symbol: string;
}

export interface MeteoraPool {
  address: string;
  name: string;
  token_x: Token;
  token_y: Token;
  tvl: number;
  volume?: Record<string, number>;
  fees?: Record<string, number>;
  pool_config?: { bin_step?: number; base_fee_pct?: number; protocol_fee_pct?: number };
  is_blacklisted?: boolean;
}

export async function poolsFor(mint: string, limit = 4): Promise<MeteoraPool[]> {
  const body = await cached(`meteora:${mint}`, 5 * 60_000, () =>
    fetchJson<{ data?: MeteoraPool[] }>(`${METEORA_DLMM_API}/pools?page=1&limit=12&query=${mint}&sort_by=tvl:desc`, { source: "Meteora" }),
  );
  return (body.data ?? [])
    .filter((p) => !p.is_blacklisted && Number(p.tvl) >= MIN_TVL_USD && (p.token_x?.address === mint || p.token_y?.address === mint))
    .slice(0, limit);
}
