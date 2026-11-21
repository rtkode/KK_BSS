import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronsLeft, ChevronsRight, CornerDownLeft, LogOut, Menu as MenuIcon, Palette, Search, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, call, setCsrfToken, type Branding } from "@/api/client";
import { cx } from "@/ui";
import { BrandMark, useApplyBranding } from "./BrandingProvider";
import { NAV, SECTIONS, initials, navFor, visibleNav, type NavItem } from "./nav";
import { useCurrentBranding, useMe } from "./queries";
import { ThemePreviewContext, themeDef, type AppearancePreview, type NavStyle } from "./themes";

type Me = ReturnType<typeof useMe>["data"];

const COLLAPSE_KEY = "kkbss.sidebar.collapsed";
const readCollapsed = () => { try { return localStorage.getItem(COLLAPSE_KEY) === "1"; } catch { return false; } };
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function AdminLayout() {
  const { data: me } = useMe();
  const { data: branding } = useCurrentBranding();
  const [preview, setPreview] = useState<AppearancePreview | null>(null);
  useApplyBranding(branding, preview);
  const nav = themeDef(preview ? preview.theme : branding?.theme).nav;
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
  const items = visibleNav(me?.permissions);
  const signOut = () => logout.mutate();

  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggleCollapsed = useCallback(() => setCollapsed((v) => {
    try { localStorage.setItem(COLLAPSE_KEY, v ? "0" : "1"); } catch { /* private window */ }
    return !v;
  }), []);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setDrawer(false), [pathname]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const content = (
    <div className="relative mx-auto w-full max-w-6xl px-5 pb-16 pt-8 sm:px-8 lg:px-10">
      <TwoFactorOffBanner me={me} />
      <Outlet />
    </div>
  );

  return (
    <ThemePreviewContext.Provider value={setPreview}>
      <div className="app-canvas min-h-screen">
        {/* One tree for every theme, so switching menu styles never remounts the page. */}
        <div className={cx("flex min-h-screen", nav === "topbar" && "flex-col")}>
          {nav === "topbar" ? (
            <TopBar items={items} branding={branding} me={me} onSignOut={signOut} onSearch={() => setPalette(true)} onMenu={() => setDrawer(true)} />
          ) : (
            <SideBar items={items} branding={branding} me={me} onSignOut={signOut} style={nav}
              collapsed={collapsed} onToggle={toggleCollapsed} onSearch={() => setPalette(true)} className="hidden lg:flex" />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            {nav !== "topbar" && <HeaderBar me={me} onSignOut={signOut} onSearch={() => setPalette(true)} onMenu={() => setDrawer(true)} />}
            <main className="flex-1">{content}</main>
          </div>
        </div>
        {drawer && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm" onClick={() => setDrawer(false)} />
            <SideBar items={items} branding={branding} me={me} onSignOut={signOut} style={nav === "topbar" ? "sidebar" : nav}
              collapsed={false} onSearch={() => { setDrawer(false); setPalette(true); }} onClose={() => setDrawer(false)}
              className="relative flex shadow-2xl" />
          </div>
        )}
        {palette && <CommandPalette items={items} onClose={() => setPalette(false)} onSignOut={signOut} />}
      </div>
    </ThemePreviewContext.Provider>
  );
}

type BarProps = { items: NavItem[]; branding?: Branding; me: Me; onSignOut: () => void; onSearch: () => void };

/* ───────────────────────────── Sidebar ───────────────────────────── */

function SideBar({ items, branding, me, onSignOut, onSearch, style, collapsed, onToggle, onClose, className }: BarProps & {
  style: NavStyle; collapsed: boolean; onToggle?: () => void; onClose?: () => void; className?: string;
}) {
  const dark = style === "sidebar-dark";
  const floating = style === "sidebar-floating";
  return (
    <aside data-dark={dark || undefined}
      className={cx(
        floating && "[&_.nav-indicator]:hidden", "sidebar group/side z-30 shrink-0 flex-col transition-[width] duration-300 ease-out",
        floating
          ? "sticky top-3 m-3 mr-0 h-[calc(100vh-1.5rem)] rounded-2xl border border-white/70 bg-white/70 shadow-[0_10px_40px_-12px_rgba(15,20,35,0.18)] ring-1 ring-slate-900/5 backdrop-blur-xl"
          : "sticky top-0 h-screen border-r",
        dark ? "sidebar-dark border-black/60 text-white" : !floating && "sidebar-light border-slate-200/80",
        collapsed ? "w-[76px]" : "w-[272px]",
        className,
      )}>
      {/* Brand */}
      <div className={cx("flex h-16 shrink-0 items-center gap-2", collapsed ? "justify-center px-2" : "justify-between px-5")}>
        <div className={cx("min-w-0", dark && "[&_span]:text-white")}>
          {collapsed ? <BrandMarkSquare branding={branding} /> : <BrandMark branding={branding} />}
        </div>
        {onClose && (
          <button type="button" aria-label="Close menu" onClick={onClose} className={cx("rounded-lg p-1.5", dark ? "text-white/60 hover:bg-white/10" : "text-slate-500 hover:bg-slate-900/5")}>
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Quick search */}
      <div className={cx("shrink-0 pb-2", collapsed ? "px-3" : "px-4")}>
        <button type="button" onClick={onSearch} aria-label="Search"
          className={cx(
            "flex w-full items-center gap-2.5 rounded-xl text-sm transition",
            collapsed ? "justify-center py-2.5" : "px-3 py-2",
            dark ? "bg-white/[0.06] text-white/55 ring-1 ring-white/10 hover:bg-white/10 hover:text-white/80"
              : "bg-white/80 text-slate-400 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-slate-200 hover:text-slate-600 hover:ring-slate-300",
          )}>
          <Search className="h-4 w-4 shrink-0" />
          {!collapsed && <><span className="flex-1 text-left">Search…</span><Kbd dark={dark}>{isMac ? "⌘" : "Ctrl"} K</Kbd></>}
        </button>
      </div>

      {/* Menu */}
      <nav className={cx("flex-1 overflow-y-auto overflow-x-hidden pb-4", collapsed ? "px-3" : "px-3")} aria-label="Main">
        {SECTIONS.map((section) => {
          const entries = items.filter((n) => n.section === section);
          if (!entries.length) return null;
          return (
            <div key={section} className="mt-3 first:mt-1">
              {collapsed ? (
                <div className={cx("mx-auto mb-2 mt-4 h-px w-6", dark ? "bg-white/10" : "bg-slate-200")} />
              ) : (
                <p className={cx("mb-1.5 px-3 pt-3 text-[0.68rem] font-semibold uppercase tracking-[0.14em]", dark ? "text-[#c9b37e]/70" : "text-slate-400")}>
                  {section}
                </p>
              )}
              <ul className="space-y-0.5">
                {entries.map((n) => <li key={n.to}><SideLink item={n} collapsed={collapsed} dark={dark} /></li>)}
              </ul>
            </div>
          );
        })}
      </nav>

      {/* Account */}
      <div className={cx("shrink-0 border-t p-3", dark ? "border-white/10" : "border-slate-200/80")}>
        <AccountMenu me={me} onSignOut={onSignOut} placement="up" compact={collapsed} dark={dark} />
        {onToggle && (
          <button type="button" onClick={onToggle} aria-label={collapsed ? "Expand menu" : "Collapse menu"}
            className={cx(
              "mt-2 flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition",
              collapsed && "justify-center px-0",
              dark ? "text-white/40 hover:bg-white/5 hover:text-white/80" : "text-slate-400 hover:bg-slate-900/[0.04] hover:text-slate-700",
            )}>
            {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" /> Collapse</>}
          </button>
        )}
      </div>
    </aside>
  );
}

function SideLink({ item, collapsed, dark }: { item: NavItem; collapsed: boolean; dark: boolean }) {
  const Icon = item.icon;
  return (
    <NavLink to={item.to} end={item.to === "/"} aria-label={collapsed ? item.label : undefined}
      className={({ isActive }) => cx(
        "nav-link group/link relative flex items-center gap-3 rounded-xl text-[0.875rem] font-medium transition-all duration-200",
        collapsed ? "justify-center p-1.5" : "py-1.5 pl-1.5 pr-3",
        isActive ? "is-active" : "",
        dark
          ? isActive ? "bg-gradient-to-r from-white/[0.12] to-white/[0.04] text-[#f1e4bf] ring-1 ring-[#c9b37e]/25" : "text-white/60 hover:bg-white/[0.06] hover:text-white"
          : isActive ? "bg-white text-slate-900 shadow-[0_1px_2px_rgba(20,20,30,0.06),0_6px_16px_-8px_rgba(20,20,30,0.18)] ring-1 ring-slate-900/[0.06]" : "text-slate-600 hover:bg-slate-900/[0.04] hover:text-slate-900",
      )}>
      {({ isActive }) => (
        <>
          {isActive && !collapsed && <span aria-hidden className={cx("nav-indicator absolute -left-3 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full", dark ? "bg-[#c9b37e]" : "bg-brand")} />}
          <span className={cx(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-all duration-200",
            isActive
              ? dark ? "bg-gradient-to-br from-[#e3cf98] to-[#a88d4e] text-[#16161a] shadow-[0_4px_14px_-4px_rgba(201,179,126,0.6)]" : "brand-tile text-white"
              : dark ? "text-white/55 group-hover/link:text-white" : "text-slate-500 group-hover/link:text-slate-800",
          )}>
            <Icon className="h-[18px] w-[18px]" strokeWidth={isActive ? 2.2 : 1.8} />
          </span>
          {!collapsed && <span className="truncate">{item.label}</span>}
          {collapsed && (
            <span role="tooltip" className="pointer-events-none absolute left-full z-50 ml-3 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white opacity-0 shadow-lg transition group-hover/link:opacity-100">
              {item.label}
            </span>
          )}
        </>
      )}
    </NavLink>
  );
}

function BrandMarkSquare({ branding }: { branding?: Branding }) {
  const name = branding?.platform_name ?? "KK BSS";
  if (branding?.favicon_url) return <img src={branding.favicon_url} alt={name} className="h-9 w-9 rounded-xl object-contain" />;
  return <div className="brand-tile flex h-9 w-9 items-center justify-center rounded-xl text-sm font-bold text-white">{name.slice(0, 2).toUpperCase()}</div>;
}

/* ───────────────────────────── Header bar ───────────────────────────── */

function HeaderBar({ me, onSignOut, onSearch, onMenu }: { me: Me; onSignOut: () => void; onSearch: () => void; onMenu: () => void }) {
  const { pathname } = useLocation();
  const here = navFor(pathname);
  const deeper = here && pathname !== here.to;
  return (
    <header className="sticky top-0 z-20 border-b border-slate-200/60 bg-paper/70 backdrop-blur-xl">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-5 sm:px-8 lg:px-10">
        <button type="button" aria-label="Open menu" onClick={onMenu} className="-ml-1.5 rounded-lg p-1.5 text-slate-600 hover:bg-slate-900/5 lg:hidden">
          <MenuIcon className="h-5 w-5" />
        </button>
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          <span className="hidden text-slate-400 sm:inline">{here?.section ?? "Overview"}</span>
          <span className="hidden text-slate-300 sm:inline">/</span>
          {deeper ? (
            <>
              <Link to={here.to} className="truncate text-slate-500 hover:text-slate-900">{here.label}</Link>
              <span className="text-slate-300">/</span>
              <span className="truncate font-medium text-slate-900">Details</span>
            </>
          ) : (
            <span className="truncate font-medium text-slate-900">{here?.label ?? "Dashboard"}</span>
          )}
        </nav>
        <button type="button" onClick={onSearch} className="hidden items-center gap-2 rounded-full bg-white/80 py-1.5 pl-3 pr-1.5 text-sm text-slate-400 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-slate-200 transition hover:text-slate-600 hover:ring-slate-300 md:flex">
          <Search className="h-4 w-4" /> <span className="pr-6">Jump to…</span> <Kbd>{isMac ? "⌘" : "Ctrl"} K</Kbd>
        </button>
        <button type="button" onClick={onSearch} aria-label="Search" className="rounded-full p-2 text-slate-500 hover:bg-slate-900/5 md:hidden">
          <Search className="h-5 w-5" />
        </button>
        <AccountMenu me={me} onSignOut={onSignOut} placement="down" compact />
      </div>
    </header>
  );
}

/* ───────────────────────────── Top bar (Minimal theme) ───────────────────────────── */

function TopBar({ items, branding, me, onSignOut, onSearch, onMenu }: BarProps & { onMenu: () => void }) {
  const main = items.filter((n) => n.section !== "Settings");
  const settings = items.filter((n) => n.section === "Settings");
  const { pathname } = useLocation();
  const inSettings = settings.some((n) => pathname.startsWith(n.to));
  const pill = (active: boolean) => cx(
    "flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition",
    active ? "bg-slate-900 text-white shadow-sm" : "text-slate-600 hover:bg-slate-900/5 hover:text-slate-900",
  );
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-paper/75 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-5 sm:px-8 lg:px-10">
        <button type="button" aria-label="Open menu" onClick={onMenu} className="-ml-1.5 rounded-lg p-1.5 text-slate-600 hover:bg-slate-900/5 lg:hidden">
          <MenuIcon className="h-5 w-5" />
        </button>
        <div className="shrink-0 whitespace-nowrap"><BrandMark branding={branding} /></div>
        <nav aria-label="Main" className="ml-2 hidden flex-1 items-center gap-1 lg:flex">
          {main.map((n) => {
            const Icon = n.icon;
            return (
              <NavLink key={n.to} to={n.to} end={n.to === "/"} title={n.label} className={({ isActive }) => pill(isActive)}>
                <Icon className="h-4 w-4" strokeWidth={1.9} /><span className="hidden xl:inline">{n.label}</span>
              </NavLink>
            );
          })}
          {settings.length > 0 && (
            <Popover align="right" button={(open) => (
              <span className={pill(inSettings || open)}>Settings <ChevronDown className={cx("h-3.5 w-3.5 transition", open && "rotate-180")} /></span>
            )}>
              <div className="grid w-[420px] grid-cols-2 gap-1 p-1.5">
                {settings.map((n) => <MenuTile key={n.to} item={n} />)}
              </div>
            </Popover>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={onSearch} aria-label="Search" className="flex items-center gap-2 rounded-full p-2 text-slate-500 ring-1 ring-slate-200 transition hover:text-slate-800 hover:ring-slate-300 md:py-1.5 md:pl-3 md:pr-1.5">
            <Search className="h-4 w-4" /><span className="hidden pr-4 text-sm text-slate-400 md:inline">Search</span><span className="hidden md:inline"><Kbd>{isMac ? "⌘" : "Ctrl"} K</Kbd></span>
          </button>
          <AccountMenu me={me} onSignOut={onSignOut} placement="down" compact />
        </div>
      </div>
    </header>
  );
}

function MenuTile({ item }: { item: NavItem }) {
  const Icon = item.icon;
  return (
    <NavLink to={item.to} className={({ isActive }) => cx("flex items-start gap-3 rounded-xl p-2.5 transition", isActive ? "bg-slate-100" : "hover:bg-slate-50")}>
      <span className="brand-tile-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"><Icon className="h-[18px] w-[18px]" /></span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-900">{item.label}</span>
        <span className="block text-xs leading-snug text-slate-500">{item.hint}</span>
      </span>
    </NavLink>
  );
}

/* ───────────────────────────── Account menu ───────────────────────────── */

function AccountMenu({ me, onSignOut, placement, compact, dark }: { me: Me; onSignOut: () => void; placement: "up" | "down"; compact?: boolean; dark?: boolean }) {
  const canSecurity = me?.permissions.includes("platform.settings.manage");
  const canAppearance = me?.permissions.includes("branding.view");
  const avatar = (size: string) => (
    <span className={cx("brand-avatar flex shrink-0 items-center justify-center rounded-full font-semibold text-white", size)}>{initials(me?.full_name)}</span>
  );
  return (
    <Popover align={placement === "up" ? "left" : "right"} placement={placement} full={placement === "up"}
      button={() => placement === "up" && !compact ? (
        <span className={cx("flex w-full items-center gap-3 rounded-xl p-2 text-left transition", dark ? "hover:bg-white/[0.06]" : "hover:bg-slate-900/[0.04]")}>
          {avatar("h-9 w-9 text-sm")}
          <span className="min-w-0 flex-1">
            <span className={cx("block truncate text-sm font-medium", dark ? "text-white" : "text-slate-900")}>{me?.full_name}</span>
            <span className={cx("block truncate text-xs", dark ? "text-white/45" : "text-slate-500")}>{me?.tenant_name}</span>
          </span>
          <ChevronDown className={cx("h-4 w-4 rotate-180", dark ? "text-white/40" : "text-slate-400")} />
        </span>
      ) : (
        <span className={cx("flex items-center justify-center rounded-full p-0.5 ring-2 ring-transparent transition hover:ring-slate-300", placement === "up" && "w-full")} aria-label="Account">
          {avatar("h-9 w-9 text-sm")}
        </span>
      )}>
      <div className="w-64 p-1.5">
        <div className="flex items-center gap-3 rounded-lg px-2.5 py-2.5">
          {avatar("h-10 w-10")}
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-900">{me?.full_name}</p>
            <p className="truncate text-xs text-slate-500">{me?.email}</p>
          </div>
        </div>
        <div className="mx-2.5 mb-1.5 rounded-lg bg-slate-50 px-2.5 py-2 text-xs text-slate-500">
          <span className="font-medium text-slate-700">{me?.tenant_name}</span>
          {me?.roles.length ? <> · {me.roles.join(", ")}</> : null}
        </div>
        <div className="my-1 h-px bg-slate-100" />
        {canAppearance && <MenuRow to="/settings/appearance" icon={<Palette className="h-4 w-4" />}>Appearance</MenuRow>}
        {canSecurity && <MenuRow to="/settings/security" icon={<ShieldCheck className="h-4 w-4" />}>Security</MenuRow>}
        <button type="button" onClick={onSignOut} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-700 hover:bg-red-50 hover:text-red-700">
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      </div>
    </Popover>
  );
}

function MenuRow({ to, icon, children }: { to: string; icon: ReactNode; children: ReactNode }) {
  return <Link to={to} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900">{icon}{children}</Link>;
}

/** A button that opens a floating panel; closes on outside click, Escape or navigation. */
function Popover({ button, children, align = "left", placement = "down", full }: {
  button: (open: boolean) => ReactNode; children: ReactNode; align?: "left" | "right"; placement?: "up" | "down"; full?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div ref={ref} className={cx("relative", full && "w-full")}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={cx("block outline-none", full && "w-full")}>
        {button(open)}
      </button>
      {open && (
        <div className={cx(
          "pop-in absolute z-50 rounded-2xl border border-slate-200/80 bg-white/95 text-slate-900 shadow-[0_20px_50px_-12px_rgba(15,20,35,0.25)] backdrop-blur-xl",
          placement === "up" ? "bottom-full mb-2" : "top-full mt-2",
          align === "right" ? "right-0" : "left-0",
        )}>
          {children}
        </div>
      )}
    </div>
  );
}

function Kbd({ children, dark }: { children: ReactNode; dark?: boolean }) {
  return (
    <kbd className={cx("whitespace-nowrap rounded-md px-1.5 py-0.5 font-sans text-[0.68rem] font-medium",
      dark ? "bg-white/10 text-white/60" : "bg-slate-100 text-slate-500 ring-1 ring-inset ring-slate-200")}>
      {children}
    </kbd>
  );
}

/* ───────────────────────────── Quick search (⌘K) ───────────────────────────── */

function CommandPalette({ items, onClose, onSignOut }: { items: NavItem[]; onClose: () => void; onSignOut: () => void }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const navigate = useNavigate();
  const results = useMemo(() => {
    const t = q.trim().toLowerCase();
    const pages = items.filter((n) => !t || `${n.label} ${n.hint} ${n.section}`.toLowerCase().includes(t));
    const actions = "sign out log out".includes(t) || !t ? [{ id: "signout" as const }] : [];
    return [...pages.map((p) => ({ id: "page" as const, item: p })), ...actions];
  }, [q, items]);
  useEffect(() => setSel(0), [q]);
  const run = (i: number) => {
    const r = results[i];
    if (!r) return;
    onClose();
    if (r.id === "page") navigate(r.item.to); else onSignOut();
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Quick search">
      <div className="fade-in absolute inset-0 bg-slate-950/30 backdrop-blur-sm" onClick={onClose} />
      <div className="pop-in relative w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_30px_80px_-20px_rgba(15,20,35,0.45)]">
        <div className="flex items-center gap-3 border-b border-slate-100 px-4">
          <Search className="h-5 w-5 text-slate-400" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages and actions…"
            className="h-14 flex-1 bg-transparent text-[0.95rem] text-slate-900 outline-none placeholder:text-slate-400"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              else if (e.key === "Enter") { e.preventDefault(); run(sel); }
              else if (e.key === "Escape") onClose();
            }} />
          <Kbd>Esc</Kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto p-2">
          {results.length === 0 && <li className="px-3 py-8 text-center text-sm text-slate-500">Nothing matches “{q}”.</li>}
          {results.map((r, i) => {
            const active = i === sel;
            const Icon = r.id === "page" ? r.item.icon : LogOut;
            return (
              <li key={r.id === "page" ? r.item.to : r.id}>
                <button type="button" onMouseEnter={() => setSel(i)} onClick={() => run(i)}
                  className={cx("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition", active ? "bg-slate-100" : "")}>
                  <span className={cx("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", active ? "brand-tile text-white" : "bg-slate-100 text-slate-500")}>
                    <Icon className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-slate-900">{r.id === "page" ? r.item.label : "Sign out"}</span>
                    <span className="block truncate text-xs text-slate-500">{r.id === "page" ? r.item.hint : "End this session"}</span>
                  </span>
                  <span className="text-[0.7rem] font-medium uppercase tracking-wider text-slate-400">{r.id === "page" ? r.item.section : "Action"}</span>
                  {active && <CornerDownLeft className="h-4 w-4 text-slate-400" />}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-4 border-t border-slate-100 bg-slate-50/70 px-4 py-2 text-xs text-slate-500">
          <span><Kbd>↑</Kbd> <Kbd>↓</Kbd> to move</span><span><Kbd>↵</Kbd> to open</span>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Page header ───────────────────────────── */

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  const { pathname } = useLocation();
  const here = navFor(pathname) ?? NAV[0]!;
  const Icon = here.icon;
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 items-start gap-4">
        <span className="brand-tile hidden h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-white sm:flex">
          <Icon className="h-6 w-6" strokeWidth={1.9} />
        </span>
        <div className="min-w-0">
          <p className="text-brand-ink mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.16em]">{here.section}</p>
          <h1 className="font-display text-[2rem] leading-[1.1] text-slate-900">{title}</h1>
          {subtitle && <p className="mt-2 max-w-2xl text-[0.92rem] leading-relaxed text-slate-500">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** A constant reminder while two-factor sign-in is switched off for the whole platform. */
function TwoFactorOffBanner({ me }: { me: Me | undefined }) {
  if (!me || me.two_factor_on) return null;
  const canFix = me.permissions.includes("platform.settings.manage");
  return (
    <div role="status" className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200/80 bg-gradient-to-r from-amber-50 to-orange-50/60 px-4 py-3 text-sm text-amber-900 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700"><ShieldAlert className="h-4 w-4" /></span>
      <span className="flex-1"><b className="font-semibold">Two-factor sign-in is off</b> for everyone. Use this only while developing.</span>
      {canFix && <Link to="/settings/security" className="rounded-lg bg-white px-3 py-1.5 font-medium text-amber-900 shadow-sm ring-1 ring-amber-200 hover:bg-amber-50">Turn it back on</Link>}
    </div>
  );
}
