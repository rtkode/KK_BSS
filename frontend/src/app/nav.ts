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
export type NavItem = { id: string; to: string; label: string; hint: string; icon: LucideIcon; setup?: boolean;
  /** A heading the page sits under inside its module (Customer Service: "Support desk"...). */
  section?: SectionKey;
  /** Pages that count as this link for the menu's highlight (Partner network's hub pages). */
  also?: string[] };

/** Customer Service pages fall into a few sections, so the support desk, the chatbots and
 * their set-up are not mixed together. Pages an admin adds stay at the end, without a heading. */
const SECTIONS = { desk: 1, automation: 2, insights: 3, setup: 4 } as const;
export type SectionKey = keyof typeof SECTIONS;
const SECTION_OF: Record<string, SectionKey> = {
  "/service/inbox": "desk",
  "/service/tickets": "desk",
  "/service/bots": "automation",
  "/service/knowledge": "automation",
  "/service/answers": "automation",
  "/service/flows": "automation",
  "/service/alerts": "insights",
  "/service/tickets/reports": "insights",
  "/service/settings": "setup",
  "/service/tickets/settings": "setup",
};
const sectionRank = (i: NavItem) => (i.section ? SECTIONS[i.section] : i.to === "/service" ? 0 : 9);

/** Modules made of admin pages (Settings, Master data, Developers) live in the account menu at
 * the bottom of the sidebar, not in the sidebar itself. Decided by where their pages go, so it
 * still holds when an admin renames or reorders them in Settings > Menu. */
const ACCOUNT_PREFIXES = ["/settings", "/users", "/roles", "/master-data", "/api-keys", "/audit"];
const underAccount = (to: string) => ACCOUNT_PREFIXES.some((p) => to === p || to.startsWith(`${p}/`) || to.startsWith(`${p}?`));

/** Modules opened from their own button in the header (Automation), not from the sidebar. Their
 * pages stay in quick search and page titles. */
const HEADER_PREFIXES = ["/automation"];
const inHeader = (to: string) => HEADER_PREFIXES.some((p) => to === p || to.startsWith(`${p}/`));

/** Pages a partner's hub opens (Partner network > a partner): catalogues, promotions, shops,
 * customers, engagement, payments, wallets and tokens are run through the partner, so they leave the
 * sidebar whenever Partner network is in it. They stay in quick search, page titles and their
 * routes, and the partners page links the lists that cover every partner. */
export const HUB_PREFIXES = ["/catalogues", "/promotions", "/storefronts", "/customers", "/engagement", "/payments", "/wallets", "/tokens"];
const inHub = (to: string) => HUB_PREFIXES.some((p) => to === p || to.startsWith(`${p}/`));
const NETWORK = "/network";

/** A module that opens to show its pages. */
export type NavGroup = { id: string; label: string; icon: LucideIcon; items: NavItem[] };

/** Where a module's name in the breadcrumb leads: Partner network where the module has it (its
 *  other pages are run through it), else the module's first page. */
export const moduleHome = (g: { items: NavItem[] }): string => (g.items.find((i) => i.to === NETWORK) ?? g.items[0]!).to;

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
    const pages = m.pages.map((p): NavItem => ({ id: p.id, to: p.route_path, label: tr(p.label), hint: tr(p.hint ?? ""), icon: iconFor(p.icon), section: SECTION_OF[p.route_path] }));
    // A module with its own page and sub-pages: its page comes first, as "Overview".
    const all = own ? [{ ...own, label: overview }, ...pages] : pages;
    // Pages with sections are grouped by section (a stable sort keeps the menu's order inside one).
    const items = all.some((i) => i.section) ? [...all].sort((a, b) => sectionRank(a) - sectionRank(b)) : all;
    return { kind: "group", group: { id: m.id, label: tr(m.label), icon: iconFor(m.icon), items } };
  });
}

