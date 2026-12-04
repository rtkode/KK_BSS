import { AlertTriangle, BarChart3, Bell, Bot, BookOpen, CircleHelp, Clock, Hand, Headphones, MessagesSquare, Smile, Sparkles, Ticket, Zap, type LucideIcon } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Columns, Kpi, Panel, useFmt } from "@/modules/dashboard/widgets";
import { Alert, Badge, Spinner, cx } from "@/ui";
import { AccountPicker } from "./parts";
import { ago, pct, severityTone, useServiceOverview } from "./service";

const SOURCE_COLORS: Record<string, string> = {
  answer: "#f59e0b", knowledge: "#0ea5e9", catalogue: "#10b981", account: "#6366f1", ai: "#a855f7",
  smalltalk: "#94a3b8", handoff: "#ef4444", fallback: "#64748b",
};

/** /service — how the chatbots are doing. */
export function ServiceOverviewPage() {
  const t = useT();
  const fmt = useFmt();
  const [tenant, setTenant] = useState("");
  const ov = useServiceOverview(tenant);
  const tot = ov.data?.totals;
  const sources = ov.data?.sources ?? [];
  const srcTotal = Math.max(1, sources.reduce((a, s) => a + s.count, 0));

  return (
    <div>
      <PageHeader title={t("service.overview.title")} subtitle={t("service.overview.subtitle")} actions={<AccountPicker value={tenant} onChange={setTenant} />} />
      {ov.isPending ? <Spinner /> : ov.error ? <Alert>{ov.error.message}</Alert> : tot && (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4" data-tour="service-kpis">
            <Kpi icon={MessagesSquare} label={t("service.kpi.chats")} value={fmt.num(tot.chats)} to="/service/inbox" accent="bg-indigo-50 text-indigo-600"
              sub={t("service.kpi.chatsSub", { today: fmt.num(tot.chats_today), open: fmt.num(tot.open_now) })} />
            <Kpi icon={Bot} label={t("service.kpi.byBot")} value={pct(tot.bot_rate)} to="/service/inbox" accent="bg-violet-50 text-violet-600"
              sub={t("service.kpi.byBotSub", { handed: fmt.num(tot.handed_over), ai: fmt.num(tot.ai_answers) })} />
            <Kpi icon={CircleHelp} label={t("service.kpi.answered")} value={pct(tot.answer_rate)} to="/service/knowledge" accent="bg-sky-50 text-sky-600"
              sub={t("service.kpi.answeredSub", { count: tot.unanswered })} />
            <Kpi icon={Smile} label={t("service.kpi.csat")} value={tot.avg_rating == null ? "—" : `${tot.avg_rating.toFixed(1)} ★`} to="/service/inbox" accent="bg-amber-50 text-amber-600"
              sub={t("service.kpi.csatSub", { rated: fmt.num(tot.rated), csat: pct(tot.csat) })} />
          </div>

          <WorkQueue waiting={tot.waiting} critical={tot.critical_alerts} tenant={tenant} />

          <div className="mb-6 grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Panel title={t("service.overview.trend")} icon={BarChart3} note={t("service.overview.last30")}>
              <Columns points={ov.data.days} ariaLabel={t("service.overview.trend")} height={170} label={(p) => fmt.day(String(p.day))}
                series={[{ key: "chats", label: t("service.overview.chats"), color: "#6366f1" }, { key: "by_bot", label: t("service.overview.byBot"), color: "#a855f7" }, { key: "handed_over", label: t("service.overview.handedOver"), color: "#f59e0b" }]} />
            </Panel>
            <Panel title={t("service.overview.sources")} icon={Sparkles} note={t("service.overview.sourcesNote")}>
              {!sources.length ? <p className="text-sm text-slate-500">{t("service.overview.noData")}</p> : (
                <>
                  <div className="mb-4 flex h-3 overflow-hidden rounded-full bg-slate-100">
                    {sources.map((s) => <div key={s.intent} title={t(`service.source.${s.intent}`)} style={{ width: `${(100 * s.count) / srcTotal}%`, background: SOURCE_COLORS[s.intent] ?? "#cbd5e1" }} />)}
                  </div>
                  <ul className="space-y-1.5 text-sm">
                    {sources.map((s) => (
                      <li key={s.intent} className="flex items-center gap-2">
                        <span className="size-2.5 rounded-full" style={{ background: SOURCE_COLORS[s.intent] ?? "#cbd5e1" }} />
                        <span className="flex-1 text-slate-700">{t(`service.source.${s.intent}`)}</span>
                        <span className="tabular-nums text-slate-500">{fmt.num(s.count)}</span>
                        <span className="w-10 text-right text-xs tabular-nums text-slate-400">{Math.round((100 * s.count) / srcTotal)}%</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Panel>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title={t("service.overview.gaps")} icon={BookOpen} note={t("service.overview.gapsNote")} action={{ label: t("service.overview.toKnowledge"), to: "/service/knowledge" }}>
              {!ov.data.unanswered.length ? <p className="text-sm text-slate-500">{t("service.overview.noGaps")}</p> : (
                <ul className="divide-y divide-slate-100">
                  {ov.data.unanswered.map((q) => (
                    <li key={q.conversation_id + q.at}>
                      <Link to={`/service/inbox?c=${q.conversation_id}`} className="flex items-center gap-3 py-2 text-sm hover:text-slate-900">
                        <CircleHelp className="size-4 shrink-0 text-slate-300" />
                        <span className="min-w-0 flex-1 truncate text-slate-700">“{q.question}”</span>
                        <span className="shrink-0 text-xs text-slate-400">{q.bot_name} · {ago(q.at)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title={t("service.overview.alerts")} icon={Bell} action={{ label: t("service.overview.allAlerts"), to: "/service/alerts" }}>
              {!ov.data.alerts.length ? <p className="text-sm text-slate-500">{t("service.overview.noAlerts")}</p> : (
                <ul className="space-y-2">
                  {ov.data.alerts.map((a) => (
                    <li key={a.id}>
                      <Link to={a.conversation_id ? `/service/inbox?c=${a.conversation_id}` : "/service/alerts"} className="flex items-start gap-3 rounded-xl px-2 py-1.5 hover:bg-slate-50">
                        <span className={cx("mt-1 size-2 shrink-0 rounded-full", a.severity === "critical" ? "bg-red-500" : a.severity === "warning" ? "bg-amber-500" : "bg-sky-500")} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-slate-800">{a.title}</span>
                          <span className="block truncate text-xs text-slate-500">{t(`service.kind.${a.kind}`)}{a.bot_name ? ` · ${a.bot_name}` : ""} · {ago(a.last_seen_at)}</span>
                        </span>
                        {a.count > 1 && <Badge tone={severityTone(a.severity)}>×{a.count}</Badge>}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            <Shortcut to="/service/bots" icon={Bot} title={t("service.overview.bots", { count: tot.bots })} sub={t("service.overview.liveBots", { count: tot.live_bots })} />
            <Shortcut to="/service/knowledge" icon={BookOpen} title={t("service.overview.articles", { count: tot.articles })} sub={t("service.overview.articlesSub")} />
            <Shortcut to="/service/answers" icon={Zap} title={t("service.overview.answers", { count: tot.answers })} sub={t("service.overview.answersSub")} />
          </div>
        </>
      )}
    </div>
  );
}

function Shortcut({ to, icon: Icon, title, sub }: { to: string; icon: typeof Bot; title: string; sub: string }) {
  return (
    <Link to={to} className="shadow-card flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 transition hover:-translate-y-0.5 hover:border-slate-300">
      <span className="brand-tile flex size-10 items-center justify-center rounded-xl text-white"><Icon className="size-5" /></span>
      <span>
        <span className="block text-sm font-semibold text-slate-900">{title}</span>
        <span className="block text-xs text-slate-500">{sub}</span>
      </span>
    </Link>
  );
}

/** What needs a person now, side by side: customers waiting in chats and the ticket queue.
 * Ticket figures only for people who can see tickets. */
function WorkQueue({ waiting, critical, tenant }: { waiting: number; critical: number; tenant: string }) {
  const t = useT();
  const fmt = useFmt();
  const canTickets = !!useMe().data?.permissions.includes("tickets.view");
  const tickets = useQuery({
    queryKey: ["support", "tickets", "queue", tenant],
    enabled: canTickets,
    refetchInterval: 30000,
    queryFn: () => call(api.GET("/api/v1/support/tickets", { params: { query: { view: "open", tenant_id: tenant || undefined } } })),
  });
  const c = tickets.data?.counts;
  const items: { to: string; icon: LucideIcon; label: string; n: number; hot: boolean }[] = [
    { to: "/service/inbox?status=waiting", icon: Headphones, label: t("service.queue.waiting"), n: waiting, hot: waiting > 0 },
    ...(canTickets && c ? [
      { to: "/service/tickets?view=open", icon: Ticket, label: t("service.queue.open"), n: c.open, hot: false },
      { to: "/service/tickets?view=unassigned", icon: Hand, label: t("service.queue.unassigned"), n: c.unassigned, hot: c.unassigned > 0 },
      { to: "/service/tickets?view=overdue", icon: Clock, label: t("service.queue.overdue"), n: c.overdue, hot: c.overdue > 0 },
    ] : []),
    { to: "/service/alerts", icon: AlertTriangle, label: t("service.queue.critical"), n: critical, hot: critical > 0 },
  ];
  return (
    <div className="mb-6" data-tour="service-queue">
      <p className="mb-2 text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("service.queue.title")}</p>
      <div className={cx("grid gap-3 sm:grid-cols-2", items.length > 3 ? "xl:grid-cols-5" : "xl:grid-cols-3")}>
        {items.map(({ to, icon: Icon, label, n, hot }) => (
          <Link key={to} to={to} className={cx("flex items-center gap-3 rounded-xl px-4 py-3 text-sm ring-1 transition hover:-translate-y-0.5",
            hot ? "bg-amber-50 text-amber-900 ring-amber-200 hover:bg-amber-100" : "bg-white text-slate-600 ring-slate-200/80 hover:ring-slate-300")}>
            <Icon className={cx("size-4 shrink-0", hot ? "text-amber-600" : "text-slate-400")} />
            <span className="flex-1 truncate">{label}</span>
            <span className={cx("text-base font-semibold tabular-nums", hot ? "text-amber-900" : "text-slate-900")}>{fmt.num(n)}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
