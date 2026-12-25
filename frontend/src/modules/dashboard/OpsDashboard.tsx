import { useQuery } from "@tanstack/react-query";
import {
  Activity, AlertTriangle, ArrowUpRight, BadgeCheck, Bell, Boxes, Building2, CardSim, CircleCheck, Cloud, Coins, Database, Globe2,
  HardDrive, History, Info, KeyRound, Layers, Mail, Network, Plus, Server, Signal, Truck, Upload, Users, XOctagon,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useCurrentBranding } from "@/app/queries";
import { useRefreshPage } from "@/app/RefreshButton";
import { api, call, type Me, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Spinner, cx } from "@/ui";
import { CommerceSection } from "./CommerceSection";
import { NocHero, bannerOf, type Light, type Station } from "./NocHero";
import { Columns, Dot, Kpi, Panel, Ring, Split, TONE, useFmt, type Tone } from "./widgets";

type D = Schemas["DashboardOut"];
type Ev = D["events"][number];

const STATUS_COLORS: Record<string, string> = {
  available: "#10b981", reserved: "#38bdf8", assigned: "#6366f1", active: "#0ea5e9", suspended: "#f59e0b", faulty: "#ef4444", terminated: "#94a3b8",
};
const BRAND = "var(--brand-primary)";


/** Live view of the platform for its own people: network, stock, partners and system health. */
export function OpsDashboard({ me }: { me: Me }) {
  const t = useT();
  const fmt = useFmt();
  const { data: branding } = useCurrentBranding();
  const q = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => call(api.GET("/api/v1/dashboard")),
    refetchInterval: 60_000,
  });
  // The hero's refresh fetches every card on the dashboard, not only the summary.
  const refreshPage = useRefreshPage();
  const [refreshing, setRefreshing] = useState(false);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;

  const lights = systemLights(d, t, fmt);
  const worst: Tone = lights.some((l) => l.tone === "bad") ? "bad" : lights.some((l) => l.tone === "warn") ? "warn" : "ok";
  // Each part is there only if this person has the right to it.
  const { inventory: inv, suppliers: sup, partners: par, users, api: calls, database: db, activity: log } = d;
  const available = inv?.by_status.available ?? 0;
  const live = (inv?.by_status.active ?? 0) + (inv?.by_status.assigned ?? 0);
  const errRate = calls?.requests_24h ? (100 * calls.errors_24h) / calls.requests_24h : 0;
  const can = (p: string) => me.permissions.includes(p);
  const stations: Station[] = [
    ...(sup ? [{ key: "suppliers", icon: Truck, to: "/suppliers", value: fmt.num(sup.active), label: t("dashboard.ops.station.suppliers"),
      sub: t("dashboard.ops.station.suppliersSub", { countries: sup.countries, networks: sup.networks }),
      tone: sup.active ? lightTone(lights, "suppliers") : "off" as const }] : []),
    ...(inv ? [{ key: "stock", icon: CardSim, to: "/inventory", value: fmt.compact(available), label: t("dashboard.ops.station.stock"),
      sub: t("dashboard.ops.station.stockSub", { esim: fmt.compact(inv.by_form.esim ?? 0), psim: fmt.compact(inv.by_form.psim ?? 0) }),
      tone: lightTone(lights, "stock") }] : []),
    ...(par ? [{ key: "partners", icon: Building2, to: "/network", value: fmt.num(par.active), label: t("dashboard.ops.station.partners"),
      sub: t("dashboard.ops.station.partnersSub", { onboarding: par.onboarding, live: par.live_api }),
      tone: par.active ? "ok" as const : "off" as const }] : []),
    ...(inv ? [{ key: "service", icon: Signal, to: "/inventory", value: fmt.compact(live), label: t("dashboard.ops.station.service"),
      sub: t("dashboard.ops.station.serviceSub", { activated: inv.activated_24h }),
      tone: live ? "ok" as const : "off" as const }] : []),
  ];

  return (
    <div className="space-y-5">
      <NocHero {...bannerOf(me, branding?.theme)} name={me.full_name.split(" ")[0] ?? ""} overall={worst} quick={QUICK.filter((x) => can(x.need))} updated={fmt.time(d.generated_at)}
        fetching={q.isFetching || refreshing} onRefresh={() => { setRefreshing(true); void refreshPage().finally(() => setRefreshing(false)); }}
        health={lights.filter((l) => ["db", "api", "mail"].includes(l.key))} stations={stations} />

      {/* KPIs */}
      <section className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold text-slate-800">{t("dashboard.ops.kpiTitle")}</h2>
        <span className="text-xs text-slate-400">{t("dashboard.ops.kpiNote")}</span>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        {par && <Kpi icon={Building2} hue="indigo" label={t("dashboard.ops.kpi.partners")} value={fmt.num(par.active)} to="/network"
          sub={<>{t("dashboard.ops.kpi.partnersSub", { total: par.total, onboarding: par.onboarding })}{par.new_24h > 0 && <b className="ml-1 text-emerald-700">+{par.new_24h}</b>}</>} />}
        {sup && <Kpi icon={Truck} hue="sky" label={t("dashboard.ops.kpi.suppliers")} value={fmt.num(sup.active)} to="/suppliers"
          sub={t("dashboard.ops.kpi.suppliersSub", { total: sup.total, s2p: sup.s2p })} />}
        {sup && <Kpi icon={Globe2} hue="teal" label={t("dashboard.ops.kpi.coverage")} value={fmt.num(sup.countries)} to="/suppliers/rates"
          sub={t("dashboard.ops.kpi.coverageSub", { networks: fmt.num(sup.networks) })} />}
        {inv && <Kpi icon={CardSim} hue="emerald" label={t("dashboard.ops.kpi.stock")} value={fmt.compact(available)} to="/inventory"
          sub={t("dashboard.ops.kpi.stockSub", { total: fmt.compact(inv.total), esim: fmt.compact(inv.by_form.esim ?? 0), psim: fmt.compact(inv.by_form.psim ?? 0) })} />}
        {inv && <Kpi icon={Signal} hue="violet" label={t("dashboard.ops.kpi.live")} value={fmt.compact(live)} to="/inventory"
          sub={t("dashboard.ops.kpi.liveSub", { activated: inv.activated_24h, assigned: inv.assigned_24h })} />}
        {users && <Kpi icon={Users} hue="amber" label={t("dashboard.ops.kpi.users")} value={fmt.num(users.online)} to="/users"
          sub={t("dashboard.ops.kpi.usersSub", { logins: users.logins_24h, total: users.active })} />}
      </div>
      </section>

      <CommerceSection />

      <div className="grid gap-5 xl:grid-cols-3">
        <div className="space-y-5 xl:col-span-2">
          {inv && <Panel icon={Activity} title={t("dashboard.ops.simActivity")} note={t("dashboard.ops.last14")} action={{ label: t("dashboard.ops.openInventory"), to: "/inventory" }}>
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
          </Panel>}

          <div className="grid gap-5 md:grid-cols-2">
            {calls && <Panel icon={Server} title={t("dashboard.ops.api")} note={t("dashboard.ops.last24")} action={{ label: t("dashboard.ops.keys"), to: "/api-keys" }}>
              <div className="mb-4 grid grid-cols-3 gap-2 text-center">
                <Mini label={t("dashboard.ops.requests")} value={fmt.compact(calls.requests_24h)} />
                <Mini label={t("dashboard.ops.errorRate")} value={`${errRate.toFixed(errRate && errRate < 1 ? 2 : 1)}%`} tone={calls.errors_24h ? "bad" : "ok"} />
                <Mini label={t("dashboard.ops.avgTime")} value={calls.avg_ms != null ? `${Math.round(calls.avg_ms)} ms` : "—"} />
              </div>
              <Columns stacked height={96} ariaLabel={t("dashboard.ops.api")} points={calls.hourly} label={(p) => fmt.hour(String(p.at))}
                series={[{ key: "ok", label: t("dashboard.ops.ok"), color: BRAND }, { key: "errors", label: t("dashboard.ops.failed"), color: "#ef4444" }]} />
              <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
                <KeyRound className="h-3.5 w-3.5" /> {t("dashboard.ops.keysSub", { live: calls.live_keys, sandbox: calls.sandbox_keys })}
                <span className="ml-auto">{t("dashboard.ops.lastCall", { ago: fmt.ago(calls.last_request_at) })}</span>
              </p>
            </Panel>}

            {db && <Panel icon={Database} title={t("dashboard.ops.db")} note={`MySQL ${db.version}`} action={{ label: t("dashboard.ops.open"), to: "/settings/database" }}>
              <div className="flex items-center gap-4">
                <Ring value={db.score} tone={dbTone(db.status)} />
                <div className="min-w-0">
                  <p className={cx("text-sm font-semibold", TONE[dbTone(db.status)].text)}>{t(`dashboard.ops.dbStatus.${db.status}`)}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{t("dashboard.ops.dbScore")}</p>
                  {db.open_alerts > 0 && (
                    <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700"><AlertTriangle className="h-3 w-3" /> {t("dashboard.ops.dbAlerts", { count: db.open_alerts })}</p>
                  )}
                </div>
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-2 text-xs">
                <Fact label={t("dashboard.ops.qps")} value={db.qps != null ? db.qps.toFixed(1) : "—"} />
                <Fact label={t("dashboard.ops.latency")} value={db.avg_latency_ms != null ? `${db.avg_latency_ms.toFixed(1)} ms` : "—"} />
                <Fact label={t("dashboard.ops.connections")} value={db.connections != null ? `${db.connections} / ${db.max_connections ?? "—"}` : "—"} />
                <Fact label={t("dashboard.ops.size")} value={fmt.bytes(db.size_bytes)} />
                <Fact wide label={t("dashboard.ops.backup")} value={db.last_backup_at ? fmt.ago(db.last_backup_at) : t("dashboard.ops.never")} tone={backupTone(db.last_backup_at)} />
              </dl>
            </Panel>}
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
        {sup && <Panel icon={Network} title={t("dashboard.ops.network")} action={{ label: t("dashboard.ops.rateCards"), to: "/suppliers/rates" }}>
          <div className="grid grid-cols-2 gap-2">
            <Tile icon={Truck} value={sup.active} label={t("dashboard.ops.activeSuppliers")} sub={t("dashboard.ops.drafts", { count: sup.draft })} to="/suppliers" />
            <Tile icon={Layers} value={sup.s2p} label={t("dashboard.ops.s2pProviders")} sub={t("dashboard.ops.profiles", { count: sup.profiles })} to="/s2p" />
            <Tile icon={Coins} value={sup.with_rates} label={t("dashboard.ops.withRates")} sub={t("dashboard.ops.scheduled", { count: sup.changes_scheduled })} to="/suppliers/rates" />
            <Tile icon={AlertTriangle} value={sup.rate_gaps} label={t("dashboard.ops.gaps")} sub={t("dashboard.ops.gapsSub")} to="/suppliers/rates" warn={sup.rate_gaps > 0} />
          </div>
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <Cloud className="h-3.5 w-3.5" /> {t("dashboard.ops.links")}
            {Object.keys(sup.connections).length === 0
              ? <span>{t("dashboard.ops.noLinks")}</span>
              : Object.entries(sup.connections).map(([env, n]) => <span key={env} className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">{env} · {n}</span>)}
          </p>
        </Panel>}

        {inv && <Panel icon={Boxes} title={t("dashboard.ops.stockWatch")} action={{ label: t("dashboard.ops.openInventory"), to: "/inventory" }}>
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
        </Panel>}

        {log && <Panel icon={History} title={t("dashboard.ops.activity")} action={{ label: t("dashboard.ops.auditLog"), to: "/audit" }} className="lg:col-span-2 xl:col-span-1">
          {log.length === 0 ? <p className="text-sm text-slate-500">{t("dashboard.ops.noActivity")}</p> : (
            <ol className="relative space-y-3 border-l border-slate-200 pl-4">
              {log.map((a, i) => (
                <li key={i} className="relative">
                  <span className="absolute -left-[1.3rem] top-1.5 h-2 w-2 rounded-full bg-slate-300 ring-2 ring-white" />
                  <p className="truncate text-sm text-slate-800">{humanize(a.action)}</p>
                  <p className="truncate text-xs text-slate-500">{a.actor ?? t("dashboard.ops.system")} · {fmt.ago(a.at)}</p>
                </li>
              ))}
            </ol>
          )}
        </Panel>}
      </div>
    </div>
  );
}

const QUICK: { key: string; to: string; icon: LucideIcon; need: string }[] = [
  { key: "sims", to: "/inventory", icon: Upload, need: "inventory.manage" },
  { key: "partner", to: "/network/new", icon: Plus, need: "tenants.manage" },
  { key: "supplier", to: "/suppliers/new", icon: Truck, need: "suppliers.manage" },
];

function humanize(action: string) {
  const s = action.replace(/[._]/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const lightTone = (ls: Light[], key: string): Tone => ls.find((l) => l.key === key)?.tone ?? "off";
const dbTone = (s: string): Tone => (s === "healthy" ? "ok" : s === "degraded" ? "warn" : s === "critical" ? "bad" : "off");
const backupTone = (at: string | null | undefined): Tone | undefined => {
  if (!at) return "warn";
  return Date.now() - new Date(at).getTime() > 2 * 86400_000 ? "warn" : undefined;
};

function systemLights(d: D, t: ReturnType<typeof useT>, fmt: ReturnType<typeof useFmt>): Light[] {
  const { database: db, inventory: inv, suppliers: sup, api: calls, mail } = d;
  const lights: Light[] = [];
  if (db) {
    const status = t(`dashboard.ops.dbStatus.${db.status}`);
    lights.push({ key: "db", icon: HardDrive, to: "/settings/database", tone: dbTone(db.status), text: db.score != null ? `${status} · ${db.score}` : status });
  }
  if (calls) {
    const errRate = calls.requests_24h ? calls.errors_24h / calls.requests_24h : 0;
    lights.push({ key: "api", icon: Server, to: "/api-keys",
      tone: calls.requests_24h === 0 ? "off" : errRate > 0.05 ? "bad" : calls.errors_24h ? "warn" : "ok",
      text: calls.requests_24h === 0 ? t("dashboard.ops.noTraffic") : t("dashboard.ops.calls", { count: fmt.compact(calls.requests_24h) }) });
  }
  if (sup) {
    const links = Object.values(sup.connections).reduce((a, n) => a + n, 0);
    lights.push({ key: "suppliers", icon: Cloud, to: "/suppliers", tone: links ? "ok" : "off",
      text: links ? t("dashboard.ops.linksN", { count: links }) : t("dashboard.ops.noLinks") });
  }
  if (inv) {
    const out = inv.low.filter((x) => x.state === "out").length;
    const low = inv.low.length - out;
    lights.push({ key: "stock", icon: CardSim, to: "/inventory", tone: out ? "bad" : low ? "warn" : "ok",
      text: out ? t("dashboard.ops.outN", { count: out }) : low ? t("dashboard.ops.lowN", { count: low }) : t("dashboard.ops.healthy") });
  }
  if (mail) {
    lights.push({ key: "mail", icon: Mail, to: "/settings/mail",
      tone: !mail.enabled ? "off" : mail.last_test_ok === false ? "bad" : "ok",
      text: !mail.enabled ? t("dashboard.ops.off") : mail.last_test_ok === false ? t("dashboard.ops.failing") : t("dashboard.ops.healthy") });
  }
  return lights;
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
