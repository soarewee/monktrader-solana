/**
 * Jupiter's swap quote: what buying a Solana token with USDC would fill at right now, routed across Solana's DEXs.
 * A quote only; nothing is signed or swapped. Jupiter's keyless endpoint, so no key is involved.
 */
import { cached, fetchJson } from "./http.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface BuyQuote {
  amountUsd: number;
  /** Tokens the order would receive. */
  tokens: number;
  /** USDC paid per token for this order, after DEX swap fees. */
  fillPrice: number;
  /** Jupiter's price impact for the order, as a fraction. */
  priceImpact: number | null;
  /** DEXs the order is routed through. */
  route: string[];
}

interface QuoteBody {
  outAmount?: string;
  priceImpactPct?: string;
  routePlan?: { swapInfo?: { label?: string } }[];
}

/** Quote buying `amountUsd` of `mint` (with `decimals`) for USDC. Each quote is reused for 30 seconds. */
export async function buyQuote(mint: string, decimals: number, amountUsd: number): Promise<BuyQuote> {
  const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${USDC}&outputMint=${encodeURIComponent(mint)}&amount=${Math.round(amountUsd * 1e6)}&slippageBps=50`;
  const body = await cached(`jup:${mint}:${amountUsd}`, 30_000, () => fetchJson<QuoteBody>(url, { source: "Jupiter", timeoutMs: 8_000 }));
  const tokens = Number(body.outAmount) / 10 ** decimals;
  if (!(tokens > 0)) throw new Error("Jupiter found no route");
  const impact = Number(body.priceImpactPct);
  const route = [...new Set((body.routePlan ?? []).map((r) => r.swapInfo?.label).filter((l): l is string => !!l))];
  return { amountUsd, tokens, fillPrice: amountUsd / tokens, priceImpact: Number.isFinite(impact) ? impact : null, route };
}

export interface TokenPrice {
  usdPrice: number;
  decimals: number;
}

/** Jupiter's USD price and decimals for up to 20 Solana tokens, reused for 15 seconds. Tokens it doesn't price are left out. */
export async function tokenPrices(mints: string[]): Promise<Map<string, TokenPrice>> {
  const ids = [...new Set(mints)].sort().slice(0, 20);
  const body = await cached(`jup:price:${ids.join(",")}`, 15_000, () =>
    fetchJson<Record<string, { usdPrice?: number; decimals?: number } | null>>(`https://lite-api.jup.ag/price/v3?ids=${ids.join(",")}`, { source: "Jupiter", timeoutMs: 8_000 }),
  );
  const out = new Map<string, TokenPrice>();
  for (const id of ids) {
    const p = body[id];
    if (p && Number(p.usdPrice) > 0 && Number.isInteger(p.decimals)) out.set(id, { usdPrice: Number(p.usdPrice), decimals: Number(p.decimals) });
  }
  return out;
}

export { USDC };
