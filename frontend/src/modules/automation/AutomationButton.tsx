import { Bot, BotOff, LayoutGrid, ListChecks, Settings2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { AGENT_ICON, tone, useOverview } from "./automation";
import { PowerSwitch } from "./PowerSwitch";

/** The Automation module lives here, in the header, instead of the sidebar. The robot moves
 * while the agents are on, and sits still (crossed out) when they are all switched off. A dot
 * shows open issues: red when one is critical. Opens a small panel with each agent and the
 * module's pages. */
export function AutomationButton({ permissions }: { permissions: string[] }) {
  const allowed = permissions.includes("automation.view");
  return allowed ? <Button /> : null;
}

function Button() {
  const t = useT();
  const q = useOverview();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const n = e.target as Node;
      if (!ref.current?.contains(n) && !panel.current?.contains(n)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  // The panel is portalled to <body> (the header's blur makes its own layer, which the page
  // would cover), placed under the button.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = ref.current?.getBoundingClientRect();
      if (!r) return;
      // Kept inside the screen: on a phone the button is not at the right edge.
      const vw = window.innerWidth;
      const width = Math.min(vw * 0.92, 380);
      setPos({ top: r.bottom + 8, right: Math.max(8, Math.min(vw - r.right, vw - width - 8)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  const d = q.data;
  if (!d) return null; // Module off for this account, or still loading.
  const on = d.settings.agents_on && d.active > 0;
  const crit = (d.by_severity as Record<string, number>).critical ?? 0;
  const here = pathname === "/automation" || pathname.startsWith("/automation/");
  const label = on ? t("automation.header.on", { count: d.active }) : t("automation.header.off");
  const Icon = on ? Bot : BotOff;
  return (
    <div ref={ref} className="relative">
      <button type="button" data-tour="automation-button" aria-haspopup="dialog" aria-expanded={open} aria-label={`${t("automation.header.title")}: ${label}`} title={label}
        onClick={() => setOpen((v) => !v)}
        className={cx("relative flex items-center gap-1.5 rounded-full p-2 ring-1 transition md:py-1.5 md:pl-2.5 md:pr-3",
          on ? "text-brand ring-brand/30 hover:ring-brand/60" : "text-slate-400 ring-slate-200 hover:text-slate-600 hover:ring-slate-300",
          (open || here) && "bg-white/80")}>
        <span className={cx("relative flex size-4 items-center justify-center", on && "agent-live")}>
          {on && <span className="agent-live-ring absolute inset-[-5px] rounded-full" aria-hidden />}
          <Icon className="agent-live-bot relative size-4" />
        </span>
        <span className="hidden text-sm md:inline">{t("automation.header.button")}</span>
        {d.open_issues > 0 && (
          <span className={cx("absolute -right-1 -top-1 flex min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-[18px] text-white ring-2 ring-paper",
            crit > 0 ? "bg-red-500" : "bg-amber-500")}>{d.open_issues > 99 ? "99+" : d.open_issues}</span>
        )}
      </button>
      {open && pos && createPortal(
        <div ref={panel} role="dialog" aria-label={t("automation.header.title")} style={{ top: pos.top, right: pos.right }}
          className="pop-in fixed z-50 w-[min(92vw,380px)] rounded-2xl border border-slate-200/80 bg-white/95 p-3 text-slate-900 shadow-[0_18px_48px_-12px_rgba(15,20,35,0.28)] backdrop-blur-xl">
          <div className="flex items-start gap-3 px-1 pb-3">
            <span className={cx("flex size-10 shrink-0 items-center justify-center rounded-xl", on ? "brand-tile text-white" : "bg-slate-100 text-slate-400")}><Icon className="size-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{t("automation.header.title")}</p>
              <p className="text-xs text-slate-500">
                {label}{d.health != null && on ? ` · ${t("automation.header.health", { v: d.health })}` : ""}
              </p>
              {(on || d.open_issues > 0) && (
                <p className={cx("mt-0.5 text-xs font-medium", crit > 0 ? "text-red-600" : d.open_issues ? "text-amber-700" : "text-emerald-700")}>
                  {d.open_issues ? t("automation.board.issuesLine", { count: d.open_issues }) : t("automation.state.allClear")}
                </p>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-1.5 border-y border-slate-100 py-3">
            {d.agents.map((a) => {
              const A = AGENT_ICON[a.key] ?? Bot;
              const tn = tone(a.status);
              return (
                <Link key={a.key} to="/automation" title={t(`automation.state.${a.status}`)}
                  className={cx("flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] hover:bg-slate-50", tn.ring, a.status === "off" && "opacity-60")}>
                  <A className={cx("size-3.5 shrink-0", tn.text)} />
                  <span className="min-w-0 flex-1 truncate text-slate-700">{t(`automation.agent.${a.key}.name`)}</span>
                  {a.open_issues > 0 && <span className={cx("text-[10px] font-semibold", a.critical_issues ? "text-red-600" : "text-amber-600")}>{a.open_issues}</span>}
                </Link>
              );
            })}
          </div>
          <nav className="grid gap-0.5 pt-2">
            <Row to="/automation" icon={LayoutGrid} label={t("automation.header.agents")} />
            <Row to="/automation/issues" icon={ListChecks} label={t("automation.header.issues")} />
            {d.can_manage && <Row to="/automation/settings" icon={Settings2} label={t("automation.header.settings")} />}
          </nav>
          {d.can_manage && <div className="mt-2 flex justify-end border-t border-slate-100 pt-3"><PowerSwitch d={d} /></div>}
        </div>,
        document.body,
      )}
    </div>
  );
}

function Row({ to, icon: Icon, label }: { to: string; icon: typeof Bot; label: string }) {
  return (
    <Link to={to} className="flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[0.85rem] text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900">
      <Icon className="size-4 text-slate-400" />{label}
    </Link>
  );
}
