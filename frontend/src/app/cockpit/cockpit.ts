import { useMemo } from "react";
import { useLocation } from "react-router-dom";
import { useNav, type NavItem } from "../nav";
import { DASHBOARD_IN_SIMPLE, byPriority, hueFor, type Hue } from "../simple/simple";

/**
 * Cockpit layout: the whole app on one screen that never scrolls. A slim rail of modules sits
 * down the left (a click shows the module's pages beside it), the top bar says where you are
 * with the module's pages as tabs, and the home page is one screen with the numbers, every
 * module with its pages, and recent sales. Pages taller than the window scroll inside their own
 * panel; the window itself stays put.
 */
export type CockpitModule = {
  id: string;
  label: string;
  icon: NavItem["icon"];
  hue: Hue;
  /** Its pages (one for a module that is a single page). */
  items: NavItem[];
  /** A single page opens straight away; a module with pages opens its list. */
  to?: string;
};

/** The dashboard keeps its page in the cockpit, off "/" (the cockpit home). */
export const cockpitLink = (to: string) => (to === "/" ? DASHBOARD_IN_SIMPLE : to);

const isOn = (to: string, pathname: string) => (to === "/" ? false : pathname === to || pathname.startsWith(`${to}/`));

/** The modules the person can open (the same set as the simple view's tiles), most used first,
 * and the one holding the page they are on. */
export function useCockpitModules() {
  const nav = useNav();
  const { pathname } = useLocation();
  const modules = useMemo(() => byPriority(nav.tiles)
    .filter((e) => !(e.kind === "link" && e.item.to === "/"))
    .map((e, n): CockpitModule => (e.kind === "link"
      ? { id: e.item.id, label: e.item.label, icon: e.item.icon, hue: hueFor([e.item.to], n), items: [e.item], to: e.item.to }
      : { id: e.group.id, label: e.group.label, icon: e.group.icon, hue: hueFor(e.group.items.map((i) => i.to), n), items: e.group.items })),
  [nav.tiles]);
  // The longest match wins, so /network/123 is Partner network and not a shorter neighbour.
  const current = useMemo(() => {
    let best: { m: CockpitModule; item: NavItem; len: number } | undefined;
    for (const m of modules) for (const i of m.items) {
      if (isOn(i.to, pathname) && (!best || i.to.length > best.len)) best = { m, item: i, len: i.to.length };
    }
    return best ? { module: best.m, page: best.item } : undefined;
  }, [modules, pathname]);
  return { modules, current, account: nav.account, loading: nav.loading };
}
