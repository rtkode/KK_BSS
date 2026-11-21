import {
  Brush, Code2, Database, KeyRound, LayoutDashboard, LayoutGrid, Lock, Mail, Network, Palette, ScrollText,
  Settings, ShieldCheck, Users, type LucideIcon,
} from "lucide-react";

/** One page in the menu. */
export type NavItem = {
  to: string;
  label: string;
  /** One line shown in quick search, settings and drop-down menus. */
  hint: string;
  icon: LucideIcon;
  permission?: string;
};

/** A module: a heading in the menu that opens to show its pages. */
export type NavGroup = {
  id: string;
  label: string;
  icon: LucideIcon;
  items: NavItem[];
};

export type NavEntry = { kind: "link"; item: NavItem } | { kind: "group"; group: NavGroup };

/** Settings pages, also listed on the Settings hub page, in these sections. */
export const SETTINGS_SECTIONS: { title: string; hint: string; items: NavItem[] }[] = [
  {
    title: "Look and feel",
    hint: "How the platform and sign-in page look to everyone",
    items: [
      { to: "/settings/appearance", label: "Appearance", hint: "Theme, fonts and sign-in layout", icon: Palette, permission: "branding.view" },
      { to: "/settings/branding", label: "Branding", hint: "Name, logo, colours and domain", icon: Brush, permission: "branding.view" },
    ],
  },
  {
    title: "Communication",
    hint: "Automated emails sent by the platform",
    items: [
      { to: "/settings/mail", label: "Email", hint: "Mail server, email design and messages", icon: Mail, permission: "mail.manage" },
    ],
  },
  {
    title: "Security and system",
    hint: "Sign-in rules and where data is kept",
    items: [
      { to: "/settings/security", label: "Security", hint: "Two-factor sign-in", icon: Lock, permission: "platform.settings.manage" },
      { to: "/settings/database", label: "Database server", hint: "Where the platform keeps its data", icon: Database, permission: "platform.settings.manage" },
    ],
  },
];

const SETTINGS_HOME: NavItem = { to: "/settings", label: "All settings", hint: "Every setting in one place", icon: LayoutGrid };

// The menu. Each module groups its pages; pages appear only with the permission, and a
// module with no visible pages is hidden. New modules slot in here as more groups.
export const MENU: NavEntry[] = [
  { kind: "link", item: { to: "/", label: "Dashboard", hint: "Overview of your platform", icon: LayoutDashboard } },
  {
    kind: "group",
    group: {
      id: "partners", label: "Partners", icon: Network, items: [
        { to: "/network", label: "Partner network", hint: "Partners, sub-partners and resellers", icon: Network, permission: "tenants.view" },
        { to: "/users", label: "Users", hint: "People who can sign in", icon: Users, permission: "users.view" },
        { to: "/roles", label: "Roles", hint: "What each role is allowed to do", icon: ShieldCheck, permission: "roles.manage" },
      ],
    },
  },
  {
    kind: "group",
    group: {
      id: "developers", label: "Developers", icon: Code2, items: [
        { to: "/api-keys", label: "API access", hint: "Keys for the Partner API", icon: KeyRound, permission: "api.credentials.view" },
        { to: "/audit", label: "Audit log", hint: "Who changed what, and when", icon: ScrollText, permission: "audit.view" },
      ],
    },
  },
  {
    kind: "group",
    group: { id: "settings", label: "Settings", icon: Settings, items: [SETTINGS_HOME, ...SETTINGS_SECTIONS.flatMap((s) => s.items)] },
  },
];

const can = (perms: Set<string>, i: NavItem) => !i.permission || perms.has(i.permission);

/** The menu as this user sees it. Settings shows only if at least one setting page is visible. */
export function visibleMenu(permissions: string[] | undefined): NavEntry[] {
  const perms = new Set(permissions ?? []);
  return MENU.flatMap((e): NavEntry[] => {
    if (e.kind === "link") return can(perms, e.item) ? [e] : [];
    const items = e.group.items.filter((i) => can(perms, i));
    const real = items.filter((i) => i !== SETTINGS_HOME);
    return real.length ? [{ kind: "group", group: { ...e.group, items } }] : [];
  });
}

/** Every page the user can open, with the module it belongs to. */
export function visiblePages(permissions: string[] | undefined): { item: NavItem; group?: NavGroup }[] {
  return visibleMenu(permissions).flatMap((e) =>
    e.kind === "link" ? [{ item: e.item }] : e.group.items.map((item) => ({ item, group: e.group })));
}

export function visibleSettings(permissions: string[] | undefined) {
  const perms = new Set(permissions ?? []);
  return SETTINGS_SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => can(perms, i)) })).filter((s) => s.items.length);
}

const matches = (to: string, pathname: string) => (to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`));

/** The page a path belongs to (the longest match, so /network/123 is Partner network). */
export function navFor(pathname: string): { item: NavItem; group?: NavGroup } | undefined {
  const all = MENU.flatMap((e) => (e.kind === "link" ? [{ item: e.item }] : e.group.items.map((item) => ({ item, group: e.group }))));
  return all.sort((a, b) => b.item.to.length - a.item.to.length).find((p) => matches(p.item.to, pathname));
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase() || "?";
}
