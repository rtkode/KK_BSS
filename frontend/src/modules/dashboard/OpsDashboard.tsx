import { useQuery } from "@tanstack/react-query";
import {
  Activity, AlertTriangle, ArrowUpRight, BadgeCheck, Bell, Boxes, Building2, CardSim, CircleCheck, Cloud, Coins, Database, Globe2,
  HardDrive, History, Info, KeyRound, Layers, Mail, Network, Plus, RefreshCw, Server, Signal, Truck, Upload, Users, XOctagon,
  type LucideIcon,
} from "lucide-react";
import { Link } from "react-router-dom";
import { api, call, type Me, type Schemas } from "@/api/client";
import { getLanguage, useT } from "@/i18n";
import { Alert, Spinner, cx } from "@/ui";
import { Columns, Dot, Kpi, Panel, Ring, Split, TONE, useFmt, type Tone } from "./widgets";

type D = Schemas["DashboardOut"];
type Ev = D["events"][number];

const STATUS_COLORS: Record<string, string> = {
  available: "#10b981", reserved: "#38bdf8", assigned: "#6366f1", active: "#0ea5e9", suspended: "#f59e0b", faulty: "#ef4444", terminated: "#94a3b8",
};
const BRAND = "var(--brand-primary)";

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? "dashboard.morning" : h < 18 ? "dashboard.afternoon" : "dashboard.evening";
}

