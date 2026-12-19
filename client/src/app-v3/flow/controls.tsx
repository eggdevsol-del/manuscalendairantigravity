import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { Link } from "wouter";
import { cx } from "./cx";
import { Icon, type IconName } from "./icons";

export type Tone = "paid" | "waiting" | "attention";

/* ---------------------------------------------------------------- card */
interface CardOwnProps {
  tight?: boolean;
  /** No padding, clipped corners: for photos and lists that run edge to edge. */
  flush?: boolean;
  strong?: boolean;
  className?: string;
  children?: ReactNode;
}
export type CardProps =
  | (CardOwnProps &
      Omit<HTMLAttributes<HTMLDivElement>, "onClick"> & {
        onClick?: undefined;
        href?: undefined;
      })
  | (CardOwnProps &
      Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
        onClick: ButtonHTMLAttributes<HTMLButtonElement>["onClick"];
        href?: undefined;
      })
  | (CardOwnProps & {
      href: string;
      onClick?: undefined;
      "aria-label"?: string;
    });

/** A frosted card (a soft white surface on White). With onClick it is a button, with href a link. */
export function Card(props: CardProps) {
  const { tight, flush, strong, className, children, ...rest } = props;
  const classes = cx(
    "tf-card",
    tight && "tf-card--tight",
    flush && "tf-card--flush",
    strong && "tf-card--strong",
    className
  );
  if (typeof props.href === "string") {
    return (
      <Link
        href={props.href}
        className={classes}
        aria-label={props["aria-label"]}
      >
        {children}
      </Link>
    );
  }
  if (props.onClick) {
    return (
      <button
        type="button"
        {...(rest as ButtonHTMLAttributes<HTMLButtonElement>)}
        className={classes}
      >
        {children}
      </button>
    );
  }
  return (
    <div {...(rest as HTMLAttributes<HTMLDivElement>)} className={classes}>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------- buttons */
export interface ButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type"
> {
  /** primary: the accent, one per view. white: the solid inverse. quiet: words only. Default: glass. */
  kind?: "primary" | "white" | "quiet";
  /** 56 px tall and full width: the main action of a screen or sheet. */
  big?: boolean;
  small?: boolean;
  block?: boolean;
  icon?: IconName;
  /** Renders a link to this path in place of a button. */
  href?: string;
  type?: "button" | "submit";
}

export function Button({
  kind,
  big,
  small,
  block,
  icon,
  href,
  type = "button",
  className,
  children,
  ...rest
}: ButtonProps) {
  const classes = cx(
    "tf-btn",
    kind && `tf-btn--${kind}`,
    big && "tf-btn--big",
    small && "tf-btn--small",
    block && "tf-btn--block",
    className
  );
  const content = (
    <>
      {icon ? <Icon name={icon} size={small ? 18 : 20} /> : null}
      {children}
    </>
  );
  if (href && !rest.disabled) {
    return (
      <Link href={href} className={classes} aria-label={rest["aria-label"]}>
        {content}
      </Link>
    );
  }
  return (
    <button type={type} {...rest} className={classes}>
      {content}
    </button>
  );
}

export interface IconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "children" | "aria-label"
> {
  icon: IconName | ReactNode;
  /** The accessible name: an icon button has no visible words. */
  label: string;
  glass?: boolean;
  /** A count in the corner; it is added to the accessible name as "3 new". */
  badge?: number;
  size?: number;
  href?: string;
}

export function IconButton({
  icon,
  label,
  glass,
  badge,
  size = 22,
  href,
  className,
  ...rest
}: IconButtonProps) {
  const classes = cx("tf-iconbtn", glass && "tf-iconbtn--glass", className);
  const name = badge ? `${label}, ${badge} new` : label;
  const content = (
    <>
      {typeof icon === "string" ? (
        <Icon name={icon as IconName} size={size} />
      ) : (
        icon
      )}
      {badge ? (
        <span className="tf-badge" aria-hidden="true">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </>
  );
  if (href) {
    return (
      <Link href={href} className={classes} aria-label={name}>
        {content}
      </Link>
    );
  }
  return (
    <button type="button" {...rest} className={classes} aria-label={name}>
      {content}
    </button>
  );
}

/* ---------------------------------------------------------------- chips */
export interface ChipProps {
  children: ReactNode;
  /** Chosen. On a button this is aria-pressed. */
  on?: boolean;
  /** With onClick the chip is a 44 px button; without, a quiet fact. */
  onClick?: () => void;
  icon?: IconName;
  /** A second, smaller line (a time under a date). Buttons only. */
  sub?: ReactNode;
  /** A status dot before the words. */
  tone?: Tone;
  disabled?: boolean;
  className?: string;
  /** What a screen reader says, when the words alone are not enough ("Mon 21 Dec, 9:00 am"). Buttons only. */
  label?: string;
}

export function Chip({
  children,
  on = false,
  onClick,
  icon,
  sub,
  tone,
  disabled,
  className,
  label,
}: ChipProps) {
  const lead = (
    <>
      {icon ? <Icon name={icon} size={16} /> : null}
      {tone ? (
        <i className={`tf-dot tf-dot--${tone}`} aria-hidden="true" />
      ) : null}
    </>
  );
  if (!onClick) {
    return (
      <span className={cx("tf-chip tf-chip--fact", on && "is-on", className)}>
        {lead}
        {children}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cx("tf-chip", sub != null && "tf-chip--two", className)}
      aria-pressed={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {lead}
      {sub != null ? (
        <>
          <span>{children}</span>
          <small>{sub}</small>
        </>
      ) : (
        children
      )}
    </button>
  );
}

export interface ChipOption<T extends string | number> {
  value: T;
  label: ReactNode;
  sub?: ReactNode;
  icon?: IconName;
  disabled?: boolean;
}

interface ChipsBase<T extends string | number> {
  options: ReadonlyArray<T | ChipOption<T>>;
  /** Names the group for screen readers. */
  label: string;
  /** One row that scrolls sideways instead of wrapping. */
  scroll?: boolean;
  className?: string;
}
export type ChipsProps<T extends string | number> =
  | (ChipsBase<T> & {
      multi?: false;
      value: T | null;
      onChange: (value: T | null) => void;
      /** Tapping the chosen chip clears it. */
      allowNone?: boolean;
    })
  | (ChipsBase<T> & {
      multi: true;
      values: readonly T[];
      onChange: (values: T[]) => void;
    });

/** A group of pressed buttons: pick one, or with `multi` any number. Controlled. */
export function Chips<T extends string | number>(props: ChipsProps<T>) {
  const { options, label, scroll, className } = props;
  const isOn = (value: T) =>
    props.multi ? props.values.includes(value) : props.value === value;
  const pick = (value: T) => {
    if (props.multi) {
      props.onChange(
        props.values.includes(value)
          ? props.values.filter(v => v !== value)
          : [...props.values, value]
      );
    } else if (props.value !== value) {
      props.onChange(value);
    } else if (props.allowNone) {
      props.onChange(null);
    }
  };
  return (
    <div
      role="group"
      aria-label={label}
      className={cx("tf-chips", scroll && "tf-chips--scroll", className)}
    >
      {options.map(raw => {
        const option: ChipOption<T> =
          typeof raw === "object" ? raw : { value: raw, label: String(raw) };
        return (
          <Chip
            key={String(option.value)}
            on={isOn(option.value)}
            sub={option.sub}
            icon={option.icon}
            disabled={option.disabled}
            onClick={() => pick(option.value)}
          >
            {option.label}
          </Chip>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- switch, tick box, stepper */
export interface ToggleProps {
  checked: boolean;
  /** The accessible name, unless `labelledBy` points at visible words. */
  label?: string;
  labelledBy?: string;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}

/** An iOS switch. Controlled. */
export function Toggle({
  checked,
  label,
  labelledBy,
  onChange,
  disabled,
  className,
}: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={labelledBy}
      disabled={disabled}
      className={cx("tf-switch", className)}
      onClick={() => onChange(!checked)}
    />
  );
}

export type CheckProps = ToggleProps;

/** A tick box. Controlled. */
export function Check({
  checked,
  label,
  labelledBy,
  onChange,
  disabled,
  className,
}: CheckProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={labelledBy}
      disabled={disabled}
      className={cx("tf-check", className)}
      onClick={() => onChange(!checked)}
    >
      <span className="tf-check-box" aria-hidden="true">
        <Icon name="check" size={18} />
      </span>
    </button>
  );
}

export interface StepperProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** What is being counted, lower case: "sittings". Used in the button names. */
  label: string;
  format?: (value: number) => string;
  onChange: (value: number) => void;
  disabled?: boolean;
  className?: string;
}

export function Stepper({
  value,
  min = 1,
  max = 52,
  step = 1,
  label,
  format = String,
  onChange,
  disabled,
  className,
}: StepperProps) {
  const go = (delta: number) => {
    const next = Math.min(max, Math.max(min, value + delta));
    if (next !== value) onChange(next);
  };
  return (
    <div
      role="group"
      aria-label={label}
      className={cx("tf-stepper", className)}
    >
      <button
        type="button"
        aria-label={`Fewer ${label}`}
        disabled={disabled || value <= min}
        onClick={() => go(-step)}
      >
        <Icon name="minus" size={18} />
      </button>
      <output aria-live="polite">{format(value)}</output>
      <button
        type="button"
        aria-label={`More ${label}`}
        disabled={disabled || value >= max}
        onClick={() => go(step)}
      >
        <Icon name="plus" size={18} />
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- text field */
type NativeInput = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "className" | "id"
>;
type NativeTextarea = Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "value" | "onChange" | "className" | "id"
>;
interface TextFieldBase {
  label: string;
  /** Keep the label for screen readers only (a search box with a clear placeholder). */
  hideLabel?: boolean;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  /** Short text on the right of the label, such as "12 of 280". */
  counter?: ReactNode;
  /** good and bad colour the hint and counter; bad also marks the input invalid. */
  tone?: "good" | "bad";
  onEnter?: (value: string) => void;
  className?: string;
}
export type TextFieldProps =
  | (TextFieldBase & NativeInput & { multiline?: false })
  | (TextFieldBase & NativeTextarea & { multiline: true });

/** A labelled input or text area. Controlled. */
export function TextField(props: TextFieldProps) {
  const {
    label,
    hideLabel,
    value,
    onChange,
    hint,
    counter,
    tone,
    onEnter,
    className,
    multiline,
    ...native
  } = props;
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const shared = {
    id,
    value,
    "aria-describedby": hintId,
    "aria-invalid": tone === "bad" ? true : undefined,
  };
  return (
    <div className={cx("tf-field", className)}>
      <label htmlFor={id} className={cx("tf-label", hideLabel && "tf-sr")}>
        <span>{label}</span>
        {counter != null && !hideLabel ? (
          <span className={tone ? `tf-hint--${tone}` : undefined}>
            {counter}
          </span>
        ) : null}
      </label>
      {multiline ? (
        <textarea
          rows={3}
          {...(native as NativeTextarea)}
          {...shared}
          className="tf-textarea"
          onChange={e => onChange(e.target.value)}
        />
      ) : (
        <input
          type="text"
          autoComplete="off"
          {...(native as NativeInput)}
          {...shared}
          className="tf-input"
          onChange={e => onChange(e.target.value)}
          onKeyDown={e => {
            (native as NativeInput).onKeyDown?.(e);
            if (e.key === "Enter" && onEnter) {
              e.preventDefault();
              onEnter(e.currentTarget.value);
            }
          }}
        />
      )}
      {hint ? (
        <span id={hintId} className={cx("tf-hint", tone && `tf-hint--${tone}`)}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------- labels and status */
export interface SectionLabelProps {
  children: ReactNode;
  /** A short value on the right, such as "3 new". */
  trail?: ReactNode;
  as?: "h2" | "h3" | "p";
  id?: string;
  className?: string;
}

/** The small capitals label above a section, with an optional value on the right. */
export function SectionLabel({
  children,
  trail,
  as: Tag = "h2",
  id,
  className,
}: SectionLabelProps) {
  return (
    <div className={cx("tf-section-head", className)}>
      <Tag className="tf-over" id={id}>
        {children}
      </Tag>
      {trail != null ? <span>{trail}</span> : null}
    </div>
  );
}

/** A status dot. Colour is never the only signal: always put words beside it (StatusLine, StatusChip). */
export function StatusDot({
  tone,
  ring,
  className,
}: {
  tone?: Tone | "accent";
  /** Hollow: something not started yet. */
  ring?: boolean;
  className?: string;
}) {
  return (
    <i
      aria-hidden="true"
      className={cx(
        "tf-dot",
        tone && `tf-dot--${tone}`,
        ring && "tf-dot--ring",
        className
      )}
    />
  );
}

export interface StatusProps {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}

/** A dot with its words, inline: "Deposit paid". */
export function StatusLine({ tone, children, className }: StatusProps) {
  return (
    <span className={cx("tf-status-line", className)}>
      <StatusDot tone={tone} />
      {children}
    </span>
  );
}

/** The same status as a quiet chip. */
export function StatusChip({ tone, children, className }: StatusProps) {
  return (
    <span className={cx("tf-chip tf-chip--fact", className)}>
      <StatusDot tone={tone} />
      {children}
    </span>
  );
}

/* ---------------------------------------------------------------- the tracker */
export interface StepsProps {
  labels: readonly string[];
  /** Index of the step being waited on. labels.length means every step is done. */
  current: number;
  /** A caption under each label (a date or an amount). */
  subs?: ReadonlyArray<string | null | undefined>;
  /** Index of a step that has just been reached: it pops once. */
  fresh?: number;
  /** Names the tracker for screen readers. */
  label?: string;
  className?: string;
}

/** The one tracker everywhere: 20 px nodes, a tick when done, a halo on the current step only. */
export function Steps({
  labels,
  current,
  subs = [],
  fresh,
  label = "Progress",
  className,
}: StepsProps) {
  return (
    <ol
      aria-label={label}
      className={cx(
        "tf-steps",
        current >= labels.length && "is-complete",
        className
      )}
    >
      {labels.map((text, i) => {
        const done = i < current;
        const now = i === current;
        return (
          <li
            key={text}
            aria-current={now ? "step" : undefined}
            className={cx(
              "tf-step",
              done && "is-done",
              now && "is-current",
              fresh === i && "is-fresh"
            )}
          >
            <i aria-hidden="true">
              {done ? <Icon name="check" size={13} /> : null}
            </i>
            <span>{text}</span>
            {subs[i] ? <small>{subs[i]}</small> : null}
            <span className="tf-sr">
              {done ? ", done" : now ? ", now" : ", to come"}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* ---------------------------------------------------------------- rows and money lines */
export interface RowProps {
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  trail?: ReactNode;
  chevron?: boolean;
  onClick?: () => void;
  href?: string;
  /** Accessible name when the visible words are not enough. */
  label?: string;
  className?: string;
}

export function Row({
  lead,
  title,
  sub,
  trail,
  chevron,
  onClick,
  href,
  label,
  className,
}: RowProps) {
  const classes = cx("tf-row", className);
  const content = (
    <>
      {lead}
      <span className="tf-row-main">
        <span className="tf-row-title">{title}</span>
        {sub != null ? <span className="tf-row-sub">{sub}</span> : null}
      </span>
      {trail != null || chevron ? (
        <span className="tf-row-trail">
          {trail}
          {chevron ? <Icon name="forward" size={18} /> : null}
        </span>
      ) : null}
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

/** One money line: a label on the left, its value on the right. */
export function KV({
  label,
  value,
  total,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  total?: boolean;
  className?: string;
}) {
  return (
    <div className={cx("tf-kv", total && "tf-kv--total", className)}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

/* ---------------------------------------------------------------- notification preview, copy */
/** How a notification will look on the client's lock screen. A preview, not a live notification. */
export function Notif({
  title,
  body,
  time = "now",
  enter,
  style,
  className,
}: {
  title: string;
  body: ReactNode;
  time?: string;
  /** Slide in once on mount. */
  enter?: boolean;
  style?: CSSProperties;
  className?: string;
}) {
  return (
    <div className={cx("tf-notif", enter && "is-in", className)} style={style}>
      <span className="tf-notif-icon" aria-hidden="true">
        T
      </span>
      <div className="tf-notif-main">
        <div className="tf-notif-head">
          <span className="tf-clip">{title}</span>
          <time>{time}</time>
        </div>
        <div className="tf-notif-body">{body}</div>
      </div>
    </div>
  );
}

/** Copies text inside the tap and says "Copied" only once the clipboard has taken it. */
export function CopyButton({
  children,
  text,
  big,
  className,
}: {
  children: ReactNode;
  text: string | (() => string);
  big?: boolean;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  const settle = (next: "copied" | "failed") => {
    setState(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1800);
  };
  const copy = () => {
    const value = typeof text === "function" ? text() : text;
    try {
      navigator.clipboard.writeText(value).then(
        () => settle("copied"),
        () => settle("failed")
      );
    } catch {
      settle("failed");
    }
  };
  return (
    <Button small={!big} icon="copy" className={className} onClick={copy}>
      <span aria-live="polite">
        {state === "copied"
          ? "Copied"
          : state === "failed"
            ? "Could not copy"
            : children}
      </span>
    </Button>
  );
}
