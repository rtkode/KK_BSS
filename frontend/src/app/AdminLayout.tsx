import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, CornerDownLeft, Eye, LayoutDashboard, LogOut, Menu as MenuIcon, Palette, Search, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, call, setCsrfToken, type Branding } from "@/api/client";
import { useT } from "@/i18n";
import { LanguagePicker } from "@/i18n/LanguagePicker";
import { cx } from "@/ui";
import { BrandMark, useApplyBranding } from "./BrandingProvider";
import { initials, useNav, type Nav, type NavEntry, type NavGroup, type NavItem } from "./nav";
import { useCurrentBranding, useMe } from "./queries";
import { ThemePreviewContext, themeDef, type AppearancePreview, type NavStyle } from "./themes";
import { WalletBanner } from "@/modules/wallets/WalletBanner";
import { VIEW_AS, ViewAsBanner } from "@/modules/viewAs/ViewAs";
import { HelpProvider } from "@/modules/help/HelpProvider";
import { HelpButton } from "@/modules/help/HelpCenter";

type Me = ReturnType<typeof useMe>["data"];

const COLLAPSE_KEY = "kkbss.sidebar.collapsed";
const readCollapsed = () => { try { return localStorage.getItem(COLLAPSE_KEY) === "1"; } catch { return false; } };
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
/** This person's own theme and fonts laid over the account's (None: no personal choice).
 * Picking a theme without fonts uses that theme's own fonts. */
function personalLook(b: Branding | undefined, me: Me | undefined): AppearancePreview | null {
  const mine = me?.appearance;
  if (!b || !mine || (!mine.theme && !mine.font_body && !mine.font_heading)) return null;
  return {
    theme: themeDef(mine.theme ?? b.theme).id,
    font_body: mine.font_body ?? (mine.theme ? null : b.font_body ?? null),
    font_heading: mine.font_heading ?? (mine.theme ? null : b.font_heading ?? null),
  };
}

