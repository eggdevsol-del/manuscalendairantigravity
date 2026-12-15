import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { cx } from "./cx";
import { useReducedMotion } from "./motion";

const clamp01 = (v: number) => Math.min(1, Math.max(0, v || 0));

export type RingTone = "paid" | "waiting" | "attention" | "white";

export interface RingProps {
  /** How full the ring is, 0 to 1. */
  value: number;
  size?: number;
  stroke?: number;
  /** Words in the middle. Also the accessible value unless ariaLabel is given. */
  label?: string;
  sub?: string;
  /** A thin inner arc, 0 to 1. */
  second?: number;
  /** Default is the accent. */
  tone?: RingTone;
  /** What the ring measures, for screen readers: "Chair today". */
  title?: string;
  ariaLabel?: string;
  /** Anything in the middle in place of label and sub (an icon, an avatar). */
  children?: ReactNode;
  className?: string;
}

/** A progress ring. It draws itself from empty on first show and glides between values after that. */
export function Ring({
  value,
  size = 64,
  stroke,
  label,
  sub,
  second,
  tone,
  title,
  ariaLabel,
  children,
  className,
}: RingProps) {
  const reduced = useReducedMotion();
  const [drawn, setDrawn] = useState(reduced);
  useEffect(() => {
    if (drawn) return;
    if (typeof requestAnimationFrame !== "function") {
      setDrawn(true);
      return;
    }
    const frame = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(frame);
  }, [drawn]);

  const v = clamp01(value);
  const sw = stroke ?? Math.max(4, Math.round(size * 0.085));
  const r = (size - sw) / 2;
  const c = 2 * Math.PI * r;
  const r2 = r - sw / 2 - 3.5;
  const c2 = 2 * Math.PI * r2;
  const live = drawn ? v : 0;
  const live2 = drawn ? clamp01(second ?? 0) : 0;
  const spoken =
    ariaLabel ??
    `${title ? `${title}, ` : ""}${label ?? `${Math.round(v * 100)}%`}${
      sub ? ` ${sub}` : ""
    }`;
  return (
    <div
      role="img"
      aria-label={spoken}
      className={cx("tf-ring", tone && `tf-ring--${tone}`, className)}
      style={{ "--size": `${size}px` } as CSSProperties}
    >
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          className="tf-ring-track"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={sw}
        />
        <circle
          className="tf-ring-value"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={sw}
          strokeDasharray={c}
          style={{ strokeDashoffset: c * (1 - live), opacity: v === 0 ? 0 : 1 }}
        />
        {second != null ? (
          <circle
            className="tf-ring-second"
            cx={size / 2}
            cy={size / 2}
            r={r2}
            strokeWidth={2}
            strokeDasharray={c2}
            style={{
              strokeDashoffset: c2 * (1 - live2),
              opacity: clamp01(second) === 0 ? 0 : 1,
            }}
          />
        ) : null}
      </svg>
      <div className="tf-ring-in" aria-hidden="true">
        {children ?? (
          <>
            {label != null ? (
              <span
                className={cx(
                  "tf-ring-label",
                  label.length > 6 && "tf-ring-label--long"
                )}
              >
                {label}
              </span>
            ) : null}
            {sub ? <span className="tf-ring-sub">{sub}</span> : null}
          </>
        )}
      </div>
    </div>
  );
}

/** Two letters for a name: first and last initial. */
export function initialsOf(name?: string | null): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  const first = Array.from(parts[0])[0] ?? "";
  const last =
    parts.length > 1 ? (Array.from(parts[parts.length - 1])[0] ?? "") : "";
  return (first + last).toUpperCase();
}

/** A steady hue (0 to 359) for a name or id, so a person keeps their colour between visits. */
export function hueOf(seed?: string | number | null): number {
  const text = String(seed ?? "");
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return text ? hash % 360 : 260;
}

export interface AvatarRing {
  value: number;
  second?: number;
  tone?: RingTone;
  /** Said after the name: "Hana Sato, 2 of 4 sittings done". */
  label?: string;
}

export interface AvatarOrbProps {
  name?: string | null;
  /** A photo. If it is missing or fails to load, the initials show. */
  src?: string | null;
  /** 0 to 359. Left unset, it is worked out from the name. */
  hue?: number;
  size?: number;
  /** One arc (a number) or two (value and second) around the orb. */
  ring?: number | AvatarRing;
  className?: string;
}

/** A person: their photo, or their initials on a coloured orb, with an optional progress ring. */
export function AvatarOrb({
  name,
  src,
  hue,
  size = 44,
  ring,
  className,
}: AvatarOrbProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const photo = src && failed !== src ? src : null;
  const ringed = ring != null;
  const orb = (
    <span
      className={cx("tf-avatar", !ringed && className)}
      role={ringed ? undefined : "img"}
      aria-label={ringed ? undefined : (name ?? "Unnamed")}
      aria-hidden={ringed ? true : undefined}
      style={
        {
          "--size": `${ringed ? size - 14 : size}px`,
          "--hue": hue ?? hueOf(name),
        } as CSSProperties
      }
    >
      {photo ? (
        <img
          src={photo}
          alt=""
          draggable={false}
          onError={() => setFailed(photo)}
        />
      ) : (
        initialsOf(name)
      )}
    </span>
  );
  if (!ringed) return orb;
  const spec: AvatarRing = typeof ring === "number" ? { value: ring } : ring;
  return (
    <Ring
      value={spec.value}
      second={spec.second}
      tone={spec.tone}
      size={size}
      stroke={3.5}
      ariaLabel={`${name ?? "Unnamed"}${spec.label ? `, ${spec.label}` : ""}`}
      className={className}
    >
      {orb}
    </Ring>
  );
}
