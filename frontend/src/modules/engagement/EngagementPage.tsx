import { Eye, HeartHandshake, MousePointerClick, Pause, Play, Send, ShoppingBag, Sparkles, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { StatePill, stateCard } from "@/app/CardState";
import { CountText, CountUp } from "@/app/CountUp";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { Switch } from "@/modules/catalogues/AllPlansPage";
import { useCustomerAccounts } from "@/modules/customers/customers";
import { useFmt, type KpiHue } from "@/modules/dashboard/widgets";
import { useAccountLinks } from "@/modules/network/scope";
import { Alert, Button, EmptyRow, Spinner, cx } from "@/ui";
import { EngagementActivity } from "./EngagementActivity";
import { EngagementRules } from "./EngagementRules";
import { JourneyEditor } from "./JourneyEditor";
import { JOURNEY_ICON, STAGES, problemOf, share, stateOf, useEngagement, useEngagementActions, type Journey, type Overview } from "./engagement";

type Tab = "emails" | "activity" | "rules";
const TABS: Tab[] = ["emails", "activity", "rules"];

/** /engagement: the same section as on a partner's page, with a choice of account. */
export function EngagementPage() {
  const t = useT();
  const me = useMe().data;
  const accounts = useCustomerAccounts();
  const [params, setParams] = useSearchParams();
  const rows = accounts.data ?? [];
  const chosen = params.get("account");
  const tenant = rows.find((a) => a.id === chosen) ?? rows.find((a) => a.id === me?.tenant_id && a.customers > 0) ?? rows.find((a) => a.customers > 0) ?? rows[0];
  return (
    <div>
      <PageHeader refresh title={t("engagement.title")} subtitle={t("engagement.subtitle")} />
      {accounts.error && <Alert>{accounts.error.message}</Alert>}
      {rows.length > 1 && tenant && (
        <select value={tenant.id} aria-label={t("engagement.account")} onChange={(e) => setParams({ account: e.target.value }, { replace: true })}
          className="mb-4 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand">
          {rows.map((a) => <option key={a.id} value={a.id}>{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</option>)}
        </select>
      )}
      {accounts.isPending ? <Spinner /> : tenant ? <EngagementPanel key={tenant.id} tenantId={tenant.id} /> : <EmptyBox>{t("engagement.noAccounts")}</EmptyBox>}
    </div>
  );
}

function EmptyBox({ children }: { children: ReactNode }) {
  return <table className="w-full"><tbody><EmptyRow cols={1}>{children}</EmptyRow></tbody></table>;
}

/** One account's engagement: how it is doing, every automatic email along the customer's life,
 *  what was sent, and the rules. */
export function EngagementPanel({ tenantId }: { tenantId: string }) {
  const t = useT();
  const fmt = useFmt();
  const me = useMe().data;
  const links = useAccountLinks();
  const q = useEngagement(tenantId);
  const act = useEngagementActions(tenantId);
  const [tab, setTab] = useState<Tab>("emails");
  const [journey, setJourney] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const o = q.data;
  const on = o.journeys.filter((j) => j.on).length;
  const sum = (k: "sent" | "opened" | "clicked") => o.journeys.reduce((n, j) => n + j[k], 0);
  // Opens and clicks are only counted on the emails Engagement sends itself.
  const counted = o.journeys.filter((j) => j.kind !== "existing").reduce((n, j) => n + j.sent, 0);
  const waiting = o.journeys.filter((j) => j.recommended && !j.on && !j.blocked).length;
  const editing = o.journeys.find((j) => j.key === open);
  const canMail = !!me?.permissions.includes("mail.manage");
  const canShop = !!me?.permissions.includes("storefront.view");
  const error = act.rules.error ?? act.recommended.error ?? act.journey.error;
  const percent = (v: number | null) => (v == null ? "—" : `${v}%`);
  return (
    <div>
      <div data-tour="engage-figures" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure icon={HeartHandshake} hue="violet" label={t("engagement.kpi.on")} sub={t("engagement.kpi.onSub", { total: o.journeys.length })}><CountUp value={on} /></Figure>
        <Figure icon={Send} hue="indigo" label={t("engagement.kpi.sent")} sub={t("engagement.kpi.days", { count: o.days })}><CountUp value={sum("sent")} /></Figure>
        <Figure icon={Eye} hue="sky" label={t("engagement.kpi.opened")} sub={t("engagement.kpi.clicked", { percent: percent(share(sum("clicked"), counted)) })}><CountText text={percent(share(sum("opened"), counted))} /></Figure>
        <Figure icon={ShoppingBag} hue="emerald" label={t("engagement.kpi.orders")} sub={o.sales.length ? o.sales.map((s) => money(Number(s.amount), s.currency)).join(" · ") : t("engagement.kpi.ordersSub")}><CountUp value={o.orders} /></Figure>
      </div>

      {error && <div className="mb-4"><Alert>{error.message}</Alert></div>}
      {!o.mail_ready && (
        <div className="mb-4"><Alert>{t("engagement.noMail")} {canMail && <Link to="/settings/mail" className="font-medium underline">{t("engagement.setUpMail")}</Link>}</Alert></div>
      )}
      {!o.rules.enabled && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <Pause className="size-4 shrink-0" /><span className="min-w-0 flex-1">{t("engagement.pausedNote")}</span>
        </div>
      )}

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div data-tour="engage-tabs" className="flex rounded-xl bg-slate-100 p-1 text-sm">
          {TABS.map((k) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => { setTab(k); setJourney(""); }}
              className={cx("rounded-lg px-3 py-1.5 font-medium", tab === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`engagement.tabs.${k}`)}
            </button>
          ))}
        </div>
        {o.can_manage && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {tab === "emails" && waiting > 0 && (
              <Button busy={act.recommended.isPending} onClick={() => act.recommended.mutate()}><Sparkles className="size-4" />{t("engagement.recommended", { count: waiting })}</Button>
            )}
            <Button variant="secondary" busy={act.rules.isPending} onClick={() => act.rules.mutate({ ...o.rules, enabled: !o.rules.enabled })}>
              {o.rules.enabled ? <Pause className="size-4" /> : <Play className="size-4" />}{t(o.rules.enabled ? "engagement.pause" : "engagement.resume")}
            </Button>
          </div>
        )}
      </div>

      {tab === "emails" && (
        <div data-tour="engage-emails" className="space-y-7">
          {STAGES.map((s) => {
            const rows = o.journeys.filter((j) => j.stage === s.key);
            return (
              <section key={s.key} aria-labelledby={`stage-${s.key}`}>
                <header className="mb-3 flex items-center gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand"><s.icon className="size-4" aria-hidden /></span>
                  <div className="min-w-0">
                    <h2 id={`stage-${s.key}`} className="text-[0.95rem] font-semibold leading-tight text-slate-900">{t(`engagement.stage.${s.key}.title`)}</h2>
                    <p className="truncate text-xs text-slate-500">{t(`engagement.stage.${s.key}.hint`)}</p>
                  </div>
                </header>
                {rows.some((j) => j.kind === "marketing") && s.key === "winback" && (
                  <p className="mb-3 text-xs text-slate-600">
                    {t("engagement.reach", { reachable: fmt.num(o.reachable), total: fmt.num(o.customers) })}{" "}
                    {!o.asks_consent && (canShop
                      ? <Link to={links.storefront(tenantId, "customer-data")} className="font-medium text-brand hover:underline">{t("engagement.askConsent")}</Link>
                      : t("engagement.askConsent"))}
                  </p>
                )}
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {rows.map((j) => (
                    <JourneyCard key={j.key} o={o} j={j} busy={act.journey.isPending && act.journey.variables?.key === j.key}
                      onOpen={() => setOpen(j.key)} onSwitch={(v) => act.journey.mutate({ key: j.key, body: { on: v, steps: j.steps, code: j.code } })} />
                  ))}
                </div>
              </section>
            );
          })}
          <p className="text-xs text-slate-500">{t("engagement.alwaysSent")}</p>
        </div>
      )}
      {tab === "activity" && <EngagementActivity tenantId={tenantId} journeys={o.journeys} journey={journey} setJourney={setJourney} />}
      {tab === "rules" && <EngagementRules key={JSON.stringify(o.rules)} o={o} tenantId={tenantId} />}
      {editing && (
        <JourneyEditor o={o} j={editing} tenantId={tenantId} onClose={() => setOpen(null)}
          onActivity={() => { setOpen(null); setJourney(editing.key); setTab("activity"); }} />
      )}
    </div>
  );
}

