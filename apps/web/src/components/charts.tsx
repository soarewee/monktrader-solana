import { useLayoutEffect, useRef, useState } from "react";
import { apy, count, shortDate, signedPct, signedUsd, tickerOf, usd } from "../lib/format";
import type { BasketResult, PositionResult, Sample } from "../lib/performance";
import { AssetLogo, positionSubject, predictionHouse } from "./AssetLogo";

/**
 * How a basket is doing, drawn. Three forms, each for one question:
 *   ResultHeadline    one number: am I up or down, and by how much
 *   ContributionBars  which positions made or lost the money (bars either side of zero, adding up to the headline)
 *   TrendLine         how it got here, from the samples this device kept
 *   UpDownStrip       the same basket in one thin line, for lists
 *
 * Gain and loss are never told apart by colour alone: every figure has its sign, bars sit on opposite sides of
 * the zero line, and deltas carry an arrow. The two colours (--gain, --loss) and the line colour (--series) are
 * set in style.css and were checked for colour-blind separation and contrast on this app's surfaces.
 */

const FLAT = 0.00005;

/** A change with its direction said three ways: sign, arrow and colour. */
export function Delta({ frac }: { frac: number | null }) {
  if (frac === null) return null;
  if (Math.abs(frac) < FLAT) return <span className="delta muted">0.00%</span>;
  return (
    <span className={`delta ${frac > 0 ? "ok" : "bad"}`}>
      <span aria-hidden="true">{frac > 0 ? "▲" : "▼"}</span> {signedPct(frac)}
    </span>
  );
}

/** The one big number on a page, with what went in and what it is worth now underneath. */
export function ResultHeadline({ result, since }: { result: BasketResult; since?: number | null }) {
  return (
    <div className="result-head">
      <p className="figure">{signedUsd(result.pnlUsd)}</p>
      <p className="result-line">
        <Delta frac={result.returnFrac} />
        <span className="muted result-facts">
          <span>{usd(result.costUsd)} in</span>
          <span>worth {usd(result.costUsd + result.pnlUsd)} now</span>
          {since ? <span>since {shortDate(since)}</span> : null}
        </span>
      </p>
    </div>
  );
}

/** "Bought at $134.91 · now $131.80" (cents for prediction shares), or null with no price this time. */
export function priceLine(p: PositionResult): string | null {
  // A pool share has no price people know; what it earns is the point.
  if (p.rail === "lp") return p.carryApy !== undefined ? `Pool fees ${apy(p.carryApy)}` : null;
  if (p.mark === undefined) return null;
  const show = (v: number) => (p.isPrediction ? `${Math.round(v * 1000) / 10}¢` : usd(v, v < 1 ? 4 : 2));
  const carry = p.rail === "loop" && p.carryApy !== undefined ? ` · net ${apy(p.carryApy, true)}` : "";
  return `${p.side === "short" && !p.isPrediction ? "Shorted" : "Bought"} at ${show(p.entryPrice)} · now ${show(p.mark)}${carry}`;
}

