/**
 * Jupiter's swap quote: what buying a Solana token with USDC would fill at right now, routed across Solana's DEXs.
 * A quote only; nothing is signed or swapped. Jupiter's keyless endpoint, so no key is involved.
 */
import { cached, fetchJson } from "./http.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface BuyQuote {
  amountUsd: number;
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
  return { amountUsd, fillPrice: amountUsd / tokens, priceImpact: Number.isFinite(impact) ? impact : null, route };
}
