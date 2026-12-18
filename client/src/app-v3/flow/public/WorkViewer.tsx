import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton, StatusLine } from "../controls";
import { useReducedMotion } from "../motion";
import { FlowSheet } from "../Sheet";

export interface WorkItem {
  id: number;
  imageUrl: string;
  description: string | null;
  mediaType: string | null;
  videoUrl: string | null;
}

export const workAlt = (item: WorkItem, artistName: string) =>
  item.description || `Tattoo by ${artistName}`;
export const isVideo = (item: WorkItem) =>
  item.mediaType === "video" && !!item.videoUrl;

/**
 * The artist's work, one piece at a time: swipe, the arrow keys or the two buttons. A video plays in
 * place with its own controls. "I want something like this" starts a request with that piece attached.
 */
export function WorkViewer({
  open,
  onClose,
  items,
  start,
  artistName,
  request,
  onWant,
}: {
  open: boolean;
  onClose: () => void;
  items: WorkItem[];
  start: number;
  artistName: string;
  /** open: "I want something like this"; paused: say so; none: the artist's own page. */
  request: "open" | "paused" | "none";
  onWant: (item: WorkItem) => void;
}) {
  const first = artistName.trim().split(/\s+/)[0] || artistName;
  return (
    <FlowSheet
      open={open}
      onClose={onClose}
      bare
      tall
      label={`${first}’s work`}
      className="pa-view"
    >
      {open ? (
        <Viewer
          items={items}
          start={start}
          first={first}
          artistName={artistName}
          request={request}
          onWant={onWant}
        />
      ) : null}
    </FlowSheet>
  );
}

function Viewer({
  items,
  start,
  first,
  artistName,
  request,
  onWant,
}: {
  items: WorkItem[];
  start: number;
  first: string;
  artistName: string;
  /** open: "I want something like this"; paused: say so; none: the artist's own page. */
  request: "open" | "paused" | "none";
  onWant: (item: WorkItem) => void;
}) {
  const reduced = useReducedMotion();
  const rail = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(() =>
    Math.max(0, Math.min(items.length - 1, start))
  );
  const item = items[index];

  // the rail has no width until it is laid out: place the first piece then, without a slide
  useLayoutEffect(() => {
    const el = rail.current;
    if (!el) return;
    const place = () => {
      el.scrollLeft = index * el.clientWidth;
    };
    place();
    const frame =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(place)
        : 0;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
    // only on arrival: after that the rail follows the person's own swipes
  }, []);

  // a video that scrolls out of view stops
  useEffect(() => {
    rail.current?.querySelectorAll<HTMLVideoElement>("video").forEach(v => {
      if (Number(v.dataset.index) !== index && !v.paused) v.pause();
    });
  }, [index]);

  // the arrow keys work anywhere in the viewer, not only on the rail: the sheet has focus on arrival
  const step = useRef<(by: number) => void>(() => {});
  step.current = by => go(index + by);
  useEffect(() => {
    const sheet = rail.current?.closest<HTMLElement>("[role='dialog']");
    if (!sheet) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      // a playing video seeks with the arrows
      if ((e.target as Element | null)?.closest?.("video, input, textarea"))
        return;
      e.preventDefault();
      step.current(e.key === "ArrowRight" ? 1 : -1);
    };
    sheet.addEventListener("keydown", onKey);
    return () => sheet.removeEventListener("keydown", onKey);
  }, []);

  function go(i: number) {
    const next = Math.max(0, Math.min(items.length - 1, i));
    setIndex(next);
    const el = rail.current;
    if (!el) return;
    const left = next * el.clientWidth;
    if (!reduced && typeof el.scrollTo === "function")
      el.scrollTo({ left, behavior: "smooth" });
    else el.scrollLeft = left;
  }

  if (!item) return null;
  return (
    <>
      <div className="pa-view-head">
        <span className="tf-over">{first}’s work</span>
        <span className="pa-view-count" aria-live="polite">
          {index + 1} of {items.length}
        </span>
      </div>
      <div
        ref={rail}
        className="pa-view-rail"
        tabIndex={0}
        role="group"
        aria-roledescription="carousel"
        aria-label="Photos: swipe, or use the arrow keys"
        onScroll={e => {
          const el = e.currentTarget;
          if (!el.clientWidth) return;
          const i = Math.round(el.scrollLeft / el.clientWidth);
          if (i !== index && i >= 0 && i < items.length) setIndex(i);
        }}
      >
        {items.map((it, i) => (
          <div
            key={it.id}
            className="pa-view-slide"
            role="group"
            aria-roledescription="slide"
            aria-label={`${i + 1} of ${items.length}`}
            aria-hidden={i !== index ? true : undefined}
          >
            {isVideo(it) ? (
              <video
                data-index={i}
                src={it.videoUrl ?? undefined}
                poster={it.imageUrl}
                controls
                playsInline
                preload="none"
                tabIndex={i === index ? 0 : -1}
                aria-label={workAlt(it, artistName)}
              />
            ) : (
              <img
                src={it.imageUrl}
                alt={workAlt(it, artistName)}
                decoding="async"
                loading={Math.abs(i - index) < 2 ? "eager" : "lazy"}
                draggable={false}
              />
            )}
          </div>
        ))}
      </div>
      <div className="pa-view-foot">
        <div className="pa-view-nav">
          <IconButton
            icon="back"
            label="Previous"
            glass
            disabled={index <= 0}
            onClick={() => go(index - 1)}
          />
          <p className="pa-view-cap">{item.description || "\u00a0"}</p>
          <IconButton
            icon="forward"
            label="Next"
            glass
            disabled={index >= items.length - 1}
            onClick={() => go(index + 1)}
          />
        </div>
        {request === "open" ? (
          <Button kind="primary" big onClick={() => onWant(item)}>
            I want something like this
          </Button>
        ) : request === "paused" ? (
          <p className="pa-view-closed">
            <StatusLine tone="waiting">Bookings are paused for now</StatusLine>
          </p>
        ) : null}
      </div>
    </>
  );
}
