import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, CircleCheck, Coins, CreditCard, FlaskConical, Receipt, ShoppingBag, Store, TrendingUp, Wallet,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useI18n, useT } from "@/i18n";
import { cx } from "@/ui";
import { delta, fmtMoney, fmtPct } from "@/modules/reports/reports";
import { Panel, useFmt } from "./widgets";

type C = Schemas["CommerceOut"];
type Sales = NonNullable<C["sales"]>;
type Pay = NonNullable<C["payments"]>;

/** Sales and payments at a glance: the caller's own sales (last 30 days) and how its shops take payment. */
export function CommerceSection() {
  const q = useQuery({
    queryKey: ["dashboard", "commerce"],
    queryFn: () => call(api.GET("/api/v1/dashboard/commerce")),
    refetchInterval: 120_000,
  });
  const d = q.data;
  if (!d || (!d.sales && !d.payments)) return null;
  return (
    <div className="space-y-5">
      {d.sales && <SalesBlock s={d.sales} />}
      <div className={cx("grid gap-5", d.sales && d.payments && "xl:grid-cols-3")}>
        {d.sales && <RecentPanel s={d.sales} className={d.payments ? "xl:col-span-2" : undefined} />}
        {d.payments && <PaymentsPanel p={d.payments} />}
      </div>
    </div>
  );
}

function SalesBlock({ s }: { s: Sales }) {
  const t = useT();
  const { lang } = useI18n();
  const money = (v: number | null | undefined) => fmtMoney(v, s.currency, lang);
  const avg = s.orders ? (s.revenue ?? 0) / s.orders : null;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold text-slate-800">{t("dashboard.sales.title")}</h2>
        <span className="text-xs text-slate-400">{t("dashboard.sales.window")}</span>
        {s.hidden_test > 0 && <span className="inline-flex items-center gap-1 text-xs text-sky-700"><FlaskConical className="h-3.5 w-3.5" />{t("dashboard.sales.hiddenTest", { count: s.hidden_test })}</span>}
        <Link to="/reports" className="ml-auto inline-flex items-center gap-0.5 text-xs font-medium text-brand-ink opacity-80 hover:opacity-100">{t("dashboard.sales.open")} <ArrowUpRight className="h-3.5 w-3.5" /></Link>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={Wallet} accent="bg-blue-50 text-blue-700" to="/reports" label={s.is_platform ? t("dashboard.sales.billed") : t("dashboard.sales.yourSales")} value={money(s.revenue)}
          change={delta(s.revenue, s.prev_revenue)} sub={t("dashboard.sales.today", { amount: money(s.today_revenue), count: s.today_orders })} />
        <Tile icon={Coins} accent="bg-slate-100 text-slate-600" to="/reports?tab=pnl" label={s.is_platform ? t("reports.k.supplierCost") : t("reports.k.paidTo", { parent: s.buys_from })} value={money(s.cost)}
          sub={s.is_platform ? t("reports.k.costHintPlatform") : t("reports.k.costHintPartner")} />
        <Tile icon={TrendingUp} accent="bg-emerald-50 text-emerald-700" to="/reports?tab=pnl" label={t("reports.k.profit")} value={money(s.profit)} strong
          change={delta(s.profit, s.prev_profit)} sub={t("reports.k.margin", { pct: fmtPct(s.margin) })} />
        <Tile icon={Receipt} accent="bg-amber-50 text-amber-700" to="/reports?tab=sales" label={t("dashboard.sales.orders")} value={String(s.orders)}
          change={delta(s.orders, s.prev_orders)} sub={t("dashboard.sales.avg", { amount: money(avg) })} />
      </div>
      {s.under_cost > 0 && (
        <Link to="/reports?tab=sales" className="flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 hover:bg-amber-100">
          <AlertTriangle className="h-4 w-4 shrink-0" />{t("dashboard.sales.underCost", { count: s.under_cost })}
        </Link>
      )}
    </section>
  );
}

