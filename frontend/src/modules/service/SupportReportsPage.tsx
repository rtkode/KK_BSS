import { AlertTriangle, CheckCircle2, Clock, Inbox, Smile, Star, Timer, TrendingUp } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { Alert, Card, Spinner, cx } from "@/ui";
import { AccountPicker } from "./parts";
import { useSupportReport } from "./support";

/** /service/tickets/reports — how support is doing: volume, time limits, ratings, people. */
export function SupportReportsPage() {
  const t = useT();
  const [tenant, setTenant] = useState("");
  const [days, setDays] = useState("30");
  const q = useSupportReport(tenant, Number(days));
  const r = q.data;
  const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);
  return (
    <div>
      <PageHeader refresh title={t("support.reports.title")} subtitle={t("support.reports.subtitle")}
        actions={<><AccountPicker value={tenant} onChange={setTenant} /><Segmented value={days} onChange={setDays} options={[["7", "7 d"], ["30", "30 d"], ["90", "90 d"]]} /></>} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : r && (
        <div className="space-y-6">
          <div data-tour="support-kpis" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi icon={Inbox} tone="bg-indigo-50 text-indigo-600" label={t("support.reports.open")} v={String(r.open)} sub={t("support.reports.newWaiting", { n: r.new, w: r.waiting })} to="/service/tickets?view=open" />
            <Kpi icon={AlertTriangle} tone="bg-red-50 text-red-600" label={t("support.reports.overdue")} v={String(r.overdue)} sub={t("support.reports.escalated", { n: r.escalated })} to="/service/tickets?view=overdue" />
            <Kpi icon={CheckCircle2} tone="bg-emerald-50 text-emerald-600" label={t("support.reports.resolved")} v={String(r.resolved)} sub={t("support.reports.created", { n: r.created })} />
            <Kpi icon={Smile} tone="bg-amber-50 text-amber-600" label={t("support.reports.csat")} v={pct(r.csat)} sub={r.avg_rating ? `${r.avg_rating.toFixed(1)} ★ · ${t("support.reports.ratedN", { count: r.rated })}` : t("support.reports.noRatings")} />
            <Kpi icon={Timer} tone="bg-sky-50 text-sky-600" label={t("support.reports.firstReply")} v={r.avg_first_response_minutes == null ? "—" : r.avg_first_response_minutes < 90 ? `${Math.round(r.avg_first_response_minutes)} min` : `${(r.avg_first_response_minutes / 60).toFixed(1)} h`} />
            <Kpi icon={Clock} tone="bg-violet-50 text-violet-600" label={t("support.reports.toSolve")} v={r.avg_resolve_hours == null ? "—" : `${r.avg_resolve_hours} h`} />
            <Kpi icon={TrendingUp} tone="bg-emerald-50 text-emerald-600" label={t("support.reports.onTime")} v={pct(r.on_time_rate)} />
            <Kpi icon={AlertTriangle} tone="bg-slate-100 text-slate-600" label={t("support.reports.reopened")} v={String(r.reopened)} />
          </div>

          <Card title={t("support.reports.perDay")}>
            <Bars days={r.days} />
          </Card>

          <div className="grid gap-6 lg:grid-cols-3">
            <Card title={t("support.reports.byKind")}><Buckets rows={r.by_kind} label={(k) => t(`support.kind.${k}`)} /></Card>
            <Card title={t("support.reports.byChannel")}><Buckets rows={r.by_channel} label={(k) => t(`support.channel.${k}`)} /></Card>
            <Card title={t("support.reports.fixes")}>
              {!r.fixes.length ? <p className="text-sm text-slate-400">{t("support.reports.noFixes")}</p> : (
                <ul className="space-y-2 text-sm">
                  {r.fixes.map((f) => <li key={f.key} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-slate-700">{t(`support.fixKey.${f.key.split(":")[0]}`)}</span><span className="tabular-nums text-slate-900">{f.count}</span>{f.avg_rating && <span className="text-xs text-amber-500">{f.avg_rating.toFixed(1)} ★</span>}</li>)}
                </ul>
              )}
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title={t("support.reports.people")}>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-slate-500"><th className="py-1.5 font-medium">{t("support.reports.person")}</th><th className="font-medium">{t("support.reports.openCol")}</th><th className="font-medium">{t("support.reports.solvedCol")}</th><th className="font-medium">{t("support.reports.ratingCol")}</th><th className="font-medium">{t("support.reports.hoursCol")}</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {r.agents.map((a) => <tr key={a.id ?? "none"}><td className="py-2">{a.id ? a.name : <i className="text-slate-400">{t("support.nobody")}</i>}</td><td className="tabular-nums">{a.open}</td><td className="tabular-nums">{a.resolved}</td><td>{a.avg_rating ? `${a.avg_rating.toFixed(1)} ★` : "—"}</td><td className="tabular-nums">{a.avg_resolve_hours ?? "—"}</td></tr>)}
                </tbody>
              </table>
            </Card>
            <Card title={t("support.reports.low")}>
              {!r.low_ratings.length ? <p className="text-sm text-slate-400">{t("support.reports.noLow")}</p> : (
                <ul className="divide-y divide-slate-100">
                  {r.low_ratings.map((x) => (
                    <li key={x.id}><Link to={`/service/tickets?t=${x.id}&view=all`} className="flex items-center gap-2 py-2 text-sm hover:text-slate-900">
                      <span className="text-amber-500">{"★".repeat(x.rating ?? 0)}</span><span className="font-mono text-xs text-slate-500">{x.number}</span><span className="min-w-0 flex-1 truncate">{x.subject}</span></Link></li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

function Kpi({ icon: Icon, tone, label, v, sub, to }: { icon: typeof Star; tone: string; label: string; v: string; sub?: string; to?: string }) {
  const body = (
    <div className="shadow-card flex h-full items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 transition hover:border-slate-300">
      <span className={cx("flex size-10 shrink-0 items-center justify-center rounded-xl", tone)}><Icon className="size-5" /></span>
      <div className="min-w-0"><p className="font-display text-2xl leading-none tabular-nums text-slate-900">{v}</p><p className="mt-1 text-xs text-slate-500">{label}</p>{sub && <p className="truncate text-xs text-slate-400">{sub}</p>}</div>
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

function Bars({ days }: { days: { day: string; created: number; resolved: number }[] }) {
  const t = useT();
  const max = Math.max(1, ...days.map((d) => Math.max(d.created, d.resolved)));
  return (
    <div>
      <div className="flex h-40 items-end gap-1">
        {days.map((d) => (
          <div key={d.day} className="flex h-full flex-1 items-end gap-px" title={`${d.day}: ${d.created} / ${d.resolved}`}>
            <div className="flex-1 rounded-t bg-indigo-400" style={{ height: `${(d.created / max) * 100}%` }} />
            <div className="flex-1 rounded-t bg-emerald-400" style={{ height: `${(d.resolved / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-4 text-xs text-slate-500"><span><i className="mr-1 inline-block size-2 rounded-sm bg-indigo-400" />{t("support.reports.createdLegend")}</span><span><i className="mr-1 inline-block size-2 rounded-sm bg-emerald-400" />{t("support.reports.resolvedLegend")}</span></div>
    </div>
  );
}

function Buckets({ rows, label }: { rows: { key: string; count: number }[]; label: (k: string) => string }) {
  const t = useT();
  const max = Math.max(1, ...rows.map((r) => r.count));
  if (!rows.length) return <p className="text-sm text-slate-400">{t("support.reports.none")}</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.key} className="text-sm">
          <div className="flex justify-between"><span className="text-slate-700">{label(r.key)}</span><span className="tabular-nums text-slate-900">{r.count}</span></div>
          <div className="mt-1 h-1.5 rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand" style={{ width: `${(r.count / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}
