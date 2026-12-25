import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity, AlertTriangle, ArchiveRestore, Bell, BellOff, CheckCircle2, CircleAlert, Clock, Cpu, Database, Download, Gauge,
  HardDrive, Info, Layers, Lock, Play, RefreshCw, Search, Server, ShieldCheck, Square, Timer, Trash2, Wrench, Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useI18n, useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, Field, Modal, Select, Spinner, cx } from "@/ui";
import { MoveServerPanel, Reauth } from "@/modules/system/MoveServerPanel";
import { Chart, Sparkline, type ChartPoint } from "./Chart";
import { FreshStartTab } from "./FreshStartTab";
import { RemoveDataTab } from "./RemoveDataTab";

type Health = Schemas["HealthOut"];
type Range = "1h" | "6h" | "24h" | "7d";
const TABS = ["overview", "queries", "tables", "backups", "alerts", "settings", "move", "remove", "fresh"] as const;
type Tab = (typeof TABS)[number];
const BASE = "/api/v1/system/database";
const keys = {
  health: (r: Range) => ["db-panel", "health", r] as const,
  queries: (o: string) => ["db-panel", "queries", o] as const,
  tables: ["db-panel", "tables"] as const,
  variables: ["db-panel", "variables"] as const,
  backups: ["db-panel", "backups"] as const,
  alerts: ["db-panel", "alerts"] as const,
};

// ------------------------------------------------------------------ formatting

