import { CountText } from "@/app/CountUp";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, Building2, Coins, Database, Globe2, Info, Store, TrendingUp, Wallet } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useI18n, useT } from "@/i18n";
import { Alert, Badge, Modal, Spinner, cx } from "@/ui";
import { Flag } from "@/modules/geo/geo";
import { partnerArea } from "@/modules/network/scope";

type Data = Schemas["CurrentRevenueOut"];
type Account = Schemas["RevAccount"];
type Figures = Schemas["RevFigures"];
type Own = Schemas["RevOwn"];
type Country = Schemas["RevCountry"];
type Day = Schemas["RevDay"];
type RevWallet = Schemas["RevWallet"];

const REVENUE = "#4f46e5";
const COST = "#f59e0b";

const thisMonth = () => new Date().toISOString().slice(0, 7);

function useFmt(currency: string) {
  const { lang } = useI18n();
  return useMemo(() => {
    const money = (v: number | null | undefined, compact = false) => v == null ? "—" : v.toLocaleString(lang, {
      style: "currency", currency, minimumFractionDigits: compact ? 0 : 2, maximumFractionDigits: compact ? 1 : 2,
      ...(compact && Math.abs(v) >= 10000 ? { notation: "compact" } : {}),
    });
    const num = (v: number, d = 0) => v.toLocaleString(lang, { maximumFractionDigits: d });
    const data = (mb: number) => mb >= 1024 ? `${num(mb / 1024, mb >= 1024 * 100 ? 0 : 1)} GB` : `${num(mb, 0)} MB`;
    let names: Intl.DisplayNames | null = null;
    try { names = new Intl.DisplayNames([lang], { type: "region" }); } catch { names = null; }
    const country = (iso2: string | null) => {
      if (!iso2) return "";
      try { return names?.of(iso2) ?? iso2; } catch { return iso2; }
    };
    const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(lang, { day: "numeric", month: "short" });
    const month = (p: string) => new Date(`${p}-01T12:00:00`).toLocaleDateString(lang, { month: "long", year: "numeric" });
    return { money, num, data, country, day, month };
  }, [currency, lang]);
}
type Fmt = ReturnType<typeof useFmt>;

/** Financials > Current revenue: this month's usage revenue from every account straight below,
 *  the cost of that usage at the rates from above, and the profit so far. */
