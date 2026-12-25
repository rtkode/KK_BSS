import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, Building2, CardSim, Check, CircleCheck, CreditCard, Database, History,
  LayoutGrid, LifeBuoy, Maximize2, Truck, Wallet, type LucideIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call, type Me, type Schemas } from "@/api/client";
import { RefreshButton } from "@/app/RefreshButton";
import { keys } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { Alert, Spinner, cx } from "@/ui";
import { delta, fmtMoney, fmtPct } from "@/modules/reports/reports";
import { CountUp } from "@/app/CountUp";
import { EsimAlarms } from "./EsimAlarms";
import { Dot, KpiCard, TONE, useFmt, type KpiHue, type Tone } from "./widgets";

type D = Schemas["DashboardOut"];
type C = Schemas["CommerceOut"];
type Mine = Schemas["MyAppearance"];
export type CardKey = NonNullable<Mine["dashboard_hidden"]>[number];

const TILES: CardKey[] = ["suppliers", "inventory", "partners", "tickets", "database"];
const PANELS: CardKey[] = ["month", "payments", "log"];
const LG = "(min-width: 1024px) and (min-height: 600px)";

/**
 * The platform's key dashboard: one screen, no scrolling. Five status tiles (suppliers, stock,
 * partners, tickets, database) over three panels (this month's money, payments, the last ten
 * changes). Each person can hide cards; the full dashboard is one click away.
 */
export function KeyDashboard({ me }: { me: Me }) {
  const t = useT();
  const fmt = useFmt();
  const can = (p: string) => me.permissions.includes(p);
  const ops = useQuery({ queryKey: ["dashboard"], queryFn: () => call(api.GET("/api/v1/dashboard")), refetchInterval: 60_000 });
  const money = useQuery({
    queryKey: ["dashboard", "commerce", "month"],
    queryFn: () => call(api.GET("/api/v1/dashboard/commerce", { params: { query: { window: "month" } } })),
    refetchInterval: 120_000,
  });
  const tickets = useQuery({
    queryKey: ["dashboard", "tickets"],
    queryFn: () => call(api.GET("/api/v1/support/tickets", { params: { query: { view: "open", limit: 3 } } })),
    enabled: can("tickets.view"),
    refetchInterval: 120_000,
  });
  const hidden = new Set(me.appearance?.dashboard_hidden ?? []);
  const has: Record<CardKey, boolean> = {
    suppliers: !!ops.data?.suppliers, inventory: !!ops.data?.inventory, partners: !!ops.data?.partners,
    database: !!ops.data?.database, log: !!ops.data?.activity,
    tickets: can("tickets.view"), month: !!money.data?.sales, payments: !!money.data?.payments,
  };
  const shown = (k: CardKey) => has[k] && !hidden.has(k);
  const box = useFit();

  if (ops.isPending) return <Spinner />;
  if (ops.error) return <Alert>{ops.error.message}</Alert>;
  const d = ops.data;
  const tiles = TILES.filter(shown);
  const panels = PANELS.filter(shown);
  const now = new Date();
  const lang = getLanguage();

  return (
    <div ref={box.ref} style={box.style} className="flex min-h-0 flex-col gap-4">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-[0.68rem] font-semibold uppercase tracking-[0.18em] text-slate-400">
            {now.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" })}
          </p>
          <h1 className="font-display truncate text-[1.45rem] leading-tight text-slate-900">{t("dashboard.key.title")}</h1>
        </div>
        <Health d={d} />
        <div className="ml-auto flex items-center gap-2">
          <span className="hidden text-xs text-slate-400 sm:inline">{t("dashboard.key.updated", { time: fmt.time(d.generated_at) })}</span>
          <CardPicker me={me} has={has} />
          <Link to="/?dash=full" className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900">
            <Maximize2 className="h-3.5 w-3.5" />{t("dashboard.key.full")}
          </Link>
          <RefreshButton />
        </div>
      </header>

      {can("customers.view") && <EsimAlarms onlyWhenOpen className="shrink-0" />}

      {tiles.length > 0 && (
        <div className="grid shrink-0 grid-cols-2 gap-3 md:grid-cols-3" style={{ gridTemplateColumns: box.fit ? `repeat(${tiles.length}, minmax(0, 1fr))` : undefined }}>
          {tiles.map((k) => <Tile key={k} k={k} d={d} tickets={tickets.data} />)}
        </div>
      )}

      {panels.length > 0 && (
        <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-3" style={{ gridTemplateColumns: box.fit ? panelCols(panels) : undefined }}>
          {panels.map((k) => k === "month" ? <MonthPanel key={k} c={money.data!} />
            : k === "payments" ? <PaymentsPanel key={k} c={money.data!} />
            : <LogPanel key={k} d={d} />)}
        </div>
      )}
    </div>
  );
}

function panelCols(p: CardKey[]) {
  const w: Record<string, number> = { month: 1.1, payments: 1, log: 1.15 };
  return p.map((k) => `minmax(0, ${w[k] ?? 1}fr)`).join(" ");
}

/** Fills the window below its top edge so the page never scrolls (large screens only). */
function useFit() {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  const [pull, setPull] = useState(0);
  const [fit, setFit] = useState(() => window.matchMedia(LG).matches);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const on = window.matchMedia(LG).matches;
      setFit(on);
      if (!on) { setH(null); return; }
      const r = el.getBoundingClientRect();
      const top = r.top + window.scrollY;
      // Padding the page keeps below this box (its containers' bottom padding).
      let below = 0;
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
        const cs = getComputedStyle(n);
        below += parseFloat(cs.paddingBottom) + parseFloat(cs.borderBottomWidth) + parseFloat(cs.marginBottom);
      }
      setH(Math.max(520, window.innerHeight - top - 16));
      setPull(Math.max(0, below - 16));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    window.addEventListener("resize", measure);
    return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
  });
  // The page's bottom padding is taken back so the cards reach the window's edge.
  return { ref, fit, style: h != null ? { height: h, marginBottom: -pull } : undefined };
}

