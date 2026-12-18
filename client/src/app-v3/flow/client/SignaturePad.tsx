import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  forwardRef,
} from "react";
import { Button } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";

type Point = [number, number];

/**
 * What the pad holds: strokes as 0-1 points (so they survive a resize), or the typed name, and the
 * pad's width over its height when they were drawn, so the stored copy keeps the drawing's shape.
 */
export interface Ink {
  strokes: Point[][];
  typed: boolean;
  aspect?: number;
}
export const NO_INK: Ink = { strokes: [], typed: false };

/** Enough to count as a signature: the typed name, or a few points drawn. */
export function hasInk(ink: Ink): boolean {
  if (ink.typed) return true;
  return ink.strokes.reduce((n, s) => n + s.length, 0) >= 6;
}

const FACE =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

function draw(
  g: CanvasRenderingContext2D,
  ink: Ink,
  name: string,
  w: number,
  h: number,
  colour: string
) {
  g.clearRect(0, 0, w, h);
  g.strokeStyle = colour;
  g.fillStyle = colour;
  g.lineWidth = 2.4;
  g.lineCap = "round";
  g.lineJoin = "round";
  if (ink.typed) {
    // the system face in a light italic: the same on every platform, never a novelty script
    let size = 34;
    g.font = `italic 300 ${size}px ${FACE}`;
    while (size > 18 && g.measureText(name).width > w - 72) {
      size -= 2;
      g.font = `italic 300 ${size}px ${FACE}`;
    }
    g.textBaseline = "alphabetic";
    g.fillText(name, 46, h * 0.7 - 8);
  }
  for (const pts of ink.strokes) {
    if (!pts.length) continue;
    g.beginPath();
    if (pts.length === 1) {
      g.arc(pts[0][0] * w, pts[0][1] * h, 1.3, 0, Math.PI * 2);
      g.fill();
      continue;
    }
    g.moveTo(pts[0][0] * w, pts[0][1] * h);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = ((pts[i][0] + pts[i + 1][0]) / 2) * w;
      const my = ((pts[i][1] + pts[i + 1][1]) / 2) * h;
      g.quadraticCurveTo(pts[i][0] * w, pts[i][1] * h, mx, my);
    }
    g.lineTo(pts[pts.length - 1][0] * w, pts[pts.length - 1][1] * h);
    g.stroke();
  }
}

/** The stored signature's size: 600 wide, as tall as the pad's shape asks (within 120 to 360). */
export function signatureSize(ink: Ink): { w: number; h: number } {
  const aspect =
    ink.aspect && Number.isFinite(ink.aspect) && ink.aspect > 0
      ? ink.aspect
      : 600 / 180;
  return { w: 600, h: Math.max(120, Math.min(360, Math.round(600 / aspect))) };
}

/**
 * The signature as it is stored: dark ink on white, 600 wide and the pad's own shape, whatever the
 * wallpaper, so the signed record reads the same for the artist on any screen, is not stretched,
 * and stays small enough to save.
 */
