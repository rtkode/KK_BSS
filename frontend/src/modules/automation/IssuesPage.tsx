import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Building2, Check, CheckCheck, Eye, RotateCcw } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { useFmt } from "@/modules/dashboard/widgets";
import { Alert, Badge, Button, Spinner, cx } from "@/ui";
import { AGENT_ICON, akeys, issueText, tone, useAutomationChanged, useOverview, type Issue } from "./automation";

type State = "active" | "open" | "acknowledged" | "resolved" | "all";

/** /automation/issues — what the agents found, to acknowledge and resolve. */
export function IssuesPage() {
  const t = useT();
  const me = useMe().data;
  const [params, setParams] = useSearchParams();
  const state = (params.get("state") ?? "active") as State;
  const agent = params.get("agent") ?? "";
  const severity = params.get("severity") ?? "";
  const account = params.get("account") ?? "";
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const overview = useOverview();
  const tenants = useQuery({
    queryKey: ["tenants"],
    queryFn: () => call(api.GET("/api/v1/tenants")),
    enabled: !!me?.permissions.includes("tenants.view"),
  });
  const filters = { state, agent, severity, account };
  const q = useQuery({
    queryKey: akeys.issues(filters),
    queryFn: () => call(api.GET("/api/v1/automation/issues", {
      params: { query: { state, agent: agent || undefined, severity: (severity || undefined) as "critical" | undefined, account: account || undefined, limit: 200 } },
    })),
    refetchInterval: 60_000,
  });
  const counts = (q.data?.counts ?? {}) as Record<string, number>;
  const canHandle = !!overview.data?.can_handle;
  const accounts = (tenants.data ?? []).filter((x) => x.depth > 0);

  return (
    <div>
      <PageHeader refresh title={t("automation.issues.title")} subtitle={t("automation.issues.subtitle")}
        actions={<Link to="/automation"><Button variant="secondary">{t("automation.issues.toAgents")}</Button></Link>} />

      {overview.data && overview.data.top_accounts.length > 0 && (
        <div data-tour="issues-accounts" className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">{t("automation.issues.mostAffected")}</span>
          {overview.data.top_accounts.map((a) => (
            <button key={a.id} type="button" onClick={() => set("account", account === a.id ? "" : a.id)}
              className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ring-1", account === a.id ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300")}>
              <Building2 className="size-3.5" />{a.name}
              <span className={cx("rounded-full px-1.5 text-[10px] font-semibold", a.critical ? "bg-red-500 text-white" : "bg-amber-400 text-amber-950")}>{a.open}</span>
            </button>
          ))}
        </div>
      )}

      <div data-tour="issues-list" className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
        <div data-tour="issues-filters" className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
          <Segmented<State> value={state} onChange={(v) => set("state", v === "active" ? "" : v)} size="sm"
            options={[["active", t("automation.issues.active", { count: (counts.open ?? 0) + (counts.acknowledged ?? 0) })], ["open", t("automation.status.open")], ["acknowledged", t("automation.status.acknowledged")], ["resolved", t("automation.status.resolved")], ["all", t("automation.issues.all")]]} />
          <select aria-label={t("automation.issues.anyAgent")} value={agent} onChange={(e) => set("agent", e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
            <option value="">{t("automation.issues.anyAgent")}</option>
            {(overview.data?.agents ?? []).map((a) => <option key={a.key} value={a.key}>{t(`automation.agent.${a.key}.name`)}</option>)}
          </select>
          <select aria-label={t("automation.issues.anySeverity")} value={severity} onChange={(e) => set("severity", e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
            <option value="">{t("automation.issues.anySeverity")}</option>
            {["critical", "warning", "info"].map((s) => <option key={s} value={s}>{t(`automation.severity.${s}`)}</option>)}
          </select>
          {accounts.length > 0 && (
            <select aria-label={t("automation.issues.anyAccount")} value={account} onChange={(e) => set("account", e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
              <option value="">{t("automation.issues.anyAccount")}</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{"  ".repeat(Math.max(0, a.depth - 1))}{a.name}</option>)}
            </select>
          )}
          <span className="ml-auto text-xs text-slate-500">{t("automation.issues.autoNote")}</span>
        </div>
        {q.isPending ? <div className="p-6"><Spinner /></div> : q.error ? <div className="p-4"><Alert>{q.error.message}</Alert></div> : !q.data.items.length ? (
          <div className="p-12 text-center">
            <CheckCheck className="mx-auto mb-2 size-9 text-emerald-400" />
            <p className="text-sm text-slate-500">{t("automation.issues.empty")}</p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">{q.data.items.map((i) => <IssueRow key={i.id} i={i} canHandle={canHandle} />)}</ul>
        )}
      </div>
    </div>
  );
}

function IssueRow({ i, canHandle }: { i: Issue; canHandle: boolean }) {
  const t = useT();
  const f = useFmt();
  const changed = useAutomationChanged();
  const act = useMutation({
    mutationFn: (action: "acknowledge" | "resolve" | "reopen") => call(api.POST("/api/v1/automation/issues/{issue_id}/{action}", { params: { path: { issue_id: i.id, action } }, body: {} })),
    onSuccess: () => void changed(),
  });
  const tn = tone(i.severity);
  const SevIcon = tn.icon;
  const AgentIcon = AGENT_ICON[i.agent_key];
  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-3.5 sm:flex-nowrap">
      <span className={cx("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg", tn.soft)}><SevIcon className="size-4" /></span>
      <div className="min-w-0 flex-1">
        <p className={cx("text-sm font-medium", i.status === "resolved" ? "text-slate-500" : "text-slate-900")}>{issueText(t, i)}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1">{AgentIcon && <AgentIcon className="size-3.5" />}{t(`automation.agent.${i.agent_key}.name`)} · {t(`automation.checks.${i.agent_key}.${i.check_key}.name`)}</span>
          {i.account_name && <span className="inline-flex items-center gap-1"><Building2 className="size-3.5" />{i.account_name}</span>}
          <span>{t("automation.issues.seen", { first: f.ago(i.first_seen_at), count: i.count })}</span>
          {i.status === "acknowledged" && i.acknowledged_by && <span>{t("automation.issues.ackBy", { who: i.acknowledged_by })}</span>}
          {i.status === "resolved" && <span>{i.resolved_by ? t("automation.issues.resolvedBy", { who: i.resolved_by }) : t("automation.issues.resolvedItself")}</span>}
        </p>
        {i.note && <p className="mt-1 text-xs italic text-slate-500">“{i.note}”</p>}
        {act.error && <p className="mt-1 text-xs text-red-600">{act.error.message}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Badge tone={i.status === "open" ? (i.severity === "critical" ? "red" : "amber") : i.status === "acknowledged" ? "blue" : "green"}>{t(`automation.status.${i.status}`)}</Badge>
        {i.link && <Link to={i.link} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("automation.issues.openWhere")} aria-label={t("automation.issues.openWhere")}><ArrowUpRight className="size-4" /></Link>}
        {canHandle && i.status === "open" && <Button variant="secondary" className="px-2.5 py-1 text-xs" busy={act.isPending} onClick={() => act.mutate("acknowledge")}><Eye className="size-3.5" />{t("automation.issues.ack")}</Button>}
        {canHandle && i.status !== "resolved" && <Button variant="secondary" className="px-2.5 py-1 text-xs" busy={act.isPending} onClick={() => act.mutate("resolve")}><Check className="size-3.5" />{t("automation.issues.resolve")}</Button>}
        {canHandle && i.status === "resolved" && <Button variant="secondary" className="px-2.5 py-1 text-xs" busy={act.isPending} onClick={() => act.mutate("reopen")}><RotateCcw className="size-3.5" />{t("automation.issues.reopen")}</Button>}
      </div>
    </li>
  );
}