/** One quiet line on how the systems are doing: database, stock, mail. */
function Health({ d }: { d: D }) {
  const t = useT();
  const { database: db, inventory: inv, mail, api: calls } = d;
  const parts: { tone: Tone; label: string }[] = [];
  if (db) parts.push({ tone: dbTone(db.status), label: t("dashboard.key.h.db") });
  if (inv) parts.push({ tone: inv.low.some((x) => x.state === "out") ? "bad" : inv.low.length ? "warn" : "ok", label: t("dashboard.key.h.stock") });
  if (mail) parts.push({ tone: !mail.enabled ? "off" : mail.last_test_ok === false ? "bad" : "ok", label: t("dashboard.key.h.mail") });
  if (calls) parts.push({ tone: calls.requests_24h === 0 ? "off" : calls.errors_24h / calls.requests_24h > 0.05 ? "bad" : calls.errors_24h ? "warn" : "ok", label: t("dashboard.key.h.api") });
  return (
    <ul className="flex flex-wrap items-center gap-1.5">
      {parts.map((p) => (
        <li key={p.label} className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1", TONE[p.tone].soft, TONE[p.tone].text)}>
          <Dot tone={p.tone} />{p.label}
        </li>
      ))}
    </ul>
  );
}

const HUE: Record<string, { icon: LucideIcon; hue: KpiHue; to: string }> = {
  suppliers: { icon: Truck, hue: "sky", to: "/suppliers" },
  inventory: { icon: CardSim, hue: "emerald", to: "/inventory" },
  partners: { icon: Building2, hue: "indigo", to: "/network" },
  tickets: { icon: LifeBuoy, hue: "amber", to: "/service/tickets" },
  database: { icon: Database, hue: "teal", to: "/settings/database" },
};

