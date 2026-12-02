import type { Fill } from "../../../domain/types.js";
import type { PolymarketVenueData } from "../venues/polymarket.js";
import type { VenueQuote } from "../types.js";

/** The slice of @polymarket/client's SecureClient we use (session-key client for one Deposit Wallet). */
export interface PolymarketTrader {
  /** @polymarket/bindings OrderResponse: { ok: true, orderId, status, makingAmount, takingAmount } | { ok: false, code, message }. */
  placeMarketOrder(req: Record<string, unknown>): Promise<{
    ok?: boolean;
    status?: string;
    orderId?: string;
    code?: string;
    message?: string;
    makingAmount?: string;
    takingAmount?: string;
  }>;
}

type VenueFill = Omit<Fill, "legId" | "rail" | "mode" | "at">;

/**
 * Market buy (FAK) for the approved quote: spend `quote.usd`, never above avgPrice × (1 + maxSlippage). Matched →
 * filled; unmatched/refused → rejected; transport errors → unknown (reconcile by order history before any retry).
 */
export async function polymarketSubmit(
  quote: VenueQuote,
  opts: { trader: PolymarketTrader; builderCode?: string; maxSlippageBps: number },
): Promise<VenueFill> {
  const v = quote.venueData as PolymarketVenueData;
  // The CLOB only accepts prices on the market's tick: round the guard UP (a buy cap), never past 1 − tick.
  const tick = v.tickSize ?? 0.001;
  const decimals = Math.max(0, Math.round(-Math.log10(tick)));
  const raw = quote.avgPrice * (1 + opts.maxSlippageBps / 10_000);
  const maxPrice = Math.min(1 - tick, Math.ceil(raw / tick - 1e-9) * tick);
  const cents = (n: number) => (Math.floor(n * 100 + 1e-9) / 100).toString();
  const req: Record<string, unknown> = {
    // Fees are charged on top at match time: spend the gross amount, cap the all-in spend at the approved budget.
    assetId: v.tokenId, side: "BUY", amount: cents(quote.usd - quote.feeUsd),
    maxSpend: cents(quote.usd), maxPrice: maxPrice.toFixed(decimals), orderType: "FAK",
    ...(opts.builderCode ? { builderCode: opts.builderCode } : {}),
  };
  try {
    const r = await opts.trader.placeMarketOrder(req);
    if (!r.ok) {
      return { status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason: [r.code, r.message].filter(Boolean).join(": ") || "order refused" };
    }
    const shares = Number(r.takingAmount ?? 0);
    const spent = Number(r.makingAmount ?? 0);
    if (r.status === "matched" && shares > 0) {
      return { status: "filled", filledSize: shares, avgPrice: spent > 0 ? spent / shares : quote.avgPrice, feeUsd: quote.feeUsd, ref: r.orderId ?? "" };
    }
    // Accepted but not (yet) matched — e.g. delayed: placed, settle later; reconcile by order id.
    return { status: "pending", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: r.orderId ?? "", reason: `polymarket ${r.status ?? "accepted"}` };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    const reason = e instanceof Error ? e.message : String(e);
    // Input validation (nothing sent) or an explicit venue refusal can't have filled; anything else must be reconciled.
    if (name === "UserInputError" || name === "RequestRejectedError") return { status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason };
    return { status: "unknown", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: "", reason };
  }
}
