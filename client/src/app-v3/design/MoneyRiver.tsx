import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useReducedMotion } from "../flow/motion";

export interface RiverWeek {
  offset: number;
  start: number;
  earnedCents: number;
  bookedCents: number;
  /** What a screen reader hears for the week: "Last week, A$1,200 earned". */
  spoken: string;
}

const H = 182;
const MID = 78;
const AXIS = 154;
const PAD = 10;
const f1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const total = (w: RiverWeek) =>
  Math.max(0, w.earnedCents) + Math.max(0, w.bookedCents);

/** A smooth path through the points (Catmull-Rom as cubic Béziers). */
function curve(pts: number[][]) {
  let d = "";
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    d += `C${f1(p1[0] + (p2[0] - p0[0]) / 6)} ${f1(p1[1] + (p2[1] - p0[1]) / 6)} ${f1(p2[0] - (p3[0] - p1[0]) / 6)} ${f1(p2[1] - (p3[1] - p1[1]) / 6)} ${f1(p2[0])} ${f1(p2[1])}`;
  }
  return d;
}
const month = (t: number) =>
  new Date(t + 3 * 86400000)
    .toLocaleDateString("en-AU", { month: "short" })
    .replace(/\./g, "");

/**
 * The money river, which is also the week slider. One band whose thickness is the week's money: solid
 * left of the today line (earned), hatched right of it (booked, still to come). The chosen week is in
 * the accent. Drag or tap it, or focus it and use the arrow keys, Page Up and Down, Home and End.
 * A finger that starts moving up or down is left to scroll the page.
 */