function Tile({ k, d, tickets }: { k: CardKey; d: D; tickets?: Schemas["TicketPage"] }) {
  const t = useT();
  const fmt = useFmt();
  const h = HUE[k]!;
  let value: number | null = null;
  let sub: ReactNode = null;
  let foot: { tone: Tone; text: string } | null = null;
  const { inventory: inv, suppliers: sup, partners: par, database: db } = d;
  if (k === "suppliers" && sup) {
    value = sup.active;
    sub = t("dashboard.key.suppliersSub", { countries: fmt.num(sup.countries), networks: fmt.num(sup.networks) });
    foot = sup.rate_gaps ? { tone: "warn", text: t("dashboard.key.rateGaps", { count: sup.rate_gaps }) } : { tone: "ok", text: t("dashboard.key.ratesOk") };
  } else if (k === "inventory" && inv) {
    value = inv.by_status.available ?? 0;
    sub = t("dashboard.key.stockSub", { esim: fmt.num(inv.available_by_form?.esim ?? 0), psim: fmt.num(inv.available_by_form?.psim ?? 0) });
    const out = inv.low.filter((x) => x.state === "out").length;
    foot = inv.low.length ? { tone: out ? "bad" : "warn", text: t("dashboard.key.lowStock", { count: inv.low.length }) }
      : { tone: "ok", text: t("dashboard.key.activatedToday", { count: inv.activated_24h }) };
  } else if (k === "partners" && par) {
    value = par.active;
    sub = t("dashboard.key.partnersSub", { onboarding: par.onboarding, suspended: par.suspended });
    foot = par.new_24h ? { tone: "ok", text: t("dashboard.key.newToday", { count: par.new_24h }) } : { tone: "off", text: t("dashboard.key.total", { count: par.total }) };
  } else if (k === "tickets") {
    const c = tickets?.counts;
    value = c ? c.open : null;
    sub = c ? t("dashboard.key.ticketsSub", { unassigned: c.unassigned, waiting: c.waiting }) : "";
    foot = c ? (c.overdue ? { tone: "bad", text: t("dashboard.key.overdue", { count: c.overdue }) } : { tone: "ok", text: t("dashboard.key.onTime") }) : null;
  } else if (k === "database" && db) {
    value = db.score ?? null;
    sub = `${t(`dashboard.ops.dbStatus.${db.status}`)} · ${db.connections != null ? t("dashboard.key.conns", { n: db.connections }) : `MySQL ${db.version}`}`;
    const stale = !db.last_backup_at || Date.now() - new Date(db.last_backup_at).getTime() > 2 * 86400_000;
    foot = db.open_alerts ? { tone: "bad", text: t("dashboard.ops.dbAlerts", { count: db.open_alerts }) }
      : { tone: stale ? "warn" : "ok", text: t("dashboard.key.backup", { ago: db.last_backup_at ? fmt.ago(db.last_backup_at) : t("dashboard.ops.never") }) };
  }
  return (
    <KpiCard icon={h.icon} hue={h.hue} label={t(`dashboard.key.cards.${k}`)} to={h.to}>
      <p className="kpi-value font-display mt-2 truncate text-[2.35rem] leading-none tabular-nums text-slate-900">
        <CountUp value={value} format={fmt.num} />{k === "database" && value != null && <span className="ml-1 text-sm font-sans text-slate-400">/100</span>}
      </p>
      <p className="mt-1.5 truncate text-xs text-slate-500">{sub}</p>
      {foot && <p className={cx("mt-2 flex items-center gap-1.5 truncate text-[0.72rem] font-medium", TONE[foot.tone].text)}><Dot tone={foot.tone} />{foot.text}</p>}
    </KpiCard>
  );
}

