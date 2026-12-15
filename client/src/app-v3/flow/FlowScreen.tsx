import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation } from "wouter";
import { useArtistSetup } from "@/features/onboarding/ArtistSetupContext";
import { IconButton } from "./controls";
import { cx } from "./cx";
import { useBack } from "./nav";
import { NavContext } from "./navContext";

export interface FlowScreenProps {
  /** A short name for the screen: "home", "calendar". Becomes the class tf-screen--home. */
  name: string;
  children: ReactNode;
  className?: string;
  /** The title the help tour knows this screen by. */
  tourTitle?: string;
  /** Return to where the page was left when it is come back to. Off for a screen that places its own scroll. */
  restoreScroll?: boolean;
}

/**
 * A screen of the app: the scrolling column every ported page sits in. It slides in from the right
 * going forward and from the left coming back, and coming back it opens where it was left.
 * There is no tab bar and no settings cog here: Home's top bar carries the way to Settings.
 */
export function FlowScreen({
  name,
  children,
  className,
  tourTitle,
  restoreScroll = true,
}: FlowScreenProps) {
  const nav = useContext(NavContext);
  const setup = useArtistSetup();
  const [path] = useLocation();
  const el = useRef<HTMLElement>(null);
  const shownPath = useRef<string | null>(null);

  // Runs as the screen arrives, and again if the same screen is shown for another path. The slide is
  // set on the element itself, outside what React draws, so it can be replayed.
  useLayoutEffect(() => {
    const node = el.current;
    if (!node) return;
    const direction = nav?.direction() ?? "none";
    const arrived = shownPath.current !== path;
    const first = shownPath.current === null;
    shownPath.current = path;
    if (arrived && direction !== "none") {
      node.removeAttribute("data-enter");
      void node.offsetWidth;
      node.setAttribute("data-enter", direction);
    }
    if (!nav) return;
    const target = restoreScroll ? nav.savedScroll(path) : undefined;
    let frame = 0;
    let tries = 0;
    let stopped = false;
    const stop = () => {
      stopped = true;
    };
    if (arrived && direction === "back" && target) {
      // the page may still be filling in, so keep trying for a moment, unless the person scrolls first
      const place = () => {
        if (stopped) return;
        node.scrollTop = target;
        if (
          Math.abs(node.scrollTop - target) > 1 &&
          tries++ < 30 &&
          typeof requestAnimationFrame === "function"
        )
          frame = requestAnimationFrame(place);
      };
      place();
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"])
        node.addEventListener(type, stop, { passive: true, once: true });
    } else if (arrived && !first) node.scrollTop = 0;
    const onScroll = () => nav.saveScroll(path, node.scrollTop);
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      stop();
      if (frame) cancelAnimationFrame(frame);
      node.removeEventListener("scroll", onScroll);
    };
  }, [nav, path, restoreScroll]);

  return (
    <section
      ref={el}
      data-tour-surface={tourTitle}
      className={cx("tf-root", "tf-screen", `tf-screen--${name}`, className)}
    >
      {setup?.progress}
      {children}
    </section>
  );
}

export interface TopBarProps {
  title?: ReactNode;
  /**
   * A Back button. `true` steps back inside the app, or to the role's landing when there is nothing
   * behind; a path makes that the place to fall back to; a function replaces the behaviour.
   */
  back?: true | string | (() => void);
  left?: ReactNode;
  right?: ReactNode;
  align?: "left";
  /** The heading level of the title. A screen whose big figure is its h1 passes "h2". */
  titleAs?: "h1" | "h2";
  className?: string;
}

/** The bar at the top of a screen: Back, a title, and the screen's own actions. */
export function TopBar({
  title,
  back,
  left,
  right,
  align,
  titleAs: Title = "h1",
  className,
}: TopBarProps) {
  const goBack = useBack(typeof back === "string" ? back : undefined);
  return (
    <header
      className={cx(
        "tf-topbar",
        align === "left" && "tf-topbar--left",
        className
      )}
    >
      <div className="tf-topbar-side">
        {back ? (
          <IconButton
            icon="back"
            label="Back"
            glass
            onClick={typeof back === "function" ? back : goBack}
          />
        ) : null}
        {left}
      </div>
      {title != null ? (
        <Title className="tf-topbar-title tf-clip">{title}</Title>
      ) : (
        <span className="tf-grow" />
      )}
      <div className="tf-topbar-side tf-topbar-side--end">{right}</div>
    </header>
  );
}
