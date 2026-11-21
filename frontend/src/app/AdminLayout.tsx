import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { api, call, setCsrfToken, type Branding } from "@/api/client";
import { cx } from "@/ui";
import { BrandMark, useApplyBranding } from "./BrandingProvider";
import { useCurrentBranding, useMe } from "./queries";
import { ThemePreviewContext, themeDef, type ThemeId } from "./themes";

type NavItem = { to: string; label: string; permission?: string; group?: "Settings" };

// Menu entries appear only when the user holds the permission. More arrive with each module.
const NAV: NavItem[] = [
  { to: "/", label: "Dashboard" },
  { to: "/network", label: "Partner network", permission: "tenants.view" },
  { to: "/users", label: "Users", permission: "users.view" },
  { to: "/roles", label: "Roles", permission: "roles.manage" },
  { to: "/api-keys", label: "API access", permission: "api.credentials.view" },
  { to: "/audit", label: "Audit log", permission: "audit.view" },
  { to: "/settings/appearance", label: "Appearance", permission: "branding.view", group: "Settings" },
  { to: "/settings/branding", label: "Branding", permission: "branding.view", group: "Settings" },
  { to: "/settings/mail", label: "Email", permission: "mail.manage", group: "Settings" },
  { to: "/settings/security", label: "Security", permission: "platform.settings.manage", group: "Settings" },
  { to: "/settings/database", label: "Database server", permission: "platform.settings.manage", group: "Settings" },
];

export function AdminLayout() {
  const { data: me } = useMe();
  const { data: branding } = useCurrentBranding();
  const [preview, setPreview] = useState<ThemeId | null>(null);
  useApplyBranding(branding, preview);
  const nav = themeDef(preview ?? branding?.theme).nav;
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/logout")),
    onSettled: () => {
      setCsrfToken(null);
      qc.clear();
      // A full reload drops every cached screen and re-applies the sign-in page branding.
      window.location.replace("/login");
    },
  });
  const perms = new Set(me?.permissions ?? []);
  const items = NAV.filter((n) => !n.permission || perms.has(n.permission));
  const signOut = () => logout.mutate();

  return (
    <ThemePreviewContext.Provider value={setPreview}>
      {nav === "topbar" ? (
        <div className="min-h-screen">
          <TopBar items={items} branding={branding} me={me} onSignOut={signOut} />
          <main className="overflow-x-hidden">
            <div className="mx-auto max-w-5xl px-6 py-10 sm:px-10"><TwoFactorOffBanner me={me} /><Outlet /></div>
          </main>
        </div>
      ) : (
        <div className="flex min-h-screen">
          <SideBar items={items} branding={branding} me={me} onSignOut={signOut} dark={nav === "sidebar-dark"} />
          <main className="flex-1 overflow-x-hidden">
            <div className="mx-auto max-w-5xl px-10 py-10"><TwoFactorOffBanner me={me} /><Outlet /></div>
          </main>
        </div>
      )}
    </ThemePreviewContext.Provider>
  );
}

type Me = ReturnType<typeof useMe>["data"];
type BarProps = { items: NavItem[]; branding?: Branding; me: Me; onSignOut: () => void };

