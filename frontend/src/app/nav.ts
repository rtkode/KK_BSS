import { useQuery } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import { useMemo } from "react";
import { api, call, type Schemas } from "@/api/client";
import { iconFor } from "./icons";
import { keys } from "./queries";

/**
 * The menu comes from the database (Settings > Menu): modules, each either a direct link
 * (like Dashboard) or a heading that opens to show its pages. The server already leaves out
 * what the user has no permission for, and hidden items.
 */

/** One page in the menu. */
export type NavItem = { id: string; to: string; label: string; hint: string; icon: LucideIcon };

/** A module that opens to show its pages. */
export type NavGroup = { id: string; label: string; icon: LucideIcon; items: NavItem[] };

export type NavEntry = { kind: "link"; item: NavItem } | { kind: "group"; group: NavGroup };

type MenuModule = Schemas["MenuModule"];

function toEntries(modules: MenuModule[]): NavEntry[] {
  return modules.map((m): NavEntry => {
    const own: NavItem | null = m.route_path
      ? { id: m.id, to: m.route_path, label: m.label, hint: m.hint ?? "", icon: iconFor(m.icon) }
      : null;
    if (!m.pages.length && own) return { kind: "link", item: own };
    const pages = m.pages.map((p) => ({ id: p.id, to: p.route_path, label: p.label, hint: p.hint ?? "", icon: iconFor(p.icon) }));
    // A module with its own page and sub-pages: its page comes first, as "Overview".
    const items = own ? [{ ...own, label: "Overview" }, ...pages] : pages;
    return { kind: "group", group: { id: m.id, label: m.label, icon: iconFor(m.icon), items } };
  });
}

export type Nav = {
  menu: NavEntry[];
  /** Every page, with the module it sits in. */
  pages: { item: NavItem; group?: NavGroup }[];
  /** The page a path belongs to (the longest match, so /network/123 is Partner network). */
  find: (pathname: string) => { item: NavItem; group?: NavGroup } | undefined;
  loading: boolean;
};

const matches = (to: string, pathname: string) => (to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`));

export function useNav(): Nav {
  const q = useQuery({ queryKey: keys.menu, queryFn: () => call(api.GET("/api/v1/menu")), staleTime: 5 * 60_000 });
  return useMemo(() => {
    const menu = toEntries(q.data ?? []);
    const pages = menu.flatMap((e) => (e.kind === "link" ? [{ item: e.item }] : e.group.items.map((item) => ({ item, group: e.group }))));
    const byLength = [...pages].sort((a, b) => b.item.to.length - a.item.to.length);
    return { menu, pages, loading: q.isPending, find: (pathname: string) => byLength.find((p) => matches(p.item.to, pathname)) };
  }, [q.data, q.isPending]);
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase() || "?";
}