export function CurrentRevenuePage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const period = params.get("month") || thisMonth();
  const askedMode = params.get("mode") as "live" | "test" | null;
  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [open, setOpen] = useState<Account | null>(null);
  const [openOwn, setOpenOwn] = useState(false);
  const q = useQuery({
    queryKey: ["billing", "current-revenue", period, askedMode],
    queryFn: () => call(api.GET("/api/v1/billing/current-revenue", { params: { query: { period, ...(askedMode ? { mode: askedMode } : {}) } } })),
  });
  const d = q.data;
  const fmt = useFmt(d?.currency ?? "USD");
  const current = period === thisMonth();
  const subtitle = d
    ? current
      ? t("currentRevenue.subtitleNow", { month: fmt.month(period), day: d.days_elapsed, days: d.days_in_month })
      : t("currentRevenue.subtitlePast", { month: fmt.month(period) })
    : t("currentRevenue.subtitle");
  return (
    <div>
      <PageHeader refresh title={t("currentRevenue.title")} subtitle={subtitle}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {d && <ModeSwitch mode={d.sales_mode} counts={d.sales_modes} onChange={(m) => setParam("mode", m)} />}
            <label data-tour="rev-month" className="flex items-center gap-2 text-sm text-slate-600">
              <span className="text-xs font-medium">{t("currentRevenue.month")}</span>
              <input type="month" value={period} max={thisMonth()}
                onChange={(e) => e.target.value && setParam("month", e.target.value === thisMonth() ? null : e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm" />
            </label>
          </div>
        } />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : d && (
        <div className="space-y-6">
          <TotalCard d={d} fmt={fmt} current={current} />
          {d.total.unpriced + d.own.unpriced > 0 && (
            <Alert tone="info">{t("currentRevenue.unpriced", { n: fmt.num(d.total.unpriced + d.own.unpriced) })}</Alert>
          )}
          {d.other_currencies.length > 0 && (
            <Alert tone="info">{t("currentRevenue.otherCurrencies", { currency: d.currency, others: d.other_currencies.join(", ") })}</Alert>
          )}
          <section data-tour="rev-partners">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-semibold uppercase tracking-[0.12em] text-slate-500">
                {t("currentRevenue.sources")}
              </h2>
              <p className="text-xs text-slate-500">{t("currentRevenue.clickHint")}</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {(!d.is_platform || d.own.records > 0 || d.own.orders > 0) && (
                <OwnCard f={d.own} fmt={fmt} test={d.sales_mode === "test"} platform={d.is_platform} onOpen={() => setOpenOwn(true)} />
              )}
              {d.wallet && (d.wallet.enabled || d.wallet.top_ups > 0 || d.wallet.outstanding_tokens > 0) && (
                <WalletCard w={d.wallet} fmt={fmt} test={d.sales_mode === "test"} />
              )}
              {d.accounts.map((a) => <PartnerCard key={a.tenant_id} a={a} fmt={fmt} onOpen={() => setOpen(a)} />)}
            </div>
            {d.accounts.length === 0 && <p className="mt-3 text-xs text-slate-500">{t("currentRevenue.noPartners")}</p>}
          </section>
          {d.unmatched.records > 0 && (
            <section data-tour="rev-apart">
              <h2 className="mb-1 text-sm font-semibold uppercase tracking-[0.12em] text-slate-500">{t("currentRevenue.apart")}</h2>
              <p className="mb-3 text-xs text-slate-500">{t("currentRevenue.apartHint")}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <ApartCard icon={Info} title={t("currentRevenue.unmatched")} hint={t("currentRevenue.unmatchedHint")} f={d.unmatched} fmt={fmt} />
              </div>
            </section>
          )}
        </div>
      )}
      {open && d && <PartnerModal a={open} fmt={fmt} platform={d.is_platform} onClose={() => setOpen(null)} />}
      {openOwn && d && <PartnerModal a={{ ...d.own, tenant_id: "", name: t("currentRevenue.own"), type: "own", status: "active", logo_url: null }} own fmt={fmt} platform={d.is_platform} onClose={() => setOpenOwn(false)} />}
    </div>
  );
}