function SideBar({ items, branding, me, onSignOut, dark }: BarProps & { dark: boolean }) {
  return (
    <aside className={cx(
      "sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r",
      dark ? "border-black bg-[#18181c] text-white" : "border-slate-200 bg-slate-100/70",
    )}>
      <div className={cx("px-5 py-5", dark && "[&_span]:text-white [&>div>div]:ring-1 [&>div>div]:ring-[#c9b37e]/50")}><BrandMark branding={branding} /></div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3">
        {items.map((n, i) => (
          <div key={n.to}>
            {n.group && items[i - 1]?.group !== n.group && (
              <p className={cx("px-3 pb-1.5 pt-5 text-[0.7rem] font-semibold uppercase tracking-wider", dark ? "text-[#c9b37e]/70" : "text-slate-400")}>{n.group}</p>
            )}
            <NavLink to={n.to} end={n.to === "/"}
              className={({ isActive }) => cx(
                "block rounded-lg px-3 py-2 text-sm font-medium transition",
                dark
                  ? isActive ? "bg-white/10 text-[#e8d7a8] ring-1 ring-[#c9b37e]/30" : "text-white/65 hover:bg-white/5 hover:text-white"
                  : isActive ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-600 hover:bg-white/60 hover:text-slate-900",
              )}>
              {n.label}
            </NavLink>
          </div>
        ))}
      </nav>
      <div className={cx("border-t p-4 text-sm", dark ? "border-white/10" : "border-slate-200")}>
        <p className={cx("truncate font-medium", dark ? "text-white" : "text-slate-800")}>{me?.full_name}</p>
        <p className={cx("truncate text-xs", dark ? "text-white/55" : "text-slate-500")}>{me?.email}</p>
        <p className={cx("truncate text-xs", dark ? "text-white/40" : "text-slate-400")}>{me?.tenant_name}</p>
        <button className={cx("mt-3 text-xs font-medium", dark ? "text-[#c9b37e] hover:text-[#e8d7a8]" : "text-slate-600 hover:text-slate-900")} onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </aside>
  );
}

/** Minimal theme: no sidebar, one slim bar across the top. Settings sit in a small menu. */
function TopBar({ items, branding, me, onSignOut }: BarProps) {
  const main = items.filter((n) => !n.group);
  const settings = items.filter((n) => n.group === "Settings");
  const link = ({ isActive }: { isActive: boolean }) => cx(
    "whitespace-nowrap border-b-2 px-1 py-4 text-sm font-medium transition",
    isActive ? "border-slate-900 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-900",
  );
  const { pathname } = useLocation();
  const inSettings = settings.some((n) => pathname.startsWith(n.to));
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-paper/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center gap-8 px-6 sm:px-10">
        <BrandMark branding={branding} />
        <nav className="flex flex-1 items-center gap-6 overflow-x-auto">
          {main.map((n) => <NavLink key={n.to} to={n.to} end={n.to === "/"} className={link}>{n.label}</NavLink>)}
          {settings.length > 0 && (
            <Menu label="Settings" active={inSettings}>
              {settings.map((n) => (
                <NavLink key={n.to} to={n.to} className={({ isActive }) => cx("block rounded-md px-3 py-2 text-sm", isActive ? "bg-slate-100 text-slate-900" : "text-slate-600 hover:bg-slate-50")}>
                  {n.label}
                </NavLink>
              ))}
            </Menu>
          )}
        </nav>
        <Menu label={me?.full_name ?? "Account"} align="right">
          <div className="px-3 py-2 text-xs text-slate-500">
            <p className="truncate">{me?.email}</p>
            <p className="truncate text-slate-400">{me?.tenant_name}</p>
          </div>
          <button className="block w-full rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50" onClick={onSignOut}>Sign out</button>
        </Menu>
      </div>
    </header>
  );
}

function Menu({ label, active, align = "left", children }: { label: string; active?: boolean; align?: "left" | "right"; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className={cx("flex items-center gap-1 whitespace-nowrap border-b-2 px-1 py-4 text-sm font-medium transition",
          active ? "border-slate-900 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-900")}>
        <span className="max-w-[160px] truncate">{label}</span>
        <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden fill="currentColor"><path d="M5.5 7.5L10 12l4.5-4.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className={cx("fixed z-40 mt-1 w-56 rounded-lg border border-slate-200 bg-white p-1 shadow-lg", align === "right" ? "right-6" : "")}>
          {children}
        </div>
      )}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="font-display text-[1.9rem] leading-tight tracking-tight text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

/** A constant reminder while two-factor sign-in is switched off for the whole platform. */
function TwoFactorOffBanner({ me }: { me: Me | undefined }) {
  if (!me || me.two_factor_on) return null;
  const canFix = me.permissions.includes("platform.settings.manage");
  return (
    <div role="status" className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
      <span><b>Two-factor sign-in is off</b> for everyone. Use this only while developing.</span>
      {canFix && <Link to="/settings/security" className="font-medium underline">Turn it back on</Link>}
    </div>
  );
}
