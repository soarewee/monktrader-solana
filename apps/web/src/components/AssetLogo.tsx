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

/** The venue holding a leg: the router's pick once quoted, else the product's own venue. */
export function legVenue(leg: ProposedLeg | BasketLeg): string | undefined {
  return leg.venue ?? (leg as ProposedLeg).product?.venue ?? (leg.rail === "prediction" ? "jupiter" : undefined);
}
