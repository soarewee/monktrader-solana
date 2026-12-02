import type { BasketLeg, ProposedLeg, Rail } from "./types";

export const usd = (n: number, digits = 2) =>
  `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const signedUsd = (n: number) => `${n >= 0 ? "+" : "-"}${usd(Math.abs(n))}`;
export const pct = (w: number) => `${Math.round(w * 1000) / 10}%`;

/** Where the leg is bought, in words. Prediction legs show their venue (W48 frontend task 1). */
export function venueLabel(leg: Pick<BasketLeg, "rail" | "venue" | "productId">): string {
  switch (leg.rail) {
    case "prediction":
      return leg.venue === "limitless" ? "Limitless" : "Polymarket";
    case "jupiter-prediction":
      return "Polymarket via Jupiter";
    case "jupiter-swap":
      return "Solana, via Jupiter";
    case "hyperliquid": {
      const dex = leg.productId.includes(":") ? leg.productId.split(":")[0] : "";
      return dex === "xyz" ? "Hyperliquid · trade.xyz" : dex === "io" ? "Hyperliquid · EntropyIO" : dex === "para" ? "Hyperliquid · Paragon" : "Hyperliquid";
    }
  }
}

export function railKind(rail: Rail): string {
  return rail === "hyperliquid" ? "Perp" : rail === "jupiter-swap" ? "Token" : "Prediction";
}

/** Short ticker-ish label for chips. */
export function tickerOf(leg: ProposedLeg | BasketLeg): string {
  const p = (leg as ProposedLeg).product;
  if (p?.symbol) return p.symbol;
  if (leg.rail === "hyperliquid") return leg.productId.split(":").pop() ?? leg.productId;
  if (leg.outcome) return `${leg.venue === "limitless" ? "LMTS" : "POLY"} ${leg.outcome.toUpperCase()}`;
  return leg.entity.slice(0, 8);
}

export type SideTag = "long" | "short" | "yes" | "no";
export const sideTag = (leg: BasketLeg): SideTag => (leg.outcome ? leg.outcome : leg.side);

export const BUCKET_LABEL: Record<string, string> = {
  equity: "Stocks",
  private: "Pre-IPO",
  crypto: "Crypto",
  commodity: "Commodities",
  prediction: "Predictions",
};

export const PALETTE = ["var(--b1)", "var(--b2)", "var(--b3)", "var(--b4)", "var(--b5)", "var(--b6)"];