export function MoneyRiver({
  weeks,
  value,
  onChange,
  label = "Week on the money river",
}: {
  weeks: readonly RiverWeek[];
  value: number;
  onChange: (offset: number) => void;
  label?: string;
}) {
  const id = useId().replace(/:/g, "");
  const reduced = useReducedMotion();
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(400);
  const [scrubbing, setScrubbing] = useState(false);
  const [entered] = useState(() => !reduced);
  const touch = useRef<{ id: number; x: number; y: number } | null>(null);
  const n = weeks.length;
  const first = weeks[0]?.offset ?? 0;
  const last = weeks[n - 1]?.offset ?? 0;
  const cur = clamp(value, first, last);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.clientWidth);
      if (w) setWidth(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const select = useCallback(
    (off: number) => {
      const next = clamp(off, first, last);
      if (next !== cur) onChange(next);
    },
    [cur, first, last, onChange]
  );
  const pick = (clientX: number) => {
    const r = wrap.current?.getBoundingClientRect();
    if (!r || !r.width || !n) return;
    select(
      first +
        clamp(
          Math.floor(((clientX - r.left - PAD) / (r.width - PAD * 2)) * n),
          0,
          n - 1
        )
    );
  };
  const start = (e: PointerEvent<HTMLDivElement>) => {
    setScrubbing(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // older engines have no pointer capture
    }
  };
  const stop = () => {
    touch.current = null;
    setScrubbing(false);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    if (e.pointerType === "touch") {
      touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      return;
    }
    // a mouse drag would otherwise select the text beside the river, so focus is given by hand,
    // marked as from the pointer so the keyboard focus ring stays for the keyboard
    e.preventDefault();
    e.currentTarget.dataset.pointer = "";
    e.currentTarget.focus({ preventScroll: true });
    start(e);
    pick(e.clientX);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const t = touch.current;
    if (t && e.pointerId === t.id && !scrubbing) {
      const dx = Math.abs(e.clientX - t.x);
      const dy = Math.abs(e.clientY - t.y);
      if (dx > 8 && dx > dy) start(e);
      else if (dy > 8) touch.current = null;
    }
    if (scrubbing) pick(e.clientX);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const t = touch.current;
    if (
      t &&
      e.pointerId === t.id &&
      !scrubbing &&
      Math.abs(e.clientX - t.x) < 8 &&
      Math.abs(e.clientY - t.y) < 8
    )
      pick(e.clientX);
    stop();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    delete e.currentTarget.dataset.pointer;
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      PageUp: 4,
      PageDown: -4,
    };
    if (step[e.key]) select(cur + step[e.key]);
    else if (e.key === "Home") select(first);
    else if (e.key === "End") select(last);
    else return;
    e.preventDefault();
  };

  const W = width;
  const cw = (W - PAD * 2) / Math.max(1, n);
  const vmax = Math.max(1, ...weeks.map(total));
  const top: number[][] = [];
  const bot: number[][] = [];
  const sheenB: number[][] = [];
  for (let i = -1; i <= n; i++) {
    const w = weeks[clamp(i, 0, n - 1)];
    let t = w ? 7 + (90 * total(w)) / vmax : 7;
    if (i < 0 || i >= n) t = 7 + (t - 7) * 0.8;
    const x = PAD + (i + 0.5) * cw;
    const cy = MID + 5.5 * Math.sin(i * 0.72 + 0.5);
    top.push([x, cy - t * 0.54]);
    bot.push([x, cy + t * 0.46]);
    sheenB.push([x, cy - t * 0.54 + Math.max(2.5, t * 0.34)]);
  }
  const p = (a: number[]) => `${f1(a[0])} ${f1(a[1])}`;
  const topD = `M${p(top[0])}${curve(top)}`;
  const botD = `M${p(bot[0])}${curve(bot)}`;
  const band = `${topD}L${p(bot[bot.length - 1])}${curve(bot.slice().reverse())}Z`;
  const sheen = `${topD}L${p(sheenB[sheenB.length - 1])}${curve(sheenB.slice().reverse())}Z`;
  // today sits on the centre of this week, so the line, the week dot and the thumb share one x
  const tx = f1(PAD + (-first + 0.5) * cw);
  const selX = f1((cur - first) * cw);
  const move = { transform: `translateX(${selX}px)` };
  const u = (s: string) => `url(#${id}${s})`;

  const months: { x: number; text: string }[] = [];
  let lastMonth = "";
  let lastX = -99;
  weeks.forEach((w, i) => {
    const m = month(w.start);
    if (m === lastMonth) return;
    lastMonth = m;
    const x = Math.max(PAD + i * cw + 3, 12, lastX + 34);
    if (x < W - 26) {
      months.push({ x: f1(x), text: m });
      lastX = x;
    }
  });
  const hatch = (pid: string, cls: string) => (
    <pattern
      id={pid}
      patternUnits="userSpaceOnUse"
      width={8}
      height={8}
      patternTransform="rotate(-45)"
    >
      <rect className={`${cls}-base`} width={8} height={8} />
      <rect className={`${cls}-line`} width={3} height={8} />
      {reduced ? null : (
        <animateTransform
          attributeName="patternTransform"
          type="translate"
          additive="sum"
          from="0 0"
          to="8 0"
          dur="3.2s"
          repeatCount="indefinite"
        />
      )}
    </pattern>
  );
  const chosen = weeks.find(w => w.offset === cur);

  return (
    <div
      ref={wrap}
      className={`tf-money-river${scrubbing ? " is-scrubbing" : ""}`}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={first}
      aria-valuemax={last}
      aria-valuenow={cur}
      aria-valuetext={chosen?.spoken}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={stop}
      onKeyDown={onKeyDown}
      onBlur={e => delete e.currentTarget.dataset.pointer}
    >
      <svg
        className="tf-money-river-svg"
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient id={`${id}g`} x1={0} y1={0} x2={0} y2={1}>
            <stop offset="0" className="tf-money-river-g1" />
            <stop offset="1" className="tf-money-river-g2" />
          </linearGradient>
          <filter id={`${id}b`} x="-10%" y="-60%" width="120%" height="220%">
            <feGaussianBlur stdDeviation={11} />
          </filter>
          {hatch(`${id}h`, "tf-money-river-hatch")}
          {hatch(`${id}hs`, "tf-money-river-hatchsel")}
          <clipPath id={`${id}p`}>
            <rect x={-50} y={0} width={tx + 50} height={H} />
          </clipPath>
          <clipPath id={`${id}f`}>
            <rect x={tx} y={0} width={W - tx + 50} height={H} />
          </clipPath>
          <clipPath id={`${id}s`}>
            <rect
              className="tf-money-river-move"
              style={move}
              x={PAD + 1.5}
              y={0}
              width={f1(cw - 3)}
              height={H}
            />
          </clipPath>
          <clipPath id={`${id}d`}>
            <path d={band} />
          </clipPath>
        </defs>
        <rect
          className="tf-money-river-col tf-money-river-move"
          style={move}
          x={PAD + 1.5}
          y={20}
          width={f1(cw - 3)}
          height={AXIS - 12}
          rx={9}
        />
        <g className="tf-money-river-today">
          <line x1={tx} y1={19} x2={tx} y2={AXIS - 6} />
          <text x={tx} y={12} textAnchor="middle">
            Today
          </text>
        </g>
        <g className={`tf-money-river-flow${entered ? " is-in" : ""}`}>
          <path d={band} className="tf-money-river-glow" filter={u("b")} />
          <g clipPath={u("p")}>
            <path d={band} fill={u("g")} />
            <path d={sheen} className="tf-money-river-sheen" />
            <path d={topD} className="tf-money-river-rim" />
          </g>
          <g clipPath={u("f")}>
            <path d={band} fill={u("h")} />
            <path d={topD} className="tf-money-river-edge" />
            <path d={botD} className="tf-money-river-edge" />
          </g>
          <g clipPath={u("s")}>
            <g clipPath={u("p")}>
              <path d={band} className="tf-money-river-sel" />
            </g>
            <g clipPath={u("f")}>
              <path d={band} fill={u("hs")} />
            </g>
          </g>
          <g clipPath={u("d")}>
            <rect
              className="tf-money-river-selbox tf-money-river-move"
              style={move}
              x={PAD + 1.5}
              y={0}
              width={f1(cw - 3)}
              height={H}
            />
          </g>
        </g>
        <g className="tf-money-river-axis">
          {weeks.map((w, i) => (
            <circle
              key={w.offset}
              cx={f1(PAD + (i + 0.5) * cw)}
              cy={AXIS}
              r={1.6}
              className={w.offset > 0 ? "is-ahead" : undefined}
            />
          ))}
          {months.map(m => (
            <text key={`${m.text}${m.x}`} x={m.x} y={AXIS + 21}>
              {m.text}
            </text>
          ))}
        </g>
        <g className="tf-money-river-move" style={move}>
          <circle
            className="tf-money-river-thumb-ring"
            cx={f1(PAD + cw / 2)}
            cy={AXIS}
            r={9}
          />
          <circle
            className="tf-money-river-thumb"
            cx={f1(PAD + cw / 2)}
            cy={AXIS}
            r={6}
          />
        </g>
      </svg>
    </div>
  );
}
