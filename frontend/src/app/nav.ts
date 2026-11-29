import { useQuery } from "@tanstack/react-query";
import { Plus, type LucideIcon } from "lucide-react";
import { useMemo } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useI18n } from "@/i18n";
import { iconFor } from "./icons";
import { keys } from "./queries";

/**
 * The menu comes from the database (Settings > Menu): modules, each either a direct link
 * (like Dashboard) or a heading that opens to show its pages. The server already leaves out
 * what the user has no permission for, and hidden items.
 */

/** One page in the menu. `setup` marks the "Add a page" link of a module that has none yet. */
export type NavItem = { id: string; to: string; label: string; hint: string; icon: LucideIcon; setup?: boolean };

/** A module that opens to show its pages. */
export type NavGroup = { id: string; label: string; icon: LucideIcon; items: NavItem[] };

export type NavEntry = { kind: "link"; item: NavItem } | { kind: "group"; group: NavGroup };

type MenuModule = Schemas["MenuModule"];

/** Built-in labels and hints are translated; ones an admin wrote are shown as written. */
function toEntries(modules: MenuModule[], tr: (english: string) => string, overview: string, addPage: { label: string; hint: string }): NavEntry[] {
  return modules.map((m): NavEntry => {
    // A module just added in Settings > Menu, with no pages yet (only Super Admins get these):
    // it shows with one link that adds its first page.
    if (m.empty) {
      const add: NavItem = { id: `${m.id}:add`, to: `/settings/menu?add=${m.id}`, label: addPage.label, hint: addPage.hint, icon: Plus, setup: true };
      return { kind: "group", group: { id: m.id, label: tr(m.label), icon: iconFor(m.icon), items: [add] } };
    }
    const own: NavItem | null = m.route_path
      ? { id: m.id, to: m.route_path, label: tr(m.label), hint: tr(m.hint ?? ""), icon: iconFor(m.icon) }
      : null;
    if (!m.pages.length && own) return { kind: "link", item: own };
    const pages = m.pages.map((p) => ({ id: p.id, to: p.route_path, label: tr(p.label), hint: tr(p.hint ?? ""), icon: iconFor(p.icon) }));
    // A module with its own page and sub-pages: its page comes first, as "Overview".
    const items = own ? [{ ...own, label: overview }, ...pages] : pages;
    return { kind: "group", group: { id: m.id, label: tr(m.label), icon: iconFor(m.icon), items } };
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
  const { tMenu, t } = useI18n();
  return useMemo(() => {
    const menu = toEntries(q.data ?? [], tMenu, t("layout.overview"), { label: t("layout.addFirstPage"), hint: t("layout.addFirstPageHint") });
    // Quick search and page titles skip the "Add a page" links of empty modules.
    const pages = menu.flatMap((e) => (e.kind === "link" ? [{ item: e.item }] : e.group.items.filter((item) => !item.setup).map((item) => ({ item, group: e.group }))));
    const byLength = [...pages].sort((a, b) => b.item.to.length - a.item.to.length);
    return { menu, pages, loading: q.isPending, find: (pathname: string) => byLength.find((p) => matches(p.item.to, pathname)) };
  }, [q.data, q.isPending, tMenu, t]);
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase() || "?";
}