export function useFmt() {
  const { lang } = useI18n();
  return useMemo(() => {
    const nf = (d = 0) => new Intl.NumberFormat(lang, { maximumFractionDigits: d });
    const bytes = (b: number | null | undefined) => {
      if (b == null) return "—";
      const u = ["B", "KB", "MB", "GB", "TB"];
      let i = 0;
      let v = b;
      while (Math.abs(v) >= 1024 && i < u.length - 1) { v /= 1024; i++; }
      return `${nf(v >= 100 || i === 0 ? 0 : 1).format(v)} ${u[i]}`;
    };
    const ms = (v: number | null | undefined) => (v == null ? "—" : v >= 1000 ? `${nf(1).format(v / 1000)} s` : `${nf(v < 10 ? 2 : 0).format(v)} ms`);
    const num = (v: number | null | undefined, d = 0) => (v == null ? "—" : nf(d).format(v));
    const pct = (v: number | null | undefined) => (v == null ? "—" : `${nf(1).format(v)}%`);
    const duration = (s: number) => {
      const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60);
      return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${Math.floor(s % 60)}s`;
    };
    const time = (d: string | Date) => new Date(d).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
    const dateTime = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" }) : "—");
    const ago = (d: string | null | undefined) => {
      if (!d) return "—";
      const s = (Date.now() - new Date(d).getTime()) / 1000;
      const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
      if (Math.abs(s) < 60) return rtf.format(-Math.round(s), "second");
      if (Math.abs(s) < 3600) return rtf.format(-Math.round(s / 60), "minute");
      if (Math.abs(s) < 86400) return rtf.format(-Math.round(s / 3600), "hour");
      return rtf.format(-Math.round(s / 86400), "day");
    };
    return { bytes, ms, num, pct, duration, time, dateTime, ago };
  }, [lang]);
}

type Fmt = ReturnType<typeof useFmt>;

// How each metric reads, and which way is bad.
const METRICS: Record<string, { icon: ReactNode; format: (f: Fmt, v: number) => string; floorZero?: boolean; tab?: Tab }> = {
  qps: { icon: <Activity className="size-4" />, format: (f, v) => f.num(v, v < 10 ? 1 : 0) },
  avg_latency_ms: { icon: <Timer className="size-4" />, format: (f, v) => f.ms(v), tab: "queries" },
  connections: { icon: <Cpu className="size-4" />, format: (f, v) => f.num(v) },
  running: { icon: <Zap className="size-4" />, format: (f, v) => f.num(v), tab: "queries" },
  slow_per_min: { icon: <Clock className="size-4" />, format: (f, v) => f.num(v, 1), tab: "queries" },
  buffer_hit_pct: { icon: <Gauge className="size-4" />, format: (f, v) => f.pct(v), floorZero: false },
  lock_waits: { icon: <Lock className="size-4" />, format: (f, v) => f.num(v, 1), tab: "queries" },
  rows_read_ps: { icon: <Layers className="size-4" />, format: (f, v) => f.num(v) },
  size_bytes: { icon: <HardDrive className="size-4" />, format: (f, v) => f.bytes(v), floorZero: false, tab: "tables" },
};

const LEVEL_TONE: Record<string, string> = {
  critical: "bg-red-50 text-red-700 ring-red-200",
  warning: "bg-amber-50 text-amber-800 ring-amber-200",
  info: "bg-sky-50 text-sky-700 ring-sky-200",
  ok: "bg-emerald-50 text-emerald-700 ring-emerald-200",
};

function LevelIcon({ level, className }: { level: string; className?: string }) {
  if (level === "critical") return <CircleAlert className={cx("text-red-600", className)} />;
  if (level === "warning") return <AlertTriangle className={cx("text-amber-600", className)} />;
  if (level === "info") return <Info className={cx("text-sky-600", className)} />;
  return <CheckCircle2 className={cx("text-emerald-600", className)} />;
}

// ------------------------------------------------------------------ page

export function DatabasePage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "overview";
  const go = (x: Tab) => setParams({ tab: x }, { replace: true });
  const health = useQuery({ queryKey: keys.health("1h"), queryFn: () => call(api.GET(`${BASE}/health`, { params: { query: { range: "1h" } } })), refetchInterval: 30_000 });
  const h = health.data;
  const qc = useQueryClient();
  // While a restore runs the whole API is paused; only this endpoint answers.
  const job = useQuery({
    queryKey: ["db-job"],
    queryFn: () => call(api.GET(`${BASE}/job`)),
    refetchInterval: (q) => (q.state.data?.kind === "restore" ? 2_000 : 15_000),
  });
  const restoring = job.data?.kind === "restore";
  const wasRestoring = useRef(false);
  useEffect(() => {
    if (wasRestoring.current && !restoring) void qc.invalidateQueries({ queryKey: ["db-panel"] });
    wasRestoring.current = restoring;
  }, [restoring, qc]);
  if (restoring) {
    return (
      <>
        <PageHeader title={t("db.title")} subtitle={t("dbp.subtitle")} />
        <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-amber-200 bg-amber-50 p-8 text-center">
          <Spinner className="mx-auto size-8 text-amber-600" />
          <h2 className="mt-4 text-lg font-semibold text-amber-900">{t("dbp.restore.title")}</h2>
          <p className="mt-2 text-sm text-amber-800">{t("dbp.restore.text")}</p>
        </div>
      </>
    );
  }
  return (
    <>
      <PageHeader refresh title={t("db.title")} subtitle={t("dbp.subtitle")} />
      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-slate-200">
        {TABS.map((name) => (
          <button key={name} type="button" onClick={() => go(name)}
            className={cx("-mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium",
              tab === name ? "border-brand text-brand" : "border-transparent text-slate-500 hover:text-slate-800")}>
            {t(`dbp.tabs.${name}`)}
            {name === "alerts" && h && h.alerts.open > 0 && (
              <span className={cx("rounded-full px-1.5 text-[11px] font-semibold text-white", h.alerts.critical ? "bg-red-600" : "bg-amber-500")}>{h.alerts.open}</span>
            )}
          </button>
        ))}
      </div>
      {tab === "overview" && <Overview go={go} />}
      {tab === "queries" && <QueriesTab />}
      {tab === "tables" && <TablesTab />}
      {tab === "backups" && <BackupsTab />}
      {tab === "alerts" && <AlertsTab />}
      {tab === "settings" && <SettingsTab />}
      {tab === "move" && <MoveServerPanel />}
      {tab === "remove" && <RemoveDataTab goBackups={() => go("backups")} />}
      {tab === "fresh" && <FreshStartTab goBackups={() => go("backups")} />}
    </>
  );
}

// ------------------------------------------------------------------ overview

function Overview({ go }: { go: (t: Tab) => void }) {
  const t = useT();
  const f = useFmt();
  const [range, setRange] = useState<Range>("6h");
  const qc = useQueryClient();
  const health = useQuery({
    queryKey: keys.health(range),
    queryFn: () => call(api.GET(`${BASE}/health`, { params: { query: { range } } })),
    refetchInterval: 30_000,
  });
  if (health.isPending) return <Spinner />;
  if (health.error) return <Alert>{health.error.message}</Alert>;
  const h = health.data;
  const series = Object.fromEntries(h.series.map((s) => [s.metric, s]));
  const checkFor = (m: string) => h.checks.find((c) => c.key === m || (m === "connections" && c.key === "connections_pct"));
  const timeFormat = range === "7d" ? (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", hour: "2-digit" }) : (d: Date) => f.time(d);
  const tiles: { metric: string; value: string; sub?: string }[] = [
    { metric: "qps", value: f.num(h.now.qps, 1), sub: t("dbp.units.perSecond") },
    { metric: "avg_latency_ms", value: f.ms(h.now.avg_latency_ms), sub: t("dbp.units.perQuery") },
    { metric: "connections", value: `${h.now.connections}`, sub: t("dbp.units.ofMax", { max: h.now.max_connections }) },
    { metric: "buffer_hit_pct", value: f.pct(h.now.buffer_hit_pct), sub: t("dbp.units.fromMemory") },
    { metric: "slow_per_min", value: f.num(h.now.slow_per_min, 1), sub: t("dbp.units.perMinute") },
    { metric: "size_bytes", value: f.bytes(h.now.size_bytes), sub: h.growth_bytes_per_day != null ? t("dbp.units.growth", { size: f.bytes(h.growth_bytes_per_day) }) : t("dbp.units.onDisk") },
  ];
  const s = h.server;
  const total = s.data_bytes + s.index_bytes + s.free_bytes || 1;
  const mixTotal = Object.values(s.mix).reduce((a, b) => a + b, 0) || 1;

  return (
    <div className="space-y-6">
      {/* Health at a glance */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,340px)_1fr]">
        <ScoreCard h={h} onRefresh={() => qc.invalidateQueries({ queryKey: ["db-panel"] })} busy={health.isFetching} />
        <Card title={t("dbp.overview.attention")}>
          {h.checks.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-emerald-50 px-4 py-4 text-sm text-emerald-800">
              <ShieldCheck className="size-5" />{t("dbp.overview.allGood")}
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {h.checks.map((c) => (
                <li key={c.key} className="flex items-start gap-3 py-2.5">
                  <LevelIcon level={c.level} className="mt-0.5 size-4 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-slate-900">{t(`dbp.checks.${c.key}.title`)}</div>
                    <div className="text-xs text-slate-500">
                      {t(`dbp.checks.${c.key}.text`, { value: fmtRule(f, c.key, c.value), limit: fmtRule(f, c.key, c.threshold ?? null), count: c.value ?? 0 })}
                      {c.items.length > 0 && <span className="ml-1 font-mono text-[11px] text-slate-400">{c.items.slice(0, 4).join(", ")}{c.items.length > 4 ? "…" : ""}</span>}
                    </div>
                  </div>
                  {CHECK_TAB[c.key] && (
                    <button type="button" onClick={() => go(CHECK_TAB[c.key]!)} className="shrink-0 text-xs font-medium text-brand hover:underline">{t("dbp.overview.look")}</button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Live numbers */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        {tiles.map((x) => {
          const sr = series[x.metric];
          const c = checkFor(x.metric);
          const m = METRICS[x.metric]!;
          return (
            <button key={x.metric} type="button" onClick={() => m.tab && go(m.tab)}
              className={cx("rounded-2xl border bg-white p-4 text-left shadow-card transition hover:border-slate-300",
                c?.level === "critical" ? "border-red-300 ring-2 ring-red-100" : c?.level === "warning" ? "border-amber-300 ring-2 ring-amber-100" : "border-slate-200/80")}>
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">{m.icon}{t(`dbp.metrics.${x.metric}`)}</div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold tabular-nums text-slate-900">{x.value}</span>
                {c && <LevelIcon level={c.level} className="size-4" />}
              </div>
              <div className="text-xs text-slate-400">{x.sub}</div>
              {sr && <Sparkline values={sr.points.map((p) => p.v)} flagged={sr.points.map((p) => p.flag)} className="mt-2 h-7 w-full" />}
            </button>
          );
        })}
      </div>

      {/* Graphs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">{t("dbp.overview.trends")}</h2>
          <p className="text-xs text-slate-500">{t("dbp.overview.trendsHint")}</p>
        </div>
        <div className="flex items-center gap-3">
          <Legend />
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
            {(["1h", "6h", "24h", "7d"] as Range[]).map((r) => (
              <button key={r} type="button" onClick={() => setRange(r)}
                className={cx("rounded-md px-3 py-1 text-sm font-medium", range === r ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>{t(`dbp.range.${r}`)}</button>
            ))}
          </div>
        </div>
      </div>
      {h.series[0] && h.series[0].points.length < 3 && <Alert tone="info">{h.monitor_running ? t("dbp.overview.collecting") : t("dbp.overview.notRunning")}</Alert>}
      {h.spikes.length > 0 && (
        <div className="rounded-2xl border border-red-200 bg-red-50/60 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-800"><AlertTriangle className="size-4" />{t("dbp.overview.spikes", { count: h.spikes.length })}</div>
          <ul className="divide-y divide-red-100">
            {h.spikes.slice(0, 8).map((sp, i) => {
              const m = METRICS[sp.metric]!;
              return (
                <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5 text-sm text-red-900">
                  <span className="text-red-500">{m.icon}</span>
                  <span className="w-56 font-medium">{t(`dbp.metrics.${sp.metric}`)}</span>
                  <span className="text-red-700">{t(sp.kind === "threshold" ? "dbp.overview.overLimit" : "dbp.overview.unusual", { peak: m.format(f, sp.peak), normal: m.format(f, sp.baseline) })}</span>
                  <span className="ml-auto whitespace-nowrap text-xs text-red-600">{f.time(sp.start)}{sp.end !== sp.start ? `–${f.time(sp.end)}` : ""}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        {h.series.map((sr) => {
          const m = METRICS[sr.metric];
          if (!m) return null;
          const flagged = sr.points.some((p) => p.flag);
          return (
            <div key={sr.metric} className={cx("rounded-2xl border bg-white p-4 shadow-card", flagged ? "border-red-200" : "border-slate-200/80")}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-800"><span className="text-slate-400">{m.icon}</span>{t(`dbp.metrics.${sr.metric}`)}</div>
                <div className="flex items-center gap-3 text-xs text-slate-500">
                  {sr.baseline != null && <span>{t("dbp.overview.normal")} {m.format(f, sr.baseline)}</span>}
                  {sr.warning != null && <span className="text-amber-700">{t("dbp.overview.limit")} {m.format(f, sr.warning)}</span>}
                  {flagged && <Badge tone="red">{t("dbp.overview.fluctuation")}</Badge>}
                </div>
              </div>
              <Chart points={sr.points as ChartPoint[]} format={(v) => m.format(f, v)} warning={sr.warning} baseline={sr.baseline}
                floorZero={m.floorZero !== false} timeFormat={timeFormat} flagLabel={t("dbp.overview.unusualPoint")} />
            </div>
          );
        })}
      </div>

      {/* Storage, workload, backups */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={t("dbp.overview.storage")}>
          <div className="mb-3 flex h-3 overflow-hidden rounded-full bg-slate-100">
            <div className="bg-brand" style={{ width: `${(100 * s.data_bytes) / total}%` }} />
            <div className="bg-sky-300" style={{ width: `${(100 * s.index_bytes) / total}%` }} />
            <div className="bg-slate-300" style={{ width: `${(100 * s.free_bytes) / total}%` }} />
          </div>
          <Facts rows={[
            [<Dot c="bg-brand" key="d" />, t("dbp.overview.data"), f.bytes(s.data_bytes)],
            [<Dot c="bg-sky-300" key="i" />, t("dbp.overview.indexes"), f.bytes(s.index_bytes)],
            [<Dot c="bg-slate-300" key="f" />, t("dbp.overview.free"), f.bytes(s.free_bytes)],
            [null, t("dbp.overview.tables"), f.num(s.tables)],
            [null, t("dbp.overview.rows"), `~${f.num(s.rows)}`],
          ]} />
        </Card>
        <Card title={t("dbp.overview.workload")}>
          <div className="mb-3 flex h-3 overflow-hidden rounded-full bg-slate-100">
            {(["select", "insert", "update", "delete"] as const).map((k, i) => (
              <div key={k} className={["bg-brand", "bg-emerald-400", "bg-amber-400", "bg-rose-400"][i]} style={{ width: `${(100 * (s.mix[k] ?? 0)) / mixTotal}%` }} />
            ))}
          </div>
          <Facts rows={[
            ...(["select", "insert", "update", "delete"] as const).map((k, i) => [<Dot key={k} c={["bg-brand", "bg-emerald-400", "bg-amber-400", "bg-rose-400"][i]!} />, t(`dbp.overview.mix.${k}`), `${f.pct((100 * (s.mix[k] ?? 0)) / mixTotal)}`] as [ReactNode, string, string]),
            [null, t("dbp.overview.traffic"), `${f.bytes(s.bytes_in)} ↓ · ${f.bytes(s.bytes_out)} ↑`],
          ]} />
        </Card>
        <Card title={t("dbp.overview.protection")}>
          <Facts rows={[
            [null, t("dbp.overview.lastBackup"), h.backup.last_ok_at ? f.ago(h.backup.last_ok_at) : t("dbp.overview.never")],
            [null, t("dbp.overview.nextBackup"), h.backup.next_at ? f.dateTime(h.backup.next_at) : t("dbp.overview.notScheduled")],
            [null, t("dbp.overview.kept"), `${h.backup.count} · ${f.bytes(h.backup.total_bytes)}`],
            [null, t("dbp.overview.openAlerts"), String(h.alerts.open)],
            [null, t("dbp.overview.peakConnections"), `${s.max_used_connections} / ${s.max_connections}`],
            [null, t("dbp.overview.failedLogins"), f.num(s.aborted_connects)],
          ]} />
          <div className="mt-3 flex gap-2">
            <Button variant="secondary" onClick={() => go("backups")}>{t("dbp.overview.toBackups")}</Button>
            <Button variant="secondary" onClick={() => go("alerts")}>{t("dbp.overview.toAlerts")}</Button>
          </div>
        </Card>
      </div>
    </div>
  );
}

const CHECK_TAB: Record<string, Tab> = {
  connections_pct: "queries", running: "queries", avg_latency_ms: "queries", slow_per_min: "queries", long_query_s: "queries",
  lock_waits: "queries", buffer_hit_pct: "settings", backup_age_h: "backups", size_gb: "tables", no_primary_key: "tables",
  fragmented: "tables", full_scans: "queries", ps_off: "settings",
};

function fmtRule(f: Fmt, key: string, v: number | null | undefined): string {
  if (v == null) return "—";
  switch (key) {
    case "connections_pct": case "buffer_hit_pct": return f.pct(v);
    case "avg_latency_ms": return f.ms(v);
    case "long_query_s": return `${f.num(v)} s`;
    case "backup_age_h": return `${f.num(v, 1)} h`;
    case "size_gb": return `${f.num(v, 2)} GB`;
    default: return f.num(v, 1);
  }
}

function ScoreCard({ h, onRefresh, busy }: { h: Health; onRefresh: () => void; busy: boolean }) {
  const t = useT();
  const f = useFmt();
  const tone = h.status === "critical" ? "text-red-600" : h.status === "degraded" ? "text-amber-500" : "text-emerald-500";
  const ring = 2 * Math.PI * 42;
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
      <div className="flex items-center gap-5">
        <div className="relative size-28 shrink-0">
          <svg viewBox="0 0 100 100" className="size-28 -rotate-90">
            <circle cx="50" cy="50" r="42" className="fill-none stroke-slate-100" strokeWidth="9" />
            <circle cx="50" cy="50" r="42" className={cx("fill-none stroke-current transition-all", tone)} strokeWidth="9" strokeLinecap="round"
              strokeDasharray={`${(h.score / 100) * ring} ${ring}`} />
          </svg>
          <div className="absolute inset-0 grid place-items-center text-center">
            <div><div className="text-3xl font-semibold tabular-nums text-slate-900">{h.score}</div><div className="text-[11px] text-slate-400">/ 100</div></div>
          </div>
        </div>
        <div className="min-w-0">
          <div className={cx("text-lg font-semibold", tone)}>{t(`dbp.status.${h.status}`)}</div>
          <div className="mt-0.5 text-sm text-slate-500">{t(`dbp.status.${h.status}Text`)}</div>
          <button type="button" onClick={onRefresh} className="mt-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800">
            <RefreshCw className={cx("size-3", busy && "animate-spin")} />{t("dbp.overview.checked", { when: f.ago(h.now.taken_at) })}
          </button>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-100 pt-4 text-sm">
        <Fact icon={<Server className="size-3.5" />} label={t("dbp.overview.server")} value={h.server.hostname ?? "—"} />
        <Fact icon={<Database className="size-3.5" />} label={t("dbp.overview.version")} value={h.server.version ?? "—"} />
        <Fact icon={<Clock className="size-3.5" />} label={t("dbp.overview.uptime")} value={f.duration(h.server.uptime_s)} />
        <Fact icon={<Cpu className="size-3.5" />} label={t("dbp.overview.memory")} value={f.bytes(h.server.buffer_pool_bytes)} />
      </div>
    </div>
  );
}

function Fact({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1 text-xs text-slate-400">{icon}{label}</div>
      <div className="truncate font-medium text-slate-800" title={value}>{value}</div>
    </div>
  );
}

function Facts({ rows }: { rows: [ReactNode, string, string][] }) {
  return (
    <dl className="space-y-1.5 text-sm">
      {rows.map(([dot, k, v]) => (
        <div key={k} className="flex items-center gap-2">
          {dot ?? <span className="w-2.5" />}
          <dt className="text-slate-500">{k}</dt>
          <dd className="ml-auto font-medium tabular-nums text-slate-800">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Dot({ c }: { c: string }) {
  return <span className={cx("size-2.5 shrink-0 rounded-sm", c)} />;
}

function Legend() {
  const t = useT();
  return (
    <div className="hidden items-center gap-3 text-xs text-slate-500 md:flex">
      <span className="flex items-center gap-1"><i className="h-0.5 w-4 rounded bg-brand" />{t("dbp.legend.value")}</span>
      <span className="flex items-center gap-1"><i className="w-4 border-t border-dotted border-slate-500" />{t("dbp.legend.normal")}</span>
      <span className="flex items-center gap-1"><i className="w-4 border-t border-dashed border-amber-500" />{t("dbp.legend.limit")}</span>
      <span className="flex items-center gap-1"><i className="h-3 w-3 rounded-sm bg-red-500/15" /><i className="-ml-2 size-1.5 rounded-full bg-red-500" />{t("dbp.legend.unusual")}</span>
    </div>
  );
}

// ------------------------------------------------------------------ queries

const HINT_TONE: Record<string, "red" | "amber" | "blue" | "slate"> = { no_index: "red", reads_many: "amber", tmp_disk: "amber", slow: "red" };

function QueriesTab() {
  const t = useT();
  const f = useFmt();
  const qc = useQueryClient();
  const [order, setOrder] = useState<"total" | "avg" | "count" | "rows">("total");
  const [open, setOpen] = useState<string | null>(null);
  const [kill, setKill] = useState<{ pid: number; connection: boolean } | null>(null);
  const q = useQuery({
    queryKey: keys.queries(order),
    queryFn: () => call(api.GET(`${BASE}/queries`, { params: { query: { order } } })),
    refetchInterval: 5_000,
  });
  const reset = useMutation({ mutationFn: () => call(api.POST(`${BASE}/queries/reset`)), onSuccess: () => qc.invalidateQueries({ queryKey: ["db-panel"] }) });
  const doKill = useMutation({
    mutationFn: (b: { pid: number; connection: boolean }) => call(api.POST(`${BASE}/queries/kill`, { body: b })),
    onSuccess: () => { setKill(null); void qc.invalidateQueries({ queryKey: ["db-panel", "queries"] }); },
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const maxShare = Math.max(1, ...(d.statements ?? []).map((s) => s.share_pct));
  return (
    <div className="space-y-6">
      <Card title={t("dbp.queries.running")} actions={<span className="flex items-center gap-1.5 text-xs text-slate-400"><span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />{t("dbp.queries.live")}</span>}>
        {d.running == null ? <Alert tone="info">{t("dbp.queries.noAccess")}</Alert> : d.running.length === 0 ? (
          <p className="rounded-xl bg-slate-50 px-4 py-5 text-center text-sm text-slate-500">{t("dbp.queries.idle")}</p>
        ) : (
          <Table head={[t("dbp.queries.col.time"), t("dbp.queries.col.query"), t("dbp.queries.col.state"), t("dbp.queries.col.who"), ""]}>
            {d.running.map((r) => (
              <tr key={r.id} className={cx("align-top", r.time >= 30 && "bg-red-50/60")}>
                <td className={cx("whitespace-nowrap px-3 py-2 tabular-nums", r.time >= 30 ? "font-semibold text-red-700" : "text-slate-700")}>{f.duration(r.time)}</td>
                <td className="px-3 py-2"><code className="line-clamp-2 break-all font-mono text-xs text-slate-700">{r.info ?? r.command}</code></td>
                <td className="px-3 py-2 text-xs text-slate-500">{r.state || r.command}</td>
                <td className="px-3 py-2 text-xs text-slate-500">{r.user}<div className="text-slate-400">#{r.id}</div></td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <button type="button" onClick={() => setKill({ pid: r.id, connection: false })} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"><Square className="size-3" />{t("dbp.queries.stop")}</button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card title={t("dbp.queries.locks")}>
        {d.lock_waits == null ? <Alert tone="info">{t("dbp.queries.noAccess")}</Alert> : d.lock_waits.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="size-4" />{t("dbp.queries.noLocks")}</p>
        ) : (
          <Table head={[t("dbp.queries.col.waiting"), t("dbp.queries.col.table"), t("dbp.queries.col.waitingQuery"), t("dbp.queries.col.blocker"), ""]}>
            {d.lock_waits.map((l, i) => (
              <tr key={i} className="align-top">
                <td className="px-3 py-2 font-semibold tabular-nums text-red-700">{l.wait_age_secs ?? 0} s</td>
                <td className="px-3 py-2 font-mono text-xs">{l.locked_table}</td>
                <td className="px-3 py-2"><code className="line-clamp-2 font-mono text-xs">{l.waiting_query}</code></td>
                <td className="px-3 py-2"><code className="line-clamp-2 font-mono text-xs">{l.blocking_query ?? t("dbp.queries.idleTx")}</code><div className="text-xs text-slate-400">#{l.blocking_pid}</div></td>
                <td className="px-3 py-2 text-right">{l.blocking_pid != null && (
                  <button type="button" onClick={() => setKill({ pid: l.blocking_pid!, connection: true })} className="rounded-md px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50">{t("dbp.queries.endBlocker")}</button>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card title={t("dbp.queries.top")} actions={
        <div className="flex items-center gap-2">
          <select value={order} onChange={(e) => setOrder(e.target.value as typeof order)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm">
            {(["total", "avg", "count", "rows"] as const).map((o) => <option key={o} value={o}>{t(`dbp.queries.order.${o}`)}</option>)}
          </select>
          <Button variant="secondary" busy={reset.isPending} onClick={() => reset.mutate()}>{t("dbp.queries.reset")}</Button>
        </div>
      }>
        <p className="mb-3 text-sm text-slate-500">{t("dbp.queries.topHint")}</p>
        {d.statements == null ? <Alert tone="info">{t("dbp.queries.noPs")}</Alert> : d.statements.length === 0 ? (
          <p className="text-sm text-slate-500">{t("dbp.queries.none")}</p>
        ) : (
          <Table head={[t("dbp.queries.col.share"), t("dbp.queries.col.query"), t("dbp.queries.col.calls"), t("dbp.queries.col.avg"), t("dbp.queries.col.max"), t("dbp.queries.col.rows")]}>
            {d.statements.map((s) => (
              <tr key={s.digest} className={cx("cursor-pointer align-top hover:bg-slate-50", s.hints.includes("slow") && "bg-red-50/40")} onClick={() => setOpen(open === s.digest ? null : s.digest)}>
                <td className="w-28 px-3 py-2">
                  <div className="text-xs font-semibold tabular-nums text-slate-800">{f.pct(s.share_pct)}</div>
                  <div className="mt-1 h-1.5 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-brand" style={{ width: `${(100 * s.share_pct) / maxShare}%` }} /></div>
                </td>
                <td className="px-3 py-2">
                  <code className={cx("block break-all font-mono text-xs text-slate-700", open !== s.digest && "line-clamp-2")}>{s.text}</code>
                  {s.hints.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">{s.hints.map((hn) => <Badge key={hn} tone={HINT_TONE[hn] ?? "slate"}>{t(`dbp.hints.${hn}`)}</Badge>)}</div>
                  )}
                  {open === s.digest && (
                    <div className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
                      {s.hints.map((hn) => <p key={hn}><b>{t(`dbp.hints.${hn}`)}:</b> {t(`dbp.hintsFix.${hn}`)}</p>)}
                      <p>{t("dbp.queries.seen", { first: f.dateTime(s.first_seen), last: f.ago(s.last_seen) })} · {t("dbp.queries.total", { time: f.ms(s.total_ms) })}{s.errors ? ` · ${t("dbp.queries.errors", { count: s.errors })}` : ""}</p>
                    </div>
                  )}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{f.num(s.count)}</td>
                <td className={cx("px-3 py-2 text-right tabular-nums", s.avg_ms > 500 ? "font-semibold text-red-700" : s.avg_ms > 50 ? "text-amber-700" : "")}>{f.ms(s.avg_ms)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-500">{f.ms(s.max_ms)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right text-xs tabular-nums text-slate-500">{f.num(s.rows_examined)} → {f.num(s.rows_sent)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {kill && (
        <Modal title={kill.connection ? t("dbp.queries.endTitle") : t("dbp.queries.stopTitle")} onClose={() => setKill(null)}>
          <p className="text-sm text-slate-600">{kill.connection ? t("dbp.queries.endText", { pid: kill.pid }) : t("dbp.queries.stopText", { pid: kill.pid })}</p>
          {doKill.error && <div className="mt-3"><Alert>{doKill.error.message}</Alert></div>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setKill(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" busy={doKill.isPending} onClick={() => doKill.mutate(kill)}>{kill.connection ? t("dbp.queries.endBlocker") : t("dbp.queries.stop")}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-slate-200 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          {head.map((h, i) => <th key={i} className={cx("px-3 py-2", i > 1 && "text-right", i === head.length - 1 && !h && "w-0")}>{h}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ tables

function TablesTab() {
  const t = useT();
  const f = useFmt();
  const qc = useQueryClient();
  const [find, setFind] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const [result, setResult] = useState<Schemas["TableActionOut"] | null>(null);
  const tables = useQuery({ queryKey: keys.tables, queryFn: () => call(api.GET(`${BASE}/tables`)) });
  const act = useMutation({
    mutationFn: ({ name, action }: { name: string; action: "analyze" | "optimize" | "check" }) =>
      call(api.POST(`${BASE}/tables/{name}/{action}`, { params: { path: { name, action } } })),
    onSuccess: (r) => { setResult(r); setConfirm(null); void qc.invalidateQueries({ queryKey: keys.tables }); },
  });
  if (tables.isPending) return <Spinner />;
  if (tables.error) return <Alert>{tables.error.message}</Alert>;
  const all = tables.data;
  const list = all.filter((x) => x.name.toLowerCase().includes(find.toLowerCase()));
  const biggest = Math.max(1, ...all.map((x) => (x.data_bytes ?? 0) + (x.index_bytes ?? 0)));
  const sum = (k: "data_bytes" | "index_bytes" | "free_bytes") => all.reduce((a, x) => a + (x[k] ?? 0), 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label={t("dbp.tables.count")} value={f.num(all.length)} />
        <Stat label={t("dbp.overview.data")} value={f.bytes(sum("data_bytes"))} />
        <Stat label={t("dbp.overview.indexes")} value={f.bytes(sum("index_bytes"))} />
        <Stat label={t("dbp.tables.reclaimable")} value={f.bytes(sum("free_bytes"))} />
      </div>
      {result && (
        <Alert tone="success">{t("dbp.tables.done", { action: t(`dbp.tables.actions.${result.action}`), table: result.table })} {result.messages.join(" · ")}</Alert>
      )}
      {act.error && <Alert>{act.error.message}</Alert>}
      <Card>
        <div className="relative mb-3 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("dbp.tables.find")}
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </div>
        <Table head={[t("dbp.tables.col.table"), t("dbp.tables.col.size"), t("dbp.tables.col.rows"), t("dbp.tables.col.indexes"), t("dbp.tables.col.free"), t("dbp.tables.col.scans"), ""]}>
          {list.map((x) => {
            const size = (x.data_bytes ?? 0) + (x.index_bytes ?? 0);
            return (
              <tr key={x.name} className="align-top">
                <td className="px-3 py-2">
                  <div className="font-mono text-[13px] font-medium text-slate-800">{x.name}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {!x.has_pk && <Badge tone="amber">{t("dbp.tables.noPk")}</Badge>}
                    {x.unused_indexes.length > 0 && <span title={x.unused_indexes.join(", ")}><Badge tone="slate">{t("dbp.tables.unused", { count: x.unused_indexes.length })}</Badge></span>}
                    <span className="text-[11px] text-slate-400">{x.engine}{x.update_time ? ` · ${t("dbp.tables.updated", { when: f.ago(x.update_time) })}` : ""}</span>
                  </div>
                </td>
                <td className="w-48 px-3 py-2 text-right">
                  <div className="tabular-nums">{f.bytes(size)}</div>
                  <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div className="bg-brand" style={{ width: `${(100 * (x.data_bytes ?? 0)) / biggest}%` }} />
                    <div className="bg-sky-300" style={{ width: `${(100 * (x.index_bytes ?? 0)) / biggest}%` }} />
                  </div>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">~{f.num(x.est_rows)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{x.indexes}</td>
                <td className={cx("px-3 py-2 text-right tabular-nums", x.frag_pct > 20 && (x.free_bytes ?? 0) > 64 * 1024 * 1024 ? "font-semibold text-amber-700" : "text-slate-500")}>{f.bytes(x.free_bytes)}<div className="text-[11px]">{f.pct(x.frag_pct)}</div></td>
                <td className={cx("px-3 py-2 text-right tabular-nums", x.full_scan_rows > 100_000 ? "text-amber-700" : "text-slate-500")}>{f.num(x.full_scan_rows)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <button type="button" disabled={act.isPending} onClick={() => act.mutate({ name: x.name, action: "analyze" })} className="rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">{t("dbp.tables.actions.analyze")}</button>
                  <button type="button" disabled={act.isPending} onClick={() => act.mutate({ name: x.name, action: "check" })} className="rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">{t("dbp.tables.actions.check")}</button>
                  <button type="button" onClick={() => setConfirm(x.name)} className="rounded-md px-2 py-1 text-xs font-medium text-brand hover:bg-brand/5">{t("dbp.tables.actions.optimize")}</button>
                </td>
              </tr>
            );
          })}
        </Table>
        <p className="mt-3 text-xs text-slate-500">{t("dbp.tables.legend")}</p>
      </Card>
      {confirm && (
        <Modal title={t("dbp.tables.optimizeTitle", { table: confirm })} onClose={() => setConfirm(null)}>
          <p className="text-sm text-slate-600">{t("dbp.tables.optimizeText")}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
            <Button busy={act.isPending} onClick={() => act.mutate({ name: confirm, action: "optimize" })}>{t("dbp.tables.actions.optimize")}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-card">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={cx("mt-0.5 text-xl font-semibold tabular-nums text-slate-900", tone)}>{value}</div>
    </div>
  );
}

// ------------------------------------------------------------------ backups

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

function BackupsTab() {
  const t = useT();
  const f = useFmt();
  const { lang } = useI18n();
  const qc = useQueryClient();
  const b = useQuery({ queryKey: keys.backups, queryFn: () => call(api.GET(`${BASE}/backups`)), refetchInterval: (q) => (q.state.data?.job ? 2_000 : 30_000) });
  const [restore, setRestore] = useState<Schemas["BackupOut"] | null>(null);
  const [del, setDel] = useState<Schemas["BackupOut"] | null>(null);
  const run = useMutation({ mutationFn: () => call(api.POST(`${BASE}/backups`, { params: { query: { wait: false } } })), onSuccess: () => qc.invalidateQueries({ queryKey: ["db-panel"] }) });
  const remove = useMutation({
    mutationFn: (id: string) => call(api.DELETE(`${BASE}/backups/{backup_id}`, { params: { path: { backup_id: id } } })),
    onSuccess: () => { setDel(null); void qc.invalidateQueries({ queryKey: ["db-panel"] }); },
  });
  const doRestore = useMutation({
    mutationFn: (body: { password: string; code: string | null; confirm: true }) =>
      call(api.POST(`${BASE}/backups/{backup_id}/restore`, { params: { path: { backup_id: restore!.id } }, body })),
    onSuccess: () => { setRestore(null); void qc.invalidateQueries({ queryKey: ["db-job"] }); },
  });
  if (b.isPending) return <Spinner />;
  if (b.error) return <Alert>{b.error.message}</Alert>;
  const d = b.data;
  const ok = d.items.filter((x) => x.status === "ok");
  const weekday = (i: number) => new Date(2024, 0, 1 + i).toLocaleDateString(lang, { weekday: "long" }); // 2024-01-01 is a Monday
  return (
    <div className="space-y-6">
      {!d.tools_ok && <Alert>{t("dbp.backups.noTools")}</Alert>}
      <div className="grid items-start gap-4 lg:grid-cols-[1fr_minmax(0,420px)]">
        <Card title={t("dbp.backups.now")}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={t("dbp.overview.lastBackup")} value={ok[0] ? f.ago(ok[0].finished_at) : t("dbp.overview.never")} />
            <Stat label={t("dbp.overview.nextBackup")} value={d.next_at ? f.dateTime(d.next_at) : t("dbp.overview.notScheduled")} />
            <Stat label={t("dbp.backups.freeDisk")} value={f.bytes(d.free_disk_bytes)} />
          </div>
          {d.job ? (
            <div className="mt-4 flex items-center gap-3 rounded-xl bg-brand/5 px-4 py-3 text-sm text-brand">
              <Spinner className="size-4" />
              {t(d.job.kind === "restore" ? "dbp.backups.restoring" : "dbp.backups.running", { size: f.bytes(d.job.progress_bytes) })}
            </div>
          ) : (
            <div className="mt-4 flex items-center gap-3">
              <Button busy={run.isPending} disabled={!d.tools_ok} onClick={() => run.mutate()}><Play className="mr-1 size-4" />{t("dbp.backups.run")}</Button>
              <span className="text-xs text-slate-500">{t("dbp.backups.where", { dir: d.directory })}</span>
            </div>
          )}
          {run.error && <div className="mt-3"><Alert>{run.error.message}</Alert></div>}
        </Card>
        <ScheduleCard d={d} weekday={weekday} />
      </div>

      <Card title={t("dbp.backups.list")}>
        {d.items.length === 0 ? <p className="text-sm text-slate-500">{t("dbp.backups.empty")}</p> : (
          <Table head={[t("dbp.backups.col.when"), t("dbp.backups.col.kind"), t("dbp.backups.col.size"), t("dbp.backups.col.status"), ""]}>
            {d.items.map((x) => (
              <tr key={x.id} className="align-top">
                <td className="px-3 py-2">
                  <div className="font-medium text-slate-800">{f.dateTime(x.started_at)}</div>
                  <div className="text-xs text-slate-400">{x.note ?? x.created_by ?? t("dbp.backups.bySchedule")}</div>
                </td>
                <td className="px-3 py-2"><Badge tone={x.trigger === "scheduled" ? "blue" : x.trigger === "restore" ? "amber" : "slate"}>{t(`dbp.backups.trigger.${x.trigger}`)}</Badge></td>
                <td className="px-3 py-2 text-right tabular-nums">{f.bytes(x.size_bytes)}<div className="text-xs text-slate-400">{x.tables != null ? t("dbp.backups.tables", { count: x.tables }) : ""}</div></td>
                <td className="px-3 py-2 text-right">
                  {x.status === "ok" ? <Badge tone="green">{t("dbp.backups.status.ok")}</Badge> : x.status === "running" ? <Badge tone="blue">{t("dbp.backups.status.running")}</Badge> : (
                    <span title={x.error ?? ""}><Badge tone="red">{t("dbp.backups.status.failed")}</Badge></span>
                  )}
                  {x.status === "ok" && !x.file_present && <div className="mt-1 text-xs text-amber-700">{t("dbp.backups.fileGone")}</div>}
                  {x.status === "failed" && x.error && <div className="mt-1 max-w-xs text-xs text-red-700">{x.error.slice(0, 160)}</div>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  {x.file_present && (
                    <>
                      <a href={`${BASE}/backups/${x.id}/download`} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"><Download className="size-3.5" />{t("dbp.backups.download")}</a>
                      <button type="button" disabled={!!d.job} onClick={() => setRestore(x)} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-40"><ArchiveRestore className="size-3.5" />{t("dbp.backups.restore")}</button>
                    </>
                  )}
                  {x.status !== "running" && (
                    <button type="button" onClick={() => setDel(x)} aria-label={t("common.remove")} className="rounded-md p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-3.5" /></button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {restore && (
        <Modal title={t("dbp.backups.restoreTitle", { when: f.dateTime(restore.started_at) })} onClose={() => setRestore(null)} wide>
          <Alert tone="info">{t("dbp.backups.restoreText")}</Alert>
          <Reauth label={t("dbp.backups.restoreGo")} warning={t("dbp.backups.restoreAgree")} busy={doRestore.isPending} error={doRestore.error} onSubmit={(body) => doRestore.mutate(body)} />
        </Modal>
      )}
      {del && (
        <Modal title={t("dbp.backups.deleteTitle")} onClose={() => setDel(null)}>
          <p className="text-sm text-slate-600">{t("dbp.backups.deleteText", { when: f.dateTime(del.started_at) })}</p>
          {remove.error && <div className="mt-3"><Alert>{remove.error.message}</Alert></div>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDel(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate(del.id)}>{t("common.remove")}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ScheduleCard({ d, weekday }: { d: Schemas["BackupsOut"]; weekday: (i: number) => string }) {
  const t = useT();
  const qc = useQueryClient();
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [s, setS] = useState(() => ({ ...d.schedule, timezone: d.schedule.enabled ? d.schedule.timezone : browserTz || d.schedule.timezone }));
  const set = <K extends keyof typeof s>(k: K, v: (typeof s)[K]) => setS((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => call(api.PUT(`${BASE}/backups/schedule`, { body: s })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["db-panel"] }),
  });
  const zones = useMemo(() => {
    let list: string[] = [];
    try { list = (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { list = []; }
    return [...new Set([s.timezone, "UTC", ...list])];
  }, [s.timezone]);
  return (
    <Card title={t("dbp.backups.schedule")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Check label={t("dbp.backups.auto")} hint={t("dbp.backups.autoHint")} checked={s.enabled} onChange={(v) => set("enabled", v)} />
        <div className={cx("grid grid-cols-2 gap-3", !s.enabled && "pointer-events-none opacity-50")}>
          <Select label={t("dbp.backups.every")} value={s.every} onChange={(e) => set("every", e.target.value as typeof s.every)}
            options={(["6h", "12h", "daily", "weekly"] as const).map((v) => ({ value: v, label: t(`dbp.backups.everyOpt.${v}`) }))} />
          {s.every === "weekly" ? (
            <Select label={t("dbp.backups.day")} value={String(s.weekday)} onChange={(e) => set("weekday", Number(e.target.value))}
              options={WEEKDAYS.map((i) => ({ value: String(i), label: weekday(i) }))} />
          ) : <span />}
          <Field label={s.every === "6h" || s.every === "12h" ? t("dbp.backups.startAt") : t("dbp.backups.at")} type="time" value={s.time} onChange={(e) => set("time", e.target.value)} />
          <Select label={t("dbp.backups.zone")} value={s.timezone} onChange={(e) => set("timezone", e.target.value)} options={zones.map((z) => ({ value: z, label: z }))} />
          <Field label={t("dbp.backups.keepDays")} type="number" min={1} value={String(s.keep_days)} onChange={(e) => set("keep_days", Number(e.target.value))} />
          <Field label={t("dbp.backups.keepCount")} type="number" min={1} value={String(s.keep_count)} onChange={(e) => set("keep_count", Number(e.target.value))} />
        </div>
        <p className="text-xs text-slate-500">{t("dbp.backups.keepHint")}</p>
        {save.error && <Alert>{save.error.message}</Alert>}
        {save.isSuccess && !save.isPending && <Alert tone="success">{t("dbp.saved")}</Alert>}
        <div className="flex justify-end"><Button type="submit" busy={save.isPending}>{t("common.save")}</Button></div>
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ alerts

function AlertsTab() {
  const t = useT();
  const f = useFmt();
  const qc = useQueryClient();
  const a = useQuery({ queryKey: keys.alerts, queryFn: () => call(api.GET(`${BASE}/alerts`)), refetchInterval: 30_000 });
  const [draft, setDraft] = useState<Record<string, { enabled: boolean; warning: string; critical: string }> | null>(null);
  const [email, setEmail] = useState<boolean | null>(null);
  const save = useMutation({
    mutationFn: () => call(api.PUT(`${BASE}/alerts/rules`, {
      body: {
        email: email ?? a.data!.email,
        rules: Object.fromEntries(Object.entries(draft ?? {}).map(([k, v]) => [k, { enabled: v.enabled, warning: Number(v.warning), critical: Number(v.critical) }])),
      },
    })),
    onSuccess: (r) => { qc.setQueryData(keys.alerts, r); setDraft(null); setEmail(null); void qc.invalidateQueries({ queryKey: ["db-panel", "health"] }); },
  });
  const ack = useMutation({
    mutationFn: (id: string) => call(api.POST(`${BASE}/alerts/{alert_id}/ack`, { params: { path: { alert_id: id } } })),
    onSuccess: (r) => qc.setQueryData(keys.alerts, r),
  });
  if (a.isPending) return <Spinner />;
  if (a.error) return <Alert>{a.error.message}</Alert>;
  const d = a.data;
  const rows = draft ?? Object.fromEntries(d.rules.map((r) => [r.key, { enabled: r.enabled, warning: String(r.warning), critical: String(r.critical) }]));
  const edit = (k: string, patch: Partial<{ enabled: boolean; warning: string; critical: string }>) => setDraft({ ...rows, [k]: { ...rows[k]!, ...patch } });
  const openAlerts = d.items.filter((x) => !x.resolved_at);
  const past = d.items.filter((x) => x.resolved_at);
  return (
    <div className="space-y-6">
      <Card title={t("dbp.alerts.open")}>
        {openAlerts.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="size-4" />{t("dbp.alerts.noneOpen")}</p>
        ) : (
          <ul className="space-y-2">
            {openAlerts.map((x) => (
              <li key={x.id} className={cx("flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 ring-1", LEVEL_TONE[x.severity])}>
                <LevelIcon level={x.severity} className="size-5" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{t(`dbp.rules.${x.rule}`)}: {fmtRule(f, x.rule, x.value)} <span className="font-normal opacity-75">({t("dbp.alerts.limit")} {fmtRule(f, x.rule, x.threshold)})</span></div>
                  <div className="text-xs opacity-80">{t("dbp.alerts.since", { when: f.ago(x.opened_at) })} · {t("dbp.alerts.worst", { value: fmtRule(f, x.rule, x.peak) })}{x.notified ? ` · ${t("dbp.alerts.emailed")}` : ""}</div>
                </div>
                {x.acknowledged_at ? <span className="text-xs opacity-75">{t("dbp.alerts.acked", { who: x.acknowledged_by ?? "" })}</span> : (
                  <Button variant="secondary" busy={ack.isPending} onClick={() => ack.mutate(x.id)}>{t("dbp.alerts.ack")}</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={t("dbp.alerts.rulesTitle")}>
        <p className="mb-3 text-sm text-slate-500">{t("dbp.alerts.rulesHint")}</p>
        <Table head={[t("dbp.alerts.col.rule"), t("dbp.alerts.col.now"), t("dbp.alerts.col.warning"), t("dbp.alerts.col.critical")]}>
          {d.rules.map((r) => {
            const row = rows[r.key]!;
            return (
              <tr key={r.key} className={cx(!row.enabled && "opacity-60")}>
                <td className="px-3 py-2">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={row.enabled} onChange={(e) => edit(r.key, { enabled: e.target.checked })} className="size-4 rounded border-slate-300 text-brand" />
                    <span className="font-medium text-slate-800">{t(`dbp.rules.${r.key}`)}</span>
                  </label>
                  <div className="ml-6 text-xs text-slate-400">{t(r.dir === "down" ? "dbp.alerts.lowIsBad" : "dbp.alerts.highIsBad")}</div>
                </td>
                <td className="px-3 py-2 text-right">
                  <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 tabular-nums", LEVEL_TONE[r.level ?? "ok"])}>{fmtRule(f, r.key, r.current)}</span>
                </td>
                <td className="w-32 px-3 py-2"><input inputMode="decimal" value={row.warning} onChange={(e) => edit(r.key, { warning: e.target.value })} className="w-full rounded-lg border border-amber-300 bg-amber-50/40 px-2 py-1 text-right text-sm tabular-nums" /></td>
                <td className="w-32 px-3 py-2"><input inputMode="decimal" value={row.critical} onChange={(e) => edit(r.key, { critical: e.target.value })} className="w-full rounded-lg border border-red-300 bg-red-50/40 px-2 py-1 text-right text-sm tabular-nums" /></td>
              </tr>
            );
          })}
        </Table>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={email ?? d.email} onChange={(e) => setEmail(e.target.checked)} className="size-4 rounded border-slate-300 text-brand" />
            {(email ?? d.email) ? <Bell className="size-4 text-brand" /> : <BellOff className="size-4 text-slate-400" />}
            {t("dbp.alerts.email")}
          </label>
          <div className="flex items-center gap-2">
            {save.error && <span className="text-sm text-red-700">{save.error.message}</span>}
            <Button busy={save.isPending} disabled={draft == null && email == null} onClick={() => save.mutate()}>{t("common.save")}</Button>
          </div>
        </div>
      </Card>

      <Card title={t("dbp.alerts.history")}>
        {past.length === 0 ? <p className="text-sm text-slate-500">{t("dbp.alerts.noHistory")}</p> : (
          <Table head={[t("dbp.alerts.col.rule"), t("dbp.alerts.col.when"), t("dbp.alerts.col.lasted"), t("dbp.alerts.col.worst")]}>
            {past.map((x) => (
              <tr key={x.id}>
                <td className="px-3 py-2"><span className="inline-flex items-center gap-2"><LevelIcon level={x.severity} className="size-4" />{t(`dbp.rules.${x.rule}`)}</span></td>
                <td className="px-3 py-2 text-right text-slate-600">{f.dateTime(x.opened_at)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-600">{f.duration((new Date(x.resolved_at!).getTime() - new Date(x.opened_at).getTime()) / 1000)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmtRule(f, x.rule, x.peak)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ server settings

const BYTE_VARS = new Set(["innodb_buffer_pool_size", "tmp_table_size", "max_heap_table_size", "sort_buffer_size", "max_allowed_packet", "innodb_redo_log_capacity"]);

function SettingsTab() {
  const t = useT();
  const f = useFmt();
  const qc = useQueryClient();
  const v = useQuery({ queryKey: keys.variables, queryFn: () => call(api.GET(`${BASE}/variables`)) });
  const [edit, setEdit] = useState<{ name: string; value: string } | null>(null);
  const save = useMutation({
    mutationFn: (x: { name: string; value: string }) => call(api.PUT(`${BASE}/variables/{name}`, { params: { path: { name: x.name } }, body: { value: x.value } })),
    onSuccess: (r) => { qc.setQueryData(keys.variables, r); setEdit(null); },
  });
  if (v.isPending) return <Spinner />;
  if (v.error) return <Alert>{v.error.message}</Alert>;
  const groups = [...new Set(v.data.map((x) => x.group))];
  const show = (name: string, value: string | null | undefined) => (value != null && BYTE_VARS.has(name) && /^\d+$/.test(value) ? f.bytes(Number(value)) : value || "—");
  return (
    <div className="space-y-4">
      <Alert tone="info">{t("dbp.settings.note")}</Alert>
      <div className="grid gap-4 lg:grid-cols-2">
        {groups.map((g) => (
          <Card key={g} title={t(`dbp.settings.groups.${g}`)}>
            <ul className="divide-y divide-slate-100">
              {v.data.filter((x) => x.group === g).map((x) => (
                <li key={x.name} className="py-2.5">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-slate-800">{t(`dbp.settings.vars.${x.name}`)}</div>
                      <div className="font-mono text-[11px] text-slate-400">{x.name}</div>
                    </div>
                    {edit?.name === x.name ? (
                      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
                        {x.name === "slow_query_log" || x.name === "log_queries_not_using_indexes" ? (
                          <select value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} className="rounded-lg border border-slate-300 px-2 py-1 text-sm">
                            <option value="ON">ON</option><option value="OFF">OFF</option>
                          </select>
                        ) : (
                          <input autoFocus value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} className="w-36 rounded-lg border border-slate-300 px-2 py-1 text-right font-mono text-sm" />
                        )}
                        <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>
                        <button type="button" onClick={() => setEdit(null)} className="text-xs text-slate-500">{t("common.cancel")}</button>
                      </form>
                    ) : (
                      <>
                        <span className="max-w-[14rem] truncate text-right font-mono text-sm text-slate-700" title={x.value ?? ""}>{show(x.name, x.value)}</span>
                        {x.editable && <button type="button" onClick={() => setEdit({ name: x.name, value: x.value ?? "" })} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={t("common.edit")}><Wrench className="size-3.5" /></button>}
                      </>
                    )}
                  </div>
                  {x.advice && (
                    <div className={cx("mt-1.5 flex items-start gap-1.5 rounded-lg px-2 py-1 text-xs ring-1", LEVEL_TONE[x.level] ?? LEVEL_TONE.info)}>
                      <LevelIcon level={x.level} className="mt-px size-3.5 shrink-0" />{t(`dbp.settings.advice.${x.advice}`)}
                    </div>
                  )}
                  {edit?.name === x.name && save.error && <div className="mt-1 text-xs text-red-700">{save.error.message}</div>}
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  );
}

export type { Health };