function Tile({ icon: Icon, label, value, sub, change, to, accent, strong }: {
  icon: LucideIcon; label: string; value: string; sub: string; change?: number | null; to: string; accent: string; strong?: boolean;
}) {
  const up = change != null && change >= 0;
  return (
    <Link to={to} className={cx("shadow-card group flex min-w-0 flex-col rounded-2xl border bg-white p-4 transition hover:-translate-y-0.5", strong ? "border-emerald-200 ring-1 ring-emerald-100" : "border-slate-200/80 hover:border-slate-300")}>
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-[0.7rem] font-semibold uppercase leading-tight tracking-[0.12em] text-slate-500">{label}</p>
        <span className={cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", accent)}><Icon className="h-4 w-4" /></span>
      </div>
      <p className="font-display mt-2 truncate text-[1.6rem] leading-none tabular-nums text-slate-900">{value}</p>
      <div className="mt-2 flex min-w-0 items-center gap-2 text-xs text-slate-500">
        {change != null && (
          <span className={cx("inline-flex shrink-0 items-center font-semibold tabular-nums", up ? "text-emerald-600" : "text-rose-600")}>
            {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}{Math.abs(change).toFixed(0)} %
          </span>
        )}
        <span className="truncate">{sub}</span>
      </div>
    </Link>
  );
}

function RecentPanel({ s, className }: { s: Sales; className?: string }) {
  const t = useT();
  const { lang } = useI18n();
  const fmt = useFmt();
  const money = (v: number | null | undefined) => fmtMoney(v, s.currency, lang);
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...s.series.map((p) => p.revenue ?? 0));
  const cur = s.series[hover ?? s.series.length - 1];
  const shopName = (key: string, name: string) => (key === "shop" ? t("reports.sales.ownShop") : name);
  return (
    <Panel icon={ShoppingBag} title={t("dashboard.sales.trend")} note={t("dashboard.sales.trendNote")} action={{ label: t("dashboard.sales.allSales"), to: "/reports?tab=sales" }} className={className}>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
        {cur && <span className="font-medium text-slate-700">{fmt.day(cur.day)}</span>}
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-slate-300" />{t("dashboard.sales.salesLabel")} <b className="tabular-nums text-slate-900">{money(cur?.revenue)}</b></span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-brand" />{t("reports.k.profit")} <b className="tabular-nums text-slate-900">{money(cur?.profit)}</b></span>
        <span>{t("reports.k.orders", { count: cur?.orders ?? 0 })}</span>
      </div>
      <div role="img" aria-label={t("dashboard.sales.trend")} className="relative flex h-[110px] items-end gap-[3px] border-b border-slate-200" onMouseLeave={() => setHover(null)}>
        {s.series.map((p, i) => {
          const rev = p.revenue ?? 0;
          const prof = Math.max(0, Math.min(p.profit ?? 0, rev));
          return (
            <div key={p.day} onMouseEnter={() => setHover(i)} className={cx("flex h-full min-w-0 flex-1 flex-col justify-end rounded-t", hover === i && "bg-slate-50")}>
              {prof > 0 && <span className="w-full rounded-t-[3px] bg-brand" style={{ height: `${(prof / max) * 106}px` }} />}
              <span className={cx("w-full bg-slate-300", prof <= 0 && "rounded-t-[3px]")} style={{ height: `${((rev - prof) / max) * 106}px` }} />
            </div>
          );
        })}
      </div>
      <div className="mt-5 grid gap-5 border-t border-slate-100 pt-4 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">{t("dashboard.sales.sources")}</h3>
          {s.sources.length === 0 ? <p className="text-sm text-slate-500">{t("dashboard.sales.none")}</p> : (
            <ul className="space-y-2">
              {s.sources.map((x) => (
                <li key={x.key} className="text-sm">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium text-slate-800">{shopName(x.key, x.name)}</span>
                    <span className="shrink-0 tabular-nums text-slate-900">{money(x.revenue)}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-brand" style={{ width: `${((x.revenue ?? 0) / Math.max(1, s.revenue ?? 0)) * 100}%` }} /></span>
                    <span className={cx("w-24 shrink-0 text-right text-[0.7rem] tabular-nums", (x.profit ?? 0) < 0 ? "text-rose-600" : "text-slate-500")}>{t("dashboard.sales.profitShort", { amount: money(x.profit) })}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">{t("dashboard.sales.recent")}</h3>
          {s.recent.length === 0 ? <p className="text-sm text-slate-500">{t("dashboard.sales.none")}</p> : (
            <ul className="divide-y divide-slate-100">
              {s.recent.map((r) => (
                <li key={r.number} className="flex items-center gap-3 py-1.5">
                  {r.country ? <span className={`fi fi-${r.country.toLowerCase()} shrink-0 rounded-sm`} /> : <Store className="h-4 w-4 shrink-0 text-slate-300" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-slate-800">{r.plan_name}</span>
                    <span className="block truncate text-[0.7rem] text-slate-500">{r.own ? t("reports.sales.ownShop") : r.sold_to} · {fmt.ago(r.paid_at)}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={cx("block text-sm font-semibold tabular-nums", r.status === "refunded" ? "text-slate-400 line-through" : "text-slate-900")}>{money(r.amount)}</span>
                    <span className={cx("block text-[0.7rem] tabular-nums", r.status === "refunded" ? "text-rose-500" : (r.profit ?? 0) < 0 ? "text-rose-600" : "text-emerald-600")}>
                      {r.status === "refunded" ? t("reports.sales.refunded") : `${(r.profit ?? 0) >= 0 ? "+" : ""}${money(r.profit)}`}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Panel>
  );
}

const CHECKOUT: { key: string; color: string }[] = [
  { key: "paid", color: "#10b981" }, { key: "refunded", color: "#a78bfa" }, { key: "pending", color: "#38bdf8" },
  { key: "failed", color: "#ef4444" }, { key: "expired", color: "#cbd5e1" },
];

function PaymentsPanel({ p }: { p: Pay }) {
  const t = useT();
  const total = CHECKOUT.reduce((a, c) => a + (p.checkouts[c.key] ?? 0), 0);
  return (
    <Panel icon={CreditCard} title={t("dashboard.pay.title")} action={{ label: t("dashboard.pay.open"), to: "/payments" }}>
      <div className="grid grid-cols-3 gap-2 text-center">
        <Mini label={t("dashboard.pay.live")} value={p.shops_live} tone="text-emerald-700" />
        <Mini label={t("dashboard.pay.test")} value={p.shops_test} tone="text-sky-700" />
        <Mini label={t("dashboard.pay.without")} value={p.shops_without} tone={p.shops_without ? "text-amber-600" : "text-slate-900"} />
      </div>
      {p.shops_without > 0 ? (
        <Link to="/payments" className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 hover:bg-amber-100">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("dashboard.pay.withoutNote", { count: p.shops_without, names: p.without.join(", ") })}</span>
        </Link>
      ) : p.shops_open > 0 ? (
        <p className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-800"><CircleCheck className="h-3.5 w-3.5" />{t("dashboard.pay.allSet", { count: p.shops_open })}</p>
      ) : (
        <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">{t("dashboard.pay.noShops")}</p>
      )}
      {p.attention > 0 && (
        <Link to="/payments" className="mt-2 flex items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800 hover:bg-red-100"><AlertTriangle className="h-3.5 w-3.5" />{t("dashboard.pay.attention", { count: p.attention })}</Link>
      )}

      <h3 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wider text-slate-500">{t("dashboard.pay.checkouts")}</h3>
      {total === 0 ? <p className="text-sm text-slate-500">{t("dashboard.pay.noCheckouts")}</p> : (
        <>
          <div className="flex h-2.5 gap-[2px] overflow-hidden rounded-full bg-slate-100">
            {CHECKOUT.map((c) => (p.checkouts[c.key] ?? 0) > 0 && <div key={c.key} style={{ width: `${(100 * (p.checkouts[c.key] ?? 0)) / total}%`, background: c.color }} />)}
          </div>
          <ul className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
            {CHECKOUT.map((c) => (
              <li key={c.key} className="flex items-center gap-1.5 text-slate-500">
                <span className="h-2 w-2 rounded-sm" style={{ background: c.color }} />{t(`dashboard.pay.status.${c.key}`)}
                <b className="ml-auto tabular-nums text-slate-800">{p.checkouts[c.key] ?? 0}</b>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-500">{t("dashboard.pay.conversion", { pct: fmtPct(p.conversion) })}</p>
        </>
      )}

      <h3 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wider text-slate-500">{t("dashboard.pay.gateways")}</h3>
      {p.gateways.length === 0 ? <p className="text-sm text-slate-500">{t("dashboard.pay.noGateways")}</p> : (
        <ul className="space-y-1.5">
          {p.gateways.map((g, i) => (
            <li key={i} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate text-slate-800">{g.own ? t("dashboard.pay.you") : g.account}<span className="text-slate-400"> · {g.gateway}</span></span>
              <span className={cx("shrink-0 rounded-full px-2 py-0.5 text-[0.68rem] font-semibold", g.mode === "live" ? "bg-emerald-50 text-emerald-700" : "bg-sky-50 text-sky-700")}>{t(`reports.mode.${g.mode}`)}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Mini({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-2 py-2">
      <p className={cx("text-lg font-semibold tabular-nums", tone)}>{value}</p>
      <p className="truncate text-[0.68rem] text-slate-500">{label}</p>
    </div>
  );
}
