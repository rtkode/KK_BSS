import { Signature } from "@/app/Signature";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PartnerHeaderCrumb } from "@/modules/network/PartnerHeaderCrumb";
import { partnerScopeOf } from "@/modules/network/scope";
import { ArrowLeft, Check, ChevronDown, House, ChevronLeft, ChevronRight, ChevronsUpDown, CircleHelp, CornerDownLeft, Eraser, ExternalLink, Eye, KeyRound, Languages, LayoutDashboard, LogOut, MonitorSmartphone, Menu as MenuIcon, PanelLeftClose, PanelLeftOpen, Palette, Search, ShieldAlert, SlidersHorizontal, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { api, call, setCsrfToken, type Branding } from "@/api/client";
import { useI18n, useT } from "@/i18n";
import { cx } from "@/ui";
import { BrandMark, useApplyBranding } from "./BrandingProvider";
import { initials, moduleHome, useNav, type Nav, type NavEntry, type NavGroup, type NavItem } from "./nav";
import { useCurrentBranding, useMe } from "./queries";
import { RefreshButton } from "./RefreshButton";
import { ViewOnlyBanner } from "./ViewOnlyBanner";
import { FocusLayoutContext } from "./focusLayout";
import { rememberSigninLayout, rememberSigninLook } from "./signinLook";
import { ThemePreviewContext, themeDef, type AppearancePreview, type NavStyle } from "./themes";
import { WalletBanner } from "@/modules/wallets/WalletBanner";
import { VIEW_AS, ViewAsBanner } from "@/modules/viewAs/ViewAs";
import { HelpProvider, useHelp } from "@/modules/help/HelpProvider";
import { HelpButton } from "@/modules/help/HelpCenter";
import { CampaignProgress } from "@/modules/campaigns/CampaignProgress";
import { AutomationButton } from "@/modules/automation/AutomationButton";
import { PublishLiveDialog, PublishLiveRow } from "@/modules/devtools/PublishLive";
import { UpdateAppDialog, UpdateAppRow } from "@/modules/devtools/UpdateApp";
import { DraftStage } from "./drafts/DraftStage";
import { BackButton, useBackTrail, type BackFallback } from "./BackButton";
import { DASHBOARD_IN_SIMPLE, LayoutContext, SimpleViewContext, layoutOf } from "./simple/simple";
import { CockpitBar, CockpitRail } from "./cockpit/CockpitShell";
import { forgetReturn } from "./returnTo";

type Me = ReturnType<typeof useMe>["data"];

const COLLAPSE_KEY = "kkbss.sidebar.collapsed";
const readCollapsed = () => { try { return localStorage.getItem(COLLAPSE_KEY) === "1"; } catch { return false; } };
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
/** This person's own theme and fonts laid over the account's (None: no personal choice).
 * Picking a theme without fonts uses that theme's own fonts. */
export function personalLook(b: Branding | undefined, me: Me | undefined): AppearancePreview | null {
  const mine = me?.appearance;
  if (!b || !mine || (!mine.theme && !mine.font_body && !mine.font_heading && !mine.font_color && !mine.menu_color && !mine.menu_weight)) return null;
  return {
    theme: themeDef(mine.theme ?? b.theme).id,
    font_body: mine.font_body ?? (mine.theme ? null : b.font_body ?? null),
    font_heading: mine.font_heading ?? (mine.theme ? null : b.font_heading ?? null),
    font_color: mine.font_color ?? null,
    menu_color: mine.menu_color ?? null,
    menu_weight: mine.menu_weight ?? null,
  };
}

const isOn = (to: string, pathname: string) => (to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`));
/** Width of the page content: fluid, but capped so lines stay readable on very wide screens. */
const CONTAINER = "mx-auto w-full max-w-[105rem] px-4 sm:px-6 lg:px-8 2xl:px-12";

export function AdminLayout() {
  const { data: me } = useMe();
  const { data: branding } = useCurrentBranding();
  useBackTrail();
  const [preview, setPreview] = useState<AppearancePreview | null>(null);
  const personal = personalLook(branding, me);
  useApplyBranding(branding, preview ?? personal);
  // The sign-in page follows this person's saved theme next time (light or dark).
  const savedTheme = me ? (personal?.theme ?? branding?.theme ?? null) : undefined;
  useEffect(() => { if (savedTheme !== undefined && !me?.view_as) rememberSigninLook(savedTheme); }, [savedTheme, me?.view_as]);
  const nav = themeDef(preview ? preview.theme : personal ? personal.theme : branding?.theme).nav;
  // Simple view: no menu at all, big tiles on the home page and a big Home button everywhere.
  const layout = layoutOf(me);
  const simple = layout === "simple";
  // Cockpit: the whole app on one screen that never scrolls (a module rail, one-screen home).
  const cockpit = layout === "cockpit";
  // The sign-in page matches next time: the simple view's own page, or the usual one.
  useEffect(() => { if (me && !me.view_as) rememberSigninLayout(simple ? "simple" : "full"); }, [me, simple]);
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/logout")),
    onSettled: () => {
      setCsrfToken(null);
      forgetReturn();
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
  // Focus: a page (an open ticket) folds the menu away for a while without touching the saved choice.
  // The menu button still opens it for a look; leaving focus puts things back as they were.
  const [focus, setFocus] = useState(false);
  const [peek, setPeek] = useState(false);
  useEffect(() => setPeek(false), [focus]);
  const menuFolded = focus ? !peek : collapsed;
  const toggleMenu = useCallback(() => (focus ? setPeek((v) => !v) : toggleCollapsed()), [focus, toggleCollapsed]);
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
      <FocusLayoutContext.Provider value={setFocus}>
      <SimpleViewContext.Provider value={simple}>
      <LayoutContext.Provider value={layout}>
      <HelpProvider>
      {cockpit ? (
      <div className="app-canvas cockpit-canvas flex h-dvh flex-col overflow-hidden" data-layout="cockpit">
        <ViewAsBanner me={me} />
        <CockpitBar branding={branding} onSearch={() => setPalette(true)} right={<>
          <CampaignProgress permissions={me?.permissions ?? []} />
          <AutomationButton permissions={me?.permissions ?? []} />
          <HelpButton />
          <span data-tour="account-menu"><UserMenu me={me} account={navData.account} onSignOut={signOut} placement="down" compact /></span>
        </>} />
        <div className="relative flex min-h-0 flex-1">
          <CockpitRail />
          <main data-cockpit-main className="cockpit-main min-w-0 flex-1 overflow-y-auto">
            <div className={cx("relative mx-auto w-full px-4 pt-5 sm:px-5 2xl:px-7", focus ? "max-w-none pb-4" : "max-w-[110rem] pb-5")}>
              <TwoFactorOffBanner me={me} />
              <WalletBanner me={me} />
              <ViewOnlyBanner />
              <DraftStage />
            </div>
          </main>
        </div>
        {palette && <CommandPalette pages={navData.pages} onClose={() => setPalette(false)} onSignOut={signOut} />}
      </div>
      ) : (
      <div className={cx("app-canvas min-h-screen", simple && "simple-canvas")} data-layout={simple ? "simple" : "full"}>
        <ViewAsBanner me={me} />
        {/* One tree for every theme, so switching menu styles never remounts the page. */}
        <div className={cx("flex min-h-screen", (nav === "topbar" || simple) && "flex-col")}>
          {simple ? (
            <SimpleBar account={navData.account} branding={branding} me={me} onSignOut={signOut} onSearch={() => setPalette(true)} />
          ) : nav === "topbar" ? (
            <TopBar menu={menu} account={navData.account} branding={branding} me={me} onSignOut={signOut} onSearch={() => setPalette(true)} onMenu={() => setDrawer(true)} />
          ) : (
            <SideBar menu={menu} account={navData.account} branding={branding} me={me} onSignOut={signOut} style={nav}
              collapsed={menuFolded} onToggle={toggleMenu} onSearch={() => setPalette(true)} className="hidden lg:flex" />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            {nav !== "topbar" && !simple && <HeaderBar me={me} account={navData.account} onSignOut={signOut} onSearch={() => setPalette(true)} onMenu={() => setDrawer(true)} />}
            <main className="flex-1">
              <div className={cx(CONTAINER, "relative", focus ? "max-w-none pb-4 pt-4 2xl:px-8" : "pb-16 pt-6 lg:pt-8")}>
                <TwoFactorOffBanner me={me} />
                <WalletBanner me={me} />
                <ViewOnlyBanner />
                <DraftStage />
              </div>
            </main>
          </div>
        </div>
        {drawer && !simple && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm" onClick={() => setDrawer(false)} />
            <SideBar menu={menu} account={navData.account} branding={branding} me={me} onSignOut={signOut} style={nav === "topbar" ? "sidebar" : nav}
              collapsed={false} onSearch={() => { setDrawer(false); setPalette(true); }} onClose={() => setDrawer(false)}
              className="relative flex max-w-[85vw] shadow-2xl" />
          </div>
        )}
        {palette && <CommandPalette pages={navData.pages} onClose={() => setPalette(false)} onSignOut={signOut} />}
      </div>
      )}
      </HelpProvider>
      </LayoutContext.Provider>
      </SimpleViewContext.Provider>
      </FocusLayoutContext.Provider>
    </ThemePreviewContext.Provider>
  );
}

type BarProps = { menu: NavEntry[]; account: NavGroup[]; branding?: Branding; me: Me; onSignOut: () => void; onSearch: () => void };

/* ───────────────────────────── Sidebar ───────────────────────────── */

function SideBar({ menu, account, branding, me, onSignOut, onSearch, style, collapsed, onToggle, onClose, className }: BarProps & {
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
  const iconBtn = cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition", dark ? "text-white/50 hover:bg-white/10 hover:text-white" : "text-slate-400 hover:bg-slate-900/[0.05] hover:text-slate-700");

  return (
    <aside data-dark={dark || undefined}
      className={cx(
        floating && "[&_.nav-indicator]:hidden", "sidebar group/side z-30 shrink-0 flex-col transition-[width] duration-300 ease-out",
        floating
          ? "sticky top-3 m-3 mr-0 h-[calc(100dvh-1.5rem)] rounded-2xl border border-white/70 bg-white/70 shadow-[0_10px_40px_-12px_rgba(15,20,35,0.18)] ring-1 ring-slate-900/5 backdrop-blur-xl"
          : "sticky top-0 h-dvh border-r",
        dark ? "sidebar-dark border-black/60 text-white" : !floating && "sidebar-light border-slate-200/80",
        collapsed ? "w-[64px]" : "w-[244px] 2xl:w-[256px]",
        className,
      )}>
      {/* Brand, and the button that folds the menu to icons */}
      <div className={cx("flex shrink-0 items-center gap-1", collapsed ? "h-[6.5rem] flex-col justify-center" : "h-14 justify-between pl-4 pr-2.5")}>
        <div className={cx("min-w-0 [&_img]:max-w-full", dark && "[&_span]:text-white")}>
          {collapsed ? <BrandMarkSquare branding={branding} /> : <BrandMark branding={branding} />}
        </div>
        {onClose ? (
          <button type="button" aria-label={t("layout.closeMenu")} onClick={onClose} className={iconBtn}><X className="h-5 w-5" /></button>
        ) : onToggle && (
          <button type="button" onClick={onToggle} aria-label={collapsed ? t("layout.expandMenu") : t("layout.collapseMenu")} title={collapsed ? t("layout.expandMenu") : t("layout.collapseMenu")} className={iconBtn}>
            {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px]" /> : <PanelLeftClose className="h-[18px] w-[18px]" />}
          </button>
        )}
      </div>

      {/* Quick search */}
      <div className="shrink-0 px-2.5 pb-2">
        <button type="button" data-tour="search" onClick={onSearch} aria-label={t("layout.search")}
          className={cx(
            "flex h-9 w-full items-center gap-2.5 rounded-lg text-[0.84rem] transition",
            collapsed ? "justify-center" : "px-2.5",
            dark ? "bg-white/[0.06] text-white/55 ring-1 ring-white/10 hover:bg-white/10 hover:text-white/80"
              : "bg-white/70 text-slate-400 ring-1 ring-slate-200/90 hover:bg-white hover:text-slate-600",
          )}>
          <Search className="h-4 w-4 shrink-0" />
          {!collapsed && <><span className="flex-1 text-left">{t("layout.searchDots")}</span><Kbd dark={dark}>{isMac ? "⌘" : "Ctrl"} K</Kbd></>}
        </button>
      </div>

      {/* Menu */}
      <nav data-tour="main-nav" className="flex-1 space-y-px overflow-y-auto overflow-x-hidden px-2.5 pb-3 pt-1" aria-label={t("layout.mainNav")}>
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

      {/* You: settings, language, help and sign out open from here */}
      <div className={cx("shrink-0 border-t p-2", dark ? "border-white/10" : "border-slate-200/80")}>
        <span data-tour="account-menu" className="block">
          <UserMenu me={me} account={account} onSignOut={onSignOut} placement={collapsed ? "side" : "up"} compact={collapsed} dark={dark} />
        </span>
      </div>
    </aside>
  );
}

const rowBase = "menu-row group/link relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[0.875rem] font-medium transition-colors duration-150";
const rowTone = (active: boolean, dark: boolean) => dark
  ? active ? "bg-white/[0.09] text-white" : "text-white/65 hover:bg-white/[0.05] hover:text-white"
  : active ? "bg-slate-900/[0.065] text-slate-900" : "text-slate-600 hover:bg-slate-900/[0.04] hover:text-slate-900";
const iconTone = (active: boolean, dark: boolean) => dark
  ? active ? "text-[#e3cf98]" : "menu-icon text-white/45 group-hover/link:text-white/80"
  : active ? "text-brand-ink" : "menu-icon text-slate-400 group-hover/link:text-slate-600";

function SideLink({ item, collapsed, dark }: { item: NavItem; collapsed: boolean; dark: boolean }) {
  const Icon = item.icon;
  const { pathname } = useLocation();
  // A link also lights up on the pages it stands for (Partner network: its partners' hub pages).
  const also = !!item.also?.some((to) => isOn(to, pathname));
  return (
    <NavLink to={item.to} end={item.to === "/"} aria-label={collapsed ? item.label : undefined}
      className={({ isActive }) => cx(rowBase, collapsed && "justify-center px-0", rowTone(isActive || also, dark))}>
      {({ isActive: hit }) => { const isActive = hit || also; return (
        <>
          {isActive && !collapsed && <span aria-hidden className={cx("nav-indicator absolute -left-2.5 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full", dark ? "bg-[#c9b37e]" : "bg-brand")} />}
          <Icon className={cx("h-[18px] w-[18px] shrink-0", iconTone(isActive, dark))} strokeWidth={isActive ? 2.1 : 1.8} />
          {!collapsed && <span className="truncate">{item.label}</span>}
          {collapsed && <Tip>{item.label}</Tip>}
        </>
      ); }}
    </NavLink>
  );
}

/** A module heading; a click opens it to show its pages (and closes the others). Pages with a
 * section (Customer Service) are listed under small headings. */
function SideGroup({ group, dark, active, open, onToggle }: { group: NavGroup; dark: boolean; active: boolean; open: boolean; onToggle: () => void }) {
  const t = useT();
  const id = `menu-${group.id}`;
  const Icon = group.icon;
  return (
    <div>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={id}
        className={cx(rowBase, rowTone(active && !open, dark), active && open && (dark ? "text-white" : "text-slate-900"))}>
        <Icon className={cx("h-[18px] w-[18px] shrink-0", iconTone(active, dark))} strokeWidth={active ? 2.1 : 1.8} />
        <span className="flex-1 truncate text-left">{group.label}</span>
        <ChevronRight className={cx("menu-icon h-3.5 w-3.5 shrink-0 transition-transform duration-200", open && "rotate-90", dark ? "text-white/35" : "text-slate-400")} />
      </button>
      {/* Height animates via grid rows, so long modules still open smoothly. */}
      <div id={id} className={cx("grid transition-[grid-template-rows] duration-200 ease-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <ul className="overflow-hidden">
          <div className={cx("relative ml-[18px] mb-1 mt-px border-l pl-2", dark ? "border-white/10" : "border-slate-200/90")}>
            {group.items.map((i, n) => (
              <li key={i.to} className="list-none">
                {i.section && i.section !== group.items[n - 1]?.section && (
                  <p className={cx("menu-head px-2.5 pb-0.5 pt-2.5 text-[0.65rem] font-semibold uppercase tracking-[0.12em]", dark ? "text-white/35" : "text-slate-400")}>
                    {t(`layout.sections.${i.section}`)}
                  </p>
                )}
                <NavLink to={i.to} end tabIndex={open ? undefined : -1}
                  className={({ isActive }) => cx(
                    "relative flex h-8 items-center gap-2 rounded-md px-2.5 text-[0.84rem] transition-colors", isActive ? "menu-sub-on" : "menu-sub",
                    dark
                      ? isActive ? "bg-white/[0.08] font-medium text-[#f1e4bf]" : "text-white/55 hover:bg-white/[0.05] hover:text-white"
                      : isActive ? "bg-slate-900/[0.065] font-medium text-slate-900" : "text-slate-500 hover:bg-slate-900/[0.04] hover:text-slate-900",
                  )}>
                  {({ isActive }) => (
                    <>
                      {isActive && <span aria-hidden className={cx("nav-sub-indicator absolute -left-[9.5px] top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full", dark ? "bg-[#c9b37e]" : "bg-brand")} />}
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
  const t = useT();
  const [rect, setRect] = useState<DOMRect | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setRect(null), [pathname]);
  useDismiss(!!rect, [panel, btn], () => setRect(null));
  // Keep the pop-out on screen when the module sits low in the menu.
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    if (!rect || !panel.current) return;
    const h = panel.current.offsetHeight;
    setTop(Math.max(8, Math.min(rect.top - 8, window.innerHeight - h - 8)));
  }, [rect]);
  const Icon = group.icon;
  return (
    <>
      <button ref={btn} type="button" aria-label={group.label} aria-expanded={!!rect}
        onClick={() => setRect((r) => (r ? null : btn.current!.getBoundingClientRect()))}
        className={cx(rowBase, "justify-center px-0", rowTone(active || !!rect, dark))}>
        <Icon className={cx("h-[18px] w-[18px]", iconTone(active, dark))} strokeWidth={active ? 2.1 : 1.8} />
        {!rect && <Tip>{group.label}</Tip>}
      </button>
      {rect && createPortal(
        <div ref={panel} style={{ top, left: rect.right + 10 }} className={cx(POP, "fixed z-[70] w-60 p-1.5")}>
          <p className="px-2.5 pb-1 pt-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{group.label}</p>
          {group.items.map((i, n) => (
            <div key={i.to}>
              {i.section && i.section !== group.items[n - 1]?.section && (
                <p className="px-2.5 pb-0.5 pt-2 text-[0.62rem] font-semibold uppercase tracking-[0.12em] text-slate-400">{t(`layout.sections.${i.section}`)}</p>
              )}
              <PopLink item={i} />
            </div>
          ))}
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

/** A compact page row in a pop-up menu: icon and name, the hint as a tooltip. */
function PopLink({ item }: { item: NavItem }) {
  const Icon = item.icon;
  return (
    <NavLink to={item.to} end title={item.hint || undefined}
      className={({ isActive }) => cx(POP_ROW, isActive && "bg-slate-100 font-medium text-slate-900")}>
      <Icon className="h-4 w-4 shrink-0 text-slate-400" /><span className="truncate">{item.label}</span>
    </NavLink>
  );
}

function BrandMarkSquare({ branding }: { branding?: Branding }) {
  const name = branding?.platform_name ?? "KK BSS";
  if (branding?.favicon_url) return <img src={branding.favicon_url} alt={name} className="h-8 w-8 rounded-lg object-contain" />;
  return <div className="brand-tile flex h-8 w-8 items-center justify-center rounded-lg text-xs font-bold text-white">{name.slice(0, 2).toUpperCase()}</div>;
}

/** Closes a pop-up on a click outside `inside` or on Escape. */
function useDismiss(open: boolean, inside: React.RefObject<HTMLElement | null>[], close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!inside.some((r) => r.current?.contains(e.target as Node))) latest.current(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") latest.current(); };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", esc); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

const POP = "pop-in rounded-xl border border-slate-200/80 bg-white/95 text-slate-900 shadow-[0_18px_48px_-12px_rgba(15,20,35,0.28)] backdrop-blur-xl";
const POP_ROW = "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[0.85rem] text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900";

/* ───────────────────────────── Header bar ───────────────────────────── */

function HeaderBar({ me, account, onSignOut, onSearch, onMenu }: { me: Me; account: NavGroup[]; onSignOut: () => void; onSearch: () => void; onMenu: () => void }) {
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
              <Link to={moduleHome(here.group)} className="hidden truncate text-slate-500 hover:text-slate-900 sm:inline">{here.group.label}</Link>
              <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-slate-300 sm:inline" />
            </>
          )}
          {deeper ? (
            <>
              <Link to={here.item.to} className="truncate text-slate-500 hover:text-slate-900">{here.item.label}</Link>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-300" />
              {partnerScopeOf(pathname) ? <PartnerHeaderCrumb pathname={pathname} /> : <span className="truncate font-medium text-slate-900">{t("layout.details")}</span>}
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
        <CampaignProgress permissions={me?.permissions ?? []} />
        <AutomationButton permissions={me?.permissions ?? []} />
        <HelpButton />
        {/* On a wide screen your menu is at the bottom of the sidebar. */}
        <span data-tour="account-menu" className="lg:hidden"><UserMenu me={me} account={account} onSignOut={onSignOut} placement="down" compact /></span>
      </div>
    </header>
  );
}

/* ───────────────────────────── Top bar (Minimal theme) ───────────────────────────── */

function TopBar({ menu, account, branding, me, onSignOut, onSearch, onMenu }: BarProps & { onMenu: () => void }) {
  const t = useT();
  const { pathname } = useLocation();
  const pill = (active: boolean) => cx(
    "flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition",
    active ? "bg-slate-900 text-white shadow-sm" : "menu-row text-slate-600 hover:bg-slate-900/5 hover:text-slate-900",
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
                <NavLink key={e.item.to} to={e.item.to} end={e.item.to === "/"} className={({ isActive }) => pill(isActive || !!e.item.also?.some((to) => isOn(to, pathname)))}>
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
          <CampaignProgress permissions={me?.permissions ?? []} />
          <AutomationButton permissions={me?.permissions ?? []} />
          <HelpButton />
          <span data-tour="account-menu"><UserMenu me={me} account={account} onSignOut={onSignOut} placement="down" compact /></span>
        </div>
      </div>
    </header>
  );
}

/* ───────────────────────────── Simple view bar ───────────────────────────── */

/**
 * The simple view's only bar: the logo, a big Home button (with where you are, and the other
 * pages of the same module as large pills) and your account. No menu to learn.
 */
function SimpleBar({ account, branding, me, onSignOut, onSearch }: Omit<BarProps, "menu">) {
  const t = useT();
  const { pathname, search } = useLocation();
  const nav = useNav();
  const atHome = pathname === "/" && !new URLSearchParams(search).get("view");
  const here = pathname === "/" ? undefined : nav.find(pathname);
  // The module as the home tiles show it (a partner hub's pages are tiles of their own there).
  const tile = here ? nav.tiles.find((e) => e.kind === "group" && e.group.items.some((i) => i.to === here.item.to)) : undefined;
  const group = tile?.kind === "group" && tile.group.items.length > 1 ? tile.group : undefined;
  const label = pathname === "/" ? (atHome ? null : t("layout.dashboard")) : here?.item.label ?? null;
  // On a phone the pills scroll sideways: keep the page you're on in view.
  useEffect(() => { document.querySelector(".simple-pill-on")?.scrollIntoView({ inline: "center", block: "nearest" }); }, [pathname]);
  return (
    <header data-simple-bar className="simple-bar sticky top-0 z-30">
      <div className={cx(CONTAINER, "flex h-[4.5rem] items-center gap-3 sm:gap-4")}>
        <Link to="/" aria-label={t("simple.home")} className={cx("shrink-0 whitespace-nowrap", !atHome && "hidden md:block")}><BrandMark branding={branding} /></Link>
        {!atHome && (
          <>
            <Link to="/" data-simple-home-button className="simple-home-btn">
              <House className="h-5 w-5" strokeWidth={2.3} /> <span>{t("simple.home")}</span>
            </Link>
            <nav aria-label={t("layout.breadcrumb")} className="flex min-w-0 flex-1 items-center gap-2 text-base sm:text-lg">
              {group && (
                <>
                  <Link to={`/?open=${encodeURIComponent(group.id)}`} className="hidden truncate text-slate-500 hover:text-slate-900 sm:inline">{group.label}</Link>
                  <ChevronRight className="hidden h-4 w-4 shrink-0 text-slate-300 sm:inline" />
                </>
              )}
              {label && <span className="truncate font-semibold text-slate-900">{label}</span>}
            </nav>
          </>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button type="button" data-tour="search" onClick={onSearch} aria-label={t("layout.search")} className="simple-round"><Search className="h-5 w-5" /></button>
          <CampaignProgress permissions={me?.permissions ?? []} />
          <HelpButton />
          <span data-tour="account-menu"><UserMenu me={me} account={account} onSignOut={onSignOut} placement="down" compact /></span>
        </div>
      </div>
      {group && (
        <div className={cx(CONTAINER, "simple-pills -mt-1 flex gap-2 overflow-x-auto pb-3")}>
          <Link to={`/?open=${encodeURIComponent(group.id)}`} className="simple-pill sm:hidden"><ArrowLeft className="h-4 w-4" />{group.label}</Link>
          {group.items.map((i) => {
            const on = here?.item.to === i.to;
            return (
              <Link key={i.to} to={i.to === "/" ? DASHBOARD_IN_SIMPLE : i.to} aria-current={on ? "page" : undefined} className={cx("simple-pill", on && "simple-pill-on")}>
                <i.icon className="h-4 w-4" />{i.label}
              </Link>
            );
          })}
        </div>
      )}
    </header>
  );
}

/* ───────────────────────────── Account menu ───────────────────────────── */

/**
 * The menu that opens from your name: your account, the admin modules (Settings, Master data,
 * Developers), language, help and sign out. Modules and language open a side panel on hover
 * or click, or, on a phone, slide in place of the list with a way back.
 */
/** One sign-in, several accounts (a partner's admin who also runs a reseller): switch here. */
function AccountSwitch({ accounts, rowProps }: { accounts: NonNullable<Me>["accounts"]; rowProps: object }) {
  const t = useT();
  const go = useMutation({
    mutationFn: (userId: string) => call(api.POST("/api/v1/auth/switch-account", { body: { user_id: userId } })),
    onSuccess: () => window.location.assign("/"),
  });
  return (
    <div className="mb-1" data-testid="account-switch">
      <p className="px-2.5 pb-0.5 pt-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">{t("layout.switchAccount")}</p>
      {accounts.map((a) => (
        <button key={a.user_id} type="button" disabled={a.current || go.isPending} {...rowProps} onClick={() => go.mutate(a.user_id)}
          className={cx(POP_ROW, a.current && "cursor-default bg-slate-50")}>
          <ChevronsUpDown className="h-4 w-4 text-slate-400" />
          <span className="min-w-0 flex-1 truncate text-left">{a.tenant_name}</span>
          <span className="text-[11px] text-slate-400">{t(`layout.accountType.${a.tenant_type}`)}</span>
          {a.current && <Check className="h-3.5 w-3.5 text-brand" />}
        </button>
      ))}
    </div>
  );
}

function UserMenu({ me, account, onSignOut, placement, compact, dark }: {
  me: Me; account: NavGroup[]; onSignOut: () => void; placement: "up" | "side" | "down"; compact?: boolean; dark?: boolean;
}) {
  const t = useT();
  const { languages, lang, choice, setLanguage, accountLanguage } = useI18n();
  const { openCenter } = useHelp();
  const hiddenScreens = me?.hidden_screens ?? [];
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<{ id: string; row: DOMRect } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const fly = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => { if (!open) setSub(null); }, [open]);
  useDismiss(open, [btn, panel, fly], () => setOpen(false));
  const narrow = typeof window !== "undefined" && window.innerWidth < 640;

  // Where the menu opens: above your name, beside the folded sidebar, or under the avatar.
  const [pos, setPos] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const W = window.innerWidth, H = window.innerHeight;
    const width = Math.min(placement === "up" ? Math.max(r.width, 264) : 272, W - 16);
    if (placement === "up") setPos({ left: Math.max(8, r.left), bottom: H - r.top + 6, width });
    else if (placement === "side") setPos({ left: r.right + 10, bottom: Math.max(8, H - r.bottom), width });
    else setPos({ right: Math.max(8, W - r.right), top: r.bottom + 8, width });
  }, [open, placement]);

  // The side panel sits next to the row that opened it, kept on screen.
  const [flyPos, setFlyPos] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    if (!sub || narrow || !panel.current || !fly.current) return;
    const p = panel.current.getBoundingClientRect();
    const w = fly.current.offsetWidth, h = fly.current.offsetHeight;
    const W = window.innerWidth, H = window.innerHeight;
    const left = p.right + 6 + w <= W - 8 ? p.right + 6 : Math.max(8, p.left - 6 - w);
    setFlyPos({ left, top: Math.max(8, Math.min(sub.row.top - 6, H - h - 8)) });
  }, [sub, narrow]);

  const openSub = (id: string, el: HTMLElement) => setSub({ id, row: el.getBoundingClientRect() });
  const plain = { onMouseEnter: () => !narrow && setSub(null) };
  const langName = (code: string) => languages.find((l) => l.code === code)?.name ?? code;

  const avatar = (size: string) => (
    <span className={cx("brand-avatar flex shrink-0 items-center justify-center rounded-full font-semibold text-white", size)}>{initials(me?.full_name)}</span>
  );
  const SubRow = ({ id, icon, label, value }: { id: string; icon: ReactNode; label: string; value?: string }) => (
    <button type="button" aria-haspopup="menu" aria-expanded={sub?.id === id}
      onMouseEnter={(e) => !narrow && openSub(id, e.currentTarget)} onClick={(e) => openSub(id, e.currentTarget)}
      className={cx(POP_ROW, sub?.id === id && "bg-slate-100 text-slate-900")}>
      <span className="text-slate-400">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {value && <span className="truncate text-xs text-slate-400">{value}</span>}
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
    </button>
  );

  const isSuper = !!me?.roles.includes("super_admin") && !me?.view_as;
  const canViewAs = !!me?.permissions.includes(VIEW_AS);
  const showAppearance = !hiddenScreens.includes("/me/appearance");
  const showDevices = !!me?.devices_page_on && !me?.view_as;
  const showLanguage = languages.length > 1 && !hiddenScreens.includes("/me/language");
  const hasPrefs = showAppearance || showDevices || showLanguage;
  const hasTools = isSuper || canViewAs;
  const SectionLabel = ({ children }: { children: ReactNode }) => (
    <p className="px-2.5 pb-0.5 pt-1.5 text-[0.66rem] font-semibold uppercase tracking-[0.14em] text-slate-400" {...plain}>{children}</p>
  );
  const Divider = () => <div className="my-1 h-px bg-slate-100" {...plain} />;

  const subContent = (id: string): { title: string; body: ReactNode } | null => {
    if (id === "prefs") {
      const pick = (code: string | null) => { void setLanguage(code); };
      const Opt = ({ code, label }: { code: string | null; label: string }) => (
        <button type="button" role="menuitemradio" aria-checked={choice === code} onClick={() => pick(code)}
          className={cx(POP_ROW, "pl-[2.1rem]", choice === code && "font-medium text-slate-900")}>
          <span className="flex-1 truncate">{label}</span>
          {choice === code && <Check className="h-4 w-4 text-brand-ink" />}
        </button>
      );
      return {
        title: t("layout.myPreferences"),
        body: <>
          {showAppearance && <Link to="/me/appearance" className={POP_ROW}><Palette className="h-4 w-4 text-slate-400" />{t("layout.myAppearance")}</Link>}
          {showDevices && <Link to="/me/devices" className={POP_ROW}><MonitorSmartphone className="h-4 w-4 text-slate-400" />{t("layout.myDevices")}</Link>}
          {showLanguage && <>
            {(showAppearance || showDevices) && <div className="my-1 h-px bg-slate-100" />}
            <p className="flex items-center gap-2.5 px-2.5 pb-0.5 pt-1 text-[0.85rem] text-slate-500"><Languages className="h-4 w-4 text-slate-400" />{t("language.label")}</p>
            <Opt code={null} label={t("language.accountDefault", { name: langName(accountLanguage) })} />
            {languages.map((l) => <Opt key={l.code} code={l.code} label={l.name} />)}
          </>}
        </>,
      };
    }
    if (id === "tools") {
      return {
        title: t("layout.adminTools"),
        body: <>
          {isSuper && (
            <button type="button" data-testid="open-license-manager" className={POP_ROW}
              onClick={() => { setOpen(false); window.open("/license-manager", "kk-license-manager", "popup,width=1440,height=920"); }}>
              <KeyRound className="h-4 w-4 text-slate-400" />
              <span className="flex-1 text-left">{t("licenses.menu")}</span>
              <ExternalLink className="h-3.5 w-3.5 text-slate-400" />
            </button>
          )}
          {canViewAs && <Link to="/view-as" className={POP_ROW}><Eye className="h-4 w-4 text-slate-400" />{t("viewAs.menu")}</Link>}
          {isSuper && <Link to="/settings/database?tab=remove" data-testid="open-remove-data" className={POP_ROW}><Eraser className="h-4 w-4 text-slate-400" />{t("layout.removeData")}</Link>}
          {isSuper && <UpdateAppRow className={POP_ROW} rowProps={{}} onOpen={() => { setOpen(false); setUpdating(true); }} />}
          {isSuper && <PublishLiveRow className={POP_ROW} rowProps={{}} onOpen={() => { setOpen(false); setPublishing(true); }} />}
        </>,
      };
    }
    const g = account.find((x) => x.id === id);
    return g ? { title: g.label, body: g.items.map((i) => <PopLink key={i.to} item={i} />) } : null;
  };
  const opened = sub ? subContent(sub.id) : null;
  const [updating, setUpdating] = useState(false);
  const [publishing, setPublishing] = useState(false);

  return (
    <>
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={t("layout.account")} onClick={() => setOpen((v) => !v)}
        className={cx("block w-full outline-none", !(placement === "up" && !compact) && "w-auto", placement === "side" && "mx-auto")}>
        {placement === "up" && !compact ? (
          <span className={cx("flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors",
            open ? (dark ? "bg-white/[0.08]" : "bg-slate-900/[0.06]") : dark ? "hover:bg-white/[0.06]" : "hover:bg-slate-900/[0.04]")}>
            {avatar("h-8 w-8 text-xs")}
            <span className="min-w-0 flex-1">
              <span className={cx("block truncate text-[0.84rem] font-medium leading-tight", dark ? "text-white" : "text-slate-900")}>{me?.full_name}</span>
              <span className={cx("block truncate text-xs leading-tight", dark ? "text-white/45" : "text-slate-500")}>{me?.tenant_name}</span>
            </span>
            <ChevronsUpDown className={cx("h-4 w-4 shrink-0", dark ? "text-white/40" : "text-slate-400")} />
          </span>
        ) : (
          <span className="flex items-center justify-center rounded-full p-0.5 ring-2 ring-transparent transition hover:ring-slate-300">{avatar("h-8 w-8 text-xs")}</span>
        )}
      </button>
      {open && createPortal(
        <div ref={panel} role="menu" style={pos} className={cx(POP, "fixed z-[70] p-1.5")}>
          {narrow && sub && opened ? (
            <>
              <button type="button" onClick={() => setSub(null)} className={cx(POP_ROW, "font-medium text-slate-900")}>
                <ChevronLeft className="h-4 w-4 text-slate-400" /> {opened.title}
              </button>
              <div className="my-1 h-px bg-slate-100" />
              <div className="max-h-[60vh] overflow-y-auto">{opened.body}</div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2.5 px-2.5 pb-2 pt-1.5" {...plain}>
                {avatar("h-9 w-9 text-sm")}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{me?.full_name}</p>
                  <p className="truncate text-xs text-slate-500">{me?.email}</p>
                </div>
              </div>
              <p className="mx-1 mb-1 truncate rounded-md bg-slate-50 px-2 py-1.5 text-xs text-slate-500" {...plain}>
                <span className="font-medium text-slate-700">{me?.tenant_name}</span>
                {me?.roles.length ? <> · {me.roles.join(", ")}</> : null}
              </p>
              {(me?.accounts?.length ?? 0) > 1 && !me?.view_as && <AccountSwitch accounts={me!.accounts} rowProps={plain} />}
              {(account.length > 0 || hasTools) && <><Divider /><SectionLabel>{t("layout.sectionAdmin")}</SectionLabel></>}
              {account.map((g) => {
                const Icon = g.icon;
                return <SubRow key={g.id} id={g.id} icon={<Icon className="h-4 w-4" />} label={g.label} />;
              })}
              {hasTools && <SubRow id="tools" icon={<Wrench className="h-4 w-4" />} label={t("layout.adminTools")} />}
              <Divider />
              <SectionLabel>{t("layout.sectionYou")}</SectionLabel>
              {hasPrefs && <SubRow id="prefs" icon={<SlidersHorizontal className="h-4 w-4" />} label={t("layout.myPreferences")} value={showLanguage ? langName(lang) : undefined} />}
              <button type="button" className={POP_ROW} {...plain} onClick={() => { setOpen(false); openCenter(true); }}>
                <CircleHelp className="h-4 w-4 text-slate-400" />{t("layout.helpGuides")}
              </button>
              <div className="my-1 h-px bg-slate-100" />
              <button type="button" onClick={onSignOut} {...plain} className={cx(POP_ROW, "hover:bg-red-50 hover:text-red-700")}>
                <LogOut className="h-4 w-4 text-slate-400" /> {t("layout.signOut")}
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
      {updating && <UpdateAppDialog onClose={() => setUpdating(false)} />}
      {publishing && <PublishLiveDialog onClose={() => setPublishing(false)} />}
      {open && !narrow && sub && opened && createPortal(
        <div ref={fly} role="menu" aria-label={opened.title} style={flyPos} className={cx(POP, "fixed z-[71] max-h-[calc(100vh-16px)] w-60 overflow-y-auto p-1.5")}>
          <p className="px-2.5 pb-1 pt-1 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{opened.title}</p>
          {opened.body}
        </div>,
        document.body,
      )}
    </>
  );
}

/** A button that opens a floating panel; closes on outside click, Escape or navigation. */
function Popover({ button, children, align = "left" }: { button: (open: boolean) => ReactNode; children: ReactNode; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useDismiss(open, [ref], () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="block outline-none">
        {button(open)}
      </button>
      {open && (
        <div className={cx(POP, "absolute top-full z-50 mt-2 rounded-2xl", align === "right" ? "right-0" : "left-0")}>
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
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-4 pt-[10vh]" data-nav-chrome role="dialog" aria-modal="true" aria-label={t("layout.quickSearch")}>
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

/** Sits beside the page icon, lined up with its middle (the icon is 48px, 56px for partner logos). */
const BACK_CLS = "mt-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-white/80 text-slate-600 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:border-slate-300 hover:bg-white hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 -mr-1.5";

/** The top of a page. The line under the title stays on one small line so the page's data gets the
 *  room (hover shows it all when it is cut); `subtitleIsData` keeps it at reading size where it
 *  holds facts (a customer's email, a SIM's supplier) instead of a description.
 *  `refresh` adds the shared refresh button, for pages whose data can change while they are open
 *  (lists, dashboards, inboxes); leave it off forms and settings. */
export function PageHeader({ title, subtitle, subtitleIsData, actions, icon, refresh, eyebrow, back }: {
  title: string; subtitle?: string; subtitleIsData?: boolean; actions?: ReactNode; icon?: ReactNode; refresh?: boolean; eyebrow?: string;
  /** The page to go back to when it wasn't opened from another page (false: never show the back button). */
  back?: BackFallback | false;
}) {
  const t = useT();
  const { pathname } = useLocation();
  const here = useNav().find(pathname);
  const Icon = here?.item.icon ?? LayoutDashboard;
  return (
    <div data-tour="page-header" className="mb-6 flex flex-wrap items-end justify-between gap-4 lg:mb-8">
      <div data-tour="page-title" className="flex min-w-0 flex-1 basis-80 items-start gap-4">
        {back !== false && <BackButton fallback={back || undefined} className={BACK_CLS} />}
        {icon ?? (
          <span className="brand-tile hidden h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-white sm:flex">
            <Icon className="h-6 w-6" strokeWidth={1.9} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="page-eyebrow text-brand-ink mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.16em]">{eyebrow ?? here?.group?.label ?? t("layout.overview")}</p>
          <h1 className="font-display text-[1.65rem] leading-[1.1] text-slate-900 sm:text-[2rem]"><Signature>{title}</Signature></h1>
          {subtitle && (
            <p title={subtitle} className={cx("mt-1 truncate leading-normal", subtitleIsData ? "text-[0.92rem] text-slate-500" : "text-[0.6875rem] text-slate-600")}>{subtitle}</p>
          )}
        </div>
      </div>
      {(actions || refresh) && (
        <div className="flex flex-wrap items-center gap-2">
          {refresh && <RefreshButton />}
          {actions && <div data-tour="page-actions" className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      )}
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