/** Live view of the platform for the Super Admin: network, stock, partners and system health. */
export function OpsDashboard({ me }: { me: Me }) {
  const t = useT();
  const fmt = useFmt();
  const q = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => call(api.GET("/api/v1/dashboard")),
    refetchInterval: 60_000,
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;

  const lights = systemLights(d, t, fmt);
  const worst: Tone = lights.some((l) => l.tone === "bad") ? "bad" : lights.some((l) => l.tone === "warn") ? "warn" : "ok";
  const inv = d.inventory;
  const available = inv.by_status.available ?? 0;
  const live = (inv.by_status.active ?? 0) + (inv.by_status.assigned ?? 0);
  const errRate = d.api.requests_24h ? (100 * d.api.errors_24h) / d.api.requests_24h : 0;

  return (
    <div className="space-y-5">
      {/* Network operations hero */}
      <section className="hero relative overflow-hidden rounded-3xl p-5 text-white sm:p-6">
        <div aria-hidden className="hero-grid absolute inset-0 opacity-30" />
        <Signal aria-hidden className="absolute -right-6 -top-6 h-40 w-40 text-white/10" />
        <div className="relative flex flex-wrap items-start gap-x-6 gap-y-4">
          <div className="min-w-0 flex-1">
            <p className="text-[0.68rem] font-medium uppercase tracking-[0.16em] text-white/70">
              {new Date().toLocaleDateString(getLanguage(), { weekday: "long", day: "numeric", month: "long" })} · {t("dashboard.ops.title")}
            </p>
            <h1 className="font-display mt-1 truncate text-[1.7rem] leading-tight">{t(greeting(), { name: me.full_name.split(" ")[0] })}</h1>
            <p className="mt-2 inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-sm ring-1 ring-white/25">
              <Dot tone={worst} pulse={worst !== "ok"} />
              {t(`dashboard.ops.overall.${worst}`)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <button type="button" onClick={() => void q.refetch()} className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs text-white/85 ring-1 ring-white/20 hover:bg-white/20">
              <RefreshCw className={cx("h-3.5 w-3.5", q.isFetching && "animate-spin")} /> {t("dashboard.ops.updated", { time: fmt.time(d.generated_at) })}
            </button>
            <div className="flex flex-wrap justify-end gap-2">
              {QUICK.map((a) => (
                <Link key={a.to} to={a.to} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-sm font-medium text-slate-900 shadow-sm transition hover:-translate-y-0.5">
                  <a.icon className="h-4 w-4 text-brand-ink" /> {t(`dashboard.ops.quick.${a.key}`)}
                </Link>
              ))}
            </div>
          </div>
        </div>
        <ul className="relative mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
          {lights.map((l) => (
            <li key={l.key}>
              <Link to={l.to} className="flex items-center gap-2.5 rounded-xl bg-white/10 px-3 py-2 ring-1 ring-white/15 transition hover:bg-white/15">
                <l.icon className="h-4 w-4 shrink-0 text-white/80" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[0.7rem] uppercase tracking-wider text-white/65">{t(`dashboard.ops.light.${l.key}`)}</span>
                  <span className="block truncate text-sm font-medium">{l.text}</span>
                </span>
                <Dot tone={l.tone} pulse={l.tone === "bad"} />
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <Kpi icon={Building2} accent="bg-indigo-50 text-indigo-700" label={t("dashboard.ops.kpi.partners")} value={fmt.num(d.partners.active)} to="/network"
          sub={<>{t("dashboard.ops.kpi.partnersSub", { total: d.partners.total, onboarding: d.partners.onboarding })}{d.partners.new_24h > 0 && <b className="ml-1 text-emerald-700">+{d.partners.new_24h}</b>}</>} />
        <Kpi icon={Truck} accent="bg-sky-50 text-sky-700" label={t("dashboard.ops.kpi.suppliers")} value={fmt.num(d.suppliers.active)} to="/suppliers"
          sub={t("dashboard.ops.kpi.suppliersSub", { total: d.suppliers.total, s2p: d.suppliers.s2p })} />
        <Kpi icon={Globe2} accent="bg-teal-50 text-teal-700" label={t("dashboard.ops.kpi.coverage")} value={fmt.num(d.suppliers.countries)} to="/suppliers/rates"
          sub={t("dashboard.ops.kpi.coverageSub", { networks: fmt.num(d.suppliers.networks) })} />
        <Kpi icon={CardSim} accent="bg-emerald-50 text-emerald-700" label={t("dashboard.ops.kpi.stock")} value={fmt.compact(available)} to="/inventory"
          sub={t("dashboard.ops.kpi.stockSub", { total: fmt.compact(inv.total), esim: fmt.compact(inv.by_form.esim ?? 0), psim: fmt.compact(inv.by_form.psim ?? 0) })} />
        <Kpi icon={Signal} accent="bg-violet-50 text-violet-700" label={t("dashboard.ops.kpi.live")} value={fmt.compact(live)} to="/inventory"
          sub={t("dashboard.ops.kpi.liveSub", { activated: inv.activated_24h, assigned: inv.assigned_24h })} />
        <Kpi icon={Users} accent="bg-amber-50 text-amber-700" label={t("dashboard.ops.kpi.users")} value={fmt.num(d.users.online)} to="/users"
          sub={t("dashboard.ops.kpi.usersSub", { logins: d.users.logins_24h, total: d.users.active })} />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <div className="space-y-5 xl:col-span-2">
          <Panel icon={Activity} title={t("dashboard.ops.simActivity")} note={t("dashboard.ops.last14")} action={{ label: t("dashboard.ops.openInventory"), to: "/inventory" }}>
            <Columns ariaLabel={t("dashboard.ops.simActivity")} points={inv.trend} label={(p) => fmt.day(String(p.day))}
              series={[{ key: "added", label: t("dashboard.ops.added"), color: BRAND }, { key: "activated", label: t("dashboard.ops.activated"), color: "#10b981" }]} />
            <div className="mt-5 grid gap-5 border-t border-slate-100 pt-4 md:grid-cols-[1.4fr_1fr]">
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">{t("dashboard.ops.byStatus")}</h3>
                <Split total={inv.total} parts={Object.keys(STATUS_COLORS).map((s) => ({ label: t(`inventory.status.${s}`), value: inv.by_status[s] ?? 0, color: STATUS_COLORS[s]! }))} />
              </div>
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">{t("dashboard.ops.bySource")}</h3>
                <Split total={inv.total} parts={[
                  { label: t("dashboard.ops.direct"), value: inv.by_source.direct ?? 0, color: "#0ea5e9" },
                  { label: t("dashboard.ops.s2p"), value: inv.by_source.s2p ?? 0, color: "#8b5cf6" },
                  { label: "eSIM", value: inv.by_form.esim ?? 0, color: "#14b8a6" },
                  { label: "pSIM", value: inv.by_form.psim ?? 0, color: "#64748b" },
                ]} />
              </div>
            </div>
          </Panel>

          <div className="grid gap-5 md:grid-cols-2">
            <Panel icon={Server} title={t("dashboard.ops.api")} note={t("dashboard.ops.last24")} action={{ label: t("dashboard.ops.keys"), to: "/api-keys" }}>
              <div className="mb-4 grid grid-cols-3 gap-2 text-center">
                <Mini label={t("dashboard.ops.requests")} value={fmt.compact(d.api.requests_24h)} />
                <Mini label={t("dashboard.ops.errorRate")} value={`${errRate.toFixed(errRate && errRate < 1 ? 2 : 1)}%`} tone={d.api.errors_24h ? "bad" : "ok"} />
                <Mini label={t("dashboard.ops.avgTime")} value={d.api.avg_ms != null ? `${Math.round(d.api.avg_ms)} ms` : "—"} />
              </div>
              <Columns stacked height={96} ariaLabel={t("dashboard.ops.api")} points={d.api.hourly} label={(p) => fmt.hour(String(p.at))}
                series={[{ key: "ok", label: t("dashboard.ops.ok"), color: BRAND }, { key: "errors", label: t("dashboard.ops.failed"), color: "#ef4444" }]} />
              <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
                <KeyRound className="h-3.5 w-3.5" /> {t("dashboard.ops.keysSub", { live: d.api.live_keys, sandbox: d.api.sandbox_keys })}
                <span className="ml-auto">{t("dashboard.ops.lastCall", { ago: fmt.ago(d.api.last_request_at) })}</span>
              </p>
            </Panel>

            <Panel icon={Database} title={t("dashboard.ops.db")} note={`MySQL ${d.database.version}`} action={{ label: t("dashboard.ops.open"), to: "/settings/database" }}>
              <div className="flex items-center gap-4">
                <Ring value={d.database.score} tone={dbTone(d.database.status)} />
                <div className="min-w-0">
                  <p className={cx("text-sm font-semibold", TONE[dbTone(d.database.status)].text)}>{t(`dashboard.ops.dbStatus.${d.database.status}`)}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{t("dashboard.ops.dbScore")}</p>
                  {d.database.open_alerts > 0 && (
                    <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700"><AlertTriangle className="h-3 w-3" /> {t("dashboard.ops.dbAlerts", { count: d.database.open_alerts })}</p>
                  )}
                </div>
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-2 text-xs">
                <Fact label={t("dashboard.ops.qps")} value={d.database.qps != null ? d.database.qps.toFixed(1) : "—"} />
                <Fact label={t("dashboard.ops.latency")} value={d.database.avg_latency_ms != null ? `${d.database.avg_latency_ms.toFixed(1)} ms` : "—"} />
                <Fact label={t("dashboard.ops.connections")} value={d.database.connections != null ? `${d.database.connections} / ${d.database.max_connections ?? "—"}` : "—"} />
                <Fact label={t("dashboard.ops.size")} value={fmt.bytes(d.database.size_bytes)} />
                <Fact wide label={t("dashboard.ops.backup")} value={d.database.last_backup_at ? fmt.ago(d.database.last_backup_at) : t("dashboard.ops.never")} tone={backupTone(d.database.last_backup_at)} />
              </dl>
            </Panel>
          </div>
        </div>

        {/* Alerts & notifications */}
        <Panel icon={Bell} title={t("dashboard.ops.feed")} note={t("dashboard.ops.last24")} className="xl:row-span-2">
          {d.events.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center text-sm text-slate-500">
              <BadgeCheck className="h-8 w-8 text-emerald-500" /> {t("dashboard.ops.allQuiet")}
            </div>
          ) : (
            <ul className="-mx-1 max-h-[34rem] space-y-1 overflow-y-auto px-1">
              {d.events.map((e, i) => <EventRow key={i} e={e} />)}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <Panel icon={Network} title={t("dashboard.ops.network")} action={{ label: t("dashboard.ops.rateCards"), to: "/suppliers/rates" }}>
          <div className="grid grid-cols-2 gap-2">
            <Tile icon={Truck} value={d.suppliers.active} label={t("dashboard.ops.activeSuppliers")} sub={t("dashboard.ops.drafts", { count: d.suppliers.draft })} to="/suppliers" />
            <Tile icon={Layers} value={d.suppliers.s2p} label={t("dashboard.ops.s2pProviders")} sub={t("dashboard.ops.profiles", { count: d.suppliers.profiles })} to="/s2p" />
            <Tile icon={Coins} value={d.suppliers.with_rates} label={t("dashboard.ops.withRates")} sub={t("dashboard.ops.scheduled", { count: d.suppliers.changes_scheduled })} to="/suppliers/rates" />
            <Tile icon={AlertTriangle} value={d.suppliers.rate_gaps} label={t("dashboard.ops.gaps")} sub={t("dashboard.ops.gapsSub")} to="/suppliers/rates" warn={d.suppliers.rate_gaps > 0} />
          </div>
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <Cloud className="h-3.5 w-3.5" /> {t("dashboard.ops.links")}
            {Object.keys(d.suppliers.connections).length === 0
              ? <span>{t("dashboard.ops.noLinks")}</span>
              : Object.entries(d.suppliers.connections).map(([env, n]) => <span key={env} className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">{env} · {n}</span>)}
          </p>
        </Panel>

        <Panel icon={Boxes} title={t("dashboard.ops.stockWatch")} action={{ label: t("dashboard.ops.openInventory"), to: "/inventory" }}>
          {inv.low.length === 0 ? (
            <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-3 text-sm text-emerald-800"><CircleCheck className="h-4 w-4" /> {t("dashboard.ops.stockOk")}</div>
          ) : (
            <ul className="space-y-2">
              {inv.low.slice(0, 5).map((s) => (
                <li key={`${s.supplier_id}-${s.form_factor}`} className="flex items-center gap-3 rounded-xl border border-slate-100 px-3 py-2">
                  <Dot tone={s.state === "out" ? "bad" : "warn"} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-slate-900">{s.supplier_name} · {s.form_factor === "esim" ? "eSIM" : "pSIM"}</span>
                    <span className="block text-xs text-slate-500">{t("dashboard.ops.minLevel", { min: s.min_available })}</span>
                  </span>
                  <span className={cx("text-lg font-semibold tabular-nums", s.state === "out" ? "text-red-600" : "text-amber-600")}>{s.available}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            <Mini label={t("dashboard.ops.added24")} value={fmt.num(inv.added_24h)} />
            <Mini label={t("dashboard.ops.activated24")} value={fmt.num(inv.activated_24h)} />
            <Mini label={t("dashboard.ops.expiring")} value={fmt.num(inv.expiring)} tone={inv.expiring ? "warn" : undefined} />
          </div>
        </Panel>

        <Panel icon={History} title={t("dashboard.ops.activity")} action={{ label: t("dashboard.ops.auditLog"), to: "/audit" }} className="lg:col-span-2 xl:col-span-1">
          {d.activity.length === 0 ? <p className="text-sm text-slate-500">{t("dashboard.ops.noActivity")}</p> : (
            <ol className="relative space-y-3 border-l border-slate-200 pl-4">
              {d.activity.map((a, i) => (
                <li key={i} className="relative">
                  <span className="absolute -left-[1.3rem] top-1.5 h-2 w-2 rounded-full bg-slate-300 ring-2 ring-white" />
                  <p className="truncate text-sm text-slate-800">{humanize(a.action)}</p>
                  <p className="truncate text-xs text-slate-500">{a.actor ?? t("dashboard.ops.system")} · {fmt.ago(a.at)}</p>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>
    </div>
  );
}

const QUICK: { key: string; to: string; icon: LucideIcon }[] = [
  { key: "sims", to: "/inventory", icon: Upload },
  { key: "partner", to: "/network/new", icon: Plus },
  { key: "supplier", to: "/suppliers/new", icon: Truck },
];

function humanize(action: string) {
  const s = action.replace(/[._]/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const dbTone = (s: string): Tone => (s === "healthy" ? "ok" : s === "degraded" ? "warn" : s === "critical" ? "bad" : "off");
const backupTone = (at: string | null | undefined): Tone | undefined => {
  if (!at) return "warn";
  return Date.now() - new Date(at).getTime() > 2 * 86400_000 ? "warn" : undefined;
};

type Light = { key: string; icon: LucideIcon; tone: Tone; text: string; to: string };
function systemLights(d: D, t: ReturnType<typeof useT>, fmt: ReturnType<typeof useFmt>): Light[] {
  const out = d.inventory.low.filter((x) => x.state === "out").length;
  const low = d.inventory.low.length - out;
  const errRate = d.api.requests_24h ? d.api.errors_24h / d.api.requests_24h : 0;
  const links = Object.values(d.suppliers.connections).reduce((a, n) => a + n, 0);
  return [
    { key: "db", icon: HardDrive, to: "/settings/database", tone: dbTone(d.database.status),
      text: d.database.score != null ? `${t(`dashboard.ops.dbStatus.${d.database.status}`)} · ${d.database.score}` : t(`dashboard.ops.dbStatus.${d.database.status}`) },
    { key: "api", icon: Server, to: "/api-keys",
      tone: d.api.requests_24h === 0 ? "off" : errRate > 0.05 ? "bad" : d.api.errors_24h ? "warn" : "ok",
      text: d.api.requests_24h === 0 ? t("dashboard.ops.noTraffic") : t("dashboard.ops.calls", { count: fmt.compact(d.api.requests_24h) }) },
    { key: "suppliers", icon: Cloud, to: "/suppliers", tone: links ? "ok" : "off",
      text: links ? t("dashboard.ops.linksN", { count: links }) : t("dashboard.ops.noLinks") },
    { key: "stock", icon: CardSim, to: "/inventory", tone: out ? "bad" : low ? "warn" : "ok",
      text: out ? t("dashboard.ops.outN", { count: out }) : low ? t("dashboard.ops.lowN", { count: low }) : t("dashboard.ops.healthy") },
    { key: "mail", icon: Mail, to: "/settings/mail",
      tone: !d.mail.enabled ? "off" : d.mail.last_test_ok === false ? "bad" : "ok",
      text: !d.mail.enabled ? t("dashboard.ops.off") : d.mail.last_test_ok === false ? t("dashboard.ops.failing") : t("dashboard.ops.healthy") },
  ];
}

const LEVEL: Record<string, { icon: LucideIcon; cls: string }> = {
  critical: { icon: XOctagon, cls: "bg-red-50 text-red-600" },
  warning: { icon: AlertTriangle, cls: "bg-amber-50 text-amber-600" },
  success: { icon: CircleCheck, cls: "bg-emerald-50 text-emerald-600" },
  info: { icon: Info, cls: "bg-sky-50 text-sky-600" },
};

function EventRow({ e }: { e: Ev }) {
  const t = useT();
  const fmt = useFmt();
  const lv = LEVEL[e.level] ?? LEVEL.info!;
  const params = { ...e.params, form: e.params.form === "esim" ? "eSIM" : e.params.form === "psim" ? "pSIM" : e.params.form ?? "" };
  const body = (
    <>
      <span className={cx("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg", lv.cls)}><lv.icon className="h-4 w-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm leading-snug text-slate-800">{t(`dashboard.event.${e.kind}`, params)}</span>
        <span className="block text-xs text-slate-400">{fmt.ago(e.at)}</span>
      </span>
    </>
  );
  return (
    <li>
      {e.link
        ? <Link to={e.link} className="flex gap-3 rounded-xl px-2 py-2 transition hover:bg-slate-50">{body}<ArrowUpRight className="mt-1 h-3.5 w-3.5 shrink-0 text-slate-300" /></Link>
        : <div className="flex gap-3 px-2 py-2">{body}</div>}
    </li>
  );
}

function Mini({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <div className="rounded-xl bg-slate-50 px-2 py-2">
      <p className={cx("text-base font-semibold tabular-nums", tone ? TONE[tone].text : "text-slate-900")}>{value}</p>
      <p className="truncate text-[0.68rem] text-slate-500">{label}</p>
    </div>
  );
}

function Fact({ label, value, wide, tone }: { label: string; value: string; wide?: boolean; tone?: Tone }) {
  return (
    <div className={cx("rounded-lg bg-slate-50 px-2.5 py-1.5", wide && "col-span-2")}>
      <dt className="text-slate-500">{label}</dt>
      <dd className={cx("font-semibold tabular-nums", tone ? TONE[tone].text : "text-slate-900")}>{value}</dd>
    </div>
  );
}

function Tile({ icon: Icon, value, label, sub, to, warn }: { icon: LucideIcon; value: number; label: string; sub: string; to: string; warn?: boolean }) {
  return (
    <Link to={to} className="rounded-xl border border-slate-100 p-3 transition hover:border-slate-200 hover:bg-slate-50">
      <div className="flex items-center justify-between">
        <span className={cx("text-xl font-semibold tabular-nums", warn ? "text-amber-600" : "text-slate-900")}>{value}</span>
        <Icon className={cx("h-4 w-4", warn ? "text-amber-500" : "text-slate-400")} />
      </div>
      <p className="mt-1 truncate text-xs font-medium text-slate-700">{label}</p>
      <p className="truncate text-[0.7rem] text-slate-500">{sub}</p>
    </Link>
  );
}
