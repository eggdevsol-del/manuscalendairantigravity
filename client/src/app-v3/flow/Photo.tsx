import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "wouter";
import { cx } from "./cx";
import { Icon } from "./icons";

/** The src to show, or null once it has failed to load, so a broken image never shows its icon. */
function useLoadable(src?: string | null) {
  const [failed, setFailed] = useState<string | null>(null);
  const live = src && failed !== src ? src : null;
  return { live, onError: () => live && setFailed(live) };
}

export interface PhotoProps {
  src?: string | null;
  /** Say what the photo shows. Leave empty only when words beside it already do. */
  alt: string;
  /** CSS aspect ratio: "4 / 5". The box is fixed, so nothing jumps when the photo arrives. */
  ratio?: string;
  /** Fade the lower half into the sheet colour, for words laid over it. */
  tint?: boolean;
  /** Load at once (the first photo on a screen). Others load as they come into view. */
  eager?: boolean;
  radius?: number;
  /** CSS object-position, when the subject is off-centre. */
  pos?: string;
  className?: string;
}

/** A photo in a fixed-aspect box. A missing or broken photo leaves a calm placeholder. */
export function Photo({
  src,
  alt,
  ratio = "4 / 5",
  tint,
  eager,
  radius,
  pos,
  className,
}: PhotoProps) {
  const { live, onError } = useLoadable(src);
  return (
    <div
      className={cx("tf-photo", tint && "tf-photo--tint", className)}
      style={
        {
          "--ratio": ratio,
          borderRadius: radius != null ? `${radius}px` : undefined,
        } as CSSProperties
      }
    >
      {live ? (
        <img
          src={live}
          alt={alt}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          style={{ objectPosition: pos }}
          onError={onError}
        />
      ) : (
        <span
          className="tf-photo-empty"
          role={alt ? "img" : undefined}
          aria-label={alt || undefined}
        >
          <Icon name="image" size={24} />
        </span>
      )}
    </div>
  );
}

export interface PostcardProps {
  src?: string | null;
  /** With no photo: the colour of the card (0 to 359). */
  hue?: number;
  /** With no photo: the client's own words, shown as the picture. */
  idea?: string;
  name: string;
  sub?: ReactNode;
  /** Small plates in the top corners: "New", "2 h ago". */
  tag?: ReactNode;
  tagRight?: ReactNode;
  mini?: boolean;
  wide?: boolean;
  /** An expired request: the photo is greyed. Say so in sub or tag as well. */
  lapsed?: boolean;
  pos?: string;
  onClick?: () => void;
  href?: string;
  /** Accessible name. Defaults to the name and sub. */
  label?: string;
  className?: string;
}

