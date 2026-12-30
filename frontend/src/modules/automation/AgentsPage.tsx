import { Signature } from "@/app/Signature";
import { useMutation, useQuery } from "@tanstack/react-query";
import { BackButton } from "@/app/BackButton";
import {
  ArrowUpRight, BellRing, Bot, Clock, LayoutDashboard, Loader2, Mail, Play, Power, Settings2, Sparkles, Workflow, X,
  type LucideIcon,
} from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePortalProps } from "@/app/drafts/context";
import { Link, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { useFocusLayout } from "@/app/focusLayout";
import { RefreshButton } from "@/app/RefreshButton";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Spinner, cx } from "@/ui";
import { useFmt } from "@/modules/dashboard/widgets";
import { FlowCanvas, type Edge } from "./FlowCanvas";
import { PowerOffNotice, PowerSwitch } from "./PowerSwitch";
import {
  AGENT_ICON, GRADE_TONE, LANES, akeys, checkHint, issueText, moneyLine, numberStats, statLines, tone, useAutomationChanged, useOverview,
  type Agent, type Overview, type SalesLine,
} from "./automation";

/** /automation — every agent on one board, its sub-tasks inside its card, and its report card.
 * The board is a working screen: the main menu folds to icons while it is open and the whole
 * board fits one laptop window (1366×768 and up) without scrolling. */