const isOn = (to: string, pathname: string) => (to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`));
/** Width of the page content: fluid, but capped so lines stay readable on very wide screens. */
const CONTAINER = "mx-auto w-full max-w-[105rem] px-4 sm:px-6 lg:px-8 2xl:px-12";

export function AdminLayout() {
  const { data: me } = useMe();
  const { data: branding } = useCurrentBranding();
  const [preview, setPreview] = useState<AppearancePreview | null>(null);
  const personal = personalLook(branding, me);
  useApplyBranding(branding, preview ?? personal);
  const nav = themeDef(preview ? preview.theme : personal ? personal.theme : branding?.theme).nav;
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/logout")),
    onSettled: () => {
      setCsrfToken(null);
      qc.clear();
      // A full reload drops every cached screen and re-applies the sign-in page branding.
      // Partners go back to their own sign-in page.
      window.location.replace(me?.login_url ?? "/login");
    },
  });
  const navData = useNav();
  const menu = navData.menu;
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

  return (
    <ThemePreviewContext.Provider value={setPreview}>
      <HelpProvider>
      <div className="app-canvas min-h-screen">
        <ViewAsBanner me={me} />
        {/* One tree for every theme, so switching menu styles never remounts the page. */}
        <div className={cx("flex min-h-screen", nav === "topbar" && "flex-col")}>
          {nav === "topbar" ? (
            <TopBar menu={menu} branding={branding} me={me} onSignOut={signOut} onSearch={() => setPalette(true)} onMenu={() => setDrawer(true)} />
          ) : (
            <SideBar menu={menu} branding={branding} me={me} onSignOut={signOut} style={nav}
              collapsed={collapsed} onToggle={toggleCollapsed} onSearch={() => setPalette(true)} className="hidden lg:flex" />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            {nav !== "topbar" && <HeaderBar me={me} onSignOut={signOut} onSearch={() => setPalette(true)} onMenu={() => setDrawer(true)} />}
            <main className="flex-1">
              <div className={cx(CONTAINER, "relative pb-16 pt-6 lg:pt-8")}>
                <TwoFactorOffBanner me={me} />
                <WalletBanner me={me} />
                <Outlet />
              </div>
            </main>
          </div>
        </div>
        {drawer && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm" onClick={() => setDrawer(false)} />
            <SideBar menu={menu} branding={branding} me={me} onSignOut={signOut} style={nav === "topbar" ? "sidebar" : nav}
              collapsed={false} onSearch={() => { setDrawer(false); setPalette(true); }} onClose={() => setDrawer(false)}
              className="relative flex max-w-[85vw] shadow-2xl" />
          </div>
        )}
        {palette && <CommandPalette pages={navData.pages} onClose={() => setPalette(false)} onSignOut={signOut} />}
      </div>
      </HelpProvider>
    </ThemePreviewContext.Provider>
  );
}

type BarProps = { menu: NavEntry[]; branding?: Branding; me: Me; onSignOut: () => void; onSearch: () => void };

/* ───────────────────────────── Sidebar ───────────────────────────── */

function SideBar({ menu, branding, me, onSignOut, onSearch, style, collapsed, onToggle, onClose, className }: BarProps & {
  style: NavStyle; collapsed: boolean; onToggle?: () => void; onClose?: () => void; className?: string;
}) {
  const t = useT();
  const dark = style === "sidebar-dark";
  const floating = style === "sidebar-floating";
  const { pathname } = useLocation();
  // One module open at a time, so the menu always fits: the one holding the current page.
  const current = menu.find((e) => e.kind === "group" && e.group.items.some((i) => isOn(i.to, pathname)));
  const currentId = current?.kind === "group" ? current.group.id : null;
  const [open, setOpen] = useState<string | null>(currentId);
  useEffect(() => setOpen(currentId), [currentId]);

  return (
    <aside data-dark={dark || undefined}
      className={cx(
        floating && "[&_.nav-indicator]:hidden", "sidebar group/side z-30 shrink-0 flex-col transition-[width] duration-300 ease-out",
        floating
          ? "sticky top-3 m-3 mr-0 h-[calc(100dvh-1.5rem)] rounded-2xl border border-white/70 bg-white/70 shadow-[0_10px_40px_-12px_rgba(15,20,35,0.18)] ring-1 ring-slate-900/5 backdrop-blur-xl"
          : "sticky top-0 h-dvh border-r",
        dark ? "sidebar-dark border-black/60 text-white" : !floating && "sidebar-light border-slate-200/80",
        collapsed ? "w-[72px]" : "w-[256px] 2xl:w-[272px]",
        className,
      )}>
      {/* Brand */}
      <div className={cx("flex h-16 shrink-0 items-center gap-2", collapsed ? "justify-center px-2" : "justify-between px-4")}>
        <div className={cx("min-w-0", dark && "[&_span]:text-white")}>
          {collapsed ? <BrandMarkSquare branding={branding} /> : <BrandMark branding={branding} />}
        </div>
        {onClose && (
          <button type="button" aria-label={t("layout.closeMenu")} onClick={onClose} className={cx("rounded-lg p-1.5", dark ? "text-white/60 hover:bg-white/10" : "text-slate-500 hover:bg-slate-900/5")}>
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Quick search */}
      <div className={cx("shrink-0 pb-3", collapsed ? "px-3" : "px-3")}>
        <button type="button" data-tour="search" onClick={onSearch} aria-label={t("layout.search")}
          className={cx(
            "flex w-full items-center gap-2.5 rounded-xl text-sm transition",
            collapsed ? "justify-center py-2" : "px-3 py-1.5",
            dark ? "bg-white/[0.06] text-white/55 ring-1 ring-white/10 hover:bg-white/10 hover:text-white/80"
              : "bg-white/80 text-slate-400 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-slate-200 hover:text-slate-600 hover:ring-slate-300",
          )}>
          <Search className="h-4 w-4 shrink-0" />
          {!collapsed && <><span className="flex-1 text-left">{t("layout.searchDots")}</span><Kbd dark={dark}>{isMac ? "⌘" : "Ctrl"} K</Kbd></>}
        </button>
      </div>

      {/* Menu */}
      <nav data-tour="main-nav" className="flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden px-3 pb-4" aria-label={t("layout.mainNav")}>
        {menu.map((e) =>
          e.kind === "link" ? (
            <SideLink key={e.item.to} item={e.item} collapsed={collapsed} dark={dark} />
          ) : collapsed ? (
            <CollapsedGroup key={e.group.id} group={e.group} dark={dark} active={e.group.id === currentId} />
          ) : (
            <SideGroup key={e.group.id} group={e.group} dark={dark} active={e.group.id === currentId}
              open={open === e.group.id} onToggle={() => setOpen((o) => (o === e.group.id ? null : e.group.id))} />
          ),
        )}
      </nav>

      {/* Account */}
      <div className={cx("shrink-0 border-t p-3", dark ? "border-white/10" : "border-slate-200/80")}>
        <AccountMenu me={me} onSignOut={onSignOut} placement="up" compact={collapsed} dark={dark} />
        {onToggle && (
          <button type="button" onClick={onToggle} aria-label={collapsed ? t("layout.expandMenu") : t("layout.collapseMenu")}
            className={cx(
              "mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition",
              collapsed && "justify-center px-0",
              dark ? "text-white/40 hover:bg-white/5 hover:text-white/80" : "text-slate-400 hover:bg-slate-900/[0.04] hover:text-slate-700",
            )}>
            {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" /> {t("layout.collapse")}</>}
          </button>
        )}
      </div>
    </aside>
  );
}

/** The icon tile used by top-level menu rows. */
function Tile({ icon: Icon, active, dark }: { icon: NavItem["icon"]; active: boolean; dark: boolean }) {
  return (
    <span className={cx(
      "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-all duration-200",
      active
        ? dark ? "bg-gradient-to-br from-[#e3cf98] to-[#a88d4e] text-[#16161a] shadow-[0_4px_14px_-4px_rgba(201,179,126,0.6)]" : "brand-tile text-white"
        : dark ? "text-white/55 group-hover/link:text-white" : "text-slate-500 group-hover/link:text-slate-800",
    )}>
      <Icon className="h-[18px] w-[18px]" strokeWidth={active ? 2.2 : 1.8} />
    </span>
  );
}

const rowBase = "group/link relative flex w-full items-center gap-3 rounded-xl text-[0.875rem] font-medium transition-all duration-200";
const rowTone = (active: boolean, dark: boolean) => dark
  ? active ? "bg-gradient-to-r from-white/[0.12] to-white/[0.04] text-[#f1e4bf] ring-1 ring-[#c9b37e]/25" : "text-white/65 hover:bg-white/[0.06] hover:text-white"
  : active ? "bg-white text-slate-900 shadow-[0_1px_2px_rgba(20,20,30,0.06),0_6px_16px_-8px_rgba(20,20,30,0.18)] ring-1 ring-slate-900/[0.06]" : "text-slate-600 hover:bg-slate-900/[0.04] hover:text-slate-900";

function SideLink({ item, collapsed, dark }: { item: NavItem; collapsed: boolean; dark: boolean }) {
  return (
    <NavLink to={item.to} end={item.to === "/"} aria-label={collapsed ? item.label : undefined}
      className={({ isActive }) => cx(rowBase, collapsed ? "justify-center p-1.5" : "py-1 pl-1 pr-3", rowTone(isActive, dark))}>
      {({ isActive }) => (
        <>
          {isActive && !collapsed && <span aria-hidden className={cx("nav-indicator absolute -left-3 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full", dark ? "bg-[#c9b37e]" : "bg-brand")} />}
          <Tile icon={item.icon} active={isActive} dark={dark} />
          {!collapsed && <span className="truncate">{item.label}</span>}
          {collapsed && <Tip>{item.label}</Tip>}
        </>
      )}
    </NavLink>
  );
}

/** A module heading; a click opens it to show its pages (and closes the others). */
function SideGroup({ group, dark, active, open, onToggle }: { group: NavGroup; dark: boolean; active: boolean; open: boolean; onToggle: () => void }) {
  const id = `menu-${group.id}`;
  return (
    <div>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={id}
        className={cx(rowBase, "py-1 pl-1 pr-2", active && !open ? rowTone(true, dark) : rowTone(false, dark))}>
        <Tile icon={group.icon} active={active} dark={dark} />
        <span className="flex-1 truncate text-left">{group.label}</span>
        {!open && <span className={cx("rounded-md px-1.5 text-[0.68rem] font-semibold", dark ? "bg-white/10 text-white/50" : "bg-slate-900/[0.05] text-slate-400")}>{group.items.filter((i) => !i.setup).length}</span>}
        <ChevronDown className={cx("h-4 w-4 shrink-0 transition-transform duration-200", open ? "rotate-180" : "", dark ? "text-white/40" : "text-slate-400")} />
      </button>
      {/* Height animates via grid rows, so long modules still open smoothly. */}
      <div id={id} className={cx("grid transition-[grid-template-rows] duration-200 ease-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <ul className="overflow-hidden">
          <div className={cx("relative ml-[19px] mt-0.5 mb-1.5 border-l pl-3", dark ? "border-white/10" : "border-slate-200")}>
            {group.items.map((i) => (
              <li key={i.to} className="list-none">
                <NavLink to={i.to} end tabIndex={open ? undefined : -1}
                  className={({ isActive }) => cx(
                    "relative flex items-center gap-2 rounded-lg px-2.5 py-[7px] text-[0.84rem] transition",
                    dark
                      ? isActive ? "bg-white/[0.08] font-medium text-[#f1e4bf]" : "text-white/55 hover:bg-white/[0.05] hover:text-white"
                      : isActive ? "bg-white font-medium text-slate-900 shadow-[0_1px_2px_rgba(20,20,30,0.06)] ring-1 ring-slate-900/[0.05]" : "text-slate-500 hover:bg-slate-900/[0.04] hover:text-slate-900",
                  )}>
                  {({ isActive }) => (
                    <>
                      {isActive && <span aria-hidden className={cx("absolute -left-[13.5px] top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full", dark ? "bg-[#c9b37e]" : "bg-brand")} />}
                      <span className="truncate">{i.label}</span>
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </div>
        </ul>
      </div>
    </div>
  );
}

/** Collapsed sidebar: a module is an icon; a click pops its pages out to the side. */
function CollapsedGroup({ group, dark, active }: { group: NavGroup; dark: boolean; active: boolean }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setRect(null), [pathname]);
  useEffect(() => {
    if (!rect) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !btn.current?.contains(t)) setRect(null);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setRect(null); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [rect]);
  // Keep the pop-out on screen when the module sits low in the menu.
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    if (!rect || !panel.current) return;
    const h = panel.current.offsetHeight;
    setTop(Math.max(8, Math.min(rect.top - 8, window.innerHeight - h - 8)));
  }, [rect]);
  return (
    <>
      <button ref={btn} type="button" aria-label={group.label} aria-expanded={!!rect}
        onClick={() => setRect((r) => (r ? null : btn.current!.getBoundingClientRect()))}
        className={cx(rowBase, "justify-center p-1.5", rowTone(active || !!rect, dark))}>
        <Tile icon={group.icon} active={active} dark={dark} />
        {!rect && <Tip>{group.label}</Tip>}
      </button>
      {rect && createPortal(
        <div ref={panel} style={{ top, left: rect.right + 10 }}
          className="pop-in fixed z-[70] w-60 rounded-2xl border border-slate-200/80 bg-white/95 p-1.5 text-slate-900 shadow-[0_20px_50px_-12px_rgba(15,20,35,0.3)] backdrop-blur-xl">
          <p className="px-2.5 pb-1 pt-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{group.label}</p>
          {group.items.map((i) => <DropRow key={i.to} item={i} />)}
        </div>,
        document.body,
      )}
    </>
  );
}

function Tip({ children }: { children: ReactNode }) {
  return (
    <span role="tooltip" className="pointer-events-none absolute left-full z-50 ml-3 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white opacity-0 shadow-lg transition group-hover/link:opacity-100">
      {children}
    </span>
  );
}

/** A page in a drop-down or pop-out list: icon, name and a one-line hint. */
function DropRow({ item }: { item: NavItem }) {
  const Icon = item.icon;
  return (
    <NavLink to={item.to} end className={({ isActive }) => cx("flex items-center gap-3 rounded-xl px-2.5 py-2 transition", isActive ? "bg-slate-100" : "hover:bg-slate-50")}>
      <span className="brand-tile-soft flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"><Icon className="h-4 w-4" /></span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium text-slate-900">{item.label}</span>
        <span className="block truncate text-xs text-slate-500">{item.hint}</span>
      </span>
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
  const t = useT();
  const { pathname } = useLocation();
  const here = useNav().find(pathname);
  const deeper = here && pathname !== here.item.to;
  return (
    <header className="sticky top-0 z-20 border-b border-slate-200/60 bg-paper/70 backdrop-blur-xl">
      <div className={cx(CONTAINER, "flex h-14 items-center gap-3 lg:h-16")}>
        <button type="button" data-tour="menu-button" aria-label={t("layout.openMenu")} onClick={onMenu} className="-ml-1.5 rounded-lg p-1.5 text-slate-600 hover:bg-slate-900/5 lg:hidden">
          <MenuIcon className="h-5 w-5" />
        </button>
        <nav aria-label={t("layout.breadcrumb")} className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
          {here?.group && (
            <>
              <span className="hidden truncate text-slate-400 sm:inline">{here.group.label}</span>
              <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-slate-300 sm:inline" />
            </>
          )}
          {deeper ? (
            <>
              <Link to={here.item.to} className="truncate text-slate-500 hover:text-slate-900">{here.item.label}</Link>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-300" />
              <span className="truncate font-medium text-slate-900">{t("layout.details")}</span>
            </>
          ) : (
            <span className="truncate font-medium text-slate-900">{here?.item.label ?? t("layout.dashboard")}</span>
          )}
        </nav>
        <button type="button" data-tour="search" onClick={onSearch} className="hidden items-center gap-2 rounded-full bg-white/80 py-1.5 pl-3 pr-1.5 text-sm text-slate-400 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-slate-200 transition hover:text-slate-600 hover:ring-slate-300 md:flex">
          <Search className="h-4 w-4" /> <span className="pr-6">{t("layout.jumpTo")}</span> <Kbd>{isMac ? "⌘" : "Ctrl"} K</Kbd>
        </button>
        <button type="button" onClick={onSearch} aria-label={t("layout.search")} className="rounded-full p-2 text-slate-500 hover:bg-slate-900/5 md:hidden">
          <Search className="h-5 w-5" />
        </button>
        <HelpButton />
        <span data-tour="account-menu"><AccountMenu me={me} onSignOut={onSignOut} placement="down" compact /></span>
      </div>
    </header>
  );
}

/* ───────────────────────────── Top bar (Minimal theme) ───────────────────────────── */

function TopBar({ menu, branding, me, onSignOut, onSearch, onMenu }: BarProps & { onMenu: () => void }) {
  const t = useT();
  const { pathname } = useLocation();
  const pill = (active: boolean) => cx(
    "flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition",
    active ? "bg-slate-900 text-white shadow-sm" : "text-slate-600 hover:bg-slate-900/5 hover:text-slate-900",
  );
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-paper/75 backdrop-blur-xl">
      <div className={cx(CONTAINER, "flex h-14 items-center gap-3 lg:h-16")}>
        <button type="button" data-tour="menu-button" aria-label={t("layout.openMenu")} onClick={onMenu} className="-ml-1.5 rounded-lg p-1.5 text-slate-600 hover:bg-slate-900/5 lg:hidden">
          <MenuIcon className="h-5 w-5" />
        </button>
        <div className="shrink-0 whitespace-nowrap"><BrandMark branding={branding} /></div>
        <nav data-tour="main-nav" aria-label={t("layout.mainNav")} className="ml-4 hidden flex-1 items-center gap-1 lg:flex">
          {menu.map((e) => {
            if (e.kind === "link") {
              const Icon = e.item.icon;
              return (
                <NavLink key={e.item.to} to={e.item.to} end={e.item.to === "/"} className={({ isActive }) => pill(isActive)}>
                  <Icon className="h-4 w-4" strokeWidth={1.9} />{e.item.label}
                </NavLink>
              );
            }
            const g = e.group;
            const on = g.items.some((i) => isOn(i.to, pathname));
            return (
              <Popover key={g.id} align="left" button={(open) => (
                <span className={pill(on || open)}><g.icon className="h-4 w-4" strokeWidth={1.9} />{g.label}<ChevronDown className={cx("h-3.5 w-3.5 transition", open && "rotate-180")} /></span>
              )}>
                <div className={cx("grid gap-0.5 p-1.5", g.items.length > 4 ? "w-[520px] grid-cols-2" : "w-72")}>
                  {g.items.map((i) => <DropRow key={i.to} item={i} />)}
                </div>
              </Popover>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" data-tour="search" onClick={onSearch} aria-label={t("layout.search")} className="flex items-center gap-2 rounded-full p-2 text-slate-500 ring-1 ring-slate-200 transition hover:text-slate-800 hover:ring-slate-300 md:py-1.5 md:pl-3 md:pr-1.5">
            <Search className="h-4 w-4" /><span className="hidden pr-4 text-sm text-slate-400 md:inline">{t("layout.search")}</span><span className="hidden md:inline"><Kbd>{isMac ? "⌘" : "Ctrl"} K</Kbd></span>
          </button>
          <HelpButton />
          <span data-tour="account-menu"><AccountMenu me={me} onSignOut={onSignOut} placement="down" compact /></span>
        </div>
      </div>
    </header>
  );
}

/* ───────────────────────────── Account menu ───────────────────────────── */

function AccountMenu({ me, onSignOut, placement, compact, dark }: { me: Me; onSignOut: () => void; placement: "up" | "down"; compact?: boolean; dark?: boolean }) {
  const t = useT();
  const canSecurity = me?.permissions.includes("platform.settings.manage");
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
        <span className={cx("flex items-center justify-center rounded-full p-0.5 ring-2 ring-transparent transition hover:ring-slate-300", placement === "up" && "w-full")} aria-label={t("layout.account")}>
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
        <MenuRow to="/me/appearance" icon={<Palette className="h-4 w-4" />}>{t("layout.myAppearance")}</MenuRow>
        {canSecurity && <MenuRow to="/settings/security" icon={<ShieldCheck className="h-4 w-4" />}>{t("layout.security")}</MenuRow>}
        {me?.permissions.includes(VIEW_AS) && <MenuRow to="/view-as" icon={<Eye className="h-4 w-4" />}>{t("viewAs.menu")}</MenuRow>}
        <div className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm text-slate-700">
          <span>{t("language.label")}</span>
          <LanguagePicker className="[&_select]:max-w-[9.5rem] [&_svg]:hidden" />
        </div>
        <button type="button" onClick={onSignOut} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-700 hover:bg-red-50 hover:text-red-700">
          <LogOut className="h-4 w-4" /> {t("layout.signOut")}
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

function CommandPalette({ pages, onClose, onSignOut }: { pages: Nav["pages"]; onClose: () => void; onSignOut: () => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const navigate = useNavigate();
  const listRef = useRef<HTMLUListElement>(null);
  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const found = pages.filter((p) => !needle || `${p.item.label} ${p.item.hint} ${p.group?.label ?? ""}`.toLowerCase().includes(needle));
    const actions = `sign out log out ${t("layout.signOut")}`.toLowerCase().includes(needle) || !needle ? [{ id: "signout" as const }] : [];
    return [...found.map((p) => ({ id: "page" as const, ...p })), ...actions];
  }, [q, pages, t]);
  useEffect(() => setSel(0), [q]);
  useEffect(() => { listRef.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" }); }, [sel]);
  const run = (i: number) => {
    const r = results[i];
    if (!r) return;
    onClose();
    if (r.id === "page") navigate(r.item.to); else onSignOut();
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-4 pt-[10vh]" role="dialog" aria-modal="true" aria-label={t("layout.quickSearch")}>
      <div className="fade-in absolute inset-0 bg-slate-950/30 backdrop-blur-sm" onClick={onClose} />
      <div className="pop-in relative w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_30px_80px_-20px_rgba(15,20,35,0.45)]">
        <div className="flex items-center gap-3 border-b border-slate-100 px-4">
          <Search className="h-5 w-5 text-slate-400" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("layout.searchPlaceholder")}
            className="h-14 flex-1 bg-transparent text-[0.95rem] text-slate-900 outline-none placeholder:text-slate-400"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              else if (e.key === "Enter") { e.preventDefault(); run(sel); }
              else if (e.key === "Escape") onClose();
            }} />
          <Kbd>Esc</Kbd>
        </div>
        <ul ref={listRef} className="max-h-[min(60vh,480px)] overflow-y-auto p-2">
          {results.length === 0 && <li className="px-3 py-8 text-center text-sm text-slate-500">{t("layout.noMatch", { q })}</li>}
          {results.map((r, i) => {
            const active = i === sel;
            const Icon = r.id === "page" ? r.item.icon : LogOut;
            return (
              <li key={r.id === "page" ? r.item.to : r.id} data-i={i}>
                <button type="button" onMouseEnter={() => setSel(i)} onClick={() => run(i)}
                  className={cx("flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition", active ? "bg-slate-100" : "")}>
                  <span className={cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", active ? "brand-tile text-white" : "bg-slate-100 text-slate-500")}>
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-slate-900">{r.id === "page" ? r.item.label : t("layout.signOut")}</span>
                    <span className="block truncate text-xs text-slate-500">{r.id === "page" ? r.item.hint : t("layout.endSession")}</span>
                  </span>
                  <span className="text-[0.7rem] font-medium uppercase tracking-wider text-slate-400">{r.id === "page" ? r.group?.label ?? t("layout.overview") : t("layout.action")}</span>
                  {active && <CornerDownLeft className="h-4 w-4 text-slate-400" />}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-4 border-t border-slate-100 bg-slate-50/70 px-4 py-2 text-xs text-slate-500">
          <span><Kbd>↑</Kbd> <Kbd>↓</Kbd> {t("layout.toMove")}</span><span><Kbd>↵</Kbd> {t("layout.toOpen")}</span>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Page header ───────────────────────────── */

export function PageHeader({ title, subtitle, actions, icon }: { title: string; subtitle?: string; actions?: ReactNode; icon?: ReactNode }) {
  const t = useT();
  const { pathname } = useLocation();
  const here = useNav().find(pathname);
  const Icon = here?.item.icon ?? LayoutDashboard;
  return (
    <div data-tour="page-header" className="mb-6 flex flex-wrap items-end justify-between gap-4 lg:mb-8">
      <div data-tour="page-title" className="flex min-w-0 items-start gap-4">
        {icon ?? (
          <span className="brand-tile hidden h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-white sm:flex">
            <Icon className="h-6 w-6" strokeWidth={1.9} />
          </span>
        )}
        <div className="min-w-0">
          <p className="text-brand-ink mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.16em]">{here?.group?.label ?? t("layout.overview")}</p>
          <h1 className="font-display text-[1.65rem] leading-[1.1] text-slate-900 sm:text-[2rem]">{title}</h1>
          {subtitle && <p className="mt-2 max-w-3xl text-[0.92rem] leading-relaxed text-slate-500">{subtitle}</p>}
        </div>
      </div>
      {actions && <div data-tour="page-actions" className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}


const BANNER_KEY = "kkbss.hide2faOffBanner";
const BANNER_EVENT = "kkbss:2fa-banner";

/** Whether this browser hides the "two-factor sign-in is off" reminder. Turning two-factor
 * back on clears it, so switching it off again later shows the reminder again. */
export function useTwoFactorBannerHidden(): [boolean, (hidden: boolean) => void] {
  const read = () => { try { return localStorage.getItem(BANNER_KEY) === "1"; } catch { return false; } };
  const [hidden, setHidden] = useState(read);
  useEffect(() => {
    const sync = () => setHidden(read());
    window.addEventListener(BANNER_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(BANNER_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);
  const set = (v: boolean) => {
    try { if (v) localStorage.setItem(BANNER_KEY, "1"); else localStorage.removeItem(BANNER_KEY); } catch { /* private window */ }
    setHidden(v);
    window.dispatchEvent(new Event(BANNER_EVENT));
  };
  return [hidden, set];
}

/** A reminder while two-factor sign-in is switched off for the whole platform. It can be
 * hidden; Settings > Security brings it back. */
function TwoFactorOffBanner({ me }: { me: Me | undefined }) {
  const t = useT();
  const [hidden, setHidden] = useTwoFactorBannerHidden();
  if (!me || me.two_factor_on || hidden) return null;
  const canFix = me.permissions.includes("platform.settings.manage");
  return (
    <div role="status" className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200/80 bg-gradient-to-r from-amber-50 to-orange-50/60 px-4 py-3 text-sm text-amber-900 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700"><ShieldAlert className="h-4 w-4" /></span>
      <span className="flex-1"><b className="font-semibold">{t("layout.twoFactorOff")}</b> {t("layout.twoFactorOffRest")}</span>
      {canFix && <Link to="/settings/security" className="rounded-lg bg-white px-3 py-1.5 font-medium text-amber-900 shadow-sm ring-1 ring-amber-200 hover:bg-amber-50">{t("layout.turnBackOn")}</Link>}
      <button type="button" onClick={() => setHidden(true)} title={t("layout.hideReminderHint")}
        className="rounded-lg px-3 py-1.5 font-medium text-amber-800 hover:bg-amber-100">{t("layout.hideReminder")}</button>
    </div>
  );
}
