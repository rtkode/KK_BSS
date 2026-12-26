import { CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Compass, GraduationCap, Hand, Play, RotateCcw, Search, Workflow, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Spinner, cx } from "@/ui";
import { modesOf, onPage, stepsFor } from "./engine";
import { flowsFor } from "./flows/menu";
import { useHelp } from "./HelpProvider";
import { MODULE_ORDER } from "./tours";
import type { Tour, TourMode } from "./types";

/** The question mark in the header: how the system works (animated workflows), and the guides.
 * A dot marks a guide for this page not yet done. */
export function HelpButton({ className }: { className?: string }) {
  const t = useT();
  const me = useMe().data;
  const { tours, done, openCenter, openFlow } = useHelp();
  const { pathname } = useLocation();
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setAt(null), []);
  useEffect(close, [pathname, close]);
  useEffect(() => {
    if (!at) return;
    panel.current?.querySelector("button")?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => { if (![btn, panel].some((r) => r.current?.contains(e.target as Node))) close(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Tab") { close(); btn.current?.focus(); }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const rows = [...(panel.current?.querySelectorAll("button") ?? [])];
      const i = rows.indexOf(document.activeElement as HTMLButtonElement);
      rows[(i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", close);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); window.removeEventListener("resize", close); };
  }, [at, close]);
  const toggle = () => {
    const r = btn.current?.getBoundingClientRect();
    setAt(at || !r ? null : { top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) });
  };

  const fresh = tours.some((tr) => onPage(tr, pathname) && !done.has(tr.id));
  const flows = flowsFor(me?.tenant_type);
  const row = "flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left outline-none transition-colors hover:bg-slate-100 focus-visible:bg-slate-100";
  return (
    <>
      <button ref={btn} type="button" data-tour="help-button" onClick={toggle} aria-haspopup="menu" aria-expanded={!!at} aria-label={t("help.ui.open")} title={t("help.ui.open")}
        className={cx("relative flex items-center gap-1.5 rounded-full p-2 text-slate-500 ring-1 ring-slate-200 transition hover:text-slate-800 hover:ring-slate-300 md:py-1.5 md:pl-2.5 md:pr-3", className)}>
        <CircleHelp className="size-4" />
        <span className="hidden text-sm md:inline">{t("help.ui.button")}</span>
        {fresh && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-brand ring-2 ring-paper" aria-hidden />}
      </button>
      {at && createPortal(
        <div ref={panel} role="menu" aria-label={t("help.ui.open")} data-help-menu style={at}
          className="pop-in fixed z-[80] w-[min(20rem,calc(100vw-1rem))] rounded-2xl bg-white p-1.5 shadow-[0_16px_48px_-12px_rgba(15,20,35,0.35)] ring-1 ring-slate-200">
          {flows.length > 0 && (
            <>
              <p className="flex items-center gap-2 px-2.5 pb-1 pt-2 text-xs font-semibold text-slate-500"><Workflow className="size-3.5" />{t("flows.ui.menu")}</p>
              {flows.map(({ key, icon: Icon }) => (
                <button key={key} type="button" role="menuitem" data-help-flow={key} onClick={() => { close(); btn.current?.focus(); openFlow(key); }} className={row}>
                  <span className="brand-tile-soft flex size-9 shrink-0 items-center justify-center rounded-lg"><Icon className="size-4" /></span>
                  <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-slate-900">{t(`flows.ui.${key}`)}</span><span className="block text-xs text-slate-500">{t(`flows.ui.${key}Hint`)}</span></span>
                  <ChevronRight className="size-4 shrink-0 text-slate-400" />
                </button>
              ))}
              <div className="mx-2.5 my-1.5 border-t border-slate-100" />
            </>
          )}
          <button type="button" role="menuitem" data-help-guides onClick={() => { close(); openCenter(true); }} className={row}>
            <span className="brand-tile-soft flex size-9 shrink-0 items-center justify-center rounded-lg"><GraduationCap className="size-4" /></span>
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-slate-900">{t("help.center.title")}</span><span className="block text-xs text-slate-500">{t("flows.ui.guidesHint")}</span></span>
            <kbd className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 ring-1 ring-inset ring-slate-200">?</kbd>
          </button>
        </div>,
        document.body,
      )}
    </>
  );
}

/** The Help centre: guides for this page first, then every guide by module, with search and training progress. */
export function HelpCenter({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { tours, done, active, start, resetProgress, pause } = useHelp();
  const { pathname } = useLocation();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const title = (tr: Tour) => t(`help.tours.${tr.id}.title`);
  const summary = (tr: Tour) => t(`help.tours.${tr.id}.summary`);
  const needle = q.trim().toLowerCase();
  const found = useMemo(() => tours.filter((tr) => !needle
    || `${title(tr)} ${summary(tr)} ${t(`help.modules.${tr.module}`)}`.toLowerCase().includes(needle)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [tours, needle, t]);
  const here = found.filter((tr) => onPage(tr, pathname)).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "process" ? -1 : 1));
  const groups = MODULE_ORDER.map((m) => ({ m, list: found.filter((tr) => tr.module === m && !tr.contextOnly) })).filter((g) => g.list.length);
  const listed = tours.filter((tr) => !tr.contextOnly);
  const doneCount = listed.filter((tr) => done.has(tr.id)).length;
  const activeTour = active ? tours.find((x) => x.id === active.id) : undefined;

  return createPortal(
    <div data-help-layer className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label={t("help.center.title")}>
      <div className="fade-in absolute inset-0 bg-slate-950/30 backdrop-blur-[2px]" onClick={onClose} />
      <aside className="help-drawer absolute inset-y-0 right-0 flex w-full max-w-[28rem] flex-col bg-paper shadow-[0_0_60px_-10px_rgba(15,20,35,0.4)] sm:inset-y-2 sm:right-2 sm:rounded-2xl sm:ring-1 sm:ring-slate-900/10">
        <header className="shrink-0 px-5 pb-3 pt-5">
          <div className="flex items-start gap-3">
            <span className="brand-tile flex size-10 shrink-0 items-center justify-center rounded-xl text-white"><GraduationCap className="size-5" /></span>
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-xl leading-tight text-slate-900">{t("help.center.title")}</h2>
              <p className="mt-0.5 text-sm text-slate-500">{t("help.center.subtitle")}</p>
            </div>
            <button type="button" aria-label={t("common.closeDialog")} onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-900/5 hover:text-slate-700"><X className="size-5" /></button>
          </div>
          <label className="mt-4 flex items-center gap-2 rounded-xl bg-white px-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-brand/30">
            <Search className="size-4 text-slate-400" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("help.center.search")} aria-label={t("help.center.search")}
              className="h-10 flex-1 bg-transparent text-sm outline-none placeholder:text-slate-400" />
          </label>
        </header>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pb-6">
          {activeTour && active && (
            <div className="rounded-2xl bg-white p-4 shadow-card ring-1 ring-slate-200/80">
              <p className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-brand-ink">{t("help.center.inProgress")}</p>
              <p className="mt-1 font-medium text-slate-900">{title(activeTour)}</p>
              <p className="text-xs text-slate-500">{t("help.ui.stepOf", { n: active.i + 1, total: stepsFor(activeTour, active.mode).length })}</p>
              <button type="button" onClick={() => { pause(false); onClose(); }} className="btn-primary mt-3 inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium text-white">
                <Play className="size-3.5" />{t("help.ui.resume")}
              </button>
            </div>
          )}

          {here.length > 0 && (
            <section>
              <h3 className="mb-2 flex items-center gap-2 text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-slate-500"><Compass className="size-3.5" />{t("help.center.onThisPage")}</h3>
              <div className="space-y-2">{here.map((tr) => <GuideCard key={tr.id} tour={tr} done={done.has(tr.id)} start={start} featured />)}</div>
            </section>
          )}

          <section>
            <h3 className="mb-2 text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-slate-500">{t("help.center.all")}</h3>
            {groups.length === 0 && <p className="rounded-xl bg-white px-4 py-6 text-center text-sm text-slate-500 ring-1 ring-slate-200">{t("help.center.noMatch", { q })}</p>}
            <div className="space-y-2">
              {groups.map(({ m, list }) => {
                const isOpen = !!needle || open === m;
                const finished = list.filter((tr) => done.has(tr.id)).length;
                return (
                  <div key={m} className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80">
                    <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : m)}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50">
                      <span className="flex-1 text-sm font-medium text-slate-900">{t(`help.modules.${m}`)}</span>
                      <span className={cx("rounded-full px-2 py-0.5 text-[0.7rem] font-medium", finished === list.length ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500")}>{finished}/{list.length}</span>
                      <ChevronDown className={cx("size-4 text-slate-400 transition", isOpen && "rotate-180")} />
                    </button>
                    {isOpen && <div className="space-y-1.5 border-t border-slate-100 p-2">{list.map((tr) => <GuideCard key={tr.id} tour={tr} done={done.has(tr.id)} start={start} />)}</div>}
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        <footer className="shrink-0 border-t border-slate-200/80 px-5 py-3">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs text-slate-600">{t("help.center.progress", { done: doneCount, total: listed.length })}</p>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200">
                <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${listed.length ? (doneCount / listed.length) * 100 : 0}%` }} />
              </div>
            </div>
            {doneCount > 0 && (
              <button type="button" onClick={resetProgress} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-900/5 hover:text-slate-800">
                <RotateCcw className="size-3.5" />{t("help.center.reset")}
              </button>
            )}
          </div>
          <p className="mt-2 text-[0.7rem] text-slate-400">{t("help.center.shortcut")}</p>
        </footer>
      </aside>
    </div>,
    document.body,
  );
}

function GuideCard({ tour, done, start, featured }: { tour: Tour; done: boolean; start: (id: string, mode: TourMode) => Promise<boolean>; featured?: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState<TourMode | null>(null);
  const [empty, setEmpty] = useState(false);
  const Icon = tour.icon;
  const modes = modesOf(tour);
  const count = stepsFor(tour, modes[0]!).length;
  const run = async (mode: TourMode) => {
    setBusy(mode);
    setEmpty(false);
    const ok = await start(tour.id, mode);
    setBusy(null);
    if (!ok) setEmpty(true);
  };
  return (
    <div className={cx("rounded-xl p-3", featured ? "bg-white shadow-card ring-1 ring-slate-200/80" : "hover:bg-slate-50")}>
      <div className="flex items-start gap-3">
        <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-lg", featured ? "brand-tile text-white" : "brand-tile-soft")}><Icon className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-sm font-medium text-slate-900">
            <span className="min-w-0">{t(`help.tours.${tour.id}.title`)}</span>
            {done && <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-label={t("help.center.done")} />}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{t(`help.tours.${tour.id}.summary`)}</p>
          <p className="mt-1 text-[0.7rem] font-medium uppercase tracking-wide text-slate-400">
            {t(tour.kind === "process" ? "help.center.walkthrough" : "help.center.pageTour")} · {t("help.center.steps", { count })}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {modes.map((mode) => (
              <button key={mode} type="button" disabled={!!busy} onClick={() => void run(mode)}
                className={cx("inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-60",
                  mode === modes[0] ? "btn-primary text-white hover:brightness-110" : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50")}>
                {busy === mode ? <Spinner className="size-3.5" /> : mode === "do" ? <Hand className="size-3.5" /> : <Play className="size-3.5" />}
                {t(modes.length === 1 ? "help.ui.start" : mode === "do" ? "help.ui.modeDo" : "help.ui.modeShow")}
              </button>
            ))}
          </div>
          {empty && <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 ring-1 ring-amber-200">{t("help.center.nothingYet")}</p>}
        </div>
      </div>
    </div>
  );
}