export function AgentsPage() {
  const t = useT();
  const q = useOverview();
  const changed = useAutomationChanged();
  useFocusLayout(true);
  // ?agent=sales (the daily report email's link) opens that agent's report card.
  const [params, setParams] = useSearchParams();
  const open = params.get("agent");
  const setOpen = (key: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (key) n.set("agent", key); else n.delete("agent"); return n; }, { replace: true });
  const runAll = useMutation({ mutationFn: () => call(api.POST("/api/v1/automation/run")), onSuccess: () => void changed() });
  const d = q.data;
  return (
    <div>
      <Header d={d} actions={d && <>
        <PowerSwitch d={d} />
        {d.can_manage && <Button data-tour="automation-run" busy={runAll.isPending} disabled={!d.settings.agents_on} onClick={() => runAll.mutate()}><Play className="size-4" />{t("automation.agents.runAll")}</Button>}
      </>} />
      {runAll.data && <div className="mb-3"><Alert tone="success">{t("automation.agents.ran", { count: runAll.data.ran })}</Alert></div>}
      {runAll.error && <div className="mb-3"><Alert>{runAll.error.message}</Alert></div>}
      {q.isPending ? <div className="flex justify-center py-20"><Spinner /></div> : q.error ? <Alert>{q.error.message}</Alert> : d && (
        <>
          <PowerOffNotice d={d} />
          <Board d={d} running={runAll.isPending} onOpen={setOpen} />
        </>
      )}
      {open && d && d.agents.some((a) => a.key === open) && <ReportCard agent={d.agents.find((a) => a.key === open)!} canManage={d.can_manage} onClose={() => setOpen(null)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ header + summary */

/** One slim line: title, the four numbers that used to be big tiles, and the page buttons. */
function Header({ d, actions }: { d?: Overview; actions?: ReactNode }) {
  const t = useT();
  return (
    <div data-tour="page-header" className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <div data-tour="page-title" className="flex min-w-0 items-center gap-2.5" title={t("automation.agents.subtitle")}>
        <BackButton />
        <span className="brand-tile flex size-9 shrink-0 items-center justify-center rounded-xl text-white"><Workflow className="size-[18px]" /></span>
        <h1 className="font-display text-xl leading-tight text-slate-900"><Signature>{t("automation.agents.title")}</Signature></h1>
      </div>
      {d && <Summary d={d} />}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <RefreshButton />
        {actions && <div data-tour="page-actions" className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </div>
  );
}

function Summary({ d }: { d: Overview }) {
  const t = useT();
  const f = useFmt();
  const sev = d.by_severity as Record<string, number>;
  const pill = "flex items-center gap-2 rounded-xl border border-slate-200/80 bg-white px-2.5 py-1.5";
  return (
    <div data-tour="automation-summary" className="flex flex-wrap items-center gap-2">
      <div className={pill} title={t("automation.summary.health")}>
        <Ring value={d.health} size={30} />
        <span className="text-xs leading-tight text-slate-600">{d.health == null ? t("automation.summary.noRuns") : t(`automation.summary.healthWord.${healthWord(d.health)}`)}</span>
      </div>
      <div className={pill} title={t("automation.summary.watching", { count: d.accounts_watched })}>
        <Bot className="size-4 text-violet-600" />
        <span className="font-display text-base leading-none tabular-nums text-slate-900">{d.active}/{d.total}</span>
        <span className="text-xs text-slate-500">{t("automation.summary.active")}</span>
      </div>
      <div className={pill} data-tour="automation-issues">
        <Link to="/automation/issues" className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 hover:text-brand-ink">
          <BellRing className="size-4 text-amber-600" />{t("automation.agents.issuesN", { count: d.open_issues })}
        </Link>
        {(["critical", "warning", "info"] as const).map((s) => (
          <Link key={s} to={`/automation/issues?severity=${s}`} className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium", tone(s).soft)}>
            {t(`automation.severity.${s}`)} · {sev[s] ?? 0}
          </Link>
        ))}
      </div>
      <div className={cx(pill, "hidden 2xl:flex")} title={d.settings.email_on && d.settings.allowed ? t("automation.summary.emailed", { count: d.emailed_24h }) : t("automation.summary.emailsOff")}>
        <Clock className="size-4 text-sky-600" />
        <span className="text-xs text-slate-500">{t("automation.summary.lastSweep")}</span>
        <span className="text-xs font-semibold text-slate-800">{d.last_run_at ? f.ago(d.last_run_at) : "—"}</span>
      </div>
    </div>
  );
}

const healthWord = (v: number) => (v >= 90 ? "great" : v >= 75 ? "good" : v >= 50 ? "attention" : "poor");

function Ring({ value, size = 56 }: { value: number | null | undefined; size?: number }) {
  const stroke = size < 40 ? 4 : 6;
  const r = size / 2 - stroke + 1;
  const c = 2 * Math.PI * r;
  const v = value ?? 0;
  const color = value == null ? "#cbd5e1" : v >= 90 ? "#10b981" : v >= 75 ? "#84cc16" : v >= 50 ? "#f59e0b" : "#ef4444";
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-slate-100" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(c * v) / 100} ${c}`} />
      </svg>
      <span className={cx("absolute inset-0 flex items-center justify-center font-display tabular-nums text-slate-900", size < 40 ? "text-[11px] font-semibold" : "text-lg")}>{value ?? "—"}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ the board */

function Board({ d, running, onOpen }: { d: Overview; running: boolean; onOpen: (k: string) => void }) {
  const t = useT();
  const lanes = LANES.map((l) => ({ key: l, agents: d.agents.filter((a) => a.lane === l) })).filter((l) => l.agents.length);
  // Every lane uses the same columns, so agent cards line up from lane to lane and never
  // run under the outputs on the right.
  const cols = Math.max(1, ...lanes.map((l) => l.agents.length));
  const edges = useMemo<Edge[]>(() => {
    // While agents are on, current runs through the wires of every agent that is on and on to
    // the outputs it feeds; a run in progress makes it run faster.
    const live = (a: Agent) => d.settings.agents_on && a.status !== "off";
    const fast = running;
    const anyLive = d.agents.some(live);
    const emailOn = d.settings.email_on && d.settings.allowed;
    const out: Edge[] = [];
    for (const lane of lanes) {
      let prev = `lane:${lane.key}`;
      for (const a of lane.agents) {
        const tn = tone(a.status);
        out.push({ from: prev, to: `agent:${a.key}`, color: tn.stroke, dashed: a.status === "off", flowing: live(a), fast });
        prev = `agent:${a.key}`;
      }
      const anyIssues = lane.agents.some((a) => a.open_issues > 0);
      const laneLive = lane.agents.some(live);
      out.push({ from: prev, to: "out:issues", color: anyIssues ? "#f59e0b" : laneLive ? "#8b5cf6" : "#cbd5e1", dashed: !anyIssues && !laneLive, flowing: laneLive, fast });
    }
    out.push({ from: "out:issues", to: "out:email", dir: "v", color: emailOn ? "#8b5cf6" : "#cbd5e1", dashed: !(emailOn && anyLive), flowing: emailOn && anyLive, fast });
    out.push({ from: "out:email", to: "out:dash", dir: "v", color: anyLive ? "#8b5cf6" : "#cbd5e1", dashed: !anyLive, flowing: anyLive, fast });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, running]);

  return (
    <>
    {/* Phones and narrow windows: the same agents, stacked, without the connecting lines. */}
    <div data-tour="automation-board" className="space-y-5 lg:hidden">
      {lanes.map((lane) => (
        <section key={lane.key}>
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">{t(`automation.lanes.${lane.key}`)}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {lane.agents.map((a) => <AgentNode key={a.key} a={a} running={running} onOpen={() => onOpen(a.key)} />)}
          </div>
        </section>
      ))}
    </div>
    <div data-tour="automation-board" className="shadow-card hidden rounded-2xl border border-slate-200/80 bg-white lg:block">
      <FlowCanvas edges={edges} className="flow-grid p-3 xl:p-4">
        <div className="grid grid-cols-[minmax(0,1fr)_152px] gap-7 xl:grid-cols-[minmax(0,1fr)_200px] xl:gap-10">
          <div className="min-w-0 space-y-2 xl:space-y-3">
            {lanes.map((lane) => (
              <section key={lane.key} className="grid items-stretch gap-4 rounded-2xl border border-dashed border-slate-200 bg-slate-50/50 p-2.5 xl:gap-7 xl:p-3"
                style={{ gridTemplateColumns: `104px repeat(${cols}, minmax(0, 1fr))` }}>
                <LaneHead lane={lane.key} agents={lane.agents} />
                {lane.agents.map((a) => <AgentNode key={a.key} a={a} running={running} onOpen={() => onOpen(a.key)} />)}
              </section>
            ))}
          </div>
          <div className="flex flex-col justify-center gap-8">
            <OutNode name="out:issues" icon={BellRing} title={t("automation.board.issues")} to="/automation/issues"
              line={t("automation.board.issuesLine", { count: d.open_issues })} hot={((d.by_severity as Record<string, number> | undefined)?.critical ?? 0) > 0} />
            <OutNode name="out:email" icon={Mail} title={t("automation.board.email")} to="/automation/settings"
              line={d.settings.email_on && d.settings.allowed ? t("automation.board.emailOn", { level: t(`automation.severity.${d.settings.email_min_severity}`) }) : t("automation.board.emailOff")} />
            <OutNode name="out:dash" icon={LayoutDashboard} title={t("automation.board.dashboard")} to="/" line={t("automation.board.dashboardLine")} />
          </div>
        </div>
      </FlowCanvas>
    </div>
    </>
  );
}

function LaneHead({ lane, agents }: { lane: string; agents: Agent[] }) {
  const t = useT();
  const on = agents.filter((a) => a.status !== "off").length;
  const issues = agents.reduce((n, a) => n + a.open_issues, 0);
  return (
    <div className="flex items-center">
      <div data-node={`lane:${lane}`} className="relative flex w-full flex-col items-center rounded-[22px] border-2 border-violet-300 bg-white px-1 py-3 text-center">
        <span className="brand-tile-soft mb-1 flex size-8 items-center justify-center rounded-lg"><Sparkles className="size-4" /></span>
        <p className="text-[13px] font-semibold leading-tight text-slate-900">{t(`automation.lanes.${lane}`)}</p>
        <p className="mt-1 text-[11px] leading-tight text-slate-500">{t("automation.board.laneLine", { on, total: agents.length })}</p>
        {issues > 0 && <p className="mt-0.5 text-[11px] font-medium text-amber-700">{t("automation.board.issuesLine", { count: issues })}</p>}
      </div>
    </div>
  );
}

function Tick({ status, className }: { status: string; className?: string }) {
  const tn = tone(status);
  const Icon = tn.icon;
  return (
    <span className={cx("flex size-6 items-center justify-center rounded-full ring-4 ring-white", tn.tick, className)}>
      <Icon className="size-3.5" strokeWidth={2.6} />
    </span>
  );
}

/** One agent: name, grade and state on top, its sub-tasks listed inside the same card. */
function AgentNode({ a, running, onOpen }: { a: Agent; running: boolean; onOpen: () => void }) {
  const t = useT();
  const Icon = AGENT_ICON[a.key] ?? Bot;
  const tn = tone(a.status);
  const lines = statLines(t, a).slice(0, 2);
  const busy = running && a.status !== "off";
  const off = a.status === "off";
  return (
    <button type="button" data-node={`agent:${a.key}`} onClick={onOpen} title={t(`automation.agent.${a.key}.short`)}
      className={cx("group relative flex min-w-0 flex-col rounded-2xl border-2 bg-white p-2.5 text-left xl:p-3 transition hover:-translate-y-0.5 hover:shadow-lg",
        tn.ring, a.status === "critical" && "shadow-[0_0_0_4px_rgba(239,68,68,0.12)]", off && "opacity-70")}>
      <Tick status={a.status} className="absolute -right-2.5 -top-2.5" />
      <span className="flex items-center gap-2">
        <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-lg", off ? "bg-slate-100 text-slate-400" : "brand-tile-soft")}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-4" />}
        </span>
        <span className="line-clamp-2 min-w-0 flex-1 text-[13px] font-semibold leading-tight text-slate-900 xl:text-sm">{t(`automation.agent.${a.key}.name`)}</span>
      </span>
      <span className="mt-1 flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-slate-600">
          {off ? (a.available ? t("automation.state.switchedOff") : t("automation.state.moduleOff"))
            : a.status === "idle" ? t("automation.state.idle") : lines.join(" · ") || t("automation.state.allClear")}
        </span>
        {a.grade && <span className={cx("shrink-0 rounded px-1 text-[10px] font-bold ring-1", GRADE_TONE[a.grade])}>{a.grade}</span>}
        {a.open_issues > 0 && (
          <span className={cx("shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold", tone(a.critical_issues ? "critical" : "warning").soft)}>
            {t("automation.board.issuesLine", { count: a.open_issues })}
          </span>
        )}
      </span>
      <Tasks a={a} />
    </button>
  );
}

function Tasks({ a }: { a: Agent }) {
  const t = useT();
  return (
    <span className="mt-1.5 block border-t border-dashed border-slate-200 pt-1" aria-label={t("automation.board.subTasks")}>
      {a.checks.map((c) => {
        const s = !c.on || a.status === "off" ? "off" : c.status ?? "idle";
        const Icon = tone(s).icon;
        return (
          <span key={c.key} className="flex items-center gap-1.5 py-px text-xs leading-4" title={checkHint(t, a.key, c)}>
            <Icon className={cx("size-3.5 shrink-0", tone(s).text)} />
            <span className={cx("min-w-0 flex-1 truncate", s === "off" ? "text-slate-400 line-through" : "text-slate-700")}>{t(`automation.checks.${a.key}.${c.key}.name`)}</span>
            {c.found > 0 && s !== "off" && <span className={cx("rounded px-1 text-[10px] font-semibold", tone(s).soft)}>{c.found}</span>}
          </span>
        );
      })}
    </span>
  );
}

function OutNode({ name, icon: Icon, title, line, to, hot }: { name: string; icon: LucideIcon; title: string; line: string; to: string; hot?: boolean }) {
  return (
    <Link to={to} data-node={name} className={cx("relative block rounded-2xl border-2 bg-white p-3 transition hover:-translate-y-0.5 hover:shadow-lg", hot ? "border-red-300" : "border-violet-300/80")}>
      <div className="flex items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-700"><Icon className="size-4" /></span>
        <span className="min-w-0 truncate text-sm font-semibold text-slate-900">{title}</span>
        <ArrowUpRight className="ml-auto size-4 shrink-0 text-slate-300" />
      </div>
      <p className="mt-1.5 text-xs text-slate-500">{line}</p>
    </Link>
  );
}

/* ------------------------------------------------------------------ report card */

function ReportCard({ agent: a, canManage, onClose }: { agent: Agent; canManage: boolean; onClose: () => void }) {
  const t = useT();
  const f = useFmt();
  const changed = useAutomationChanged();
  const Icon = AGENT_ICON[a.key] ?? Bot;
  const runs = useQuery({
    queryKey: akeys.runs(a.key),
    queryFn: () => call(api.GET("/api/v1/automation/agents/{key}/runs", { params: { path: { key: a.key }, query: { limit: 24 } } })),
  });
  const issues = useQuery({
    queryKey: akeys.issues({ agent: a.key, card: "1" }),
    queryFn: () => call(api.GET("/api/v1/automation/issues", { params: { query: { agent: a.key, limit: 5 } } })),
  });
  const run = useMutation({
    mutationFn: () => call(api.POST("/api/v1/automation/agents/{key}/run", { params: { path: { key: a.key } } })),
    onSuccess: () => void changed(),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => call(api.PUT("/api/v1/automation/agents/{key}", {
      params: { path: { key: a.key } },
      body: { enabled, interval_minutes: a.interval_minutes, checks: Object.fromEntries(a.checks.map((c) => [c.key, { on: c.on, limits: Object.fromEntries(c.limits.map((l) => [l.key, l.value])) }])) },
    })),
    onSuccess: () => void changed(),
  });
  const sendReport = useMutation({
    mutationFn: () => call(api.POST("/api/v1/automation/agents/{key}/send-report", { params: { path: { key: a.key } } })),
    onSuccess: () => void changed(),
  });
  const tn = tone(a.status);
  const history = [...(runs.data ?? [])].reverse();
  const nums = numberStats(a);

  const portal = usePortalProps();
  return createPortal(
    <div {...portal}>
    <div className="fade-in fixed inset-0 z-50 flex justify-end bg-slate-950/30 backdrop-blur-[2px]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <aside role="dialog" aria-modal="true" aria-label={t(`automation.agent.${a.key}.name`)} className="flex h-full w-full max-w-[560px] flex-col overflow-y-auto bg-white shadow-2xl">
        <header className="sticky top-0 z-10 flex items-start gap-3 border-b border-slate-100 bg-white px-5 py-4">
          <span className="brand-tile flex size-11 shrink-0 items-center justify-center rounded-2xl text-white"><Icon className="size-5" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t("automation.card.title")} · {t(`automation.lanes.${a.lane}`)}</p>
            <h2 className="truncate text-lg font-semibold text-slate-900">{t(`automation.agent.${a.key}.name`)}</h2>
            <p className="text-xs text-slate-500">{t(`automation.agent.${a.key}.long`)}</p>
          </div>
          <button type="button" aria-label={t("common.closeDialog")} onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="size-4" /></button>
        </header>

        <div className="space-y-5 p-5">
          <div className="flex items-center gap-4 rounded-2xl border border-slate-200/80 p-4">
            <div className={cx("flex size-16 shrink-0 items-center justify-center rounded-2xl font-display text-4xl ring-1", a.grade ? GRADE_TONE[a.grade] : "bg-slate-50 text-slate-300 ring-slate-200")}>{a.grade ?? "–"}</div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="font-display text-2xl tabular-nums text-slate-900">{a.score ?? "—"}</span><span className="text-xs text-slate-400">/ 100</span>
                <span className={cx("ml-auto rounded-full px-2 py-0.5 text-[11px] font-medium", tn.soft)}>{t(`automation.state.${a.status}`)}</span>
              </div>
              <Spark values={a.trend} />
              <p className="mt-1 text-[11px] text-slate-400">
                {a.last_run_at ? t("automation.card.lastRun", { ago: f.ago(a.last_run_at), ms: a.duration_ms ?? 0 }) : t("automation.state.idle")}
                {a.status !== "off" && ` · ${t("automation.card.every", { count: a.interval_minutes })}`}
                {a.status !== "off" && a.report?.email_on && ` · ${t("automation.card.dailyAt", { time: a.report.send_at, zone: a.report.timezone })}`}
              </p>
            </div>
          </div>

          {nums.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {nums.map(([k, v]) => (
                <div key={k} className="rounded-xl bg-slate-50 px-3 py-2.5">
                  <p className="font-display text-xl tabular-nums text-slate-900">{v == null ? "—" : String(v)}{k.endsWith("_pct") || k === "open_rate" ? "%" : ""}</p>
                  <p className="text-[11px] leading-tight text-slate-500">{t(`automation.statLabel.${k}`)}</p>
                </div>
              ))}
            </div>
          )}

          {Array.isArray(a.stats?.by_account) && <SalesTable a={a} />}

          <section>
            <h3 className="mb-2 text-sm font-semibold text-slate-800">{t("automation.card.subTasks")}</h3>
            <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200/80">
              {a.checks.map((c) => {
                const s = !c.on || a.status === "off" ? "off" : c.status ?? "idle";
                return (
                  <li key={c.key} className="flex items-start gap-3 px-4 py-3">
                    <Tick status={s} className="mt-0.5 ring-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-slate-900">{t(`automation.checks.${a.key}.${c.key}.name`)}</p>
                      <p className="text-xs text-slate-500">{checkHint(t, a.key, c)}</p>
                    </div>
                    <span className={cx("shrink-0 text-xs font-medium", tone(s).text)}>
                      {s === "off" ? t("automation.state.off") : s === "idle" ? "—" : c.found ? t("automation.card.found", { count: c.found }) : t("automation.state.allClear")}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section>
            <div className="mb-2 flex items-center">
              <h3 className="text-sm font-semibold text-slate-800">{t("automation.card.openIssues")}</h3>
              <Link to={`/automation/issues?agent=${a.key}`} className="ml-auto text-xs font-medium text-brand-ink">{t("automation.card.allIssues")}</Link>
            </div>
            {issues.isPending ? <Spinner /> : !issues.data?.items.length ? (
              <p className="rounded-xl bg-emerald-50 px-3 py-2.5 text-xs text-emerald-700">{t("automation.card.noIssues")}</p>
            ) : (
              <ul className="space-y-1.5">
                {issues.data.items.map((i) => (
                  <li key={i.id} className={cx("rounded-xl px-3 py-2 text-xs", tone(i.severity).soft)}>
                    <span className="font-medium">{issueText(t, i)}</span>
                    <span className="opacity-70"> · {f.ago(i.last_seen_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold text-slate-800">{t("automation.card.history")}</h3>
            {history.length ? (
              <div className="flex h-12 items-end gap-1">
                {history.map((r) => (
                  <span key={r.id} title={`${f.ago(r.started_at)} · ${r.score}`} className="max-w-[16px] flex-1 rounded-t" style={{ height: `${Math.max(12, r.score)}%`, background: tone(r.status).stroke }} />
                ))}
              </div>
            ) : <p className="text-xs text-slate-400">{t("automation.card.noHistory")}</p>}
          </section>

          {run.error && <Alert>{run.error.message}</Alert>}
          {sendReport.error && <Alert>{sendReport.error.message}</Alert>}
          {sendReport.data && <Alert tone="success">{t("automation.card.sentTo", { count: sendReport.data.recipients })}</Alert>}
          {canManage && (
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <Button busy={run.isPending} disabled={!a.available || !a.enabled} onClick={() => run.mutate()}><Play className="size-4" />{t("automation.card.runNow")}</Button>
              {a.report && a.available && <Button variant="secondary" busy={sendReport.isPending} disabled={!a.report.recipients} onClick={() => sendReport.mutate()}><Mail className="size-4" />{t("automation.card.sendNow")}</Button>}
              {a.available && <Button variant="secondary" busy={toggle.isPending} onClick={() => toggle.mutate(!a.enabled)}><Power className="size-4" />{a.enabled ? t("automation.card.switchOff") : t("automation.card.switchOn")}</Button>}
              <Link to={`/automation/settings#${a.key}`} className="ml-auto"><Button variant="secondary"><Settings2 className="size-4" />{t("automation.card.limits")}</Button></Link>
            </div>
          )}
          {!a.available && <Badge tone="slate">{t("automation.state.moduleOffLong")}</Badge>}
        </div>
      </aside>
    </div>
    </div>,
    document.body,
  );
}

/** Daily SIM sales: one row per account (own shop first), totals at the bottom. */
function SalesTable({ a }: { a: Agent }) {
  const t = useT();
  const f = useFmt();
  const lines = (a.stats.by_account as SalesLine[]) ?? [];
  const day = typeof a.stats.day === "string" ? a.stats.day : null;
  const total = { sims: Number(a.stats.sims_sold ?? 0), plans: Number(a.stats.plans_added ?? 0) };
  const th = "px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-400";
  return (
    <section>
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-sm font-semibold text-slate-800">{t("automation.card.salesTitle")}</h3>
        {day && <span className="text-xs text-slate-500">{t("automation.card.salesDay", { day: f.day(day) })}</span>}
        <span className="ml-auto text-xs text-slate-500">{t("automation.card.salesTakings", { v: moneyLine(a.stats.takings as Record<string, number>) })}</span>
      </div>
      <div className="overflow-hidden rounded-2xl border border-slate-200/80">
        <table className="w-full text-sm">
          <thead className="bg-slate-50"><tr>
            <th className={th}>{t("automation.card.colAccount")}</th>
            <th className={cx(th, "text-right")}>{t("automation.card.colSims")}</th>
            <th className={cx(th, "text-right")}>{t("automation.card.colPlans")}</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {[...lines].sort((x, y) => Number(y.own) - Number(x.own) || y.sims - x.sims || x.name.localeCompare(y.name)).map((l) => (
              <tr key={l.id}>
                <td className="px-3 py-2 text-slate-800">{l.name}{l.own && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">{t("automation.card.salesOwn")}</span>}</td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">{l.sims}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-600">{l.plans}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-slate-200 bg-slate-50/60 font-semibold"><tr>
            <td className="px-3 py-2 text-slate-700">{t("automation.card.colTotal")}</td>
            <td className="px-3 py-2 text-right tabular-nums text-slate-900">{total.sims}</td>
            <td className="px-3 py-2 text-right tabular-nums text-slate-700">{total.plans}</td>
          </tr></tfoot>
        </table>
      </div>
      {!total.sims && !total.plans && <p className="mt-2 text-xs text-slate-400">{t("automation.card.salesNone")}</p>}
    </section>
  );
}

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <div className="mt-2 h-8" />;
  const w = 260, h = 32;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - (v / 100) * (h - 4) - 2}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 h-8 w-full" preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={2} className="text-violet-500" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
