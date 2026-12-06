import { useState } from "react";
import { type LogoSubject, VENUE_LOGOS, discHue, initials, useLogo } from "../lib/logos";
import type { PositionResult } from "../lib/performance";
import type { BasketLeg, ProposedLeg } from "../lib/types";

/**
 * An asset's picture in a circle, with the venue that holds it as a small badge on the corner. Decorative: the
 * name is always written next to it, so it has no alt text. `ring` draws the leg's chart colour around it.
 */
export function AssetLogo({ subject, venue, size = 32, ring, square }: { subject: LogoSubject; venue?: string; size?: number; ring?: string; square?: boolean }) {
  const src = useLogo(subject);
  const [broken, setBroken] = useState<string | null>(null);
  const venueSrc = venue ? VENUE_LOGOS[venue] : undefined;
  const style = { "--logo-size": `${size}px`, ...(ring ? { "--logo-ring": ring } : {}) } as React.CSSProperties;
  const showImg = src && broken !== src;
  return (
    <span className={`asset-logo ${ring ? "ringed" : ""} ${square ? "square" : ""}`} style={style} aria-hidden="true">
      {showImg ? (
        <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(src)} />
      ) : (
        <span className="asset-logo-letters" style={{ "--hue": discHue(subject.name ?? subject.symbol) } as React.CSSProperties}>
          {initials(subject.name ?? subject.symbol)}
        </span>
      )}
      {venueSrc && venueSrc !== src && <img className="asset-logo-venue" src={venueSrc} alt="" />}
    </span>
  );
}

/** What to look a leg's picture up from. */
export function legSubject(leg: ProposedLeg | BasketLeg): LogoSubject {
  const p = (leg as ProposedLeg).product as (ProposedLeg["product"] & { entityKey?: string }) | undefined;
  return { rail: leg.rail, productId: leg.productId, symbol: p?.symbol, entityKey: p?.entityKey, name: leg.entity };
}

/** What to look a position's picture up from: its leg when the take is in this browser, else the backend's row. */
export function positionSubject(p: PositionResult): LogoSubject {
  if (p.leg) return legSubject(p.leg);
  // Leg ids say the ticker: "long-nvda", "short-xyz:tsla".
  const symbol = /^(?:long|short)-(.+)$/.exec(p.legId)?.[1];
  return { rail: p.rail, productId: p.productId, symbol, name: p.name };
}

/** A venue written in a product's name: "Gold perp (Phoenix)", "SpaceX PreStocks (Solana, via Jupiter)". */
function venueInName(name: string | undefined): string | undefined {
  const m = /\b(phoenix|pacifica|raydium|meteora|kamino|jupiter lend|jupiter)\b/i.exec(name ?? "");
  return m ? m[1].toLowerCase().replace(" ", "-") : undefined;
}

/**
 * Whose market a prediction is. Monktrader buys it through Jupiter Prediction, but the market itself is
 * Polymarket's ("POLY-…"), and Polymarket's logo is the one people know.
 */
export function predictionHouse(productId: string): "polymarket" | "kalshi" {
  return /^(KALSHI|KX)/i.test(productId) ? "kalshi" : "polymarket";
}

/** The venue holding a leg: the router's pick once quoted, else the product's own venue, else the one its name says. */
export function legVenue(leg: ProposedLeg | BasketLeg): string | undefined {
  if (leg.rail === "prediction") return predictionHouse(leg.productId);
  const p = (leg as ProposedLeg).product;
  return leg.venue ?? p?.venue ?? venueInName(p?.name ?? (leg as ProposedLeg).productName);
}

/** The venue holding a position: the fill's venue, else its leg's. */
export function positionVenue(p: PositionResult): string | undefined {
  if (p.rail === "prediction") return predictionHouse(p.productId);
  return p.venue ?? (p.leg ? legVenue(p.leg) : undefined);
}
