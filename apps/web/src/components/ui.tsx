import { useEffect, useState } from "react";
import { BUCKET_LABEL, PALETTE, pct, sideTag, times } from "../lib/format";
import type { BasketLeg } from "../lib/types";

export function Modal({ open, onClose, children, label }: { open: boolean; onClose?: () => void; children: React.ReactNode; label: string }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose?.();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

export function SidePill({ leg }: { leg: BasketLeg }) {
  const tag = sideTag(leg);
  return <span className={`pill pill-${tag}`}>{tag === "lp" ? "LP" : tag === "loop" ? times(leg.leverage ?? 2) : tag}</span>;
}

/** Amounts offered as one-tap choices next to the amount field. */
export const QUICK_AMOUNTS = [50, 100, 250, 500];
/** Practice money can go much higher, so its shortcuts do too. */
export const QUICK_AMOUNTS_PRACTICE = [100, 1_000, 10_000, 100_000];

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Buckets by asset class, the way Supertake summarises a basket ("13 positions · 5 buckets · 10% cash"). */
export function buckets(legs: BasketLeg[]) {
  const map = new Map<string, number>();
  for (const l of legs) map.set(l.assetClass, (map.get(l.assetClass) ?? 0) + l.weight);
  return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k, w], i) => ({ key: k, label: BUCKET_LABEL[k] ?? k, weight: w, color: PALETTE[i % PALETTE.length] }));
}

export function BasketSummary({ legs }: { legs: BasketLeg[] }) {
  const b = buckets(legs);
  return (
    <div className="summary">
      <p className="small"><b>{legs.length}</b> {legs.length === 1 ? "position" : "positions"} · <b>{b.length}</b> {b.length === 1 ? "bucket" : "buckets"}</p>
      <div className="bar" aria-hidden="true">{b.map((x) => <i key={x.key} style={{ flexGrow: x.weight, background: x.color }} />)}</div>
      <ul className="legend">
        {b.map((x) => (
          <li key={x.key}><span className="dot" style={{ background: x.color }} />{x.label} {pct(x.weight)}</li>
        ))}
      </ul>
    </div>
  );
}

export function Thinking({ label = "Thinking" }: { label?: string }) {
  return (
    <span className="thinking" role="status">
      <i /><i /><i /> <span className="muted small">{label}…</span>
    </span>
  );
}

export function useElapsed(since?: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [since]);
  return since ? now - since : 0;
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-line btn-sm"
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          },
          () => {},
        );
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return <p className="note note-bad" role="alert">{children}</p>;
}
