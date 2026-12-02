import { getJson } from "../../../lib/http.js";
import type { Position } from "../../../domain/types.js";
import type { CloseResult } from "../../RailAdapter.js";
import type { PolymarketTrader } from "./trade.js";

const DATA_API = "https://data-api.polymarket.com";
/** Close-all accepts up to 5% below the current price (FAK: whatever can't fill at the floor is cancelled). */
const CLOSE_FLOOR = 0.95;

interface DataPosition {
  condition_id: string;
  token_id: string;
  outcome: string;
  current_size: number;
  avg_price: number;
  current_price: number;
  unrealized_pnl: number;
  redeemable: boolean;
}

const fetchOpen = async (wallet: string, get: (u: string) => Promise<unknown>): Promise<DataPosition[]> => {
  const r = (await get(`${DATA_API}/v2/positions?user=${wallet}&limit=100`)) as { data?: DataPosition[] };
  return (r.data ?? []).filter((p) => Number(p.current_size) > 0);
};

/** Open positions of a Deposit Wallet (Data API v2; v1 was retired). */
export async function polymarketPositions(wallet: string, get: (u: string) => Promise<unknown> = (u) => getJson(u)): Promise<Position[]> {
  return (await fetchOpen(wallet, get)).map((p) => ({
    rail: "prediction",
    productId: `${p.condition_id}:${p.outcome.toLowerCase()}`,
    side: "long",
    size: Number(p.current_size),
    entryPrice: Number(p.avg_price),
    markPrice: Number(p.current_price),
    unrealizedPnlUsd: Number(p.unrealized_pnl),
  }));
}

/** Sells every open, unresolved position with the session key. Resolved markets are reported for redemption. */
export async function polymarketCloseAll(
  wallet: string,
  deps: { trader: PolymarketTrader; get?: (u: string) => Promise<unknown>; builderCode?: string },
): Promise<CloseResult[]> {
  const out: CloseResult[] = [];
  for (const p of await fetchOpen(wallet, deps.get ?? ((u) => getJson(u)))) {
    const productId = `polymarket:${p.condition_id}:${p.outcome.toLowerCase()}`;
    if (p.redeemable) {
      out.push({ rail: "prediction", productId, status: "rejected", reason: "market resolved — redeem instead of selling" });
      continue;
    }
    try {
      const r = await deps.trader.placeMarketOrder({
        // Floor onto the 0.01 grid (a multiple of every market tick) and shares to 2 decimals (sub-cent dust stays).
        assetId: p.token_id, side: "SELL", shares: (Math.floor(Number(p.current_size) * 100 + 1e-9) / 100).toString(),
        minPrice: Math.max(0.01, Math.floor(Number(p.current_price) * CLOSE_FLOOR * 100 + 1e-9) / 100).toFixed(2),
        orderType: "FAK", ...(deps.builderCode ? { builderCode: deps.builderCode } : {}),
      });
      out.push(
        r.ok && r.status === "matched"
          ? { rail: "prediction", productId, status: "closed", ref: r.orderId ?? "" }
          : r.ok
            ? { rail: "prediction", productId, status: "submitted", ref: r.orderId ?? "", reason: `polymarket ${r.status ?? "accepted"}` }
            : { rail: "prediction", productId, status: "rejected", reason: [r.code, r.message].filter(Boolean).join(": ") || "not matched" },
      );
    } catch (e) {
      out.push({ rail: "prediction", productId, status: "unknown", reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/** Session-key trader for one Deposit Wallet (the key can trade, never withdraw). */
export async function sessionTrader(sessionKey: string, depositWallet: string): Promise<PolymarketTrader> {
  const { createSecureClient } = await import("@polymarket/client");
  const { privateKey } = await import("@polymarket/client/viem");
  const client = await createSecureClient({ signer: privateKey(sessionKey as `0x${string}`), wallet: depositWallet as `0x${string}` } as never);
  return client as unknown as PolymarketTrader;
}
