import type { CSSProperties } from "react";
import { cx } from "./cx";

export interface SplitPart {
  /** The size of this part. Any unit, as long as every part uses the same one (cents, minutes). */
  value: number;
  tone?: "accent" | "paid" | "white" | "dim" | "hatch";
  label?: string;
  /** The amount as words, already formatted: "$200". */
  amount?: string;
  /** Keep the legend entry even when the value is zero. */
  always?: boolean;
}

export interface SplitBarProps {
  parts: readonly SplitPart[];
  height?: number;
  legend?: boolean;
  /** Said before the parts: "Sitting total". */
  label?: string;
  className?: string;
}

/** One bar split into parts (paid, paying now, on the day), with a legend. Widths glide when values change. */
export function SplitBar({
  parts,
  height = 14,
  legend = true,
  label,
  className,
}: SplitBarProps) {
  const total = parts.reduce((n, p) => n + Math.max(0, p.value), 0) || 1;
  const spoken = [
    label,
    ...parts
      .filter(p => p.label && (p.value > 0 || p.always))
      .map(p => `${p.label}${p.amount ? ` ${p.amount}` : ""}`),
  ]
    .filter(Boolean)
    .join(", ");
  const keyed = parts.filter(p => p.label && (p.value > 0 || p.always));
  // the 2 px gap comes off every part that has another visible part after it
  const lastShown = parts.reduce((n, p, i) => (p.value > 0 ? i : n), -1);
  return (
    <div role="img" aria-label={spoken} className={cx("tf-split", className)}>
      <div
        className="tf-split-bar"
        style={{ "--h": `${height}px` } as CSSProperties}
      >
        {parts.map((p, i) => {
          const pct = (Math.max(0, p.value) / total) * 100;
          const gap = i < lastShown ? 2 : 0;
          return (
            <div
              key={p.label ?? i}
              className={`tf-split-part tf-split-part--${p.tone ?? "dim"}`}
              style={{
                width: `calc(${pct}% - ${gap}px)`,
                display: pct > 0 ? undefined : "none",
              }}
            />
          );
        })}
      </div>
      {legend && keyed.length ? (
        <div className="tf-split-legend" aria-hidden="true">
          {keyed.map(p => (
            <span key={p.label}>
              <i className={`tf-split-key tf-split-part--${p.tone ?? "dim"}`} />
              {p.label}
              {p.amount ? <b>{p.amount}</b> : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
