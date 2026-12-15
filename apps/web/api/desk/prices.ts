/**
 * GET /api/desk/prices?ids=<mint>,<mint>: Jupiter's USD price for up to 20 Solana tokens. The practice book marks its
 * pool positions with them: the stock and the pool's other token both move what a pool share is worth.
 */
import type { DeskPricesResponse } from "../../src/lib/deskTypes.js";
import { BASE58, fail, json } from "../_lib/http.js";
import { tokenPrices } from "../_lib/jupiter.js";

export async function GET(request: Request): Promise<Response> {
  const ids = (new URL(request.url).searchParams.get("ids") ?? "").split(",").filter(Boolean);
  if (!ids.length || ids.length > 20 || !ids.every((id) => BASE58.test(id))) return json({ error: "ids must be 1 to 20 Solana addresses" }, 0, 400);
  try {
    const found = await tokenPrices(ids);
    const body: DeskPricesResponse = { prices: Object.fromEntries([...found].map(([mint, p]) => [mint, p.usdPrice])), at: Date.now() };
    return json(body, 15);
  } catch (err) {
    return fail(err);
  }
}
