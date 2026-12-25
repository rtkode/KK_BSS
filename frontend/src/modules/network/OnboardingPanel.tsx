import { ArrowRight, ChevronDown, CircleCheck, Circle, Lock, Rocket } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Button, Modal, cx } from "@/ui";
import type { Schemas } from "@/api/client";
import type { Partner } from "./partners";
import { StageTrack, nextStage, stageHref, type Stage } from "./Stages";

const STAGES = ["profile", "commercial", "access", "live"] as const;
type Item = Schemas["OnboardOut"];

/** Done / total as a ring, for the partner dashboard header. */
function Ring({ done, total, small }: { done: number; total: number; small?: boolean }) {
  const pct = total ? Math.round((done / total) * 100) : 100;
  const r = 30;
  const c = 2 * Math.PI * r;
  const full = pct === 100;
  return (
    <div className={cx("relative grid shrink-0 place-items-center", small ? "size-11" : "size-16")}>
      <svg viewBox="0 0 72 72" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="36" cy="36" r={r} fill="none" strokeWidth="7" className="stroke-slate-100" />
        <circle cx="36" cy="36" r={r} fill="none" strokeWidth="7" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)}
          className={cx("transition-[stroke-dashoffset] duration-700", full ? "stroke-emerald-500" : "stroke-[var(--brand-primary)]")} />
      </svg>
      <div className="text-center leading-none">
        <div className={cx(small ? "text-[0.68rem]" : "text-base", "font-semibold tabular-nums", full ? "text-emerald-600" : "text-slate-900")}>{pct}%</div>
      </div>
    </div>
  );
}

type PanelProps = { p: Partner; goTab: (tab: string) => void; tabs: readonly string[] };

/** What is left of a partner's onboarding, and how to open each item. */
function useOnboarding({ p, goTab, tabs }: PanelProps) {
  const t = useT();
  const nav = useNavigate();
  const mayMvno = !!useMe().data?.permissions.includes("mvno.view");
  // The MVNO areas have no tab until the partner works with MVNO, but their steps still open.
  const opens = (tab: string) => tabs.includes(tab) || (mayMvno && (tab === "mvnoCard" || tab === "mvnoPlans"));
  const items = p.onboarding ?? [];
  const done = items.filter((i) => i.ok).length;
  // What holds up activation: required items before "Go live" (the catalogue is required to be
  // onboarded, but can come after activation).
  const requiredLeft = items.filter((i) => i.required && !i.ok && i.stage !== "live");
  const stages = p.stages ?? [];
  const at = nextStage(stages);
  const left = items.filter((i) => !i.ok);
  const onboarding = p.status === "onboarding";
  const next = requiredLeft[0] ?? left.find((i) => i.key !== "activated" || !requiredLeft.length);

  const reachable = (i: Item) => {
    const [kind, where] = i.target.split(":") as [string, string];
    if (kind === "step") return p.rights.manage;
    return opens(where);
  };
  const open = (i: Item) => {
    const [kind, where] = i.target.split(":") as [string, string];
    if (kind === "step") nav(`/network/${p.id}/setup?step=${where}`);
    // Live API approval sits on the Details tab.
    else if (where === "overview") { goTab("details"); window.setTimeout(() => document.getElementById("live-access")?.scrollIntoView({ behavior: "smooth", block: "center" }), 80); }
    else goTab(where);
  };

  // The same path for the stages: a wizard step only for those who may change the partner (its
  // details can still be read on their own tab), a tab only if it is there.
  const stageLink = (s: Stage) => {
    const [kind, where] = s.target.split(":") as [string, string];
    if (kind === "step") return p.rights.manage ? stageHref(p.id, s) : `/network/${p.id}?tab=details`;
    return opens(where) ? stageHref(p.id, s) : null;
  };

  const finished = !left.length && !at;
  const headline = finished ? t("partners.onboard.complete")
    : onboarding
      ? requiredLeft.length ? t("partners.onboard.requiredLeft", { count: requiredLeft.length }) : t("partners.onboard.ready")
      : t("partners.onboard.liveLeft", { count: left.length });

  // Nothing to show at all: the platform, or a reseller with every item done (it has no stages).
  const nothing = !items.length || (finished && !stages.length);
  return { nothing, stageLink, items, done, requiredLeft, stages, at, left, onboarding, next, finished, reachable, open, headline };
}

