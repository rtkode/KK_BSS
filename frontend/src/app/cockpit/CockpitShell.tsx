import { ArrowRight, ChevronRight, House, Search, X } from "lucide-react";
import { forwardRef, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import type { Branding } from "@/api/client";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { BrandMark } from "../BrandingProvider";
import { moduleHome, useNav } from "../nav";
import { cockpitLink, useCockpitModules, type CockpitModule } from "./cockpit";

const hueStyle = (m: { hue: string }) => ({ "--hue": `var(--hue-${m.hue})` }) as CSSProperties;

/**
 * The cockpit's top bar: the logo, where you are (module and page), the module's pages as tabs
 * so moving between them never needs the rail, and search, help and your account on the right.
 */
export function CockpitBar({ branding, onSearch, right }: { branding?: Branding; onSearch: () => void; right: ReactNode }) {
  const t = useT();
  const { pathname, search } = useLocation();
  const nav = useNav();
  const { current } = useCockpitModules();
  const atHome = pathname === "/" && !new URLSearchParams(search).get("view");
  const atDashboard = pathname === "/" && !atHome;
  const tabs = current && current.module.items.length > 1 ? current.module : undefined;
  const label = atDashboard ? t("layout.dashboard") : current?.page.label ?? (pathname === "/" ? null : nav.find(pathname)?.item.label ?? null);
  // A long row of tabs scrolls sideways: keep the page you're on in view.
  useEffect(() => { document.querySelector(".cockpit-tab-on")?.scrollIntoView({ inline: "nearest", block: "nearest" }); }, [pathname]);
  return (
    <header data-cockpit-bar className="cockpit-bar relative z-30 flex h-14 shrink-0 items-center gap-3 px-3 sm:px-4">
      <Link to="/" aria-label={t("cockpit.home")} className="flex w-[4.25rem] shrink-0 justify-center max-lg:w-auto xl:w-auto xl:justify-start xl:pl-1">
        <span className="hidden whitespace-nowrap xl:block"><BrandMark branding={branding} size="sm" /></span>
        <span className="cockpit-home-dot xl:hidden"><House className="h-[18px] w-[18px]" strokeWidth={2.2} /></span>
      </Link>
      <nav aria-label={t("layout.breadcrumb")} className="flex min-w-0 items-center gap-1.5 border-l border-slate-200 pl-3 text-sm">
        {atHome ? (
          <span className="truncate font-semibold text-slate-900">{t("cockpit.title")}</span>
        ) : (
          <>
            <Link to="/" className="hidden shrink-0 text-slate-500 hover:text-slate-900 sm:inline">{t("cockpit.home")}</Link>
            {label && <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-slate-300 sm:inline" />}
            {current && current.module.items.length > 1 && (
              <>
                <Link to={cockpitLink(moduleHome(current.module))} className="hidden shrink-0 text-slate-500 hover:text-slate-900 md:inline">{current.module.label}</Link>
                <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-slate-300 md:inline" />
              </>
            )}
            {label && <span className="truncate font-semibold text-slate-900">{label}</span>}
          </>
        )}
      </nav>
      {tabs && (
        <div role="tablist" aria-label={tabs.label} className="cockpit-tabs ml-2 hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto lg:flex" style={hueStyle(tabs)}>
          {tabs.items.map((i) => {
            const on = current?.page.to === i.to;
            return (
              <Link key={i.to} to={cockpitLink(i.to)} role="tab" aria-selected={on} className={cx("cockpit-tab", on && "cockpit-tab-on")}>
                <i.icon className="h-3.5 w-3.5 shrink-0" />{i.label}
              </Link>
            );
          })}
        </div>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <button type="button" data-tour="search" onClick={onSearch} className="cockpit-search">
          <Search className="h-4 w-4" /><span className="hidden md:inline">{t("cockpit.search")}</span>
        </button>
        {right}
      </div>
    </header>
  );
}

/**
 * The rail: Home, then one button per module, sized to fit the window's height (labels fold
 * away on short screens). A module with pages opens them in a panel beside the rail; a single
 * page opens straight away. On a phone the rail is a bar along the bottom.
 */
export function CockpitRail() {
  const t = useT();
  const { pathname, search } = useLocation();
  const { modules, current } = useCockpitModules();
  const [open, setOpen] = useState<string | null>(null);
  const rail = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(null), [pathname, search]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (![rail, panel].some((r) => r.current?.contains(e.target as Node))) setOpen(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", esc); };
  }, [open]);
  const atHome = pathname === "/" && !new URLSearchParams(search).get("view");
  const shown = modules.find((m) => m.id === open);
  return (
    <>
      <nav ref={rail} data-tour="main-nav" data-cockpit-rail aria-label={t("layout.mainNav")} className="cockpit-rail">
        <RailButton label={t("cockpit.home")} icon={House} hue="slate" to="/" on={atHome && !open} />
        <span aria-hidden className="cockpit-rail-rule" />
        {modules.map((m) => (
          <RailButton key={m.id} label={m.label} icon={m.icon} hue={m.hue} to={m.to ? cockpitLink(m.to) : undefined}
            on={open ? open === m.id : current?.module.id === m.id} expanded={m.to ? undefined : open === m.id}
            onClick={m.to ? undefined : () => setOpen((o) => (o === m.id ? null : m.id))} />
        ))}
      </nav>
      {shown && <ModulePanel ref={panel} module={shown} here={current?.page.to} onClose={() => setOpen(null)} />}
    </>
  );
}

function RailButton({ label, icon: Icon, hue, to, on, expanded, onClick }: {
  label: string; icon: CockpitModule["icon"]; hue: string; to?: string; on: boolean; expanded?: boolean; onClick?: () => void;
}) {
  const body = (
    <>
      <span className="cockpit-rail-icon"><Icon className="h-[19px] w-[19px]" strokeWidth={on ? 2.2 : 1.9} /></span>
      <span className="cockpit-rail-label">{label}</span>
    </>
  );
  const cls = cx("cockpit-rail-btn", on && "cockpit-rail-on");
  const style = hueStyle({ hue });
  return to ? (
    <Link to={to} title={label} aria-label={label} aria-current={on ? "page" : undefined} className={cls} style={style}>{body}</Link>
  ) : (
    <button type="button" title={label} aria-label={label} aria-expanded={expanded} onClick={onClick} className={cls} style={style}>{body}</button>
  );
}

/** A module's pages beside the rail: big rows with a line on what each is for. */
const ModulePanel = forwardRef<HTMLDivElement, { module: CockpitModule; here?: string; onClose: () => void }>(function ModulePanel({ module: m, here, onClose }, ref) {
  const t = useT();
  return (
    <div ref={ref} role="dialog" aria-label={m.label} data-cockpit-panel className="cockpit-panel-fly" style={hueStyle(m)}>
      <div className="flex items-center gap-3 border-b border-slate-200/70 px-4 py-3.5">
        <span className="cockpit-badge h-10 w-10 rounded-xl"><m.icon className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-900">{m.label}</p>
          <p className="text-xs text-slate-500">{t("cockpit.pages", { count: m.items.length })}</p>
        </div>
        <button type="button" onClick={onClose} aria-label={t("common.close")} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-4 w-4" /></button>
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
        {m.items.map((i) => (
          <li key={i.to}>
            <NavLink to={cockpitLink(i.to)} className={cx("cockpit-fly-row group", here === i.to && "cockpit-fly-on")}>
              <span className="cockpit-fly-icon"><i.icon className="h-4 w-4" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-900">{i.label}</span>
                {i.hint && <span className="block truncate text-xs text-slate-500">{i.hint}</span>}
              </span>
              <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-slate-600" />
            </NavLink>
          </li>
        ))}
      </ul>
    </div>
  );
});
