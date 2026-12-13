import { createContext, useContext } from "react";
import type { NavEntry } from "../nav";
import type { useMe } from "../queries";

type Me = ReturnType<typeof useMe>["data"];
export type Layout = "full" | "simple" | "cockpit";
/** Every layout, in the order the pickers show them. */
export const LAYOUTS: Layout[] = ["full", "simple", "cockpit"];
/** The simple view's tile sizes (My appearance, and the switch above the home tiles). */
export type TileSize = "large" | "medium" | "small";
export const TILE_SIZES: TileSize[] = ["large", "medium", "small"];

/**
 * Simple view: no menu on the left; the home page is a set of big, friendly tiles for the
 * modules the person can open, and every page has a large Home button. Made for partners'
 * people who rarely use a computer. The account above can make it the account's default (or
 * lock it, Partner network > a partner > Details); each person can pick their own in
 * My appearance unless it's locked. The third layout, the cockpit (app/cockpit), fits the whole
 * app on one screen that never scrolls: a rail of modules down the left and a home page with the
 * numbers, every module with its pages, and recent sales.
 */
export function layoutOf(me: Me | undefined): Layout {
  if (!me) return "full";
  if (me.home_view_locked) return me.home_view ?? "full";
  return me.appearance?.layout ?? me.home_view ?? "full";
}

export const SimpleViewContext = createContext(false);
export const useSimpleView = () => useContext(SimpleViewContext);
/** The layout in use (the simple view's context above stays true only for the simple view). */
export const LayoutContext = createContext<Layout>("full");
export const useLayout = () => useContext(LayoutContext);

/** The home page's own address in the simple view, and the dashboard's (the old home). */
export const DASHBOARD_IN_SIMPLE = "/?view=dashboard";

/** A colour per module, so a tile is found by colour as much as by word. Picked by where the
 * module's pages go, so it holds when an admin renames modules. Others take turns from HUES. */
const HUE_OF: [string, Hue][] = [
  ["/inventory", "teal"],
  ["/customers", "violet"],
  ["/reports", "orange"],
  ["/accounts", "emerald"],
  ["/payments", "blue"],
  ["/wallets", "amber"],
  ["/tokens", "orange"],
  ["/catalogues", "sky"],
  ["/promotions", "pink"],
  ["/storefronts", "sky"],
  ["/service", "rose"],
  ["/campaigns", "violet"],
  ["/network", "indigo"],
  ["/my-rate-card", "indigo"],
  ["/suppliers", "blue"],
  ["/automation", "violet"],
  ["/s2p", "blue"],
  ["/control-center", "slate"],
];
export const HUES = ["indigo", "teal", "amber", "violet", "sky", "emerald", "rose", "orange", "blue", "pink"] as const;
export type Hue = (typeof HUES)[number] | "slate";

export function hueFor(paths: string[], n: number): Hue {
  for (const to of paths) {
    const hit = HUE_OF.find(([p]) => to === p || to.startsWith(`${p}/`) || to.startsWith(`${p}?`));
    if (hit) return hit[1];
  }
  return HUES[n % HUES.length]!;
}

/** What partners in the simple view do most comes first: the dashboard, customers, stock,
 * reports and money. Everything else keeps the menu's order after them. */
const FIRST = ["/", "/customers", "/inventory", "/reports", "/accounts", "/payments", "/wallets"];
const rank = (e: NavEntry) => {
  const tos = e.kind === "link" ? [e.item.to] : e.group.items.map((i) => i.to);
  const n = FIRST.findIndex((p) => tos.some((to) => (p === "/" ? to === "/" : to === p || to.startsWith(`${p}/`))));
  return n < 0 ? FIRST.length : n;
};
export const byPriority = (entries: NavEntry[]) => entries.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i).map((x) => x.e);
