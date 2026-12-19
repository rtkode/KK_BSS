import { CountUp } from "@/app/CountUp";
import { AlertTriangle, BarChart3, ChevronDown, ChevronUp, Bell, Bot, BookOpen, CircleHelp, Clock, Hand, Headphones, Sparkles, Ticket, Zap, type LucideIcon } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Columns, Panel, useFmt } from "@/modules/dashboard/widgets";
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
  const [details, setDetails] = useState(false);
  const ov = useServiceOverview(tenant);
  const tot = ov.data?.totals;
  const sources = ov.data?.sources ?? [];
  const srcTotal = Math.max(1, sources.reduce((a, s) => a + s.count, 0));

  return (
    <div>
      <PageHeader refresh title={t("service.overview.title")} subtitle={t("service.overview.subtitle")} actions={<AccountPicker value={tenant} onChange={setTenant} />} />
      {ov.isPending ? <Spinner /> : ov.error ? <Alert>{ov.error.message}</Alert> : tot && (
        <>
          <WorkQueue waiting={tot.waiting} critical={tot.critical_alerts} tenant={tenant} />

          <section className="shadow-card mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-3xl border border-slate-200/80 bg-slate-100 lg:grid-cols-4" data-tour="service-kpis">
            <Fig to="/service/inbox" label={t("service.kpi.chats")} value={fmt.num(tot.chats)} sub={t("service.kpi.chatsSub", { today: fmt.num(tot.chats_today), open: fmt.num(tot.open_now) })} />
            <Fig to="/service/inbox" label={t("service.kpi.byBot")} value={pct(tot.bot_rate)} sub={t("service.kpi.byBotSub", { handed: fmt.num(tot.handed_over), ai: fmt.num(tot.ai_answers) })} tone="text-violet-700" />
            <Fig to="/service/knowledge" label={t("service.kpi.answered")} value={pct(tot.answer_rate)} sub={t("service.kpi.answeredSub", { count: tot.unanswered })} tone="text-sky-700" />
            <Fig to="/service/inbox" label={t("service.kpi.csat")} value={tot.avg_rating == null ? "—" : `${tot.avg_rating.toFixed(1)} ★`} sub={t("service.kpi.csatSub", { rated: fmt.num(tot.rated), csat: pct(tot.csat) })} tone="text-amber-600" />
          </section>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title={t("service.overview.gaps")} icon={BookOpen} note={t("service.overview.gapsNote")} action={{ label: t("service.overview.toKnowledge"), to: "/service/knowledge" }}>
              {!ov.data.unanswered.length ? <p className="text-sm text-slate-500">{t("service.overview.noGaps")}</p> : (
                <ul className="divide-y divide-slate-100">
                  {ov.data.unanswered.slice(0, 5).map((q) => (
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
                <ul className="space-y-1">
                  {ov.data.alerts.slice(0, 5).map((a) => (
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

          <div className="my-6 flex justify-center">
            <button type="button" onClick={() => setDetails(!details)} aria-expanded={details}
              className="inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-white hover:text-slate-900">
              {details ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}{t(details ? "service.key.hideDetails" : "service.key.showDetails")}
            </button>
          </div>
          {details && <>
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

          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            <Shortcut to="/service/bots" icon={Bot} title={t("service.overview.bots", { count: tot.bots })} sub={t("service.overview.liveBots", { count: tot.live_bots })} />
            <Shortcut to="/service/knowledge" icon={BookOpen} title={t("service.overview.articles", { count: tot.articles })} sub={t("service.overview.articlesSub")} />
            <Shortcut to="/service/answers" icon={Zap} title={t("service.overview.answers", { count: tot.answers })} sub={t("service.overview.answersSub")} />
          </div>
          </>}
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
  const [first, ...rest] = items;
  const hotCls = (hot: boolean, big?: boolean) => (hot ? "text-amber-600" : big ? "text-emerald-700" : "text-slate-900");
  return (
    <section className="shadow-card mb-6 grid overflow-hidden rounded-3xl border border-slate-200/80 bg-white lg:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)]" data-tour="service-queue">
      <Link to={first!.to} className="relative p-6 transition hover:bg-slate-50 lg:p-7">
        <span aria-hidden className="pointer-events-none absolute -left-16 -top-16 h-56 w-56 rounded-full bg-amber-400/10 blur-3xl" />
        <p className="relative text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-400">{t("service.queue.title")}</p>
        <p className={cx("font-display relative mt-1 text-[5rem] leading-none tabular-nums", hotCls(first!.hot, true))}><CountUp value={first!.n} format={fmt.num} /></p>
        <p className="relative mt-3 flex items-center gap-1.5 text-sm text-slate-500"><Headphones className="size-4" />{first!.label}</p>
      </Link>
      <div className={cx("grid grid-cols-2 gap-px border-t border-slate-100 bg-slate-100 lg:border-l lg:border-t-0", rest.length >= 4 ? "sm:grid-cols-4" : rest.length === 3 ? "sm:grid-cols-3" : "")}>
        {rest.map(({ to, icon: Icon, label, n, hot }) => (
          <Link key={to} to={to} className={cx("flex flex-col justify-center px-5 py-5 transition", hot ? "bg-amber-50/60 hover:bg-amber-50" : "bg-white hover:bg-slate-50")}>
            <span title={label} className={cx("flex min-w-0 items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.14em]", hot ? "text-amber-700" : "text-slate-400")}><Icon className="size-3.5 shrink-0" /><span className="truncate">{label}</span></span>
            <span className={cx("font-display mt-1 text-[2.8rem] leading-none tabular-nums", hotCls(hot))}><CountUp value={n} format={fmt.num} /></span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Fig({ to, label, value, sub, tone }: { to: string; label: string; value: string; sub: string; tone?: string }) {
  return (
    <Link to={to} className="flex flex-col bg-white px-6 py-5 transition hover:bg-slate-50">
      <span className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{label}</span>
      <span className={cx("font-display mt-1 text-[2.6rem] leading-none tabular-nums", tone ?? "text-slate-900")}>{value}</span>
      <span className="mt-1.5 truncate text-xs text-slate-500">{sub}</span>
    </Link>
  );
}