/** Each position's profit or loss as a bar from the zero line: right is a gain, left is a loss. Best first. */
export function ContributionBars({ positions }: { positions: PositionResult[] }) {
  const rows = [...positions].sort((a, b) => (b.pnlUsd ?? -Infinity) - (a.pnlUsd ?? -Infinity));
  const values = rows.map((p) => p.pnlUsd ?? 0);
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = hi - lo || 1;
  const zero = ((0 - lo) / span) * 100;
  return (
    <figure className="chart">
      <figcaption className="chart-head">
        <span className="chart-title">What moved it</span>
        <span className="chart-legend" aria-hidden="true">
          <span><i className="swatch gain" />Gained</span>
          <span><i className="swatch loss" />Lost</span>
        </span>
      </figcaption>
      <ul className="bars" style={{ "--zero": `${zero}%` } as React.CSSProperties}>
        {rows.map((p) => {
          const v = p.pnlUsd;
          const width = v === null ? 0 : (Math.abs(v) / span) * 100;
          const frac = v !== null && p.costUsd > 0 ? v / p.costUsd : null;
          const price = priceLine(p);
          return (
            <li
              key={p.legId}
              className="bar-row"
              tabIndex={0}
              aria-label={v === null ? `${p.name}: no price right now` : `${p.name}: ${v >= 0 ? "up" : "down"} ${usd(Math.abs(v))}${frac === null ? "" : `, ${signedPct(frac)}`}`}
            >
              <span className="bar-who">
                <AssetLogo subject={positionSubject(p)} size={22} />
                <span className="bar-name">{p.name}</span>
              </span>
              <span className="bar-track" aria-hidden="true">
                {v !== null && Math.abs(v) > 0 && <i className={`cbar ${v < 0 ? "loss" : "gain"}`} style={{ left: `${v < 0 ? zero - width : zero}%`, width: `${width}%` }} />}
              </span>
              <span className="bar-value mono">
                {v === null ? "No price" : signedUsd(v)}
                {frac !== null && <span className="muted small block">{signedPct(frac)}</span>}
              </span>
              <span className="tip" role="tooltip">
                <b>{v === null ? "No price right now" : signedUsd(v)}</b>
                <span>{p.name}</span>
                {v !== null && <span>{usd(p.costUsd)} in · worth {usd(p.costUsd + v)} now</span>}
                {price && <span>{price}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

/** Round steps for the money axis: 1, 2, 2.5 or 5 times a power of ten, about three lines on the plot. */
function axis(lo: number, hi: number): { ticks: number[]; step: number } {
  const raw = (hi - lo || 1) / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999)!;
  const first = Math.floor(lo / step + 1e-9);
  const last = Math.max(Math.ceil(hi / step - 1e-9), first + 1);
  const ticks: number[] = [];
  for (let k = first; k <= last; k++) ticks.push(Number((k * step).toPrecision(10)));
  return { ticks, step };
}

const HEIGHT = 184;
const PAD = { top: 14, right: 10, bottom: 28, left: 52 };

/**
 * Profit or loss over time, from the samples kept on this device: the day it was opened, then each time the
 * results were loaded. Points are joined with straight lines, since nothing is known about the time in between.
 */
export function TrendLine({ samples }: { samples: Sample[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    setWidth(Math.round(el.getBoundingClientRect().width));
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const first = samples[0];
  const last = samples[samples.length - 1];
  const values = samples.map((s) => s.pnlUsd);
  const { ticks, step } = axis(Math.min(0, ...values), Math.max(0, ...values));
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const x0 = PAD.left;
  const x1 = Math.max(x0 + 1, width - PAD.right);
  const y0 = PAD.top;
  const y1 = HEIGHT - PAD.bottom;
  const x = (at: number) => (last.at === first.at ? (x0 + x1) / 2 : x0 + ((at - first.at) / (last.at - first.at)) * (x1 - x0));
  const y = (v: number) => y1 - ((v - lo) / (hi - lo)) * (y1 - y0);
  const money = (v: number) => (Math.abs(v) < step / 1000 ? "$0" : `${v > 0 ? "+" : "-"}${usd(Math.abs(v), step < 1 ? 2 : 0)}`);
  const line = samples.map((s, i) => `${i ? "L" : "M"}${x(s.at).toFixed(1)},${y(s.pnlUsd).toFixed(1)}`).join(" ");
  const area = `${line} L${x(last.at).toFixed(1)},${y(0).toFixed(1)} L${x(first.at).toFixed(1)},${y(0).toFixed(1)} Z`;
  const sameDay = last.at - first.at < 24 * 3600_000;

  const nearest = (clientX: number) => {
    const box = wrap.current?.getBoundingClientRect();
    if (!box) return null;
    const px = clientX - box.left;
    let best = 0;
    samples.forEach((s, i) => {
      if (Math.abs(x(s.at) - px) < Math.abs(x(samples[best].at) - px)) best = i;
    });
    return best;
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setPicked((p) => Math.min(samples.length - 1, Math.max(0, (p ?? samples.length - 1) + (e.key === "ArrowLeft" ? -1 : 1))));
  };
  const at = picked !== null ? samples[picked] : null;
  const frac = (s: Sample) => (s.costUsd > 0 ? s.pnlUsd / s.costUsd : null);

  return (
    <figure className="chart">
      <figcaption className="chart-head">
        <span className="chart-title">Profit or loss since {shortDate(first.at)}</span>
      </figcaption>
      <div
        className="trend"
        ref={wrap}
        tabIndex={0}
        role="img"
        aria-label={`Profit or loss since ${shortDate(first.at)}: ${signedUsd(last.pnlUsd)} now, from ${count(samples.length, "point")}. Use the left and right arrow keys to read each one.`}
        onPointerMove={(e) => setPicked(nearest(e.clientX))}
        onPointerDown={(e) => setPicked(nearest(e.clientX))}
        onPointerLeave={() => setPicked(null)}
        onFocus={() => setPicked((p) => p ?? samples.length - 1)}
        onBlur={() => setPicked(null)}
        onKeyDown={onKey}
      >
        {width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden="true">
            {ticks.map((t) => (
              <g key={t}>
                <line className={Math.abs(t) < step / 1000 ? "t-zero" : "t-grid"} x1={x0} x2={x1} y1={y(t)} y2={y(t)} />
                <text className="t-tick" x={x0 - 8} y={y(t)} textAnchor="end" dominantBaseline="middle">{money(t)}</text>
              </g>
            ))}
            <text className="t-tick" x={x0} y={HEIGHT - 8} textAnchor="start">{shortDate(first.at, sameDay)}</text>
            {last.at !== first.at && <text className="t-tick" x={x1} y={HEIGHT - 8} textAnchor="end">{shortDate(last.at, true)}</text>}
            <path className="t-area" d={area} />
            <path className="t-line" d={line} />
            {at && <line className="t-cross" x1={x(at.at)} x2={x(at.at)} y1={y0} y2={y1} />}
            <circle className="t-dot" cx={x((at ?? last).at)} cy={y((at ?? last).pnlUsd)} r={5} />
          </svg>
        )}
        {at && (
          <div className="tip tip-on" style={{ left: Math.min(Math.max(x(at.at), 76), Math.max(76, width - 76)) }}>
            <b>{signedUsd(at.pnlUsd)}</b>
            {frac(at) !== null && <span>{signedPct(frac(at)!)}</span>}
            <span>{picked === 0 && at.pnlUsd === 0 ? `Opened ${shortDate(at.at, true)}` : shortDate(at.at, true)}</span>
          </div>
        )}
      </div>
      <details className="chart-table">
        <summary>Show as a table</summary>
        <table>
          <thead><tr><th scope="col">When</th><th scope="col">Profit or loss</th><th scope="col">Return</th></tr></thead>
          <tbody>
            {[...samples].reverse().slice(0, 60).map((s) => (
              <tr key={s.at}><td>{shortDate(s.at, true)}</td><td className="mono">{signedUsd(s.pnlUsd)}</td><td className="mono">{frac(s) === null ? "" : signedPct(frac(s)!)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** Gainers first, then flat, then losers: the strip's order, so a list beside it can read in the same order. */
export function stripOrder(positions: PositionResult[]): PositionResult[] {
  const up = positions.filter((p) => p.pnlUsd !== null && p.pnlUsd > 0);
  const down = positions.filter((p) => p.pnlUsd !== null && p.pnlUsd < 0);
  return [...up, ...positions.filter((p) => !up.includes(p) && !down.includes(p)), ...down];
}

/** A position's name in a few letters, for the label over its segment: "GOLD", "SPACEX", "Polymarket YES". */
function stripName(p: PositionResult): string {
  if (p.outcome) return `${predictionHouse(p.productId) === "kalshi" ? "Kalshi" : "Polymarket"} ${p.outcome.toUpperCase()}`;
  const symbol = p.leg ? tickerOf(p.leg) : /^(?:long|short)-(.+)$/.exec(p.legId)?.[1];
  return (symbol ? symbol.slice(symbol.lastIndexOf(":") + 1) : p.name).toUpperCase();
}

/**
 * One basket in a thin line: each segment is a position, as wide as the money in it, on the gain or the loss
 * colour. Over each segment, at its start, sits what it is and its share of the take (the name only where the
 * segment has room). The key under it names each colour with its count and says what the width means, so the line
 * reads on its own. `active` is the position being pointed at in a list beside it: its segment stays lit and the
 * rest fade.
 */
export function UpDownStrip({ result, active }: { result: BasketResult; active?: string | null }) {
  const up = result.positions.filter((p) => p.pnlUsd !== null && p.pnlUsd > 0).length;
  const down = result.positions.filter((p) => p.pnlUsd !== null && p.pnlUsd < 0).length;
  const flat = result.positions.length - up - down;
  const ordered = stripOrder(result.positions);
  const tone = (p: PositionResult) => (p.pnlUsd === null || p.pnlUsd === 0 ? "flat" : p.pnlUsd > 0 ? "gain" : "loss");
  const keys: [string, number, string][] = [["gain", up, "up"], ["loss", down, "down"], ["flat", flat, "flat"]];
  const total = result.positions.reduce((s, p) => s + Math.max(p.costUsd, 0), 0);
  const lit = (p: PositionResult) => `${tone(p)}${p.legId === active ? " on" : ""}`;
  return (
    <div className="strip-wrap">
      <div className={`strip-stack${active ? " has-active" : ""}`} aria-hidden="true">
        <div className="strip-labels">
          {ordered.map((p) => (
            <span key={p.legId} className={`strip-label ${lit(p)}`} style={{ flexGrow: Math.max(p.costUsd, 0.01) }}>
              <span className="strip-label-in">
                <AssetLogo subject={positionSubject(p)} size={18} />
                <span className="strip-label-name">{stripName(p)}</span>
                {total > 0 && <b className="strip-label-pct">{Math.round((p.costUsd / total) * 100)}%</b>}
              </span>
            </span>
          ))}
        </div>
        <div className="strip">
          {ordered.map((p) => (
            <i key={p.legId} className={lit(p)} style={{ flexGrow: Math.max(p.costUsd, 0.01) }} title={`${p.name}: ${p.pnlUsd === null ? "no price" : signedUsd(p.pnlUsd)}`} />
          ))}
        </div>
      </div>
      <p className="fine strip-key">
        {keys.filter(([, n]) => n > 0).map(([cls, n, word]) => (
          <span key={cls}><i className={`swatch ${cls}`} aria-hidden="true" />{n} {word}</span>
        ))}
        <span className="strip-width">Width = money in</span>
      </p>
    </div>
  );
}
