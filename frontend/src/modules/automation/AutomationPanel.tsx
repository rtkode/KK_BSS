import { CountUp } from "@/app/CountUp";
import { Bot } from "lucide-react";
import { Link } from "react-router-dom";
import { useT } from "@/i18n";
import { Panel, useFmt } from "@/modules/dashboard/widgets";
import { cx } from "@/ui";
import { AGENT_ICON, GRADE_TONE, tone, useOverview } from "./automation";

/** The dashboard's view of the agents: overall health, each agent's state, and how many issues. */
export function AutomationPanel() {
  const t = useT();
  const f = useFmt();
  const q = useOverview();
  const d = q.data;
  if (!d) return null;
  const sev = d.by_severity as Record<string, number>;
  return (
    <Panel title={t("automation.panel.title")} icon={Bot} className="mt-5"
      note={!d.settings.agents_on ? t("automation.power.offTitle") : d.last_run_at ? t("automation.panel.note", { ago: f.ago(d.last_run_at), on: d.active, total: d.total }) : undefined}
      action={{ label: t("automation.panel.open"), to: "/automation" }}>
      <div className="flex flex-wrap items-center gap-5">
        <div className="flex items-baseline gap-1.5">
          <span className="font-display text-4xl tabular-nums text-slate-900"><CountUp value={d.health} /></span>
          <span className="text-xs text-slate-400">{t("automation.panel.health")}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(["critical", "warning", "info"] as const).map((s) => (
            <Link key={s} to={`/automation/issues?severity=${s}`} className={cx("rounded-full px-2.5 py-1 text-xs font-medium", tone(s).soft)}>
              {t(`automation.severity.${s}`)} · {sev[s] ?? 0}
            </Link>
          ))}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {d.agents.map((a) => {
          const Icon = AGENT_ICON[a.key] ?? Bot;
          const tn = tone(a.status);
          return (
            <Link key={a.key} to="/automation" title={t(`automation.state.${a.status}`)}
              className={cx("flex items-center gap-2 rounded-xl border-2 bg-white px-2.5 py-2 text-xs transition hover:-translate-y-0.5", tn.ring, a.status === "off" && "opacity-60")}>
              <Icon className={cx("size-4 shrink-0", tn.text)} />
              <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{t(`automation.agent.${a.key}.name`)}</span>
              {a.grade ? <span className={cx("rounded px-1 text-[10px] font-bold ring-1", GRADE_TONE[a.grade])}>{a.grade}</span>
                : <span className={cx("size-2 rounded-full", tn.tick)} />}
            </Link>
          );
        })}
      </div>
    </Panel>
  );
}