/** The one button that moves the onboarding forward, if the caller may press it. */
function NextStep({ p, o, className }: { p: Partner; o: ReturnType<typeof useOnboarding>; className?: string }) {
  const t = useT();
  const nav = useNavigate();
  const { onboarding, requiredLeft, next, open, reachable } = o;
  if (onboarding && p.rights.manage) {
    return requiredLeft.length
      ? <Button className={className} onClick={() => next && open(next)}>{t("partners.onboard.continue")}<ArrowRight className="size-4" /></Button>
      : <Button className={className} onClick={() => nav(`/network/${p.id}/setup?step=review`)}><Rocket className="size-4" />{t("partners.onboard.activate")}</Button>;
  }
  if (!next || !reachable(next)) return null;
  return <Button className={className} variant="secondary" onClick={() => open(next)}>{t(`partners.onboard.item.${next.key}.title`)}<ArrowRight className="size-4" /></Button>;
}

/**
 * The onboarding on one line, for the partner's home: progress, the stages (each opens its step)
 * and the next step. It stays once everything is done, so any step can be opened and looked at
 * again. Everything else (what's left, the whole checklist) opens in a dialog.
 */
export function OnboardingStrip(props: PanelProps) {
  const t = useT();
  const [all, setAll] = useState(false);
  const { p } = props;
  const o = useOnboarding(props);
  if (o.nothing) return null;
  return (
    <section aria-labelledby="onboarding-strip" className="shadow-card flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-slate-200/80 bg-white px-4 py-2.5">
      <Ring done={o.done} total={o.items.length} small />
      <div className="min-w-0 flex-1 sm:flex-none">
        <p id="onboarding-strip" className="sr-only">{t("partners.onboard.title")}</p>
        <h2 className="text-sm font-semibold text-slate-900 sm:truncate xl:max-w-[17rem]" title={o.headline}>{o.headline}</h2>
        <button type="button" onClick={() => setAll(true)} className="text-left text-xs font-medium text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-900">
          {t("partners.onboard.counts", { done: o.done, total: o.items.length })} · {t("partners.onboard.seeAll")}
        </button>
      </div>
      {o.stages.length > 0 && <StageTrack partnerId={p.id} stages={o.stages} labels big hrefOf={o.stageLink} className="order-last w-full min-w-0 lg:order-none lg:w-auto lg:flex-1" />}
      <NextStep p={p} o={o} className="hidden !px-3 !py-1.5 sm:inline-flex" />
      {all && (
        <Modal wide="xl" title={t("partners.onboard.title")} onClose={() => setAll(false)}>
          <OnboardingPanel {...props} goTab={(x) => { setAll(false); props.goTab(x); }} startOpen />
        </Modal>
      )}
    </section>
  );
}

/**
 * The partner's onboarding, kept short: progress, the one button that moves it forward, and only
 * the items still left (required first). The full checklist by stage opens on demand; done items
 * open their step too. Required items are the ones activation checks.
 */
