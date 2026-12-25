import { ArrowRight, CardSim, CircleAlert, CircleCheck, Package, Receipt, Repeat, Tags, TrendingUp, Users } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { NeedBar, StatePill, byState, stateCard, type CardState } from "@/app/CardState";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import type { Schemas } from "@/api/client";
import { Kpi, KpiCard } from "@/modules/dashboard/widgets";
import { CountText } from "@/app/CountUp";
import { Alert, Card, Spinner, cx } from "@/ui";
import { money, useMvnoLinks, useOverview } from "./mvno";

type Overview = Schemas["MvnoOverview"];

const ATTENTION_LINK: Record<string, string> = {
  awaiting_sim: "/mvno/subscribers?state=awaiting_sim", shipping: "/mvno/subscribers?state=shipping", pending_kyc: "/mvno/subscribers?state=pending_kyc",
  past_due: "/mvno/subscribers?state=past_due", suspended: "/mvno/subscribers?state=suspended", ports: "/mvno/ports", plan_costs: "/mvno/plans", card_costs: "/mvno/rate-cards",
};

/** /mvno: the MVNO business at a glance. */
export function MvnoOverviewPage() {
  const t = useT();
  const [params] = useSearchParams();
  const q = useOverview(params.get("tenant") ?? "");
  return (
    <div>
      <PageHeader refresh title={t("mvno.title")} subtitle={t("mvno.subtitle")} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : <Body d={q.data} />}
    </div>
  );
}

