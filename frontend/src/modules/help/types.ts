import type { LucideIcon } from "lucide-react";

/**
 * Guides (help tours). A guide is a list of steps; each step points a bubble at a part of the
 * screen while the rest of the page is dimmed and blurred.
 *
 * Text lives in the translation files, under help.tours.<tour id>:
 *   title, summary                          the guide in the Help centre
 *   steps.<step id>.title / .body           each bubble
 * so a new guide is a definition here plus its text in every language.
 */

/**
 * What a step points at. A CSS selector (best: `[data-tour="..."]`), or an element found by its
 * on-screen text, written as the translation key of that text, so it works in every language:
 *   { text: "suppliers.list.add" }                       a button or link with that text
 *   { text: "suppliers.company.name", sel: "label", closest: ".block" }
 *   { text: "suppliers.list.search", attr: "placeholder", sel: "input" }
 * Several targets: the first one that is on screen wins.
 */
export type Target = string | {
  /** Translation key of the text to look for. */
  text: string;
  /** Elements to look in (default: buttons, links, tabs). */
  sel?: string;
  /** Spotlight this ancestor of the match instead (e.g. the card around a heading). */
  closest?: string;
  /** Whole text must match, not just contain it. */
  exact?: boolean;
  /** Match this attribute instead of the text, e.g. "placeholder" for a search box. */
  attr?: string;
};

/** A screen, as a path pattern ("/suppliers/:supplierId/setup") and query values it must have. */
export type Place = { path: string; query?: Record<string, string> };

export type TourMode = "do" | "show";

export type TourStep = {
  id: string;
  /** Leave out for a centred bubble with no spotlight (an introduction or a summary). */
  target?: Target | Target[];
  /** The screen this step is on. The guide goes there when it can (it knows every id it needs). */
  at?: Place;
  /** Only in one mode: "do" (the person does it for real) or "show" (a tour of an existing record). */
  only?: TourMode;
  /**
   * In "do" mode the step waits for the person instead of showing Next:
   *   click: until they click the target;   at: until the app reaches that screen (e.g. after saving).
   */
  waitFor?: { click?: true; at?: Place };
  /** Skip the step quietly when its target is not on screen (a part only some accounts have). */
  optional?: boolean;
  placement?: "top" | "bottom" | "left" | "right";
  /** Space around the spotlight, in pixels (default 8). */
  padding?: number;
};

export type Tour = {
  id: string;
  /** The Help centre groups guides by this (help.modules.<module>). */
  module: string;
  icon: LucideIcon;
  /** "process": a task from start to finish. "page": a tour of one screen. */
  kind: "process" | "page";
  /** Screens where the Help button suggests this guide ("On this page"). */
  pages: string[];
  /** Only offered on its own pages ("On this page"), e.g. an editor that needs a record open. */
  contextOnly?: boolean;
  /** Who sees it: holding any of these rights, and on the platform account when `platform`. */
  need?: string[];
  platform?: boolean;
  /** Modes the guide offers. Default: ["show"]. */
  modes?: TourMode[];
  /**
   * Ids the guide needs that it can't learn from the screen, e.g. a supplier to show around.
   * Gets the current values (from the address) and returns the ones to use, or null if there is
   * nothing to show yet.
   */
  example?: (known: Record<string, string>) => Promise<Record<string, string> | null>;
  steps: TourStep[];
};
