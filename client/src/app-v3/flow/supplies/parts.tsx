import { Icon } from "../icons";
import { Photo } from "../Photo";
import { cx } from "../cx";

/** A product's photo on a square tile, or a calm box where the supplier has none. Decorative: the name is beside it. */
export function ItemArt({
  imageUrl,
  size,
  fill,
  className,
}: {
  imageUrl?: string | null;
  size: number;
  /** Fill the box it sits in (a shelf tile), at `size` only for the placeholder's icon. */
  fill?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cx("tf-sup-art", fill && "tf-sup-art--fill", className)}
      style={fill ? undefined : { width: size, height: size }}
      aria-hidden="true"
    >
      {imageUrl ? (
        <Photo
          src={imageUrl}
          alt=""
          ratio="1 / 1"
          radius={fill ? 16 : size * 0.28}
        />
      ) : (
        <Icon name="box" size={Math.round(size * 0.42)} />
      )}
    </span>
  );
}

/** A dash where there is nothing to cost yet, in place of "A$0.00". */
export function Dash() {
  return (
    <span className="tf-sup-dash">
      <span aria-hidden="true">–</span>
      <span className="tf-sr">Nothing yet</span>
    </span>
  );
}

/** How far the order is from the supplier's own free-delivery rate. Shown only where they have one. */
export function DeliveryBar({
  text,
  share,
  free,
  empty,
}: {
  text: string;
  share: number;
  free: boolean;
  empty: boolean;
}) {
  return (
    <div
      className={cx("tf-sup-delivery", free && "is-free", empty && "is-empty")}
      role="img"
      aria-label={text}
    >
      <div className="tf-sup-delivery-text" aria-hidden="true">
        <Icon name="truck" size={18} />
        <span>{text}</span>
      </div>
      <div className="tf-sup-delivery-track" aria-hidden="true">
        <i style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }} />
      </div>
    </div>
  );
}

/** Loading, or a failed load with Try again, in the screen's own words. Nothing when the data is in. */
export function LoadState({
  loading,
  error,
  what,
  onRetry,
}: {
  loading: boolean;
  error: unknown;
  /** What is loading: "your orders". */
  what: string;
  onRetry: () => void;
}) {
  if (error)
    return (
      <div className="tf-sup-note tf-card tf-card--tight" role="alert">
        <p className="tf-sub">{`${what.charAt(0).toUpperCase()}${what.slice(1)} could not be loaded.`}</p>
        <button
          type="button"
          className="tf-btn tf-btn--small"
          onClick={onRetry}
        >
          Try again
        </button>
      </div>
    );
  if (loading)
    return (
      <p className="tf-sup-status" role="status">
        Loading {what}
      </p>
    );
  return null;
}
