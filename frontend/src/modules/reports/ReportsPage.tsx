import { CountText } from "@/app/CountUp";
import { ArrowDownRight, ArrowUpRight, CircleAlert, Download, FlaskConical, Info, QrCode, Search, TrendingUp, Wallet, Receipt, Coins, ChevronRight } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useI18n, useT } from "@/i18n";
import { Alert, Badge, Spinner, cx } from "@/ui";
import { PartnerLogo } from "@/modules/network/partners";
import {
  PRESETS, TABS, csvUrl, delta, fmtMoney, fmtPct, matchPreset, periodLabel, presetRange,
  useConsolidated, useOverview, usePartners, usePnl, useProducts, useReportsMeta, useSales, useWalletReport,
  type AccountRow, type WalletTotals, type Filters, type Overview, type Source, type GroupBy, type GroupRow, type Head, type Interval, type Mode, type Period, type Preset, type ReportsMeta, type Tab, type Totals,
} from "./reports";

/** Reports > Financial reports: sales, profit and loss, consolidated, products and partners. */
export function ReportsPage() {
  const t = useT();
  const meta = useReportsMeta();
  const [sp, setSp] = useSearchParams();
  if (meta.isPending) return <Spinner />;
  if (meta.error) return <Alert>{meta.error.message}</Alert>;
  const m = meta.data;
  const tabs = TABS.filter((k) => k !== "partners" || m.accounts.length > 0);
  const tab = (tabs as readonly string[]).includes(sp.get("tab") ?? "") ? (sp.get("tab") as Tab) : "overview";
  const def = presetRange("30d", m.today);
  const f: Filters = {
    start: sp.get("start") || def.start,
    end: sp.get("end") || def.end,
    mode: (["live", "test", "all"].includes(sp.get("mode") ?? "") ? sp.get("mode") : "live") as Mode,
    currency: sp.get("currency") || undefined,
    account: sp.get("account") || undefined,
    interval: (["day", "week", "month"].includes(sp.get("interval") ?? "") ? sp.get("interval") : undefined) as Interval | undefined,
  };
  const set = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v); else next.delete(k);
    }
    setSp(next, { replace: true });
  };
  return (
    <div>
      <PageHeader refresh title={t("reports.title")} subtitle={m.is_platform ? t("reports.subtitlePlatform") : t("reports.subtitlePartner", { parent: m.buys_from })} />
      <FilterBar m={m} f={f} set={set} tab={tab} />
      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist">
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => set({ tab: k === "overview" ? undefined : k })}
            className={cx("-mb-px shrink-0 border-b-2 px-4 py-2.5 text-sm font-medium transition",
              tab === k ? "border-brand text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800")}>
            {t(`reports.tabs.${k}`)}
          </button>
        ))}
      </div>
      {tab === "overview" && <OverviewTab f={f} set={set} m={m} />}
      {tab === "sales" && <SalesTab f={f} set={set} m={m} />}
      {tab === "pnl" && <PnlTab f={f} set={set} />}
      {tab === "consolidated" && <ConsolidatedTab f={f} set={set} />}
      {tab === "products" && <ProductsTab f={f} set={set} m={m} />}
      {tab === "partners" && <PartnersTab f={f} set={set} />}
      {tab === "wallet" && <WalletTab f={f} />}
    </div>
  );
}

type SetFn = (changes: Record<string, string | undefined>) => void;

// ---------------------------------------------------------------- filters

const input = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15";

