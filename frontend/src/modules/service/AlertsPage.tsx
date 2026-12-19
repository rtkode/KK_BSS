import { useMutation } from "@tanstack/react-query";
import { AlertOctagon, AlertTriangle, BellRing, CheckCheck, Eye, Info, MessageSquare, Play, RotateCcw, Ticket } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { Alert, Badge, Button, Spinner, cx, fmtDate } from "@/ui";
import { AccountPicker } from "./parts";
import { ALERT_KINDS, ago, severityTone, useAlerts, useServiceChanged, type AlertRow } from "./service";

/** /service/alerts — customer problems the monitoring agent found. */
export function AlertsPage() {
  const t = useT();
  const me = useMe().data;
  const canAct = !!me?.permissions.includes("service.agent") || !!me?.permissions.includes("service.manage");
  const [tenant, setTenant] = useState("");
  const [status, setStatus] = useState("active");
  const [kind, setKind] = useState("");
  const [severity, setSeverity] = useState("");
  const list = useAlerts({ tenant, status, kind, severity });
  const changed = useServiceChanged();
  const run = useMutation({ mutationFn: () => call(api.POST("/api/v1/service/monitor/run")), onSuccess: () => void changed() });
  const all = useMutation({ mutationFn: () => call(api.POST("/api/v1/service/alerts-resolve-all", { body: { tenant_id: tenant || null } })), onSuccess: () => void changed() });
  const counts = list.data?.counts ?? {};
  const items = list.data?.items ?? [];
  const critical = items.filter((a) => a.severity === "critical" && a.status !== "resolved").length;

  return (
    <div>
      <PageHeader refresh title={t("service.alerts.title")} subtitle={t("service.alerts.subtitle")}
        actions={<>
          <AccountPicker value={tenant} onChange={setTenant} />
          {canAct && <Button variant="secondary" busy={run.isPending} onClick={() => run.mutate()} data-tour="alerts-run"><Play className="size-4" />{t("service.alerts.runNow")}</Button>}
          {canAct && (counts.open ?? 0) + (counts.acknowledged ?? 0) > 0 && <Button variant="secondary" busy={all.isPending} onClick={() => { if (confirm(t("service.alerts.confirmAll"))) all.mutate(); }}><CheckCheck className="size-4" />{t("service.alerts.resolveAll")}</Button>}
        </>} />
      {run.data && <div className="mb-4"><Alert tone="success">{t("service.alerts.ran", { count: run.data.count })}</Alert></div>}

      <div className="mb-4 grid gap-3 sm:grid-cols-3" data-tour="alerts-kpis">
        <Count icon={AlertOctagon} tone="bg-red-50 text-red-600" label={t("service.alerts.critical")} v={critical} />
        <Count icon={BellRing} tone="bg-amber-50 text-amber-600" label={t("service.alerts.open")} v={counts.open ?? 0} />
        <Count icon={Eye} tone="bg-sky-50 text-sky-600" label={t("service.alerts.acknowledged")} v={counts.acknowledged ?? 0} />
      </div>

      <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80" data-tour="alerts-list">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
          <Segmented value={status} onChange={setStatus} size="sm"
            options={[["active", t("service.alerts.active")], ["open", t("service.alerts.open")], ["acknowledged", t("service.alerts.acknowledged")], ["resolved", t("service.alerts.resolved")]]} />
          <select value={severity} onChange={(e) => setSeverity(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
            <option value="">{t("service.alerts.anySeverity")}</option>
            {["critical", "warning", "info"].map((s) => <option key={s} value={s}>{t(`service.severity.${s}`)}</option>)}
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
            <option value="">{t("service.alerts.anyKind")}</option>
            {ALERT_KINDS.map((k) => <option key={k} value={k}>{t(`service.kind.${k}`)}</option>)}
          </select>
          <span className="ml-auto text-xs text-slate-500">{t("service.alerts.autoNote")}</span>
        </div>
        {list.isPending ? <div className="p-6"><Spinner /></div> : list.error ? <div className="p-4"><Alert>{list.error.message}</Alert></div> : !items.length ? (
          <div className="p-12 text-center">
            <CheckCheck className="mx-auto mb-2 size-9 text-emerald-400" />
            <p className="text-sm text-slate-500">{t("service.alerts.empty")}</p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">{items.map((a) => <AlertItem key={a.id} a={a} canAct={canAct} />)}</ul>
        )}
      </div>
    </div>
  );
}

function Count({ icon: Icon, tone, label, v }: { icon: typeof Info; tone: string; label: string; v: number }) {
  return (
    <div className="shadow-card flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4">
      <span className={cx("flex size-10 items-center justify-center rounded-xl", tone)}><Icon className="size-5" /></span>
      <div><p className="font-display text-2xl leading-none tabular-nums text-slate-900">{v}</p><p className="mt-1 text-xs text-slate-500">{label}</p></div>
    </div>
  );
}

function AlertItem({ a, canAct }: { a: AlertRow; canAct: boolean }) {
  const t = useT();
  const changed = useServiceChanged();
  const act = useMutation({
    mutationFn: (action: "acknowledge" | "resolve" | "reopen") => call(api.POST("/api/v1/service/alerts/{alert_id}/{action}", { params: { path: { alert_id: a.id, action } }, body: {} } as never)),
    onSuccess: () => void changed(),
  });
  const Icon = a.severity === "critical" ? AlertOctagon : a.severity === "warning" ? AlertTriangle : Info;
  return (
    <li className={cx("flex items-start gap-4 px-4 py-3", a.status === "resolved" && "opacity-60")}>
      <span className={cx("mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl",
        a.severity === "critical" ? "bg-red-50 text-red-600" : a.severity === "warning" ? "bg-amber-50 text-amber-600" : "bg-sky-50 text-sky-600")}><Icon className="size-4" /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-slate-900">{a.title}</span>
          <Badge tone={severityTone(a.severity)}>{t(`service.severity.${a.severity}`)}</Badge>
          <Badge>{t(`service.kind.${a.kind}`)}</Badge>
          {a.count > 1 && <span className="text-xs font-medium text-slate-500">×{a.count}</span>}
          {a.status !== "open" && <Badge tone={a.status === "resolved" ? "green" : "blue"}>{t(`service.alerts.${a.status}`)}</Badge>}
        </div>
        {a.detail && <p className="mt-0.5 line-clamp-2 text-sm text-slate-600">{a.detail}</p>}
        <p className="mt-1 text-xs text-slate-400">
          {a.bot_name ? `${a.bot_name} · ` : ""}{a.tenant_name} · {t("service.alerts.seen", { first: fmtDate(a.first_seen_at), last: ago(a.last_seen_at) })}
          {a.handled_by ? ` · ${t("service.alerts.handled", { who: a.handled_by })}` : ""}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
        {typeof a.data?.ticket_id === "string" && <Link to={`/service/tickets?t=${a.data.ticket_id}&view=all`} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"><Ticket className="size-3.5" />{t("service.alerts.openTicket")}</Link>}
        {a.conversation_id && <Link to={`/service/inbox?c=${a.conversation_id}`} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"><MessageSquare className="size-3.5" />{t("service.alerts.openChat")}</Link>}
        {canAct && a.status === "open" && <button type="button" onClick={() => act.mutate("acknowledge")} className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50">{t("service.alerts.ack")}</button>}
        {canAct && a.status !== "resolved" && <button type="button" onClick={() => act.mutate("resolve")} className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:brightness-110">{t("service.alerts.resolve")}</button>}
        {canAct && a.status === "resolved" && <button type="button" onClick={() => act.mutate("reopen")} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"><RotateCcw className="size-3" />{t("service.alerts.reopen")}</button>}
      </div>
    </li>
  );
}
