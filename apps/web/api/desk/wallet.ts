/**
 * GET /api/desk/wallet?address=<Solana wallet>: the wallet's tokenized stocks that the desk covers, valued by
 * CoinGecko's wallet balances endpoint. Read-only: no signature, no transaction.
 */
import type { DeskWalletResponse } from "../../src/lib/deskTypes.js";
import { walletBalances } from "../_lib/coingecko.js";
import { BASE58, fail, json } from "../_lib/http.js";
import { stockReserves } from "../_lib/kamino.js";

export async function GET(request: Request): Promise<Response> {
  const address = new URL(request.url).searchParams.get("address") ?? "";
  if (!BASE58.test(address)) return json({ error: "address must be a Solana wallet address" }, 0, 400);
  try {
    const [wallet, reserves] = await Promise.all([walletBalances(address), stockReserves()]);
    const covered = new Set(reserves.map((r) => r.liquidityTokenMint));
    const body: DeskWalletResponse = {
      address,
      totalUsd: wallet.totalUsd,
      holdings: wallet.balances
        .filter((b) => covered.has(b.address) && (b.balance ?? 0) > 0)
        .map((b) => ({ mint: b.address, symbol: b.symbol, name: b.name, amount: b.balance ?? 0, valueUsd: b.valueUsd, priceUsd: b.priceUsd })),
    };
    return json(body, 60);
  } catch (err) {
    return fail(err);
  }
}
