import { postJson } from "../lib/http.js";
import { hlInfoUrl, type HlNetwork } from "../rails/hyperliquid/markets.js";
import type { VenueAmounts } from "./plan.js";

export interface BalanceDeps {
  hlNetwork: HlNetwork;
  solanaRpcUrl: string;
  usdcMint: string;
}

interface SolTokenAccounts {
  result?: { value: { account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }[] };
}

/** HyperCore: perp withdrawable + spot USDC (unified accounts keep margin in spot). Solana: USDC token balance. */
export async function fetchBalances(addresses: { evm: string; sol: string }, deps: BalanceDeps): Promise<VenueAmounts> {
  const url = hlInfoUrl(deps.hlNetwork);
  const [perp, spot, sol] = await Promise.all([
    postJson<{ withdrawable?: string }>(url, { type: "clearinghouseState", user: addresses.evm }),
    postJson<{ balances?: { coin: string; total: string; hold: string }[] }>(url, { type: "spotClearinghouseState", user: addresses.evm }),
    postJson<SolTokenAccounts>(deps.solanaRpcUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "getTokenAccountsByOwner",
      params: [addresses.sol, { mint: deps.usdcMint }, { encoding: "jsonParsed" }],
    }),
  ]);
  const spotUsdc = spot.balances?.find((b) => b.coin === "USDC");
  const hypercore = Number(perp.withdrawable ?? 0) + (spotUsdc ? Number(spotUsdc.total) - Number(spotUsdc.hold) : 0);
  const solana = (sol.result?.value ?? []).reduce((s, a) => s + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
  return { hypercore, solana };
}
