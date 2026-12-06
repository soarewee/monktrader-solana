import type { BasketLeg, ProposedLeg, Rail } from "./types";

export const usd = (n: number, digits = 2) =>
  `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const signedUsd = (n: number) => `${n >= 0 ? "+" : "-"}${usd(Math.abs(n))}`;
export const pct = (w: number) => `${Math.round(w * 1000) / 10}%`;
/** A return as a signed percentage: signedPct(0.0231) is "+2.31%". */
export const signedPct = (frac: number) => `${frac >= 0 ? "+" : "-"}${Math.abs(frac * 100).toFixed(2)}%`;
/** "Dec 3", and with `time`, "Dec 3, 3:42 PM". */
export const shortDate = (ms: number, time = false) =>
  new Date(ms).toLocaleString("en-US", time ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });

const plurals = new Intl.PluralRules("en-US");
/** A count with its noun: count(1, "position") is "1 position", count(3, "position") is "3 positions". */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${plurals.select(n) === "one" ? one : many}`;

export const VENUE_NAMES: Record<string, string> = {
  jupiter: "Jupiter", raydium: "Raydium", phoenix: "Phoenix", pacifica: "Pacifica", "jupiter-lend": "Jupiter Lend", kamino: "Kamino",
  meteora: "Meteora", "kamino-lend": "Kamino Lend",
  polymarket: "Polymarket", kalshi: "Kalshi",
};

/** Where the leg is bought, in words. The router names the venue in the quote; before a quote, the rail's kind. */
export function venueLabel(leg: Pick<BasketLeg, "rail" | "venue" | "productId" | "leverage"> & { productName?: string }): string {
  // A prediction is bought through Jupiter Prediction; the market itself is Polymarket's (or Kalshi's).
  if (leg.rail === "prediction") return /^(KALSHI|KX)/i.test(leg.productId) ? "Kalshi via Jupiter" : "Polymarket via Jupiter";
  if (leg.rail === "lp") return leg.productName ? `${leg.productName} pool on Meteora` : "Meteora pool";
  if (leg.rail === "loop") return `${times(leg.leverage ?? 2)} loop on Kamino Lend`;
  if (leg.venue) return VENUE_NAMES[leg.venue] ?? leg.venue;
  switch (leg.rail) {
    case "spot":
      return "Solana token (best of Jupiter, Raydium)";
    case "perp":
      return "Solana perp (best of Phoenix, Pacifica)";
    case "earn":
      return "Stablecoin savings (best of Jupiter Lend, Kamino)";
    default:
      return leg.rail;
  }
}

/** Leverage as people say it: 2 is "2×", 1.75 is "1.75×". */
export const times = (l: number) => `${Number(l.toFixed(2))}×`;
/** A yearly rate: apy(0.0627) is "6.27%/yr", or "+6.27%/yr" with `signed`. */
export const apy = (r: number, signed = false) => `${signed && r >= 0 ? "+" : r < 0 ? "-" : ""}${Math.abs(r * 100).toFixed(2)}%/yr`;

const RAIL_KIND: Record<Rail, string> = { perp: "Perp", spot: "Token", earn: "Earn", prediction: "Prediction", lp: "LP", loop: "Loop" };
export function railKind(rail: Rail): string {
  return RAIL_KIND[rail] ?? rail;
}

/** Short ticker-ish label for chips. */
export function tickerOf(leg: ProposedLeg | BasketLeg): string {
  const p = (leg as ProposedLeg).product;
  if (p?.symbol) return p.symbol;
  if (leg.rail === "perp") return leg.productId;
  if (leg.outcome) return `JUP ${leg.outcome.toUpperCase()}`;
  return leg.entity.slice(0, 8);
}

export type SideTag = "long" | "short" | "yes" | "no" | "lp" | "loop";
export const sideTag = (leg: Pick<BasketLeg, "outcome" | "side" | "rail">): SideTag =>
  leg.outcome ? leg.outcome : leg.rail === "lp" || leg.rail === "loop" ? leg.rail : leg.side;

export const BUCKET_LABEL: Record<string, string> = {
  equity: "Stocks",
  private: "Pre-IPO",
  crypto: "Crypto",
  commodity: "Commodities",
  prediction: "Predictions",
  cash: "Savings",
};

export const PALETTE = ["var(--b1)", "var(--b2)", "var(--b3)", "var(--b4)", "var(--b5)", "var(--b6)"];