export type Nav = {
  /** What the sidebar (or top bar) shows. */
  menu: NavEntry[];
  /** The simple view's home tiles: every module the person can open except the admin ones,
   * hub and header modules included (there is no partner hub or header button to reach them). */
  tiles: NavEntry[];
  /** Admin modules shown in the account menu instead (Settings first). */
  account: NavGroup[];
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
    const entries = toEntries(q.data ?? [], tMenu, t("layout.overview"), { label: t("layout.addFirstPage"), hint: t("layout.addFirstPageHint") });
    const isAccount = (e: NavEntry) => e.kind === "link"
      ? e.item.to !== "/" && underAccount(e.item.to)
      : e.group.items.length > 0 && e.group.items.every((i) => !i.setup && underAccount(i.to));
    const account = entries.filter(isAccount)
      .map((e) => (e.kind === "group" ? e.group : { id: e.item.id, label: e.item.label, icon: e.item.icon, items: [e.item] }))
      .sort((a, b) => Number(b.items.some((i) => i.to === "/settings")) - Number(a.items.some((i) => i.to === "/settings")));
    const isHeader = (e: NavEntry) => e.kind === "link"
      ? inHeader(e.item.to)
      : e.group.items.length > 0 && e.group.items.every((i) => !i.setup && inHeader(i.to));
    // With Partner network in the menu, the pages its hub opens leave the sidebar.
    const hub = entries.some((e) => (e.kind === "link" ? e.item.to === NETWORK : e.group.items.some((i) => i.to === NETWORK)));
    const hubbed = hub ? entries.flatMap((e) => (e.kind === "link" ? [e.item] : e.group.items)).filter((i) => !i.setup && inHub(i.to)).map((i) => i.to) : [];
    const withoutHub = (e: NavEntry): NavEntry | null => {
      if (!hub) return e;
      if (e.kind === "link") return inHub(e.item.to) ? null : e;
      const items = e.group.items.filter((i) => i.setup || !inHub(i.to)).map((i) => (i.to === NETWORK ? { ...i, also: hubbed } : i));
      return items.length ? { kind: "group", group: { ...e.group, items } } : null;
    };
    // A module left with a single page is just a link to it, to keep the menu short.
    const single = (e: NavEntry): NavEntry => {
      if (e.kind !== "group" || e.group.items.length !== 1 || e.group.items[0]!.setup) return e;
      const only = e.group.items[0]!;
      return { kind: "link", item: { ...only, label: e.group.label, icon: e.group.icon } };
    };
    const menu = entries.filter((e) => !isAccount(e) && !isHeader(e)).map(withoutHub).filter((e): e is NavEntry => e !== null).map(single);
    // The pages a partner hub opens (customers, catalogues, shops, payments...) get tiles of their
    // own there, right after their module, since the simple view has no hub to reach them by.
    const tiles = entries.filter((e) => !isAccount(e)).flatMap((e): NavEntry[] => {
      if (e.kind === "link") return [e];
      const items = e.group.items.filter((i) => !i.setup);
      const own = items.filter((i) => HUB_PREFIXES.includes(i.to));
      const rest = items.filter((i) => !own.includes(i));
      return [...(rest.length ? [{ kind: "group" as const, group: { ...e.group, items: rest } }] : []), ...own.map((item) => ({ kind: "link" as const, item }))];
    }).map(single);
    // Quick search and page titles use every page under its module, and skip the "Add a page"
    // links of empty modules.
    const pages = entries.flatMap((e) => (e.kind === "link" ? [{ item: e.item }] : e.group.items.filter((item) => !item.setup).map((item) => ({ item, group: e.group }))));
    const byLength = [...pages].sort((a, b) => b.item.to.length - a.item.to.length);
    return { menu, tiles, account, pages, loading: q.isPending, find: (pathname: string) => byLength.find((p) => matches(p.item.to, pathname)) };
  }, [q.data, q.isPending, tMenu, t]);
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase() || "?";
}