export function signaturePng(ink: Ink, name: string): string | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  const size = signatureSize(ink);
  c.width = size.w;
  c.height = size.h;
  const g = c.getContext("2d");
  if (!g) return null;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, c.width, c.height);
  const layer = document.createElement("canvas");
  layer.width = c.width;
  layer.height = c.height;
  const lg = layer.getContext("2d");
  if (!lg) return null;
  draw(lg, ink, name, c.width, c.height, "#1b1a2e");
  g.drawImage(layer, 0, 0);
  try {
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

export interface SignaturePadHandle {
  focus: () => void;
}

export interface SignaturePadProps {
  ink: Ink;
  onChange: (ink: Ink) => void;
  /** The name written by "Use my name". */
  name: string;
  disabled?: boolean;
  /** One line under the pad: what this signature signs. */
  note?: string;
  className?: string;
}

/**
 * One signature: drawn with a finger or mouse, or the client's name typed in (Enter or Space on the
 * pad does the same, Delete clears it). The ink is the wallpaper's own ink colour on screen.
 */
export const SignaturePad = forwardRef<SignaturePadHandle, SignaturePadProps>(
  function SignaturePad(
    { ink, onChange, name, disabled, note, className },
    ref
  ) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const current = useRef<Point[] | null>(null);
    const latest = useRef(ink);
    latest.current = ink;
    const [size, setSize] = useState({ w: 0, h: 0 });
    useImperativeHandle(ref, () => ({ focus: () => canvas.current?.focus() }));

    const paint = useCallback(() => {
      const el = canvas.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (!r.width) return;
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      if (el.width !== Math.round(r.width * dpr)) {
        el.width = Math.round(r.width * dpr);
        el.height = Math.round(r.height * dpr);
      }
      const g = el.getContext("2d");
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const colour =
        getComputedStyle(el).getPropertyValue("--ink").trim() || "currentColor";
      draw(g, latest.current, name, r.width, r.height, colour);
    }, [name]);

    useEffect(() => {
      paint();
    }, [ink, paint, size]);
    useEffect(() => {
      const el = canvas.current;
      if (!el || typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(([e]) =>
        setSize({ w: e.contentRect.width, h: e.contentRect.height })
      );
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    const point = (e: { clientX: number; clientY: number }): Point => {
      const r = canvas.current!.getBoundingClientRect();
      return [
        Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1))),
        Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 1))),
      ];
    };
    const has = hasInk(ink);

    return (
      <div className={cx("tf-mb-sign", className)}>
        <div className="tf-line tf-line--between">
          <span className="tf-mb-strong" id="tf-mb-sign-title">
            Your signature
          </span>
          <span className="tf-mb-sign-tools">
            <Button
              kind="quiet"
              small
              disabled={disabled}
              onClick={() => onChange({ strokes: [], typed: true })}
            >
              Use my name
            </Button>
            <Button
              kind="quiet"
              small
              disabled={disabled || !has}
              onClick={() => onChange(NO_INK)}
            >
              Clear
            </Button>
          </span>
        </div>
        <div
          className={cx(
            "tf-mb-pad",
            has && "has-ink",
            ink.typed && "is-typed",
            disabled && "is-disabled"
          )}
        >
          <canvas
            ref={canvas}
            tabIndex={disabled ? -1 : 0}
            role="img"
            aria-label={
              has
                ? ink.typed
                  ? `Signed with your name, ${name}. Press Delete to clear.`
                  : "Signature drawn. Press Delete to clear."
                : "Signature pad. Draw your signature with a finger or mouse, or press Enter to sign with your name."
            }
            className="tf-mb-pad-canvas"
            onPointerDown={e => {
              if (disabled || (e.button != null && e.button > 0)) return;
              e.preventDefault();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* an older browser draws without capture */
              }
              const stroke: Point[] = [point(e)];
              current.current = stroke;
              const base = latest.current.typed ? [] : latest.current.strokes;
              const r = canvas.current!.getBoundingClientRect();
              onChange({
                strokes: [...base, stroke],
                typed: false,
                aspect: r.height ? r.width / r.height : undefined,
              });
            }}
            onPointerMove={e => {
              const stroke = current.current;
              if (!stroke || disabled) return;
              e.preventDefault();
              const p = point(e);
              const q = stroke[stroke.length - 1];
              const r = canvas.current!.getBoundingClientRect();
              if (
                Math.abs(p[0] - q[0]) * r.width +
                  Math.abs(p[1] - q[1]) * r.height <
                1.5
              )
                return;
              stroke.push(p);
              onChange({
                ...latest.current,
                strokes: [...latest.current.strokes],
              });
            }}
            onPointerUp={() => {
              current.current = null;
            }}
            onPointerCancel={() => {
              current.current = null;
            }}
            onKeyDown={e => {
              if (disabled) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onChange({ strokes: [], typed: true });
              } else if (e.key === "Backspace" || e.key === "Delete") {
                e.preventDefault();
                onChange(NO_INK);
              }
            }}
          />
          {!has ? (
            <span className="tf-mb-pad-hint" aria-hidden="true">
              Sign here
            </span>
          ) : null}
          <i className="tf-mb-pad-line" aria-hidden="true" />
          <span className="tf-mb-pad-x" aria-hidden="true">
            <Icon name="close" size={14} />
          </span>
        </div>
        {note ? <p className="tf-cap">{note}</p> : null}
      </div>
    );
  }
);