export function OnboardingPanel({ className, startOpen = false, ...props }: PanelProps & { className?: string; startOpen?: boolean }) {
  const t = useT();
  const [all, setAll] = useState(startOpen);
  const { p } = props;
  const o = useOnboarding(props);
  const { items, done, stages, at, left, onboarding, reachable, open, headline } = o;
  if (o.nothing) return null;

  // Only what's left is listed. The whole checklist, done items included, sits behind a toggle.
  const order = (i: Item) => (i.required ? 0 : 1) + (i.key === "activated" ? 2 : 0);
  // While it is being set up, going live and what follows it (users, first sign-in) wait for
  // the Activate button above, so the list keeps to what can be done now.
  const afterLive = new Set(["activated", "users", "signed_in"]);
  const todo = left.filter((i) => !onboarding || !afterLive.has(i.key)).sort((a, b) => order(a) - order(b));
  const row = (i: Item, compact: boolean) => {
    const go = reachable(i);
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
          {!i.ok && <span className={cx("block text-xs leading-snug text-slate-500", compact && "truncate")}>{t(`partners.onboard.item.${i.key}.hint`)}</span>}
        </span>
        {go && <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand" />}
      </>
    );
    return (
      <li key={i.key}>
        {go ? (
          <button type="button" onClick={() => open(i)} title={compact ? t(`partners.onboard.item.${i.key}.hint`) : undefined}
            className="group -mx-2 flex w-[calc(100%+1rem)] items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50">{body}</button>
        ) : (
          <div className="-mx-2 flex items-start gap-2 px-2 py-1.5" title={compact && !i.ok ? t(`partners.onboard.item.${i.key}.hint`) : undefined}>{body}</div>
        )}
      </li>
    );
  };

  return (
    <section className={cx("shadow-card overflow-hidden rounded-2xl border border-slate-200/80 bg-white", className)} aria-labelledby="onboarding-title">
      <div className="flex flex-wrap items-center gap-4 px-5 py-4">
        <Ring done={done} total={items.length} />
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500" id="onboarding-title">{t("partners.onboard.title")}</p>
          <h2 className="mt-0.5 text-base font-semibold text-slate-900">{headline}</h2>
          <p className="mt-0.5 text-sm text-slate-500">
            {t("partners.onboard.counts", { done, total: items.length })}
            {onboarding && <> · <Lock className="inline size-3.5 -translate-y-px" /> {t("partners.onboard.locked")}</>}
          </p>
        </div>
        <NextStep p={p} o={o} />
      </div>
      {stages.length > 0 && (
        <div className="border-t border-slate-100 px-5 py-3" data-testid="onboarding-stages">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">{t("partners.stages.title")}</h3>
            {at
              ? <span className="text-xs text-slate-500">{t("partners.stages.at")} <Link to={stageHref(p.id, at)} className="font-semibold text-amber-700 hover:underline">{t(`partners.stages.${at.key}.title`)}</Link></span>
              : <span className="text-xs font-medium text-emerald-700">{t("partners.stages.allDone")}</span>}
          </div>
          <StageTrack partnerId={p.id} stages={stages} labels big hrefOf={o.stageLink} className="max-w-3xl" />
          {stages.some((s) => s.key === "storefront" && s.locked) && <p className="mt-2 text-xs text-slate-500"><Lock className="inline size-3 -translate-y-px" /> {t("partners.stages.shopLocked")}</p>}
        </div>
      )}
      {!o.finished && <div className="border-t border-slate-100 px-5 py-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">{todo.length > 0 && t("partners.onboard.leftTitle", { count: todo.length })}</h3>
          <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900">
            {all ? t("partners.onboard.hideAll") : t("partners.onboard.showAll", { done })}
            <ChevronDown className={cx("size-3.5 transition", all && "rotate-180")} />
          </button>
        </div>
        {!all && todo.length > 0 && <ul className="mt-1.5 grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3">{todo.map((i) => row(i, true))}</ul>}
      </div>}
      {(all || o.finished) && (
        <div className="grid gap-px border-t border-slate-100 bg-slate-100 sm:grid-cols-2 xl:grid-cols-4">
          {STAGES.map((stage) => {
            const mine = items.filter((i) => i.stage === stage);
            if (!mine.length) return null;
            const ok = mine.filter((i) => i.ok).length;
            const full = ok === mine.length;
            return (
              <div key={stage} className="bg-white px-5 py-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">{t(`partners.onboard.stage.${stage}`)}</h3>
                  <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums", full ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600")}>
                    {ok}/{mine.length}
                  </span>
                </div>
                <ul className="space-y-0.5">{mine.map((i) => row(i, false))}</ul>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
