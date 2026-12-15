import { createContext } from "react";

export type NavDirection = "forward" | "back" | "none";

export interface Nav {
  /** Which way the last move between pages went. "none" until the first move. */
  direction: () => NavDirection;
  /** How many steps back are possible inside the app. */
  depth: () => number;
  /** True when the page before this one, inside the app, has this path. */
  cameFrom: (pathname: string) => boolean;
  /** Step back one entry inside the app, if there is one. Returns whether it did. */
  step: () => boolean;
  /** Close the top sheet; else step back in the app; else go to the fallback (the role's landing). */
  back: (fallback?: string) => void;
  /** Where Back goes when there is nothing to step back to. */
  home: string;
  /** The scroll position to return to, kept per page. */
  savedScroll: (pathname: string) => number | undefined;
  saveScroll: (pathname: string, top: number) => void;
}

export const NavContext = createContext<Nav | null>(null);