/** A request as a postcard: the reference photo (or the idea itself) with a caption plate. */
export function Postcard({
  src,
  hue = 260,
  idea,
  name,
  sub,
  tag,
  tagRight,
  mini,
  wide,
  lapsed,
  pos,
  onClick,
  href,
  label,
  className,
}: PostcardProps) {
  const { live, onError } = useLoadable(src);
  const classes = cx(
    "tf-postcard",
    mini && "tf-postcard--mini",
    wide && "tf-postcard--wide",
    lapsed && "is-lapsed",
    className
  );
  const content = (
    <>
      {live ? (
        <img
          src={live}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          style={{ objectPosition: pos }}
          onError={onError}
        />
      ) : (
        <span
          className="tf-postcard-empty"
          style={{ "--hue": hue } as CSSProperties}
        >
          {idea ? <span className="tf-postcard-idea">{idea}</span> : null}
        </span>
      )}
      {tag != null || tagRight != null ? (
        <span className="tf-postcard-stamp">
          {tag != null ? (
            <span className="tf-postcard-tag">{tag}</span>
          ) : (
            <span />
          )}
          {tagRight != null ? (
            <span className="tf-postcard-tag">{tagRight}</span>
          ) : null}
        </span>
      ) : null}
      <span className="tf-postcard-cap">
        <span className="tf-postcard-name tf-clip">{name}</span>
        {sub != null ? <span className="tf-postcard-sub">{sub}</span> : null}
      </span>
    </>
  );
  if (href) {
    return (
      <Link href={href} className={classes} aria-label={label}>
        {content}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        aria-label={label}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return <div className={classes}>{content}</div>;
}

/** Calendar scale: a sitting's block is 40 px tall for each hour, and never shorter than 54 px. */
export const BLOCK_PX_PER_HOUR = 40;
export const BLOCK_MIN_PX = 54;
export const blockHeight = (minutes: number) =>
  Math.max(BLOCK_MIN_PX, Math.round((minutes / 60) * BLOCK_PX_PER_HOUR));

export type SittingState = "pending" | "confirmed" | "completed" | "no-show";
export type SittingPay = "pending_deposit" | "deposit_paid" | "fully_paid";

/** The money words for a sitting, the short form for narrow blocks, and the dot colour. */
export function sittingMoney(state: SittingState, pay: SittingPay) {
  // a no-show keeps what was paid and owes nothing more: it is marked, not chased
  if (state === "no-show")
    return { words: "No-show", brief: "No-show", tone: "attention" as const };
  if (pay === "fully_paid")
    return { words: "Paid in full", brief: "Paid", tone: "paid" as const };
  if (state === "pending" || pay === "pending_deposit")
    return {
      words: "Awaiting deposit",
      brief: "Awaiting",
      tone: "waiting" as const,
    };
  if (state === "completed")
    return { words: "Balance due", brief: "Due", tone: "waiting" as const };
  return { words: "Deposit paid", brief: "Dep.", tone: "paid" as const };
}

export interface SittingBlockProps {
  src?: string | null;
  /** With no photo: the colour of the block (0 to 359). */
  hue?: number;
  name: string;
  /** Under the name: "2 of 4, 10:00 am". */
  sub: ReactNode;
  /** The length of the sitting. Sets the height at 40 px an hour. */
  minutes: number;
  /** Override the height in px (a week view with its own scale). */
  height?: number;
  state: SittingState;
  pay: SittingPay;
  pos?: string;
  onClick?: () => void;
  /** Accessible name for the button. The money words are always added to it. */
  label?: string;
  className?: string;
}

/** A booking as its photo, sized to its length, with a caption plate and the money status in words. */
export function SittingBlock({
  src,
  hue = 260,
  name,
  sub,
  minutes,
  height,
  state,
  pay,
  pos,
  onClick,
  label,
  className,
}: SittingBlockProps) {
  const { live, onError } = useLoadable(src);
  const money = sittingMoney(state, pay);
  const classes = cx(
    "tf-block",
    state === "pending" && "is-pending",
    (state === "completed" || state === "no-show") && "is-done",
    className
  );
  const style = {
    "--h": `${height ?? blockHeight(minutes)}px`,
  } as CSSProperties;
  const content = (
    <>
      {live ? (
        <img
          src={live}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          style={{ objectPosition: pos }}
          onError={onError}
        />
      ) : (
        <span
          className="tf-block-empty"
          style={{ "--hue": hue } as CSSProperties}
        />
      )}
      <span className="tf-block-cap">
        <span className="tf-grow">
          <span className="tf-block-name tf-clip">{name}</span>
          <span className="tf-block-sub tf-clip">{sub}</span>
        </span>
        <span className="tf-block-pay">
          <i className={`tf-dot tf-dot--${money.tone}`} aria-hidden="true" />
          <span className="tf-block-words">{money.words}</span>
          <span className="tf-block-brief" aria-hidden="true">
            {money.brief}
          </span>
        </span>
      </span>
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        style={style}
        aria-label={label ? `${label}, ${money.words}` : undefined}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return (
    <div className={classes} style={style}>
      {content}
    </div>
  );
}

export interface FreeBlockProps {
  /** The main words: "$640 open, 4 h free". Wrap the part to stress in <b>. */
  children: ReactNode;
  sub?: ReactNode;
  minutes: number;
  height?: number;
  /** A short word on the right saying what a tap does: "Fill". */
  action?: string;
  onClick?: () => void;
  label?: string;
  className?: string;
}

/** Open time in the day, drawn to the same scale as a sitting, with a dashed edge. */
export function FreeBlock({
  children,
  sub,
  minutes,
  height,
  action,
  onClick,
  label,
  className,
}: FreeBlockProps) {
  const style = {
    "--h": `${height ?? blockHeight(minutes)}px`,
  } as CSSProperties;
  const content = (
    <>
      <span className="tf-grow">
        <span className="tf-clip" style={{ display: "block" }}>
          {children}
        </span>
        {sub != null ? (
          <span className="tf-cap tf-clip" style={{ display: "block" }}>
            {sub}
          </span>
        ) : null}
      </span>
      {action ? (
        <span className="tf-free-trail">
          {action}
          <Icon name="forward" size={16} />
        </span>
      ) : null}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className={cx("tf-free", className)}
        style={style}
        aria-label={label}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return (
    <div className={cx("tf-free", className)} style={style}>
      {content}
    </div>
  );
}