function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat(getLanguage(), { style: "currency", currency }).format(amount);
  } catch {
    return `${amount.toLocaleString(getLanguage())} ${currency}`;
  }
}

function Figure({ icon: Icon, hue, label, sub, children }: { icon: LucideIcon; hue: KpiHue; label: string; sub: string; children: ReactNode }) {
  return (
    <div className={cx("kpi-tile shadow-card flex min-w-0 flex-col rounded-2xl border bg-white p-4", `kpi-${hue}`)}>
      <Icon aria-hidden className="kpi-mark" strokeWidth={1.5} />
      <div className="flex items-center justify-between gap-2">
        <p className="line-clamp-2 min-w-0 text-[0.7rem] font-semibold uppercase leading-tight tracking-[0.12em] text-slate-500">{label}</p>
        <span className="kpi-chip flex size-8 shrink-0 items-center justify-center rounded-lg"><Icon className="size-4" /></span>
      </div>
      <p className="kpi-value font-display mt-2 truncate text-[2.1rem] leading-none tabular-nums text-slate-900">{children}</p>
      <p className="mt-2 truncate text-xs text-slate-500" title={sub}>{sub}</p>
    </div>
  );
}

/** "after 60 days", "80% used": when this email goes, one chip per time. */
export function StepChips({ j }: { j: Journey }) {
  const t = useT();
  if (!j.unit || !j.steps.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {j.steps.map((n) => <span key={n} className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[0.7rem] font-medium text-slate-700">{t(`engagement.unit.${j.unit}`, { count: n })}</span>)}
    </span>
  );
}

function JourneyCard({ o, j, busy, onOpen, onSwitch }: { o: Overview; j: Journey; busy: boolean; onOpen: () => void; onSwitch: (on: boolean) => void }) {
  const t = useT();
  const fmt = useFmt();
  const Icon = JOURNEY_ICON[j.key] ?? Send;
  const state = stateOf(o, j);
  const problem = problemOf(o, j);
  const name = t(`engagement.j.${j.key}.name`);
  const opened = j.kind === "existing" ? null : share(j.opened, j.sent);
  return (
    <article data-journey={j.key} className={cx("group relative flex flex-col rounded-2xl bg-white p-4 shadow-card", stateCard(state))}>
      <div className="flex items-start gap-3">
        <span className="sc-dim grid size-9 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand"><Icon className="size-[1.1rem]" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <h3 className="font-medium leading-tight text-slate-900">
            <button type="button" onClick={onOpen} className="text-left outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-brand/50">{name}</button>
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">{t(`engagement.j.${j.key}.when`)}</p>
        </div>
        <span className="relative z-[1]">
          {j.locked
            ? <StatePill state="live">{t("engagement.always")}</StatePill>
            : <Switch on={j.on} disabled={!o.can_manage || busy} onChange={onSwitch} label={t(j.on ? "engagement.turnOff" : "engagement.turnOn", { name })} />}
        </span>
      </div>
      <div className="mt-3 flex flex-1 flex-wrap items-end gap-1.5">
        <StepChips j={j} />
        {j.kind === "marketing" && <span className="rounded-md px-1.5 py-0.5 text-[0.7rem] font-medium text-slate-500 ring-1 ring-inset ring-slate-200">{t("engagement.consentOnly")}</span>}
        {j.code && !j.code_problem && <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[0.7rem] font-semibold text-emerald-900">{j.code}</span>}
      </div>
      {problem
        ? <p className="mt-3 border-t border-slate-100 pt-2.5 text-xs font-medium text-amber-800">{t(`engagement.problem.${problem}`)}</p>
        : (
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-2.5 text-xs text-slate-500">
            {j.on || j.sent
              ? <>
                <span><b className="font-semibold tabular-nums text-slate-900">{fmt.num(j.sent)}</b> {t("engagement.sent")}</span>
                {opened != null && <span className="inline-flex items-center gap-1"><Eye className="size-3" aria-hidden /><b className="font-semibold tabular-nums text-slate-900">{opened}%</b> {t("engagement.opened")}</span>}
                {j.clicked > 0 && <span className="inline-flex items-center gap-1"><MousePointerClick className="size-3" aria-hidden /><b className="font-semibold tabular-nums text-slate-900">{fmt.num(j.clicked)}</b> {t("engagement.clicked")}</span>}
                {j.failed > 0 && <span className="font-medium text-red-700">{t("engagement.failed", { count: j.failed })}</span>}
              </>
              : t(j.recommended ? "engagement.offRecommended" : "engagement.off")}
          </p>
        )}
    </article>
  );
}
