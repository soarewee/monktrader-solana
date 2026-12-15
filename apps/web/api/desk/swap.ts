/**
 * GET /api/desk/swap?mint=<token mint>&usd=<amount>: Jupiter's live quote for buying `usd` of a Solana token with
 * USDC, with the tokens it would receive and the route. The desk's practice loop and pool steps show it before they
 * open a practice position. A quote only: nothing is signed or swapped.
 */
import type { DeskSwapQuote } from "../../src/lib/deskTypes.js";
import { BASE58, fail, json } from "../_lib/http.js";
import { buyQuote, tokenPrices, USDC } from "../_lib/jupiter.js";

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const mint = params.get("mint") ?? "";
  const usd = Number(params.get("usd"));
  if (!BASE58.test(mint)) return json({ error: "mint must be a Solana address" }, 0, 400);
  if (!Number.isFinite(usd) || usd < 1 || usd > 1_000_000) return json({ error: "usd must be between 1 and 1,000,000" }, 0, 400);
  const amountUsd = Math.round(usd * 100) / 100;
  try {
    if (mint === USDC) {
      const body: DeskSwapQuote = { mint, amountUsd, tokens: amountUsd, fillPrice: 1, usdPrice: 1, priceImpact: 0, route: [], quotedAt: Date.now() };
      return json(body, 15);
    }
    const info = (await tokenPrices([mint])).get(mint);
    if (!info) return json({ error: "Jupiter has no price for this token" }, 0, 404);
    const q = await buyQuote(mint, info.decimals, amountUsd);
    const body: DeskSwapQuote = { mint, ...q, usdPrice: info.usdPrice, quotedAt: Date.now() };
    return json(body, 15);
  } catch (err) {
    return fail(err);
  }
}
