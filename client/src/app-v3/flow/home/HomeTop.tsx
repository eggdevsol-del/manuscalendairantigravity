import { Fragment, useLayoutEffect, useRef, type ReactNode } from "react";
import { Link } from "wouter";
import { Button, Card, IconButton } from "../controls";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons";
import { AvatarOrb, Ring, type RingTone } from "../Ring";
import {
  plural,
  type BookedRing,
  type ChairRing,
  type WhoNext,
} from "./homeData";
import { fmtDate, longDate } from "./zoneTime";

/** What a part of Home knows about its data: still loading, failed, or there. */
export type Load = "loading" | "error" | "ready";

/** Keeps "1 h 20 m", "3:00 pm" and "sitting 2 of 4" together when a line wraps. */
export function nb(text: string): string {
  return text
    .replace(/(\d) (h|m|am|pm)\b/g, "$1\u00a0$2")
    .replace(/\b(h) (\d)/g, "$1\u00a0$2")
    .replace(/(A\$[\d,.]+) (to)\b/g, "$1\u00a0$2");
}

/* ---------------------------------------------------------------- top line */
export function HomeTopLine({
  now,
  zone,
  unread,
  name,
  avatar,
}: {
  now: number;
  /** The artist's zone: today's date is theirs, not the device's. */
  zone: string;
  unread: number;
  name?: string | null;
  avatar?: string | null;
}) {
  const [dow, ...rest] = fmtDate(now, zone).split(" ");
  return (
    <header className="tf-home-top">
      <p className="tf-home-date" aria-label={longDate(now, zone)}>
        <b>{dow}</b> {rest.join(" ")}
      </p>
      <div className="tf-home-top-side">
        <IconButton
          icon="message"
          label="Messages"
          glass
          badge={unread || undefined}
          href="/conversations"
        />
        <Link href="/settings" className="tf-home-me" aria-label="Settings">
          <AvatarOrb name={name} src={avatar} size={40} />
        </Link>
      </div>
    </header>
  );
}

/* ---------------------------------------------------------------- the figure */
/** A two-sentence caption sits on two lines instead of breaking mid-sentence. */
function captionLines(text: string): ReactNode {
  const tidy = text.replace(
    /, (Today|Tomorrow|Yesterday)\b/g,
    (_m, day: string) => `, ${day.toLowerCase()}`
  );
  const parts = tidy.split(/\. (?=[A-Z])/);
  if (parts.length < 2 || tidy.length < 40) return nb(tidy);
  return parts.map((part, i) => (
    <span className="tf-home-cap-line" key={i}>
      {nb(part)}
      {i < parts.length - 1 ? "." : ""}
    </span>
  ));
}

const FIGURE_MAX = 64;
const FIGURE_MIN = 38;

/**
 * The one big figure. It is always one line: the size steps down from 64 px until the words fit, so
 * the screen never jumps between states.
 */
export function HomeFigure({
  who,
  load,
  onRetry,
}: {
  who: WhoNext | null;
  load: Load;
  onRetry: () => void;
}) {
  const figure = useRef<HTMLHeadingElement>(null);
  const lastKind = useRef<string | null>(null);
  const text = load === "ready" && who ? who.figure : null;
  const kind = text != null && who ? who.kind : null;
  // the figure rises in when the kind of moment changes, not on every minute of a countdown
  const fresh =
    kind != null && lastKind.current != null && lastKind.current !== kind;
  useLayoutEffect(() => {
    if (kind != null) lastKind.current = kind;
  }, [kind]);
  useLayoutEffect(() => {
    const node = figure.current;
    if (!node || text == null) return;
    const fit = () => {
      let size = FIGURE_MAX;
      node.style.fontSize = `${size}px`;
      while (size > FIGURE_MIN && node.scrollWidth > node.clientWidth + 1) {
        size -= 2;
        node.style.fontSize = `${size}px`;
      }
    };
    fit();
    if (typeof ResizeObserver !== "function" || !node.parentElement) return;
    const watch = new ResizeObserver(fit);
    watch.observe(node.parentElement);
    return () => watch.disconnect();
  }, [text]);

  if (load === "error")
    return (
      <div className="tf-home-head">
        <h1 className="tf-figure tf-home-figure" style={{ fontSize: 40 }}>
          Today did not load
        </h1>
        <div className="tf-home-trouble" style={{ marginTop: 8 }}>
          <p className="tf-figure-cap" style={{ marginTop: 0 }}>
            Your calendar could not be reached.
          </p>
          <Button small onClick={onRetry}>
            Try again
          </Button>
        </div>
      </div>
    );
  if (text == null || !who)
    return (
      <div className="tf-home-head" aria-busy="true">
        <h1 className="tf-figure tf-home-figure">
          <span className="tf-sr">Loading your day</span>
          <span className="tf-home-wait" aria-hidden="true" />
        </h1>
        <p className="tf-figure-cap tf-home-cap" aria-hidden="true">
          <span className="tf-home-wait tf-home-wait--line" />
        </p>
      </div>
    );
  return (
    <div className={cx("tf-home-head", fresh && "is-fresh")}>
      <h1 ref={figure} className="tf-figure tf-home-figure">
        {nb(text)}
      </h1>
      <p className="tf-figure-cap tf-home-cap">{captionLines(who.caption)}</p>
    </div>
  );
}

