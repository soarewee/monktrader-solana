/** GET /api/desk/history?coin=<CoinGecko coin id>: a year of daily closes, for the loop backtest. */
import type { DeskHistoryResponse } from "../../src/lib/deskTypes.js";
import { dailyCloses } from "../_lib/coingecko.js";
import { fail, json } from "../_lib/http.js";

export async function GET(request: Request): Promise<Response> {
  const coinId = new URL(request.url).searchParams.get("coin") ?? "";
  if (!/^[a-z0-9-]{2,80}$/.test(coinId)) return json({ error: "coin must be a CoinGecko coin id" }, 0, 400);
  try {
    const body: DeskHistoryResponse = { coinId, prices: await dailyCloses(coinId, 365) };
    return json(body, 3600);
  } catch (err) {
    return fail(err);
  }
}
