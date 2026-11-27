import { ArrowRight, CircleCheck, Circle, PartyPopper, Rocket } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useT } from "@/i18n";
import { Button, cx } from "@/ui";
import type { Schemas } from "@/api/client";
import type { Partner } from "./partners";

const STAGES = ["profile", "commercial", "access", "live"] as const;
type Item = Schemas["OnboardOut"];

/** Done / total as a ring, for the partner dashboard header. */
function Ring({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 100;
  const r = 30;
  const c = 2 * Math.PI * r;
  const full = pct === 100;
  return (
    <div className="relative grid size-[5.5rem] shrink-0 place-items-center">
      <svg viewBox="0 0 72 72" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="36" cy="36" r={r} fill="none" strokeWidth="7" className="stroke-slate-100" />
        <circle cx="36" cy="36" r={r} fill="none" strokeWidth="7" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)}
          className={cx("transition-[stroke-dashoffset] duration-700", full ? "stroke-emerald-500" : "stroke-[var(--brand-primary)]")} />
      </svg>
      <div className="text-center leading-none">
        <div className={cx("text-xl font-semibold tabular-nums", full ? "text-emerald-600" : "text-slate-900")}>{pct}%</div>
      </div>
    </div>
  );
}

/**
 * The partner's onboarding at a glance: what is done and what is left, grouped by stage, with
 * a link to where each missing item is filled in. Required items are the ones activation checks.
 */
export function OnboardingPanel({ p, goTab, tabs }: { p: Partner; goTab: (tab: string) => void; tabs: readonly string[] }) {
  const t = useT();
  const nav = useNavigate();
  const items = p.onboarding ?? [];
  if (!items.length) return null;
  const done = items.filter((i) => i.ok).length;
  const requiredLeft = items.filter((i) => i.required && !i.ok && i.key !== "activated");
  const left = items.filter((i) => !i.ok);
  const onboarding = p.status === "onboarding";
  const next = requiredLeft[0] ?? left.find((i) => i.key !== "activated" || !requiredLeft.length);

  const reachable = (i: Item) => {
    const [kind, where] = i.target.split(":") as [string, string];
    if (kind === "step") return p.rights.manage;
    return tabs.includes(where);
  };
  const open = (i: Item) => {
    const [kind, where] = i.target.split(":") as [string, string];
    if (kind === "step") nav(`/network/${p.id}/setup?step=${where}`);
    else if (where === "overview") document.getElementById("live-access")?.scrollIntoView({ behavior: "smooth", block: "center" });
    else goTab(where);
  };

  const headline = left.length === 0
    ? t("partners.onboard.complete")
    : onboarding
      ? requiredLeft.length ? t("partners.onboard.requiredLeft", { count: requiredLeft.length }) : t("partners.onboard.ready")
      : t("partners.onboard.liveLeft", { count: left.length });

  return (
    <section className="shadow-card overflow-hidden rounded-2xl border border-slate-200/80 bg-white" aria-labelledby="onboarding-title">
      <div className="flex flex-wrap items-center gap-5 border-b border-slate-100 bg-gradient-to-r from-slate-50/80 to-white px-6 py-5">
        <Ring done={done} total={items.length} />
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500" id="onboarding-title">{t("partners.onboard.title")}</p>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">{headline}</h2>
          <p className="mt-0.5 text-sm text-slate-500">
            {t("partners.onboard.counts", { done, total: items.length })}
            {next && left.length > 0 && <> · {t("partners.onboard.next", { item: t(`partners.onboard.item.${next.key}.title`) })}</>}
          </p>
        </div>
        {left.length === 0 ? (
          <span className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-700 ring-1 ring-emerald-200">
            <PartyPopper className="size-4" />{t("partners.onboard.allDone")}
          </span>
        ) : onboarding && p.rights.manage ? (
          requiredLeft.length
            ? <Button onClick={() => next && open(next)}>{t("partners.onboard.continue")}<ArrowRight className="size-4" /></Button>
            : <Button onClick={() => nav(`/network/${p.id}/setup?step=review`)}><Rocket className="size-4" />{t("partners.onboard.activate")}</Button>
        ) : next && reachable(next) ? (
          <Button variant="secondary" onClick={() => open(next)}>{t(`partners.onboard.item.${next.key}.title`)}<ArrowRight className="size-4" /></Button>
        ) : null}
      </div>
      <div className="grid gap-px bg-slate-100 sm:grid-cols-2 xl:grid-cols-4">
        {STAGES.map((stage) => {
          const mine = items.filter((i) => i.stage === stage);
          if (!mine.length) return null;
          const ok = mine.filter((i) => i.ok).length;
          const all = ok === mine.length;
          return (
            <div key={stage} className="bg-white px-5 py-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">{t(`partners.onboard.stage.${stage}`)}</h3>
                <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums", all ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600")}>
                  {ok}/{mine.length}
                </span>
              </div>
              <div className="mb-3 h-1 overflow-hidden rounded-full bg-slate-100">
                <div className={cx("h-full rounded-full", all ? "bg-emerald-500" : "bg-brand")} style={{ width: `${(ok / mine.length) * 100}%` }} />
              </div>
              <ul className="space-y-1">
                {mine.map((i) => {
                  const go = !i.ok && reachable(i);
                  const body = (
                    <>
                      {i.ok
                        ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" />
                        : <Circle className={cx("mt-0.5 size-4 shrink-0", i.required ? "text-amber-500" : "text-slate-300")} />}
                      <span className="min-w-0 flex-1">
                        <span className={cx("block text-sm", i.ok ? "text-slate-500" : "font-medium text-slate-800")}>
                          {t(`partners.onboard.item.${i.key}.title`)}
                          {!i.ok && i.required && <span className="ml-1.5 rounded bg-amber-50 px-1 py-px align-middle text-[10px] font-semibold uppercase tracking-wide text-amber-700">{t("partners.onboard.required")}</span>}
                        </span>
                        {!i.ok && <span className="block text-xs leading-snug text-slate-500">{t(`partners.onboard.item.${i.key}.hint`)}</span>}
                      </span>
                      {go && <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand" />}
                    </>
                  );
                  return (
                    <li key={i.key}>
                      {go ? (
                        <button type="button" onClick={() => open(i)} className="group -mx-2 flex w-[calc(100%+1rem)] items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50">{body}</button>
                      ) : (
                        <div className="-mx-2 flex items-start gap-2 px-2 py-1.5">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