function TotalCard({ d, fmt, current }: { d: Data; fmt: Fmt; current: boolean }) {
  const t = useT();
  const s = d.total;
  const up = s.profit >= 0;
  return (
    <section data-tour="rev-total" className="shadow-card overflow-hidden rounded-3xl border border-slate-200 bg-white">
      <div className="grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="relative border-b border-slate-100 p-6 lg:border-b-0 lg:border-r">
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-indigo-500/10 via-transparent to-emerald-500/10" />
          <div className="relative">
            <p className="flex items-center gap-2 text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-slate-500">
              <TrendingUp className="size-4 text-indigo-600" />
              {t(d.is_platform ? "currentRevenue.totalPlatform" : "currentRevenue.totalPartner")}
              {d.sales_mode === "test" && <Badge tone="amber">{t("currentRevenue.testBadge")}</Badge>}
            </p>
            <p className="font-display mt-3 text-[2.6rem] leading-none tabular-nums text-slate-900"><CountText text={fmt.money(s.revenue)} /></p>
            <p className="mt-2 text-xs text-slate-500">{t("currentRevenue.revenueHint")}</p>
            <div className="mt-6 grid grid-cols-3 gap-3">
              <Stat label={t(d.is_platform ? "currentRevenue.costPlatform" : "currentRevenue.costPartner")} value={fmt.money(s.cost)} dot={COST} />
              <Stat label={t("currentRevenue.profit")} value={fmt.money(s.profit)}
                tone={up ? "text-emerald-700" : "text-red-700"}
                icon={up ? <ArrowUpRight className="size-4" /> : <ArrowDownRight className="size-4" />} />
              <Stat label={t("currentRevenue.margin")} value={s.margin == null ? "—" : `${fmt.num(s.margin, 1)}%`} />
            </div>
            <MarginBar revenue={s.revenue} cost={s.cost} className="mt-4" />
            <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5"><Database className="size-3.5 text-slate-400" />{t("currentRevenue.dataUsed", { v: fmt.data(s.data_mb) })}</span>
              <span className="inline-flex items-center gap-1.5"><Globe2 className="size-3.5 text-slate-400" />{t("currentRevenue.countries", { n: s.country_count })}</span>
              <span className="inline-flex items-center gap-1.5"><Wallet className="size-3.5 text-slate-400" />{t("currentRevenue.lines", { n: fmt.num(s.records) })}</span>
            </div>
            {current && s.projected_revenue != null && (
              <div className="mt-5 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-700 ring-1 ring-slate-200/70">
                {t("currentRevenue.projection", { revenue: fmt.money(s.projected_revenue), profit: fmt.money(s.projected_profit) })}
              </div>
            )}
          </div>
        </div>
        <div className="p-6">
          <DailyChart days={d.series} fmt={fmt} />
          {s.countries.length > 0 && (
            <div className="mt-6">
              <p className="mb-2 text-[0.7rem] font-semibold uppercase tracking-[0.12em] text-slate-500">{t("currentRevenue.topCountries")}</p>
              <CountryBars rows={s.countries.slice(0, 5)} total={s.revenue} fmt={fmt} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Stat({ label, value, tone, icon, dot }: { label: string; value: string; tone?: string; icon?: React.ReactNode; dot?: string }) {
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 truncate text-[0.68rem] font-medium uppercase tracking-wide text-slate-500">
        {dot && <span className="size-2 shrink-0 rounded-sm" style={{ background: dot }} />}{label}
      </p>
      <p className={cx("mt-1 flex items-center gap-1 truncate text-lg font-semibold tabular-nums", tone ?? "text-slate-900")}>{icon}{value}</p>
    </div>
  );
}

/** Revenue as a full bar: the cost part in amber, the profit part in emerald. */
function MarginBar({ revenue, cost, className }: { revenue: number; cost: number; className?: string }) {
  const costPct = revenue > 0 ? Math.min(100, (cost / revenue) * 100) : cost > 0 ? 100 : 0;
  return (
    <div className={cx("flex h-2 w-full gap-[2px] overflow-hidden rounded-full bg-slate-100", className)}>
      {costPct > 0 && <span className="h-full rounded-full" style={{ width: `${costPct}%`, background: COST }} />}
      {revenue > cost && <span className="h-full flex-1 rounded-full bg-emerald-500" />}
    </div>
  );
}

/** Daily revenue and cost, grouped columns, hover for the day's figures. */
function DailyChart({ days, fmt }: { days: Day[]; fmt: Fmt }) {
  const t = useT();
  const [hover, setHover] = useState<number | null>(null);
  const lastReal = Math.max(0, days.filter((x) => !x.future).length - 1);
  const shown = days[hover ?? lastReal];
  const max = Math.max(1, ...days.map((x) => Math.max(x.revenue, x.cost)));
  const H = 150;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="font-medium text-slate-700">{shown ? fmt.day(shown.day) : ""}</span>
        <span className="inline-flex items-center gap-1.5 text-slate-500"><span className="size-2 rounded-sm" style={{ background: REVENUE }} />{t("currentRevenue.revenue")}<b className="font-semibold tabular-nums text-slate-900">{fmt.money(shown?.revenue ?? 0)}</b></span>
        <span className="inline-flex items-center gap-1.5 text-slate-500"><span className="size-2 rounded-sm" style={{ background: COST }} />{t("currentRevenue.cost")}<b className="font-semibold tabular-nums text-slate-900">{fmt.money(shown?.cost ?? 0)}</b></span>
        <span className="inline-flex items-center gap-1.5 text-slate-500">{t("currentRevenue.profit")}<b className={cx("font-semibold tabular-nums", (shown?.profit ?? 0) < 0 ? "text-red-700" : "text-emerald-700")}>{fmt.money(shown?.profit ?? 0)}</b></span>
      </div>
      <div role="img" aria-label={t("currentRevenue.chartLabel")} className="relative flex items-end gap-[3px] border-b border-slate-200" style={{ height: H }} onMouseLeave={() => setHover(null)}>
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-slate-100" />
        {days.map((x, i) => (
          <div key={x.day} className={cx("relative flex h-full flex-1 cursor-default items-end justify-center gap-px rounded-t", hover === i && "bg-slate-100/70")}
            onMouseEnter={() => setHover(i)}>
            {x.future ? (
              <span className="mb-0 h-1 w-full rounded-t bg-slate-100" />
            ) : (
              <>
                <span className="w-1/2 max-w-[10px] rounded-t-[4px]" style={{ height: `${(x.revenue / max) * 100}%`, minHeight: x.revenue > 0 ? 2 : 0, background: REVENUE }} />
                <span className="w-1/2 max-w-[10px] rounded-t-[4px]" style={{ height: `${(x.cost / max) * 100}%`, minHeight: x.cost > 0 ? 2 : 0, background: COST }} />
              </>
            )}
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[0.68rem] tabular-nums text-slate-400">
        <span>{fmt.day(days[0]?.day ?? "")}</span>
        <span>{fmt.day(days[Math.floor(days.length / 2)]?.day ?? "")}</span>
        <span>{fmt.day(days[days.length - 1]?.day ?? "")}</span>
      </div>
    </div>
  );
}

function CountryBars({ rows, total, fmt }: { rows: Country[]; total: number; fmt: Fmt }) {
  const top = Math.max(1, ...rows.map((r) => r.revenue));
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.country_iso2 ?? "-"} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-3 text-sm">
          <span className="flex min-w-0 items-center gap-2 truncate text-slate-700">{r.country_iso2 && <Flag iso2={r.country_iso2} className="h-3 w-4" />}<span className="truncate">{fmt.country(r.country_iso2) || "—"}</span></span>
          <span className="h-2 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full" style={{ width: `${(r.revenue / top) * 100}%`, background: REVENUE }} /></span>
          <span className="w-28 text-right tabular-nums text-slate-900">{fmt.money(r.revenue)}<span className="ml-1.5 text-xs text-slate-400">{total > 0 ? `${fmt.num((r.revenue / total) * 100, 0)}%` : ""}</span></span>
        </li>
      ))}
    </ul>
  );
}