/* ---------------------------------------------------------------- ring widgets */
function Widget({
  icon,
  title,
  value,
  spoken,
  progress,
  second,
  tone,
  href,
  onClick,
  expanded,
  controls,
}: {
  icon: IconName;
  title: string;
  value: string;
  /** Everything a screen reader needs, in one sentence. */
  spoken: string;
  progress: number;
  second?: number;
  tone?: RingTone;
  href?: string;
  onClick?: () => void;
  expanded?: boolean;
  controls?: string;
}) {
  const content = (
    <Fragment>
      <span aria-hidden="true">
        <Ring
          value={progress}
          second={second}
          size={56}
          stroke={5}
          tone={tone}
          ariaLabel={title}
        >
          <Icon name={icon} size={22} />
        </Ring>
      </span>
      <span className="tf-home-widget-title" aria-hidden="true">
        {title}
      </span>
      <span
        className={cx(
          "tf-home-widget-value tf-num tf-clip",
          value.length > 10 && "is-long"
        )}
        aria-hidden="true"
      >
        {nb(value)}
      </span>
    </Fragment>
  );
  if (href)
    return (
      <Card href={href} className="tf-home-widget" aria-label={spoken}>
        {content}
      </Card>
    );
  return (
    <Card
      onClick={onClick}
      className="tf-home-widget"
      aria-label={spoken}
      aria-expanded={expanded}
      aria-controls={controls}
    >
      {content}
    </Card>
  );
}

export function HomeRings({
  chair,
  booked,
  needs,
  load,
  needsLoad,
  needsPartial = false,
  needsOpen,
  onNeeds,
}: {
  chair: ChairRing;
  booked: BookedRing;
  needs: number;
  load: Load;
  /** Needs you also waits on the forms check. */
  needsLoad: Load;
  /** Not every sitting's forms could be checked, so an empty list is not a clear one. */
  needsPartial?: boolean;
  needsOpen: boolean;
  onNeeds: () => void;
}) {
  const waiting = load === "loading" ? "Loading" : "Not loaded";
  const ready = load === "ready";
  const needsReady = needsLoad === "ready";
  const needsValue = needsReady
    ? needs
      ? plural(needs, "thing")
      : needsPartial
        ? "None found"
        : "All clear"
    : needsLoad === "loading"
      ? "Checking"
      : "Not loaded";
  return (
    <div
      className="tf-home-widgets"
      role="group"
      aria-label="Today at a glance"
    >
      <Widget
        icon="chair"
        title="Chair today"
        value={ready ? chair.label : waiting}
        spoken={`Chair today, ${ready ? chair.spoken : waiting.toLowerCase()}. Open the calendar`}
        progress={ready ? chair.progress : 0}
        second={ready && chair.done > 0 ? chair.done : undefined}
        href="/calendar"
      />
      <Widget
        icon="money"
        title="8 weeks ahead"
        value={ready ? booked.label : waiting}
        spoken={`Booked this week and the next 8 weeks, ${ready ? `${booked.label} after fees` : waiting.toLowerCase()}. Open money`}
        progress={ready ? booked.progress : 0}
        href="/money"
      />
      <Widget
        icon={needsReady && !needs && !needsPartial ? "check" : "bell"}
        title="Needs you"
        value={needsValue}
        spoken={`Needs you, ${needsValue.toLowerCase()}. Show the list`}
        progress={needsReady ? 1 : 0}
        tone={
          needsReady
            ? needs
              ? "attention"
              : needsPartial
                ? undefined
                : "paid"
            : undefined
        }
        onClick={onNeeds}
        expanded={needsOpen}
        controls="tf-home-group-needs"
      />
    </div>
  );
}