function Body({ d }: { d: Overview }) {
  const t = useT();
  const [more, setMore] = useState(false);
  const month = d.month[0];
  const run = d.recurring[0];
  const cur = run?.currency ?? month?.currency ?? "USD";
  const others = (xs: Overview["month"]) => xs.slice(1).map((x) => money(x.revenue, x.currency)).join(" · ");
  const free = (d.free_sims.esim ?? 0) + (d.free_sims.psim ?? 0);
  return (
    <div className="space-y-5">
      <div data-tour="mvno-kpis" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard icon={Users} hue="indigo" hero label={t("mvno.kpi.active")} to="/mvno/subscribers">
          <p className="kpi-value font-display mt-2 text-[2.6rem] leading-none tabular-nums"><CountText text={String(d.active)} /></p>
          <p className="mt-2 truncate text-xs text-slate-500">{t("mvno.kpi.renewals", { count: d.renewals_7d })}</p>
        </KpiCard>
        <KpiCard icon={Repeat} hue="emerald" hero label={t("mvno.kpi.recurring")} to="/mvno/subscribers">
          <p className="kpi-value font-display mt-2 truncate text-[2.2rem] leading-none tabular-nums"><CountText text={money(run?.revenue ?? 0, cur)} /></p>
          <p className="mt-2 truncate text-xs text-slate-500">{others(d.recurring) || t("mvno.kpi.recurringHint")}</p>
        </KpiCard>
        <KpiCard icon={TrendingUp} hue="teal" label={t("mvno.kpi.profit")} to="/mvno/subscribers">
          <p className="kpi-value font-display mt-2 truncate text-[2.2rem] leading-none tabular-nums"><CountText text={money(month?.profit ?? 0, cur)} /></p>
          <p className="mt-2 truncate text-xs text-slate-500">{t("mvno.kpi.profitHint", { revenue: money(month?.revenue ?? 0, cur) })}</p>
        </KpiCard>
        <Kpi icon={CardSim} hue={free ? "sky" : "rose"} label={t("mvno.kpi.sims")} value={String(free)} to="/mvno/sims"
          sub={t("mvno.kpi.simsHint", { esim: d.free_sims.esim ?? 0, psim: d.free_sims.psim ?? 0 })} />
      </div>
      {d.test_bills > 0 && <Alert tone="info">{t("mvno.testBills", { count: d.test_bills })}</Alert>}

      {d.attention.length > 0 && (
        <section data-tour="mvno-attention" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {d.attention.map((a) => (
            <Link key={a.key} to={ATTENTION_LINK[a.key] ?? "/mvno/subscribers"} className="group flex items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 ring-1 ring-amber-200 transition hover:ring-amber-300">
              <span className="font-display text-3xl font-semibold tabular-nums text-amber-900">{a.count}</span>
              <span className="min-w-0 flex-1 text-sm font-medium text-amber-900">{t(`mvno.attention.${a.key}`)}</span>
              <ArrowRight className="size-4 text-amber-700 transition group-hover:translate-x-0.5" />
            </Link>
          ))}
        </section>
      )}

      <Steps d={d} />

      {d.accounts.length > 1 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-slate-800">{t("mvno.accounts")}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {byState(d.accounts.filter((a) => !a.own), accountState).map((a) => <AccountCard key={a.id} a={a} />)}
          </div>
        </section>
      )}

      <button type="button" onClick={() => setMore(!more)} className="text-sm font-medium text-brand">{t(more ? "mvno.hideDetails" : "mvno.showDetails")}</button>
      {more && (
        <Card title={t("mvno.byStatus")}>
          <dl className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
            {Object.entries(d.counts).filter(([k]) => k !== "pending_payment").map(([k, n]) => (
              <div key={k} className="flex justify-between border-b border-slate-100 py-1.5"><dt className="text-slate-500">{t(`mvno.status.${k}`)}</dt><dd className="font-medium tabular-nums">{n}</dd></div>
            ))}
            {d.month.map((m) => (
              <div key={m.currency} className="flex justify-between border-b border-slate-100 py-1.5">
                <dt className="text-slate-500">{t("mvno.monthIn", { currency: m.currency })}</dt>
                <dd className="tabular-nums">{t("mvno.monthLine", { revenue: money(m.revenue, m.currency), cost: money(m.cost, m.currency), profit: money(m.profit, m.currency) })}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
    </div>
  );
}

/** The chain in order, each step with whether it's done and where to do it. */
function Steps({ d }: { d: Overview }) {
  const t = useT();
  const canRates = useCan("mvno.rates");
  const canPackages = useCan("mvno.packages");
  const free = (d.free_sims.esim ?? 0) + (d.free_sims.psim ?? 0);
  const partners = d.accounts.filter((a) => !a.own);
  const steps: { key: string; icon: typeof Package; ok: boolean; to: string; note: string }[] = [
    ...(d.platform && canPackages ? [{ key: "packages", icon: Package, ok: d.packages > 0, to: "/mvno/packages", note: t("mvno.step.packagesNote", { count: d.packages }) }] : []),
    ...(!d.platform ? [{ key: "myCard", icon: Receipt, ok: d.rate_card === "active", to: `/mvno/rate-cards/${d.tenant_id}`, note: t(d.rate_card === "active" ? "mvno.step.inUse" : "mvno.step.waitingAbove") }] : []),
    ...(canRates && (d.platform || partners.length) ? [{ key: "rateCards", icon: Receipt, ok: partners.some((a) => a.rate_card === "active"), to: "/mvno/rate-cards", note: t("mvno.step.cardsNote", { count: partners.filter((a) => a.rate_card === "active").length, total: partners.length }) }] : []),
    { key: "sims", icon: CardSim, ok: free > 0, to: "/mvno/sims", note: t("mvno.step.simsNote", { count: free }) },
    { key: "plans", icon: Tags, ok: d.platform ? partners.some((a) => a.plans === "live") : d.plans === "live", to: "/mvno/plans", note: d.platform ? t("mvno.step.shopsNote", { count: partners.filter((a) => a.plans === "live").length }) : t("mvno.step.plansNote", { count: d.plans_on_sale }) },
    { key: "subscribers", icon: Users, ok: d.active > 0, to: "/mvno/subscribers", note: t("mvno.step.subsNote", { count: d.active }) },
  ];
  return (
    <section data-tour="mvno-steps" className="rounded-2xl bg-white p-4 ring-1 ring-slate-200/80">
      <h2 className="mb-3 text-sm font-semibold text-slate-800">{t("mvno.chain")}</h2>
      <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
        {steps.map((s, i) => (
          <li key={s.key}>
            <Link to={s.to} className={cx("flex h-full flex-col rounded-xl p-3 ring-1 transition hover:shadow-sm", s.ok ? "bg-emerald-50/60 ring-emerald-200" : "border border-dashed border-slate-300 ring-transparent")}>
              <span className="flex items-center justify-between">
                <s.icon className={cx("size-5", s.ok ? "text-emerald-700" : "text-slate-400")} />
                {s.ok ? <CircleCheck className="size-4 text-emerald-600" /> : <CircleAlert className="size-4 text-amber-500" />}
              </span>
              <span className="mt-2 text-sm font-semibold text-slate-900">{i + 1}. {t(`mvno.step.${s.key}`)}</span>
              <span className="text-xs text-slate-500">{s.note}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

function accountState(a: Overview["accounts"][number]): CardState {
  return a.plans === "live" && a.rate_card === "active" ? "live" : a.rate_card || a.plans ? "part" : "off";
}

function AccountCard({ a }: { a: Overview["accounts"][number] }) {
  const t = useT();
  const links = useMvnoLinks();
  const st = accountState(a);
  const need = a.rate_card !== "active" ? "rateCard" : a.plans !== "live" ? "plans" : null;
  return (
    <Link to={a.rate_card === "active" ? links.plans(a.id) : links.card(a.id)} data-state={st}
      className={cx("flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-md", stateCard(st))}>
      <div className="flex items-start justify-between gap-2 p-4">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-900">{a.name}</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums text-slate-900">{a.active}</p>
          <p className="text-xs text-slate-500">{t("mvno.activeNumbers", { count: a.active })}</p>
        </div>
        <StatePill state={st}>{t(`mvno.account.${st}`)}</StatePill>
      </div>
      {need && <NeedBar className="mt-auto" action={<>{t("mvno.setUp")}<ArrowRight className="size-3.5" /></>}>{t(`mvno.need.${need}`)}</NeedBar>}
    </Link>
  );
}
