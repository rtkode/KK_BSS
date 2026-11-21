import {
  Brush, Database, KeyRound, LayoutDashboard, Lock, Mail, Network, Palette, ScrollText, ShieldCheck, Users,
  type LucideIcon,
} from "lucide-react";

export type NavSection = "Overview" | "Network" | "Operations" | "Settings";

export type NavItem = {
  to: string;
  label: string;
  /** One line shown in quick search and the settings menu. */
  hint: string;
  icon: LucideIcon;
  section: NavSection;
  permission?: string;
};

// Menu entries appear only when the user holds the permission. More arrive with each module.
export const NAV: NavItem[] = [
  { to: "/", label: "Dashboard", hint: "Overview of your platform", icon: LayoutDashboard, section: "Overview" },
  { to: "/network", label: "Partner network", hint: "Partners, sub-partners and resellers", icon: Network, section: "Network", permission: "tenants.view" },
  { to: "/users", label: "Users", hint: "People who can sign in", icon: Users, section: "Network", permission: "users.view" },
  { to: "/roles", label: "Roles", hint: "What each role is allowed to do", icon: ShieldCheck, section: "Network", permission: "roles.manage" },
  { to: "/api-keys", label: "API access", hint: "Keys for the Partner API", icon: KeyRound, section: "Operations", permission: "api.credentials.view" },
  { to: "/audit", label: "Audit log", hint: "Who changed what, and when", icon: ScrollText, section: "Operations", permission: "audit.view" },
  { to: "/settings/appearance", label: "Appearance", hint: "Theme, fonts and sign-in layout", icon: Palette, section: "Settings", permission: "branding.view" },
  { to: "/settings/branding", label: "Branding", hint: "Name, logo, colours and domain", icon: Brush, section: "Settings", permission: "branding.view" },
  { to: "/settings/mail", label: "Email", hint: "Sending, email design and messages", icon: Mail, section: "Settings", permission: "mail.manage" },
  { to: "/settings/security", label: "Security", hint: "Two-factor sign-in", icon: Lock, section: "Settings", permission: "platform.settings.manage" },
  { to: "/settings/database", label: "Database server", hint: "Where the platform keeps its data", icon: Database, section: "Settings", permission: "platform.settings.manage" },
];

export const SECTIONS: NavSection[] = ["Overview", "Network", "Operations", "Settings"];

export function visibleNav(permissions: string[] | undefined): NavItem[] {
  const perms = new Set(permissions ?? []);
  return NAV.filter((n) => !n.permission || perms.has(n.permission));
}

/** The menu entry a path belongs to (the longest match, so /network/123 is Partner network). */
export function navFor(pathname: string): NavItem | undefined {
  return [...NAV]
    .sort((a, b) => b.to.length - a.to.length)
    .find((n) => (n.to === "/" ? pathname === "/" : pathname === n.to || pathname.startsWith(`${n.to}/`)));
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase() || "?";
}