function Shell({ icon: Icon, title, note, to, action, children }: {
  icon: LucideIcon; title: string; note?: string; to: string; action: string; children: ReactNode;
}) {
  return (
    <section className="shadow-card flex min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-4 xl:p-5">
      <header className="mb-3 flex shrink-0 items-center gap-2">
        <Icon className="h-4 w-4 text-slate-400" />
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {note && <span className="truncate text-xs text-slate-400">· {note}</span>}
        <Link to={to} className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-brand-ink opacity-80 hover:opacity-100">
          {action} <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

function Change({ v }: { v: number | null | undefined }) {
  if (v == null) return null;
  const up = v >= 0;
  return (
    <span className={cx("inline-flex items-center text-xs font-semibold tabular-nums", up ? "text-emerald-600" : "text-rose-600")}>
      {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}{Math.abs(v).toFixed(0)} %
    </span>
  );
}

/** This month so far: revenue, cost, profit, and the days as slim bars. */
function MonthPanel({ c }: { c: C }) {
  const t = useT();
  const lang = getLanguage();
  const s = c.sales!;
  const m = (v: number | null | undefined) => fmtMoney(v, s.currency, lang);
  const month = new Date(`${c.start}T00:00:00`).toLocaleDateString(lang, { month: "long", year: "numeric" });
  const max = Math.max(1, ...s.series.map((p) => p.revenue ?? 0));
  return (
    <Shell icon={Wallet} title={t("dashboard.key.cards.month")} note={month} to="/reports?tab=pnl" action={t("dashboard.key.openReports")}>
      <p className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{s.is_platform ? t("dashboard.sales.billed") : t("dashboard.sales.yourSales")}</p>
      <div className="flex items-baseline gap-3">
        <p className="font-display truncate text-[2.2rem] leading-tight tabular-nums text-slate-900"><CountUp value={s.revenue} format={(v) => m(v)} fallback={m(null)} /></p>
        <Change v={delta(s.revenue, s.prev_revenue)} />
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-2 border-y border-slate-100 py-2.5">
        <Fig label={s.is_platform ? t("reports.k.supplierCost") : t("dashboard.key.cost")} value={s.cost} format={m} />
        <Fig label={t("reports.k.profit")} value={s.profit} format={m} tone={(s.profit ?? 0) < 0 ? "text-rose-600" : "text-emerald-700"} />
        <Fig label={t("dashboard.key.margin")} value={s.margin} format={fmtPct} />
      </dl>
      <div role="img" aria-label={t("dashboard.key.daily")} className="mt-3 flex min-h-[3rem] flex-1 items-end gap-[3px]">
        {s.series.map((p) => {
          const rev = p.revenue ?? 0;
          return (
            <div key={p.day} title={`${p.day}: ${m(rev)}`} className="flex h-full min-w-0 flex-1 flex-col justify-end">
              <span className={cx("w-full rounded-t-[3px]", rev ? "bg-brand/80" : "bg-slate-100")} style={{ height: rev ? `${Math.max(4, (rev / max) * 100)}%` : "3px" }} />
            </div>
          );
        })}
      </div>
      <p className="mt-2 flex shrink-0 justify-between text-[0.7rem] text-slate-400">
        <span>{t("dashboard.key.ordersMonth", { count: s.orders })}</span>
        <span>{t("dashboard.key.today", { amount: m(s.today_revenue), count: s.today_orders })}</span>
      </p>
    </Shell>
  );
}

function Fig({ label, value, format, tone }: { label: string; value: number | null | undefined; format: (v: number | null) => string; tone?: string }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-[0.68rem] text-slate-500">{label}</dt>
      <dd className={cx("truncate text-[0.95rem] font-semibold tabular-nums", tone ?? "text-slate-900")}><CountUp value={value} format={format} fallback={format(null)} /></dd>
    </div>
  );
}

/** Payments: what came in today, how checkouts ended this month, the latest payments. */
function PaymentsPanel({ c }: { c: C }) {
  const t = useT();
  const fmt = useFmt();
  const lang = getLanguage();
  const p = c.payments!;
  const s = c.sales;
  const m = (v: number | null | undefined) => fmtMoney(v, s?.currency, lang);
  const paid = (p.checkouts.paid ?? 0) + (p.checkouts.refunded ?? 0);
  const failed = (p.checkouts.failed ?? 0) + (p.checkouts.expired ?? 0);
  return (
    <Shell icon={CreditCard} title={t("dashboard.key.cards.payments")} to="/payments" action={t("dashboard.pay.open")}>
      <dl className="grid shrink-0 grid-cols-3 gap-2">
        <Stat label={t("dashboard.key.paid")} value={paid} tone="text-emerald-700" />
        <Stat label={t("dashboard.key.pending")} value={p.checkouts.pending ?? 0} tone="text-sky-700" />
        <Stat label={t("dashboard.key.failed")} value={failed} tone={failed ? "text-rose-600" : "text-slate-900"} />
      </dl>
      <p className="mt-2 shrink-0 truncate text-xs text-slate-500">
        {t("dashboard.key.gateways", { live: p.shops_live, test: p.shops_test })}
        {p.conversion != null && <> · {t("dashboard.pay.conversion", { pct: fmtPct(p.conversion) })}</>}
      </p>
      {(p.shops_without > 0 || p.attention > 0) && (
        <Link to="/payments" className="mt-2 flex shrink-0 items-center gap-2 truncate rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 hover:bg-amber-100">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{p.attention > 0 ? t("dashboard.pay.attention", { count: p.attention }) : t("dashboard.key.noGateway", { count: p.shops_without })}</span>
        </Link>
      )}
      <h3 className="mb-1 mt-3 shrink-0 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("dashboard.key.latest")}</h3>
      {!s || s.recent.length === 0 ? <p className="text-sm text-slate-500">{t("dashboard.sales.none")}</p> : (
        <ul className="flex min-h-0 flex-1 flex-col flex-wrap content-start overflow-hidden">
          {s.recent.map((r) => (
            <li key={r.number} className="flex w-full items-center gap-2.5 border-b border-slate-100 py-1.5 last:border-0">
              {r.country ? <span className={`fi fi-${r.country.toLowerCase()} shrink-0 rounded-sm`} /> : <CircleCheck className="h-4 w-4 shrink-0 text-slate-300" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.8rem] text-slate-800">{r.plan_name}</span>
                <span className="block truncate text-[0.68rem] text-slate-400">{r.own ? t("reports.sales.ownShop") : r.sold_to} · {fmt.ago(r.paid_at)}</span>
              </span>
              <span className={cx("shrink-0 text-sm font-semibold tabular-nums", r.status === "refunded" ? "text-slate-400 line-through" : "text-slate-900")}>{m(r.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-2 py-2 text-center">
      <dd className={cx("font-display text-[1.35rem] leading-none tabular-nums", tone)}><CountUp value={value} /></dd>
      <dt className="mt-1 truncate text-[0.68rem] text-slate-500">{label}</dt>
    </div>
  );
}

/** The last ten changes people made (sign-ins left out). */
function LogPanel({ d }: { d: D }) {
  const t = useT();
  const fmt = useFmt();
  const rows = d.activity ?? [];
  return (
    <Shell icon={History} title={t("dashboard.key.cards.log")} note={t("dashboard.key.lastN", { count: rows.length })} to="/audit" action={t("dashboard.ops.auditLog")}>
      {rows.length === 0 ? <p className="text-sm text-slate-500">{t("dashboard.ops.noActivity")}</p> : (
        <ol className="flex min-h-0 flex-1 flex-col flex-wrap content-start overflow-hidden">
          {rows.map((a, i) => (
            <li key={i} className="flex w-full items-center gap-3 border-b border-slate-100 py-[0.34rem] last:border-0">
              <span className="w-14 shrink-0 text-[0.68rem] tabular-nums text-slate-400">{fmt.time(a.at)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.8rem] text-slate-800">{humanize(a.action)}</span>
              </span>
              <span className="max-w-[40%] shrink-0 truncate text-[0.68rem] text-slate-400" title={a.actor ?? ""}>{a.actor ?? t("dashboard.ops.system")}</span>
            </li>
          ))}
        </ol>
      )}
    </Shell>
  );
}

/** Pick the cards shown; saved with this person's appearance. */
function CardPicker({ me, has }: { me: Me; has: Record<CardKey, boolean> }) {
  const t = useT();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const hidden = me.appearance?.dashboard_hidden ?? [];
  const save = useMutation({
    mutationFn: (next: CardKey[]) => call(api.PUT("/api/v1/auth/me/appearance", { body: { ...(me.appearance ?? {}), dashboard_hidden: next.length ? next : null } })),
    onSuccess: (m) => qc.setQueryData(keys.me, m),
  });
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const all = [...TILES, ...PANELS].filter((k) => has[k]);
  const toggle = (k: CardKey) => save.mutate(hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k]);
  return (
    <div ref={wrap} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900">
        <LayoutGrid className="h-3.5 w-3.5" />{t("dashboard.key.cardsBtn")}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-2 w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
          <p className="px-2.5 pb-1 pt-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("dashboard.key.show")}</p>
          {all.map((k) => {
            const on = !hidden.includes(k);
            return (
              <button key={k} type="button" role="menuitemcheckbox" aria-checked={on} disabled={save.isPending} onClick={() => toggle(k)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50">
                <span className={cx("flex h-4 w-4 items-center justify-center rounded border", on ? "border-brand bg-brand text-white" : "border-slate-300")}>{on && <Check className="h-3 w-3" />}</span>
                {t(`dashboard.key.cards.${k}`)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const dbTone = (s: string): Tone => (s === "healthy" ? "ok" : s === "degraded" ? "warn" : s === "critical" ? "bad" : "off");

function humanize(action: string) {
  const s = action.replace(/[._]/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