function FilterBar({ m, f, set, tab }: { m: ReportsMeta; f: Filters; set: SetFn; tab: Tab }) {
  const t = useT();
  const [sp] = useSearchParams();
  const preset = matchPreset(f.start, f.end, m.today);
  const csv: Record<Tab, string | null> = { overview: null, sales: "sales", pnl: "pnl", consolidated: "consolidated", products: "products", partners: "partners", wallet: "wallet" };
  const path = csv[tab];
  const extra: Record<string, string> = {};
  const by = sp.get("by");
  if (tab === "products" && by) extra.by = by;
  return (
    <div className="shadow-card mb-5 flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200/80 bg-white p-3">
      <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">
        {t("reports.f.period")}
        <select className={input} value={preset ?? "custom"} onChange={(e) => {
          if (e.target.value !== "custom") set(presetRange(e.target.value as Preset, m.today));
        }}>
          {PRESETS.map((p) => <option key={p} value={p}>{t(`reports.preset.${p}`)}</option>)}
          <option value="custom">{t("reports.preset.custom")}</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">
        {t("reports.f.from")}
        <input type="date" className={input} value={f.start} max={f.end} onChange={(e) => e.target.value && set({ start: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">
        {t("reports.f.to")}
        <input type="date" className={input} value={f.end} min={f.start} onChange={(e) => e.target.value && set({ end: e.target.value })} />
      </label>
      {m.accounts.length > 0 && (
        <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-500">
          {t("reports.f.account")}
          <select className={cx(input, "max-w-[16rem]")} value={f.account ?? ""} onChange={(e) => set({ account: e.target.value || undefined })}>
            <option value="">{m.is_platform ? t("reports.f.allPartners") : t("reports.f.allAccounts", { name: m.viewer_name })}</option>
            {m.accounts.map((a) => <option key={a.id} value={a.id}>{"  ".repeat(Math.max(0, a.depth - 1))}{a.name}</option>)}
          </select>
        </label>
      )}
      <div className="flex flex-col gap-1 text-xs font-medium text-slate-500">
        {t("reports.f.payments")}
        <div className="inline-flex rounded-lg bg-slate-100 p-0.5" role="radiogroup">
          {(["live", "test", "all"] as const).map((x) => (
            <button key={x} type="button" role="radio" aria-checked={f.mode === x} onClick={() => set({ mode: x === "live" ? undefined : x })}
              className={cx("rounded-md px-3 py-1 text-sm font-medium transition", f.mode === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`reports.mode.${x}`)}
            </button>
          ))}
        </div>
      </div>
      <span className="grow" />
      <p className="self-center text-[0.7rem] text-slate-400">{t("reports.utc")}</p>
      {path && (
        <a href={csvUrl(path, f, extra)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
          <Download className="size-4" /> {t("reports.csv")}
        </a>
      )}
    </div>
  );
}

/** Notes every report shows above its figures: test payments left out, other currencies,
 * costs that couldn't be worked out or were estimated. */
function Notices({ head, totals, set }: { head: Head; totals?: Totals; set: SetFn }) {
  const t = useT();
  return (
    <div className="mb-4 space-y-2 empty:hidden">
      {head.account_name && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-brand/5 px-3 py-2 text-sm text-slate-700">
          <Info className="size-4 text-brand" />{t("reports.n.branch", { name: head.account_name })}
          <button type="button" onClick={() => set({ account: undefined })} className="font-medium text-brand hover:underline">{t("reports.n.showAll")}</button>
        </div>
      )}
      {head.hidden_test > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-sky-50 px-3 py-2 text-sm text-sky-900">
          <FlaskConical className="size-4" />{t("reports.n.hiddenTest", { count: head.hidden_test, mode: t(`reports.mode.${head.mode === "live" ? "test" : "live"}`).toLowerCase() })}
          <button type="button" onClick={() => set({ mode: head.mode === "live" ? "test" : undefined })} className="font-medium underline-offset-2 hover:underline">
            {head.mode === "live" ? t("reports.n.showTest") : t("reports.n.showLive")}
          </button>
        </div>
      )}
      {head.currencies.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <Coins className="size-4" />{t("reports.n.currencies")}
          {head.currencies.map((c) => (
            <button key={c} type="button" onClick={() => set({ currency: c })}
              className={cx("rounded-md px-2 py-0.5 text-xs font-semibold", c === head.currency ? "bg-amber-600 text-white" : "bg-white text-amber-800 ring-1 ring-amber-200")}>{c}</button>
          ))}
        </div>
      )}
      {totals && totals.missing > 0 && (
        <div className="flex items-center gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-900"><CircleAlert className="size-4" />{t("reports.n.missing", { count: totals.missing })}</div>
      )}
      {totals && totals.promo_esims > 0 && (
        <div className="flex items-center gap-2 rounded-xl bg-pink-50 px-3 py-2 text-sm text-pink-900"><QrCode className="size-4 shrink-0" />{t("promoEsims.reportNote", { count: totals.promo_esims, amount: fmtMoney(totals.promo_cost, head.currency) })}</div>
      )}
      {totals && totals.under_cost > 0 && (
        <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900"><CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>{t("reports.n.underCostOwn", { count: totals.under_cost, amount: fmtMoney(totals.under_cost_loss, head.currency) })}</span>
        </div>
      )}
      {totals && totals.estimated > 0 && (
        <div className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-700"><Info className="size-4" />{t("reports.n.estimated", { count: totals.estimated })}</div>
      )}
    </div>
  );
}

function Loading({ q, children }: { q: { isPending: boolean; error: Error | null; isFetching?: boolean }; children: () => ReactNode }) {
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  return <div className={cx("transition-opacity", q.isFetching && "opacity-60")}>{children()}</div>;
}

function Panel({ title, hint, actions, children, className }: { title?: string; hint?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("shadow-card rounded-2xl border border-slate-200/80 bg-white", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <div>
            {title && <h3 className="font-semibold text-slate-900">{title}</h3>}
            {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

function Empty() {
  const t = useT();
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
      <Receipt className="mx-auto size-8 text-slate-400" />
      <p className="mt-2 font-medium text-slate-800">{t("reports.empty.title")}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{t("reports.empty.hint")}</p>
    </div>
  );
}

function useMoney(head: Head) {
  const { lang } = useI18n();
  return (v: number | null | undefined) => fmtMoney(v, head.currency, lang);
}

function revLabel(t: (k: string) => string, head: Head) {
  return head.is_platform ? t("reports.k.revenuePlatform") : t("reports.k.revenue");
}

function costLabel(t: (k: string, v?: Record<string, string | number>) => string, head: Head) {
  return head.is_platform ? t("reports.k.supplierCost") : t("reports.k.paidTo", { parent: head.buys_from });
}

// ---------------------------------------------------------------- overview

function OverviewTab({ f, set, m }: { f: Filters; set: SetFn; m: ReportsMeta }) {
  const q = useOverview(f);
  return <Loading q={q}>{() => <OverviewBody d={q.data!} set={set} m={m} />}</Loading>;
}

function OverviewBody({ d, set, m }: { d: NonNullable<ReturnType<typeof useOverview>["data"]>; set: SetFn; m: ReportsMeta }) {
  const t = useT();
  const money = useMoney(d.head);
  const tt = d.totals;
  const p = d.previous;
  const has = tt.orders + tt.refunds > 0;
  return (
    <div className="space-y-5">
      <Notices head={d.head} totals={tt} set={set} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Wallet} label={revLabel(t, d.head)} value={money(tt.revenue)} sub={d.head.is_platform ? t("reports.k.revenueHintPlatform") : t("reports.k.revenueHintPartner")} change={delta(tt.revenue, p.revenue)} />
        <Kpi icon={Coins} label={costLabel(t, d.head)} value={money(tt.cost)} sub={d.head.is_platform ? t("reports.k.costHintPlatform") : t("reports.k.costHintPartner")} change={delta(tt.cost, p.cost)} invert />
        <Kpi icon={TrendingUp} label={t("reports.k.profit")} value={money(tt.profit)} sub={t("reports.k.margin", { pct: fmtPct(tt.margin) })} change={delta(tt.profit, p.profit)} strong />
        <Kpi icon={Receipt} label={t("reports.k.avg")} value={money(tt.avg_order)} sub={t("reports.k.orders", { count: tt.orders })} change={delta(tt.orders, p.orders)} />
      </div>
      {d.booked && d.booked.count > 0 && <NetStrip b={d.booked} money={money} />}
      {d.wallet && d.wallet.enabled && <WalletStrip w={d.wallet} onOpen={() => set({ tab: "wallet" })} />}
      <p className="text-xs text-slate-500">
        {t("reports.k.compared", { from: d.previous_start, to: d.previous_end })}
        {tt.refunds > 0 && <> · {t("reports.k.refunds", { count: tt.refunds, amount: money(tt.refunded) })}</>}
      </p>
      {!has ? <Empty /> : (
        <>
          <Panel title={t("reports.chart.title")} hint={t("reports.chart.hint", { cost: costLabel(t, d.head).toLowerCase() })}>
            <div className="p-4"><ProfitChart series={d.series} interval={d.head.interval} money={money} costName={costLabel(t, d.head)} /></div>
          </Panel>
          <div className="grid gap-5 lg:grid-cols-2">
            <Panel title={t("reports.top.plans")} actions={<button type="button" onClick={() => set({ tab: "products" })} className="text-xs font-medium text-brand hover:underline">{t("reports.top.all")}</button>}>
              <TopList rows={d.top_products.map((r) => ({ key: r.key, label: r.label, sub: r.sub, value: r.profit, extra: t("reports.k.orders", { count: r.orders }) }))} money={money} />
            </Panel>
            {m.accounts.length > 0 ? (
              <Panel title={m.is_platform ? t("reports.top.partners") : t("reports.top.accounts")} actions={<button type="button" onClick={() => set({ tab: "partners" })} className="text-xs font-medium text-brand hover:underline">{t("reports.top.all")}</button>}>
                <TopList rows={d.top_accounts.map((a) => ({ key: a.id, label: a.name, sub: t(`reports.type.${a.type}`), value: a.profit, extra: money(a.revenue), logo: a.logo_url ?? null }))} money={money} logos />
              </Panel>
            ) : (
              <Panel title={t("reports.how.title")}>
                <p className="p-4 text-sm leading-relaxed text-slate-600">{t("reports.how.partner", { parent: d.head.buys_from })}</p>
              </Panel>
            )}
          </div>
          {m.is_platform && <p className="text-xs leading-relaxed text-slate-500"><Info className="mr-1 inline size-3.5" />{t("reports.how.platform")}</p>}
        </>
      )}
    </div>
  );
}

function NetStrip({ b, money }: { b: NonNullable<Overview["booked"]>; money: (v: number | null | undefined) => string }) {
  const t = useT();
  const change = delta(b.net_profit, b.previous_net_profit);
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-2xl bg-white px-4 py-3 text-sm ring-1 ring-slate-200/80">
      <span className="text-[0.7rem] font-semibold uppercase tracking-[0.12em] text-slate-500">{t("reports.net.title")}</span>
      <span className="text-slate-600">{t("reports.net.income")} <b className="tabular-nums text-emerald-700">+{money(b.other_income)}</b></span>
      <span className="text-slate-600">{t("reports.net.expenses")} <b className="tabular-nums text-rose-600">−{money(b.expenses)}</b></span>
      <span className="text-slate-600">{t("reports.net.net")} <b className={cx("text-base tabular-nums", (b.net_profit ?? 0) < 0 ? "text-rose-600" : "text-slate-900")}>{money(b.net_profit)}</b>
        <span className="ml-1.5 text-xs text-slate-500">{t("reports.net.margin", { pct: fmtPct(b.net_margin) })}</span>
        {change !== null && <span className={cx("ml-1.5 text-xs font-medium", change >= 0 ? "text-emerald-700" : "text-rose-600")}>{change >= 0 ? "▲" : "▼"} {Math.abs(change).toFixed(1)} %</span>}
      </span>
      <Link to="/accounts/transactions" className="ml-auto text-xs font-medium text-brand hover:underline">{t("reports.net.open")} →</Link>
    </div>
  );
}

function Kpi({ icon: Icon, label, value, sub, change, invert, strong }: {
  icon: typeof Receipt; label: string; value: string; sub: string; change: number | null; invert?: boolean; strong?: boolean;
}) {
  const up = change !== null && change >= 0;
  const good = change === null ? null : invert ? !up : up;
  return (
    <div className={cx("shadow-card flex min-w-0 flex-col rounded-2xl border bg-white p-4", strong ? "border-brand/40 ring-1 ring-brand/15" : "border-slate-200/80")}>
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 text-[0.7rem] font-semibold uppercase leading-tight tracking-[0.12em] text-slate-500">{label}</p>
        <span className={cx("flex size-8 shrink-0 items-center justify-center rounded-lg", strong ? "bg-brand/10 text-brand" : "bg-slate-100 text-slate-500")}><Icon className="size-4" /></span>
      </div>
      <p className="font-display mt-2 truncate text-[1.6rem] leading-none tabular-nums text-slate-900"><CountText text={value} /></p>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
        {change !== null && (
          <span className={cx("inline-flex items-center font-semibold tabular-nums", good ? "text-emerald-600" : "text-rose-600")}>
            {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}{Math.abs(change).toFixed(0)} %
          </span>
        )}
        <span className="truncate">{sub}</span>
      </div>
    </div>
  );
}

function TopList({ rows, money, logos }: { rows: { key: string; label: string; sub?: string | null; value: number | null; extra: string; logo?: string | null }[]; money: (v: number | null) => string; logos?: boolean }) {
  const t = useT();
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value ?? 0)));
  if (rows.length === 0) return <p className="p-6 text-center text-sm text-slate-500">{t("reports.top.none")}</p>;
  return (
    <ol className="divide-y divide-slate-100">
      {rows.map((r) => (
        <li key={r.key} className="flex items-center gap-3 px-4 py-2.5">
          {logos && <PartnerLogo name={r.label} url={r.logo ?? null} className="size-8 rounded-lg text-xs" />}
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-2">
              <p className="truncate text-sm font-medium text-slate-800">{r.label}</p>
              <p className={cx("shrink-0 text-sm font-semibold tabular-nums", (r.value ?? 0) < 0 ? "text-rose-600" : "text-slate-900")}>{money(r.value)}</p>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                <span className={cx("block h-full rounded-full", (r.value ?? 0) < 0 ? "bg-rose-400" : "bg-brand")} style={{ width: `${(Math.abs(r.value ?? 0) / max) * 100}%` }} />
              </span>
              <span className="w-40 shrink-0 truncate text-right text-[0.7rem] text-slate-500">{[r.sub, r.extra].filter(Boolean).join(" · ")}</span>
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Columns per period: cost (grey) and profit (brand) stacked to the revenue; a loss in red. */
function ProfitChart({ series, interval, money, costName }: { series: Period[]; interval: string; money: (v: number | null) => string; costName: string }) {
  const t = useT();
  const { lang } = useI18n();
  const [hover, setHover] = useState<number | null>(null);
  const H = 200;
  const max = Math.max(1, ...series.map((p) => Math.max(p.revenue ?? 0, p.cost ?? 0)));
  const n = series.length;
  const step = Math.max(1, Math.ceil(n / 12));
  const h = hover !== null ? series[hover] : null;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-slate-300" />{costName}</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-brand" />{t("reports.k.profit")}</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-rose-400" />{t("reports.chart.loss")}</span>
        <span className="grow" />
        {h ? (
          <span className="tabular-nums text-slate-700">
            <b>{periodLabel(h.period, interval, lang)}</b> · {t("reports.k.revenue")} {money(h.revenue)} · {t("reports.k.profit")} {money(h.profit)} · {t("reports.k.orders", { count: h.orders })}
          </span>
        ) : <span className="text-slate-400">{t("reports.chart.hover")}</span>}
      </div>
      <div className="relative flex h-[200px] items-end gap-[3px] border-b border-slate-200" onMouseLeave={() => setHover(null)}>
        {[0.25, 0.5, 0.75, 1].map((g) => <span key={g} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-100" style={{ bottom: `${g * 100}%` }} />)}
        {series.map((p, i) => {
          const rev = p.revenue ?? 0;
          const cost = p.cost ?? 0;
          const profit = rev - cost;
          const costH = (Math.min(cost, rev) / max) * H;
          const profitH = (Math.max(0, profit) / max) * H;
          const lossH = (Math.max(0, -profit) / max) * H;
          return (
            <button key={p.period} type="button" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} aria-label={`${periodLabel(p.period, interval, lang)}: ${money(p.profit)}`}
              className={cx("relative flex h-full min-w-0 flex-1 flex-col justify-end rounded-t", hover === i && "bg-slate-50")}>
              {lossH > 0 && <span className="w-full rounded-t-sm bg-rose-400" style={{ height: lossH }} />}
              {profitH > 0 && <span className="w-full rounded-t-sm bg-brand" style={{ height: profitH }} />}
              <span className={cx("w-full bg-slate-300", profitH <= 0 && lossH <= 0 && "rounded-t-sm")} style={{ height: costH }} />
            </button>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-[3px] text-[0.65rem] text-slate-400">
        {series.map((p, i) => <span key={p.period} className="min-w-0 flex-1 truncate text-center">{i % step === 0 ? periodLabel(p.period, interval, lang) : ""}</span>)}
      </div>
      <p className="mt-2 text-right text-[0.65rem] text-slate-400">{t("reports.chart.max", { amount: money(max) })}</p>
    </div>
  );
}

// ---------------------------------------------------------------- tables

const th = "whitespace-nowrap px-3 py-2 text-left text-[0.7rem] font-semibold uppercase tracking-wide text-slate-500";
const thr = cx(th, "text-right");
const td = "whitespace-nowrap px-3 py-2 text-sm text-slate-700";
const tdr = cx(td, "text-right tabular-nums");

function ProfitCell({ v, money }: { v: number | null | undefined; money: (v: number | null | undefined) => string }) {
  return <td className={cx(tdr, "font-semibold", (v ?? 0) < 0 ? "text-rose-600" : "text-slate-900")}>{money(v)}</td>;
}

function SalesTab({ f, set, m }: { f: Filters; set: SetFn; m: ReportsMeta }) {
  const t = useT();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const s = useSales(f, q);
  return (
    <Loading q={s}>{() => {
      const d = s.data!;
      const money = (v: number | null | undefined) => fmtMoney(v, d.head.currency);
      return (
        <div>
          <Notices head={d.head} totals={d.totals} set={set} />
          <Panel title={t("reports.sales.title")} hint={t("reports.sales.hint", { count: d.total_rows })}
            actions={
              <form className="relative" onSubmit={(e) => { e.preventDefault(); setQ(search.trim()); }}>
                <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-slate-400" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => setQ(search.trim())} placeholder={t("reports.sales.search")} className={cx(input, "w-60 pl-8")} />
              </form>
            }>
            {d.rows.length === 0 ? <Empty /> : (
              <div className="overflow-x-auto">
                <table className="min-w-full">
                  <thead className="bg-slate-50/70"><tr>
                    <th className={th}>{t("reports.col.paid")}</th><th className={th}>{t("reports.col.order")}</th>
                    {m.accounts.length > 0 && <th className={th}>{t("reports.col.soldTo")}</th>}
                    <th className={th}>{t("reports.col.plan")}</th><th className={th}>{t("reports.col.country")}</th>
                    <th className={thr}>{t("reports.col.yourSale")}</th>
                    <th className={thr}>{costLabel(t, d.head)}</th><th className={thr}>{t("reports.k.profit")}</th><th className={thr}>{t("reports.col.margin")}</th>
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {d.rows.map((r) => (
                      <tr key={r.id} className={cx(r.status === "refunded" && "bg-rose-50/40 text-slate-400")}>
                        <td className={td}>{new Date(r.paid_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })}</td>
                        <td className={td}>
                          <span className="font-mono text-xs">{r.number}</span>
                          {r.status === "refunded" && <span className="ml-2"><Badge tone="red">{t("reports.sales.refunded")}</Badge></span>}
                          {r.mode === "test" && <span className="ml-2"><Badge tone="blue">{t("reports.mode.test")}</Badge></span>}
                        </td>
                        {m.accounts.length > 0 && <td className={td}>{r.own ? <span className="text-slate-500">{t("reports.sales.ownShop")}</span> : r.account_name}</td>}
                        <td className={td}><span className="font-medium text-slate-800">{r.plan_name}</span><span className="block text-xs text-slate-500">{[r.catalogue_name, r.validity_days ? t("reports.days", { count: r.validity_days }) : null].filter(Boolean).join(" · ")}</span></td>
                        <td className={td}>{r.country_name ?? r.country ?? "—"}</td>
                        <td className={tdr}>
                          {money(r.total)}
                          {r.own && !!r.discount && <span className="block text-[0.7rem] text-emerald-600">−{money(r.discount)}{r.promo_code ? ` · ${r.promo_code}` : ""}</span>}
                          {r.paid_with && r.paid_with !== "card" && (
                            <span className="block text-[0.7rem] font-medium text-amber-700">
                              {r.paid_with === "split" ? t("reports.wallet.paidSplit", { amount: money(r.wallet_amount) }) : t(r.paid_with === "promo" ? "promoEsims.paidWith" : r.paid_with === "wallet" ? "api.paidWallet" : r.paid_with === "partner" ? "api.paidPartner" : "reports.wallet.paidTokens")}
                            </span>
                          )}
                        </td>
                        <td className={tdr}>{r.status === "refunded" ? "—" : money(r.cost)}</td>
                        {r.status === "refunded" ? <td className={tdr}>—</td> : (
                          <td className={cx(tdr, "font-semibold", (r.profit ?? 0) < 0 ? "text-rose-600" : "text-slate-900")}>
                            {money(r.profit)}
                            {r.shop_loss && <span className="block text-[0.7rem] font-medium">{t("reports.sales.underCost")}</span>}
                          </td>
                        )}
                        <td className={tdr}>
                          {r.status === "refunded" ? "—" : fmtPct(r.margin)}
                          {(r.missing || r.estimated) && <span title={r.problem ?? t("reports.sales.estimated")} className="ml-1 inline-block align-middle"><CircleAlert className={cx("size-3.5", r.missing ? "text-rose-500" : "text-slate-400")} /></span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/70 font-semibold"><tr>
                    <td className={td} colSpan={m.accounts.length > 0 ? 5 : 4}>{t("reports.total")} · {t("reports.k.orders", { count: d.totals.orders })}</td>
                    <td className={tdr}>{money(d.totals.revenue)}</td><td className={tdr}>{money(d.totals.cost)}</td>
                    <ProfitCell v={d.totals.profit} money={money} /><td className={tdr}>{fmtPct(d.totals.margin)}</td>
                  </tr></tfoot>
                </table>
                {d.total_rows > d.rows.length && <p className="px-4 py-3 text-xs text-slate-500">{t("reports.sales.more", { shown: d.rows.length, count: d.total_rows })}</p>}
              </div>
            )}
          </Panel>
        </div>
      );
    }}</Loading>
  );
}

// ---------------------------------------------------------------- P&L

const SUBTOTALS = new Set(["own_sales", "revenue", "profit", "net_profit"]);
const MEMO = new Set(["orders", "promo_esims", "refunds", "refunded"]);
// Shown with a minus: taken off what is above them.
const LESS = (key: string) => key.endsWith("discounts") || key === "cost" || key === "expenses" || key.startsWith("expense:");
const STRONG = new Set(["profit", "net_profit"]);

function PnlTab({ f, set }: { f: Filters; set: SetFn }) {
  const t = useT();
  const { lang } = useI18n();
  const pf = { ...f, interval: f.interval ?? "month" };
  const q = usePnl(pf);
  return (
    <Loading q={q}>{() => {
      const d = q.data!;
      const money = (v: number | null | undefined) => fmtMoney(v, d.head.currency, lang);
      const fmt = (kind: string, v: number | null | undefined) => kind === "money" ? money(v) : kind === "pct" ? fmtPct(v) : (v ?? 0).toString();
      const main = d.lines.filter((l) => !MEMO.has(l.key));
      const memo = d.lines.filter((l) => MEMO.has(l.key));
      const booked = d.lines.some((l) => l.key === "net_profit");
      const label = (l: (typeof d.lines)[number]) => l.sub ? (l.label ?? "") : l.key === "cost" ? costLabel(t, d.head) : t(`reports.pnl.${l.key}`);
      const minus = (key: string, v: number | null | undefined) => LESS(key) && v ? "−" : "";
      return (
        <div>
          <Notices head={d.head} set={set} />
          <Panel title={t("reports.pnl.title")} hint={d.head.is_platform ? t("reports.pnl.hintPlatform") : t("reports.pnl.hintPartner", { parent: d.head.buys_from })}
            actions={<IntervalPicker value={pf.interval} set={(v) => set({ interval: v })} />}>
            <div className="overflow-x-auto">
              <table className="min-w-full">
                <thead className="bg-slate-50/70"><tr>
                  <th className={cx(th, "sticky left-0 bg-slate-50")}>&nbsp;</th>
                  {d.periods.map((p) => <th key={p} className={thr}>{periodLabel(p, d.head.interval, lang)}</th>)}
                  <th className={cx(thr, "bg-slate-100/70")}>{t("reports.total")}</th>
                </tr></thead>
                <tbody>
                  {main.map((l) => {
                    const head = SUBTOTALS.has(l.key);
                    const strong = STRONG.has(l.key);
                    const muted = LESS(l.key) || l.sub;
                    return (
                      <tr key={l.key} className={cx(head ? "border-t border-slate-200 font-semibold" : "", strong && "bg-brand/5", l.key === "other_income" && "border-t border-dashed border-slate-200")}>
                        <td className={cx(td, "sticky left-0 bg-white", head ? "font-semibold text-slate-900" : l.sub ? "pl-10 text-xs text-slate-500" : muted && l.key !== "expenses" ? "pl-6" : "", strong && "bg-brand/5")}>{label(l)}</td>
                        {l.values.map((v, i) => <td key={i} className={cx(tdr, strong && (v ?? 0) < 0 && "text-rose-600", muted && "text-slate-500", l.sub && "text-xs")}>{minus(l.key, v)}{fmt(l.kind, v)}</td>)}
                        <td className={cx(tdr, "bg-slate-50", l.sub ? "text-xs text-slate-500" : "font-semibold", strong && (l.total ?? 0) < 0 && "text-rose-600")}>{minus(l.key, l.total)}{fmt(l.kind, l.total)}</td>
                      </tr>
                    );
                  })}
                  <tr><td colSpan={d.periods.length + 2} className="px-3 pb-1 pt-5 text-[0.7rem] font-semibold uppercase tracking-wide text-slate-400">{t("reports.pnl.memo")}</td></tr>
                  {memo.map((l) => (
                    <tr key={l.key} className="text-slate-500">
                      <td className={cx(td, "sticky left-0 bg-white text-slate-500")}>{label(l)}</td>
                      {l.values.map((v, i) => <td key={i} className={cx(tdr, "text-slate-500")}>{fmt(l.kind, v)}</td>)}
                      <td className={cx(tdr, "bg-slate-50 text-slate-600")}>{fmt(l.kind, l.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          {booked && (
            <p className="mt-3 text-xs text-slate-500"><Info className="mr-1 inline size-3.5" />{t("reports.pnl.bookedHint")}{" "}
              <Link to="/accounts/transactions" className="font-medium text-brand hover:underline">{t("reports.net.open")}</Link>
            </p>
          )}
        </div>
      );
    }}</Loading>
  );
}

function IntervalPicker({ value, set }: { value: string; set: (v: string) => void }) {
  const t = useT();
  return (
    <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
      {(["day", "week", "month"] as const).map((x) => (
        <button key={x} type="button" onClick={() => set(x)} className={cx("rounded-md px-2.5 py-1 text-xs font-medium", value === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>{t(`reports.interval.${x}`)}</button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- consolidated

const SOURCE_COLOURS = ["bg-brand", "bg-emerald-400", "bg-sky-400", "bg-amber-300", "bg-violet-400", "bg-teal-300", "bg-rose-300", "bg-lime-400"];

function ConsolidatedTab({ f, set }: { f: Filters; set: SetFn }) {
  const t = useT();
  const { lang } = useI18n();
  const q = useConsolidated(f);
  return (
    <Loading q={q}>{() => {
      const d = q.data!;
      const money = (v: number | null | undefined) => fmtMoney(v, d.head.currency, lang);
      const total = d.totals.revenue ?? 0;
      const name = (s: Source) => s.key === "shop" ? t("reports.sales.ownShop") : s.name;
      const colour = (i: number) => SOURCE_COLOURS[i % SOURCE_COLOURS.length];
      const shown = d.periods.map((p, i) => ({ p, i })).filter(({ p }) => p.orders > 0 || (p.refunded ?? 0) > 0);
      return (
        <div className="space-y-5">
          <Notices head={d.head} totals={d.totals} set={set} />
          {d.totals.orders === 0 ? <Empty /> : (
            <>
              <Panel title={t("reports.cons.title")} hint={t("reports.cons.hint", { amount: money(total), count: d.totals.orders })}>
                <div className="p-4">
                  <div className="flex h-9 w-full overflow-hidden rounded-xl bg-slate-100">
                    {d.sources.map((s, i) => (s.revenue ?? 0) > 0 && (
                      <span key={s.key} className={cx("flex h-full items-center justify-center overflow-hidden text-[0.7rem] font-semibold text-white", colour(i))}
                        style={{ width: `${((s.revenue ?? 0) / Math.max(total, 0.01)) * 100}%` }} title={`${name(s)}: ${money(s.revenue)}`}>
                        {total && (s.revenue ?? 0) / total >= 0.08 ? fmtPct(((s.revenue ?? 0) / total) * 100) : ""}
                      </span>
                    ))}
                  </div>
                  <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {d.sources.map((s, i) => (
                      <li key={s.key} className="flex items-start gap-3 rounded-xl border border-slate-100 p-3">
                        <span className={cx("mt-1 size-3 shrink-0 rounded", colour(i))} />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-slate-800">{name(s)}{s.type && <span className="ml-1 text-xs font-normal text-slate-500">· {t(`reports.type.${s.type}`)}</span>}</p>
                          <p className="font-display text-xl tabular-nums text-slate-900">{money(s.revenue)}</p>
                          <p className="text-xs text-slate-500">
                            {t("reports.k.profit")} <span className={cx("font-semibold", (s.profit ?? 0) < 0 ? "text-rose-600" : "text-slate-700")}>{money(s.profit)}</span>
                            {" · "}{fmtPct(s.share)} {t("reports.cons.ofProfit")} · {t("reports.k.orders", { count: s.orders })}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-xs text-slate-500">{t("reports.cons.note")}</p>
                </div>
              </Panel>
              <Panel title={t("reports.cons.matrix")} hint={t("reports.cons.matrixHint")} actions={<IntervalPicker value={d.head.interval} set={(v) => set({ interval: v })} />}>
                <div className="overflow-x-auto">
                  <table className="min-w-full">
                    <thead className="bg-slate-50/70"><tr>
                      <th className={cx(th, "sticky left-0 bg-slate-50")}>{t("reports.col.source")}</th>
                      {shown.map(({ p }) => <th key={p.period} className={thr}>{periodLabel(p.period, d.head.interval, lang)}</th>)}
                      <th className={cx(thr, "bg-slate-100/70")}>{t("reports.total")}</th>
                    </tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {d.sources.map((s, si) => (
                        <tr key={s.key}>
                          <td className={cx(td, "sticky left-0 bg-white")}><span className={cx("mr-2 inline-block size-2.5 rounded-sm", colour(si))} /><span className="font-medium text-slate-800">{name(s)}</span></td>
                          {shown.map(({ p, i }) => (
                            <td key={p.period} className={tdr}>{money(s.revenues[i])}<span className={cx("block text-[0.7rem]", (s.profits[i] ?? 0) < 0 ? "text-rose-600" : "text-slate-500")}>{money(s.profits[i])}</span></td>
                          ))}
                          <td className={cx(tdr, "bg-slate-50 font-semibold")}>{money(s.revenue)}<span className={cx("block text-[0.7rem] font-normal", (s.profit ?? 0) < 0 ? "text-rose-600" : "text-slate-500")}>{money(s.profit)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="border-t-2 border-slate-200 bg-slate-50/70 font-semibold">
                      <tr>
                        <td className={cx(td, "sticky left-0 bg-slate-50")}>{revLabel(t, d.head)}</td>
                        {shown.map(({ p }) => <td key={p.period} className={tdr}>{money(p.revenue)}</td>)}
                        <td className={tdr}>{money(d.totals.revenue)}</td>
                      </tr>
                      <tr className="font-normal text-slate-500">
                        <td className={cx(td, "sticky left-0 bg-slate-50 text-slate-500")}>{costLabel(t, d.head)}</td>
                        {shown.map(({ p }) => <td key={p.period} className={cx(tdr, "text-slate-500")}>{p.cost ? "−" : ""}{money(p.cost)}</td>)}
                        <td className={cx(tdr, "text-slate-500")}>{d.totals.cost ? "−" : ""}{money(d.totals.cost)}</td>
                      </tr>
                      <tr>
                        <td className={cx(td, "sticky left-0 bg-slate-50")}>{t("reports.k.profit")}</td>
                        {shown.map(({ p }) => <ProfitCell key={p.period} v={p.profit} money={money} />)}
                        <ProfitCell v={d.totals.profit} money={money} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </Panel>
            </>
          )}
        </div>
      );
    }}</Loading>
  );
}

// ---------------------------------------------------------------- products

function ProductsTab({ f, set, m }: { f: Filters; set: SetFn; m: ReportsMeta }) {
  const t = useT();
  const [sp] = useSearchParams();
  const options: GroupBy[] = ["plan", "catalogue", "country", "supplier", ...(m.accounts.length > 0 ? ["account" as const] : [])];
  const by = (options as string[]).includes(sp.get("by") ?? "") ? (sp.get("by") as GroupBy) : "plan";
  const q = useProducts(f, by);
  return (
    <Loading q={q}>{() => {
      const d = q.data!;
      const money = (v: number | null | undefined) => fmtMoney(v, d.head.currency);
      return (
        <div>
          <Notices head={d.head} totals={d.totals} set={set} />
          <Panel title={t("reports.prod.title")} hint={t("reports.prod.hint")}
            actions={
              <div className="inline-flex flex-wrap rounded-lg bg-slate-100 p-0.5">
                {options.map((x) => (
                  <button key={x} type="button" onClick={() => set({ by: x === "plan" ? undefined : x })} className={cx("rounded-md px-2.5 py-1 text-xs font-medium", by === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>{t(`reports.by.${x}`)}</button>
                ))}
              </div>
            }>
            {d.rows.length === 0 ? <Empty /> : <GroupTable rows={d.rows} totals={d.totals} money={money} head={d.head} />}
          </Panel>
        </div>
      );
    }}</Loading>
  );
}

function GroupTable({ rows, totals, money, head }: { rows: GroupRow[]; totals: Totals; money: (v: number | null | undefined) => string; head: Head }) {
  const t = useT();
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full">
        <thead className="bg-slate-50/70"><tr>
          <th className={th}>{t("reports.col.name")}</th><th className={thr}>{t("reports.col.orders")}</th>
          <th className={thr}>{t("reports.col.avgPrice")}</th><th className={thr}>{revLabel(t, head)}</th><th className={thr}>{costLabel(t, head)}</th>
          <th className={thr}>{t("reports.k.profit")}</th><th className={thr}>{t("reports.col.margin")}</th><th className={th}>{t("reports.col.share")}</th>
        </tr></thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r.key}>
              <td className={td}>
                <span className="font-medium text-slate-800">{r.key === "shop" ? t("reports.sales.ownShop") : r.label}</span>
                {r.sub && <span className="block text-xs text-slate-500">{r.sub.length === 2 ? <span className={`fi fi-${r.sub.toLowerCase()} mr-1 rounded-sm`} /> : null}{r.sub.length === 2 ? r.sub : r.sub in { partner: 1, reseller: 1 } ? t(`reports.type.${r.sub}`) : r.sub}</span>}
              </td>
              <td className={tdr}>{r.orders}{r.refunds > 0 && <span className="block text-[0.7rem] text-rose-500">{t("reports.prod.refunds", { count: r.refunds })}</span>}</td>
              <td className={tdr}>{money(r.avg_price)}</td>
              <td className={tdr}>{money(r.revenue)}</td><td className={tdr}>{money(r.cost)}</td>
              <ProfitCell v={r.profit} money={money} /><td className={tdr}>{fmtPct(r.margin)}</td>
              <td className={cx(td, "w-40")}>
                <div className="flex items-center gap-2">
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><span className={cx("block h-full rounded-full", (r.share ?? 0) < 0 ? "bg-rose-400" : "bg-brand")} style={{ width: `${Math.min(100, Math.abs(r.share ?? 0))}%` }} /></span>
                  <span className="w-12 text-right text-xs tabular-nums text-slate-500">{fmtPct(r.share)}</span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t-2 border-slate-200 bg-slate-50/70 font-semibold"><tr>
          <td className={td}>{t("reports.total")}</td><td className={tdr}>{totals.orders}</td><td className={tdr}>{money(totals.avg_order)}</td>
          <td className={tdr}>{money(totals.revenue)}</td><td className={tdr}>{money(totals.cost)}</td><ProfitCell v={totals.profit} money={money} /><td className={tdr}>{fmtPct(totals.margin)}</td><td className={td} />
        </tr></tfoot>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- partners

function PartnersTab({ f, set }: { f: Filters; set: SetFn }) {
  const t = useT();
  const q = usePartners(f);
  const [sort, setSort] = useState<keyof AccountRow>("revenue");
  const rows = useMemo(() => [...(q.data?.rows ?? [])].sort((a, b) => {
    const x = a[sort], y = b[sort];
    if (typeof x === "string" || typeof y === "string") return String(x ?? "").localeCompare(String(y ?? ""));
    return Number(y ?? -Infinity) - Number(x ?? -Infinity);
  }), [q.data, sort]);
  return (
    <Loading q={q}>{() => {
      const d = q.data!;
      const money = (v: number | null | undefined) => fmtMoney(v, d.head.currency);
      const Sort = ({ k, children, right = true }: { k: keyof AccountRow; children: ReactNode; right?: boolean }) => (
        <th className={right ? thr : th}><button type="button" onClick={() => setSort(k)} className={cx("uppercase", sort === k ? "text-slate-900" : "hover:text-slate-800")}>{children}{sort === k ? " ↓" : ""}</button></th>
      );
      return (
        <div>
          <Notices head={d.head} totals={d.totals} set={set} />
          <Panel title={d.head.is_platform ? t("reports.acc.titlePlatform") : t("reports.acc.titlePartner")} hint={t("reports.acc.hint")}>
            {rows.length === 0 ? <p className="p-8 text-center text-sm text-slate-500">{t("reports.acc.none")}</p> : (
              <div className="overflow-x-auto">
                <table className="min-w-full">
                  <thead className="bg-slate-50/70"><tr>
                    <Sort k="name" right={false}>{t("reports.col.account")}</Sort>
                    <Sort k="orders">{t("reports.col.orders")}</Sort>
                    <Sort k="revenue">{t("reports.col.billed")}</Sort>
                    <Sort k="cost">{costLabel(t, d.head)}</Sort>
                    <Sort k="profit">{t("reports.col.yourProfit")}</Sort>
                    <Sort k="margin">{t("reports.col.margin")}</Sort>
                    <Sort k="share">{t("reports.col.share")}</Sort>
                    <Sort k="last_sale">{t("reports.col.lastSale")}</Sort>
                    <th className={th} />
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((r) => (
                      <tr key={r.id} className="group cursor-pointer hover:bg-slate-50" onClick={() => set({ account: r.id, tab: undefined })}>
                        <td className={td}>
                          <div className="flex items-center gap-2.5">
                            <PartnerLogo name={r.name} url={r.logo_url ?? null} className="size-8 rounded-lg text-xs" />
                            <div className="min-w-0">
                              <p className="truncate font-medium text-slate-800">{r.name}</p>
                              <p className="truncate text-xs text-slate-500">{t(`reports.type.${r.type}`)}</p>
                            </div>
                          </div>
                        </td>
                        <td className={tdr}>{r.orders}{r.refunds > 0 && <span className="block text-[0.7rem] text-rose-500">{t("reports.prod.refunds", { count: r.refunds })}</span>}</td>
                        <td className={cx(tdr, "font-medium text-slate-900")}>{money(r.revenue)}</td>
                        <td className={tdr}>{money(r.cost)}</td>
                        <ProfitCell v={r.profit} money={money} />
                        <td className={tdr}>{fmtPct(r.margin)}</td>
                        <td className={tdr}>{fmtPct(r.share)}</td>
                        <td className={td}>{r.last_sale ? new Date(r.last_sale).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" }) : "—"}</td>
                        <td className={td}><ChevronRight className="size-4 text-slate-300 group-hover:text-brand" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      );
    }}</Loading>
  );
}

// ---------------------------------------------------------------- token wallets

function tokenFmt(n: number | null | undefined, symbol: string, lang: string) {
  if (n == null) return "—";
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(n)} ${symbol}`;
}

/** Overview: the shop's token wallets in the period, in one line, linking to the Wallet tab. */
function WalletStrip({ w, onOpen }: { w: WalletTotals; onOpen: () => void }) {
  const t = useT();
  const { lang } = useI18n();
  const money = (v: number | null | undefined) => fmtMoney(v, w.currency, lang);
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-2xl bg-white px-4 py-3 text-sm ring-1 ring-amber-200/80">
      <span className="flex items-center gap-1.5 text-[0.7rem] font-semibold uppercase tracking-[0.12em] text-amber-700"><Coins className="size-3.5" />{t("reports.wallet.strip", { name: w.name })}</span>
      <span className="text-slate-600">{t("reports.wallet.topUps")} <b className="tabular-nums text-slate-900">{money(w.top_up_money)}</b> <span className="text-xs text-slate-500">({w.top_ups})</span></span>
      <span className="text-slate-600">{t("reports.wallet.spent")} <b className="tabular-nums text-slate-900">{money(w.spent_money)}</b></span>
      <span className="text-slate-600">{t("reports.wallet.unspent")} <b className="tabular-nums text-slate-900">{money(w.outstanding_money)}</b> <span className="text-xs text-slate-500">({tokenFmt(w.outstanding_tokens, w.symbol, lang)})</span></span>
      <button type="button" onClick={onOpen} className="ml-auto text-xs font-medium text-brand hover:underline">{t("reports.wallet.open")} →</button>
    </div>
  );
}

function WalletTab({ f }: { f: Filters }) {
  const t = useT();
  const { lang } = useI18n();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const r = useWalletReport(f, q);
  return (
    <Loading q={r}>{() => {
      const d = r.data!;
      const w = d.wallet;
      if (!w) {
        return (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
            <Coins className="mx-auto size-8 text-slate-400" />
            <p className="mt-2 font-medium text-slate-800">{t("reports.wallet.offTitle", { name: d.account_name })}</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{t("reports.wallet.offHint")}</p>
            <Link to="/tokens" className="mt-3 inline-block text-sm font-medium text-brand hover:underline">{t("reports.wallet.setUp")} →</Link>
          </div>
        );
      }
      const money = (v: number | null | undefined) => fmtMoney(v, w.currency, lang);
      const tok = (v: number | null | undefined) => tokenFmt(v, w.symbol, lang);
      const max = Math.max(1, ...d.series.map((p) => Math.max(p.top_up_money, p.spent_money)));
      return (
        <div className="space-y-5">
          {!d.head.account_name && <p className="text-sm text-slate-600">{t("reports.wallet.forShop", { name: d.account_name })}</p>}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi icon={Wallet} label={t("reports.wallet.kTopUps")} value={money(w.top_up_money)} sub={t("reports.wallet.kTopUpsSub", { count: w.top_ups, tokens: tok(w.top_up_tokens) })} change={null} strong />
            <Kpi icon={Receipt} label={t("reports.wallet.kSpent")} value={money(w.spent_money)} sub={t("reports.wallet.kSpentSub", { count: w.purchases, tokens: tok(w.spent_tokens) })} change={null} />
            <Kpi icon={Coins} label={t("reports.wallet.kUnspent")} value={money(w.outstanding_money)} sub={t("reports.wallet.kUnspentSub", { tokens: tok(w.outstanding_tokens), count: w.wallets })} change={null} />
            <Kpi icon={TrendingUp} label={t("reports.wallet.kBonus")} value={tok(w.bonus_tokens)} sub={t("reports.wallet.kBonusSub", { tokens: tok(w.refunded_tokens) })} change={null} />
          </div>
          <p className="text-xs text-slate-500">{t("reports.wallet.how", { name: w.name })}</p>
          <Panel title={t("reports.wallet.chart")} hint={t("reports.wallet.chartHint")}>
            <div className="flex h-44 items-end gap-1 px-4 pb-2 pt-4">
              {d.series.map((p) => (
                <div key={p.period} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end" title={`${periodLabel(p.period, d.head.interval, lang)} · ${t("reports.wallet.topUps")} ${money(p.top_up_money)} · ${t("reports.wallet.spent")} ${money(p.spent_money)}`}>
                  <div className="flex h-full w-full items-end justify-center gap-px">
                    <div className="w-1/2 max-w-3 rounded-t bg-amber-400/90" style={{ height: `${(p.top_up_money / max) * 100}%` }} />
                    <div className="w-1/2 max-w-3 rounded-t bg-slate-400/80" style={{ height: `${(p.spent_money / max) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
            <div className="flex gap-4 px-4 pb-3 text-xs text-slate-500">
              <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-amber-400" />{t("reports.wallet.topUps")}</span>
              <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-slate-400" />{t("reports.wallet.spent")}</span>
            </div>
          </Panel>
          <Panel title={t("reports.wallet.list")} hint={t("reports.wallet.listHint", { count: d.total_rows })}
            actions={
              <form className="relative" onSubmit={(e) => { e.preventDefault(); setQ(search.trim()); }}>
                <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-slate-400" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => setQ(search.trim())} placeholder={t("reports.wallet.search")} className={cx(input, "w-60 pl-8")} />
              </form>
            }>
            {d.rows.length === 0 ? <p className="px-4 py-8 text-center text-sm text-slate-500">{t("reports.wallet.none")}</p> : (
              <div className="overflow-x-auto">
                <table className="min-w-full">
                  <thead className="bg-slate-50/70"><tr>
                    <th className={th}>{t("reports.col.paid")}</th><th className={th}>{t("reports.wallet.colTopUp")}</th>
                    <th className={th}>{t("reports.wallet.colCustomer")}</th>
                    <th className={thr}>{t("reports.wallet.colTokens")}</th><th className={thr}>{t("reports.wallet.colBonus")}</th><th className={thr}>{t("reports.wallet.colPaid")}</th>
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {d.rows.map((x) => (
                      <tr key={x.id} className={cx(x.status === "refunded" && "bg-rose-50/40 text-slate-400")}>
                        <td className={td}>{x.paid_at ? new Date(x.paid_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) : "—"}</td>
                        <td className={td}>
                          <span className="font-mono text-xs">{x.number}</span>
                          {x.status === "refunded" && <span className="ml-2"><Badge tone="red">{t("reports.sales.refunded")}</Badge></span>}
                          {x.mode === "test" && <span className="ml-2"><Badge tone="blue">{t("reports.mode.test")}</Badge></span>}
                        </td>
                        <td className={td}>{x.email ? <Link to={`/customers/${x.customer_id}`} className="hover:text-brand hover:underline">{x.email}</Link> : "—"}</td>
                        <td className={tdr}>{tok(x.tokens)}</td>
                        <td className={tdr}>{x.bonus ? `+${tok(x.bonus)}` : "—"}</td>
                        <td className={cx(tdr, "font-semibold text-slate-900")}>{fmtMoney(x.amount, x.currency, lang)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {d.total_rows > d.rows.length && <p className="px-4 py-3 text-xs text-slate-500">{t("reports.sales.more", { shown: d.rows.length, count: d.total_rows })}</p>}
              </div>
            )}
          </Panel>
        </div>
      );
    }}</Loading>
  );
}
