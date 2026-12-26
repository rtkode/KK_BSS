import { ArrowLeft, ArrowRight, ChevronRight, Workflow, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { FlowPlayer } from "./FlowPlayer";
import { flowsFor, type FlowKey } from "./menu";
import { PARTNER_PHASES, RESELLER_FLOW } from "./partner";
import { supplierFlow } from "./supplier";
import type { Flow } from "./types";

const PARTNER_FLOWS = PARTNER_PHASES.flatMap((p) => p.flows);

/**
 * "How the system works", over the whole window so the page underneath (and anything typed in
 * it) is left alone. Supplier plays straight away; Partner opens on its process chart.
 */
export default function FlowGuide({ start, onClose }: { start: FlowKey; onClose: () => void }) {
  const t = useT();
  const me = useMe().data;
  const tabs = flowsFor(me?.tenant_type);
  const [tab, setTab] = useState<FlowKey>(start);
  const [module, setModule] = useState<Flow | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // The keyboard stays inside while it is open, and goes back to where it was.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = overflow; before?.focus?.(); };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); if (module) setModule(null); else onClose(); }
      if (e.key !== "Tab" || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]")].filter((x) => x.offsetParent);
      const first = all[0], last = all[all.length - 1];
      const inside = box.current.contains(document.activeElement) && document.activeElement !== box.current;
      if (e.shiftKey && (!inside || document.activeElement === first)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [module, onClose]);

  const flow = tab === "supplier" ? supplierFlow : tab === "reseller" ? RESELLER_FLOW : module;
  const at = module ? PARTNER_FLOWS.indexOf(module) : -1;
  const following = at >= 0 ? PARTNER_FLOWS[at + 1] : undefined;

  return createPortal(
    <div ref={box} tabIndex={-1} data-help-layer role="dialog" aria-modal="true" aria-label={t("flows.ui.title")} className="wf-guide fade-in fixed inset-0 z-[95] flex flex-col bg-paper outline-none">
      <header className="flex shrink-0 items-center gap-3 px-3 py-3 sm:px-5">
        <span className="brand-tile hidden size-10 shrink-0 items-center justify-center rounded-xl text-white sm:flex"><Workflow className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-base sm:truncate leading-tight text-slate-900 sm:text-xl">{t("flows.ui.title")}</h2>
          {module ? (
            <nav className="flex min-w-0 items-center gap-1 text-sm text-slate-500">
              <button type="button" onClick={() => setModule(null)} className="inline-flex shrink-0 items-center gap-1 font-medium text-brand-ink hover:underline"><ArrowLeft className="size-3.5" />{t("flows.ui.chart")}</button>
              <ChevronRight className="size-3.5 shrink-0" /><span className="truncate">{t(`flows.${module.key}.name`)}</span>
            </nav>
          ) : <p className="hidden truncate text-sm text-slate-500 sm:block">{t("flows.ui.subtitle")}</p>}
        </div>
        {tabs.length > 1 && (
          <div role="tablist" aria-label={t("flows.ui.modules")} className="flex gap-1 rounded-xl bg-slate-100 p-1">
            {tabs.map(({ key, icon: Icon }) => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => { setTab(key); setModule(null); }} data-flow-tab={key}
                className={cx("inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition sm:px-3.5", tab === key ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900")}>
                <Icon className="size-4" />{t(`flows.ui.${key}`)}
              </button>
            ))}
          </div>
        )}
        <button type="button" onClick={onClose} aria-label={t("common.closeDialog")} className="rounded-lg p-2 text-slate-500 hover:bg-slate-900/5 hover:text-slate-900"><X className="size-5" /></button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden">
        {flow ? (
          <FlowPlayer key={flow.key} flow={flow} onClose={onClose} after={tab === "partner" ? (
            <>
              <button type="button" onClick={() => setModule(null)} className="wf-btn">{t("flows.ui.chart")}</button>
              {following && (
                <button type="button" onClick={() => setModule(following)} data-flow-following className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-medium text-white">
                  {t("flows.ui.nextModule", { name: t(`flows.${following.key}.name`) })}<ArrowRight className="size-4" />
                </button>
              )}
            </>
          ) : undefined} />
        ) : <PartnerChart onOpen={setModule} />}
      </div>
    </div>,
    document.body,
  );
}

/** The partner's way through the system, module by module. Click one to watch it. */
function PartnerChart({ onOpen }: { onOpen: (f: Flow) => void }) {
  const t = useT();
  return (
    <div className="wf-chart" data-flow-chart>
      <p className="max-w-3xl px-3 text-sm text-slate-600 sm:px-5 sm:text-[0.95rem]">{t("flows.ui.chartIntro")}</p>
      <ol className="wf-phases">
        {PARTNER_PHASES.map((p, c) => (
          <li key={p.key} className="flex min-h-0 flex-col">
            <div className="wf-phase">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">{c + 1}</span>
              <span className="font-semibold text-slate-900">{t(`flows.phases.${p.key}`)}</span>
              {c < PARTNER_PHASES.length - 1 && <span aria-hidden className="wf-phase-run" />}
            </div>
            <ol className="flex min-h-0 flex-1 flex-col">
              {p.flows.map((f, r) => {
                const n = PARTNER_FLOWS.indexOf(f);
                return (
                  <li key={f.key} className="flex min-h-0 flex-1 flex-col">
                    {r > 0 && <span aria-hidden className="wf-drop" />}
                    <button type="button" onClick={() => onOpen(f)} data-flow-module={f.key} className={cx("wf-card group", `kpi-${f.hue}`)} style={{ "--at": `${n * 0.07}s`, "--turn": `${n * 0.7}s` } as CSSProperties}>
                      <span className="wf-tile"><f.icon className="size-5" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold leading-tight text-slate-900">{t(`flows.${f.key}.name`)}</span>
                        <span className="mt-1 block text-[0.8rem] leading-snug text-slate-600">{t(`flows.${f.key}.summary`)}</span>
                        <span className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-slate-500 group-hover:text-slate-900">{t("help.center.steps", { count: f.steps.length })}<ArrowRight className="size-3.5 transition group-hover:translate-x-0.5" /></span>
                      </span>
                      <span aria-hidden className="wf-mini">{f.steps.map((s) => <span key={s.id} title={t(`flows.${f.key}.steps.${s.id}.title`)}><s.icon className="size-3.5" /></span>)}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </li>
        ))}
      </ol>
    </div>
  );
}