function Avatar({ a }: { a: Account }) {
  if (a.logo_url) return <img src={a.logo_url} alt="" className="size-10 shrink-0 rounded-xl bg-white object-contain p-1 ring-1 ring-slate-200" />;
  const initials = a.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");
  return <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-sm font-semibold text-indigo-700 ring-1 ring-indigo-100">{initials || <Building2 className="size-4" />}</span>;
}

function PartnerCard({ a, fmt, onOpen }: { a: Account; fmt: Fmt; onOpen: () => void }) {
  const t = useT();
  const idle = a.records === 0;
  return (
    <button type="button" onClick={onOpen}
      className={cx("shadow-card group flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-5 text-left transition hover:-translate-y-0.5 hover:border-indigo-200", idle && "opacity-75")}>
      <div className="flex items-center gap-3">
        <Avatar a={a} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-900">{a.name}</p>
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            {t(`currentRevenue.type.${a.type}`)}
            {a.status !== "active" && <Badge tone="amber">{t(`currentRevenue.status.${a.status}`)}</Badge>}
          </p>
        </div>
        {!idle && <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium tabular-nums text-indigo-700">{t("currentRevenue.share", { v: fmt.num(a.share, 1) })}</span>}
      </div>
      {idle ? (
        <p className="mt-5 flex-1 text-sm text-slate-500">{t("currentRevenue.noUsage")}</p>
      ) : (
        <>
          <p className="mt-5 text-[0.68rem] font-medium uppercase tracking-wide text-slate-500">{t("currentRevenue.revenue")}</p>
          <p className="font-display text-[1.7rem] leading-tight tabular-nums text-slate-900"><CountText text={fmt.money(a.revenue)} /></p>
          <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
            <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.cost")}</p><p className="tabular-nums text-slate-800">{fmt.money(a.cost)}</p></div>
            <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.profit")}</p><p className={cx("font-semibold tabular-nums", a.profit < 0 ? "text-red-700" : "text-emerald-700")}>{fmt.money(a.profit)}</p></div>
            <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.margin")}</p><p className="tabular-nums text-slate-800">{a.margin == null ? "—" : `${fmt.num(a.margin, 1)}%`}</p></div>
          </div>
          <MarginBar revenue={a.revenue} cost={a.cost} className="mt-3" />
          <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
            <span className="flex min-w-0 items-center gap-1">
              {a.countries.slice(0, 5).map((c) => c.country_iso2 && <span key={c.country_iso2} title={fmt.country(c.country_iso2)}><Flag iso2={c.country_iso2} className="h-3 w-4" /></span>)}
              {a.country_count > 5 && <span className="ml-0.5">+{a.country_count - 5}</span>}
            </span>
            <span className="shrink-0 tabular-nums">{fmt.data(a.data_mb)}</span>
          </div>
          {a.unpriced > 0 && <p className="mt-2 text-xs text-amber-700">{t("currentRevenue.cardUnpriced", { n: fmt.num(a.unpriced) })}</p>}
        </>
      )}
    </button>
  );
}

function ModeSwitch({ mode, counts, onChange }: { mode: "live" | "test"; counts: { live: number; test: number }; onChange: (m: "live" | "test") => void }) {
  const t = useT();
  return (
    <div data-tour="rev-mode" role="group" aria-label={t("currentRevenue.payments")} className="inline-flex items-center rounded-xl bg-slate-100 p-1 text-sm ring-1 ring-slate-200/70">
      {(["test", "live"] as const).map((m) => (
        <button key={m} type="button" aria-pressed={mode === m} onClick={() => onChange(m)}
          className={cx("flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition", mode === m ? (m === "test" ? "bg-amber-500 text-white shadow-sm" : "bg-emerald-600 text-white shadow-sm") : "text-slate-600 hover:text-slate-900")}>
          {t(`currentRevenue.mode.${m}`)}
          <span className={cx("rounded-full px-1.5 text-[0.68rem] tabular-nums", mode === m ? "bg-white/25" : "bg-white text-slate-500")}>{counts[m]}</span>
        </button>
      ))}
    </div>
  );
}

/** The account's own subscribers: what they paid in the shop this month, and what their usage
 *  costs at the rates from above. */
function OwnCard({ f, fmt, test, platform, onOpen }: { f: Own; fmt: Fmt; test: boolean; platform: boolean; onOpen: () => void }) {
  const t = useT();
  const idle = f.records === 0 && f.orders === 0;
  return (
    <button type="button" onClick={onOpen}
      className="shadow-card group flex min-w-0 flex-col rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/70 via-white to-white p-5 text-left transition hover:-translate-y-0.5 hover:border-emerald-300">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200"><Store className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-900">{t("currentRevenue.own")}</p>
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <span className="truncate">{t("currentRevenue.ordersPaid", { n: fmt.num(f.orders) })}{test && <span className="text-amber-700"> · {t("currentRevenue.mode.test")}</span>}</span>
          </p>
        </div>
        {f.revenue > 0 && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium tabular-nums text-emerald-800">{t("currentRevenue.share", { v: fmt.num(f.share, 1) })}</span>}
      </div>
      {idle ? (
        <p className="mt-5 flex-1 text-sm text-slate-500">{t("currentRevenue.noSubscribers")}</p>
      ) : (
        <>
          <p className="mt-5 text-[0.68rem] font-medium uppercase tracking-wide text-slate-500">{t("currentRevenue.payments")}</p>
          <p className="font-display text-[1.7rem] leading-tight tabular-nums text-slate-900"><CountText text={fmt.money(f.revenue)} /></p>
          <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
            <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.usageCost")}</p><p className="tabular-nums text-slate-800">{fmt.money(f.cost)}</p></div>
            <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.profit")}</p><p className={cx("font-semibold tabular-nums", f.profit < 0 ? "text-red-700" : "text-emerald-700")}>{fmt.money(f.profit)}</p></div>
            <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.margin")}</p><p className="tabular-nums text-slate-800">{f.margin == null ? "—" : `${fmt.num(f.margin, 1)}%`}</p></div>
          </div>
          <MarginBar revenue={f.revenue} cost={f.cost} className="mt-3" />
          <div className="mt-4 flex items-center justify-between gap-2 border-t border-emerald-100 pt-3 text-xs text-slate-500">
            <span className="truncate">{t(platform ? "currentRevenue.ownCostHintPlatform" : "currentRevenue.ownCostHint")}</span>
            <span className="shrink-0 tabular-nums">{fmt.data(f.data_mb)}</span>
          </div>
        </>
      )}
    </button>
  );
}

/** The account's subscriber token wallets this month: money taken for top-ups (cash in, owed to
 *  customers until they spend it), plans paid from wallets, and what is still unspent. */
function WalletCard({ w, fmt, test }: { w: RevWallet; fmt: Fmt; test: boolean }) {
  const t = useT();
  const { lang } = useI18n();
  const money = (v: number) => v.toLocaleString(lang, { style: "currency", currency: w.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const tok = (v: number) => `${fmt.num(v, 2)} ${w.symbol}`;
  return (
    <Link to={`/reports?tab=wallet&start=${new Date().toISOString().slice(0, 7)}-01${test ? "&mode=test" : ""}`}
      className="shadow-card group flex min-w-0 flex-col rounded-2xl border border-amber-200 bg-gradient-to-br from-amber-50/70 via-white to-white p-5 text-left transition hover:-translate-y-0.5 hover:border-amber-300">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 ring-1 ring-amber-200"><Coins className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-900">{t("currentRevenue.wallet.title", { name: w.name })}</p>
          <p className="truncate text-xs text-slate-500">{t("currentRevenue.wallet.topUps", { n: fmt.num(w.top_ups) })}{test && <span className="text-amber-700"> · {t("currentRevenue.mode.test")}</span>}</p>
        </div>
      </div>
      <p className="mt-5 text-[0.68rem] font-medium uppercase tracking-wide text-slate-500">{t("currentRevenue.wallet.bought")}</p>
      <p className="font-display text-[1.7rem] leading-tight tabular-nums text-slate-900"><CountText text={money(w.top_up_money)} /></p>
      <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.wallet.spent")}</p><p className="tabular-nums text-slate-800">{money(w.spent_money)}</p></div>
        <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.wallet.unspent")}</p><p className="font-semibold tabular-nums text-amber-800">{money(w.outstanding_money)}</p></div>
      </div>
      <div className="mt-4 flex items-center justify-between gap-2 border-t border-amber-100 pt-3 text-xs text-slate-500">
        <span className="truncate">{t("currentRevenue.wallet.hint")}</span>
        <span className="shrink-0 tabular-nums">{tok(w.outstanding_tokens)}</span>
      </div>
    </Link>
  );
}

function ApartCard({ icon: Icon, title, hint, f, fmt }: { icon: typeof Store; title: string; hint: string; f: Figures; fmt: Fmt }) {
  const t = useT();
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 p-5">
      <p className="flex items-center gap-2 font-semibold text-slate-800"><Icon className="size-4 text-slate-400" />{title}</p>
      <p className="mt-1 text-xs text-slate-500">{hint}</p>
      <div className="mt-4 grid grid-cols-3 gap-2 text-sm">
        <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.cost")}</p><p className="font-semibold tabular-nums text-slate-900">{fmt.money(f.cost)}</p></div>
        <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.data")}</p><p className="tabular-nums text-slate-800">{fmt.data(f.data_mb)}</p></div>
        <div><p className="text-[0.68rem] uppercase tracking-wide text-slate-500">{t("currentRevenue.countriesShort")}</p><p className="tabular-nums text-slate-800">{f.country_count}</p></div>
      </div>
    </div>
  );
}

function PartnerModal({ a, fmt, platform, own, onClose }: { a: Account; fmt: Fmt; platform: boolean; own?: boolean; onClose: () => void }) {
  const t = useT();
  const rows = a.countries;
  return (
    <Modal title={a.name} onClose={onClose} wide="xl">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          [t(own ? "currentRevenue.payments" : "currentRevenue.revenue"), fmt.money(a.revenue), "text-slate-900"],
          [t(platform ? "currentRevenue.costPlatform" : "currentRevenue.costPartner"), fmt.money(a.cost), "text-slate-900"],
          [t("currentRevenue.profit"), fmt.money(a.profit), a.profit < 0 ? "text-red-700" : "text-emerald-700"],
          [t("currentRevenue.dataShort"), fmt.data(a.data_mb), "text-slate-900"],
        ].map(([k, v, c]) => (
          <div key={k} className="rounded-xl bg-slate-50 px-4 py-3 ring-1 ring-slate-200/70">
            <p className="text-[0.68rem] font-medium uppercase tracking-wide text-slate-500">{k}</p>
            <p className={cx("mt-1 text-lg font-semibold tabular-nums", c)}>{v}</p>
          </div>
        ))}
      </div>
      <p className="mt-5 mb-2 text-[0.7rem] font-semibold uppercase tracking-[0.12em] text-slate-500">{t("currentRevenue.byCountry")}</p>
      <div className="-mx-6 overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <th className="py-2 pl-6 pr-3">{t("currentRevenue.col.country")}</th>
              <th className="px-3 py-2 text-right">{t("currentRevenue.dataShort")}</th>
              <th className="px-3 py-2 text-right">{t("currentRevenue.revenue")}</th>
              <th className="px-3 py-2 text-right">{t("currentRevenue.cost")}</th>
              <th className="py-2 pl-3 pr-6 text-right">{t("currentRevenue.profit")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.country_iso2 ?? "-"} className="border-b border-slate-100 last:border-0">
                <td className="py-2 pl-6 pr-3"><span className="flex items-center gap-2 text-slate-800">{r.country_iso2 && <Flag iso2={r.country_iso2} className="h-3 w-4" />}{fmt.country(r.country_iso2) || t("currentRevenue.unknownCountry")}</span></td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-600">{fmt.data(r.data_mb)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-900">{fmt.money(r.revenue)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-600">{fmt.money(r.cost)}</td>
                <td className={cx("py-2 pl-3 pr-6 text-right font-medium tabular-nums", r.profit < 0 ? "text-red-700" : "text-emerald-700")}>{fmt.money(r.profit)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-slate-500">{t("currentRevenue.noUsage")}</td></tr>}
          </tbody>
        </table>
      </div>
      {!own && <div className="mt-5 flex justify-end">
        <Link to={partnerArea(a.tenant_id, "usage")} className="text-sm font-medium text-brand-ink hover:underline">{t("currentRevenue.openUsage")}</Link>
      </div>}
    </Modal>
  );
}
