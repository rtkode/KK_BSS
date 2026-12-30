import { useMutation } from "@tanstack/react-query";
import {
  AlertTriangle, BarChart3, CalendarClock, Copy, LayoutTemplate, MailCheck, MailOpen, MousePointerClick, Plus, Search, Send, Undo2, UserMinus, Users,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Columns, Kpi, Panel, useFmt } from "@/modules/dashboard/widgets";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { Alert, Badge, Button, EmptyRow, Spinner, cx, fmtDate } from "@/ui";
import { CAMPAIGN_STATUSES, pct, statusTone, useCampaignAccounts, useCampaigns, useCampaignsChanged, useOverview, type CampaignRow } from "./campaigns";

/** /campaigns — overview of all mail campaigns and the list. */
export function CampaignsPage() {
  const t = useT();
  const fmt = useFmt();
  const nav = useNavigate();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("campaigns.manage");
  const accounts = useCampaignAccounts();
  const [tenant, setTenant] = useState("");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const ov = useOverview(tenant);
  const list = useCampaigns(tenant, status, q);
  const changed = useCampaignsChanged();
  const dup = useMutation({
    mutationFn: (id: string) => call(api.POST("/api/v1/campaigns/{campaign_id}/duplicate", { params: { path: { campaign_id: id } } })),
    onSuccess: (d) => { changed(); nav(`/campaigns/${d.id}`); },
  });
  const tot = ov.data?.totals;

  return (
    <div>
      <PageHeader refresh title={t("campaigns.title")} subtitle={t("campaigns.subtitle")}
        actions={
          <div className="flex flex-wrap gap-2">
            {(accounts.data?.length ?? 0) > 1 && (
              <select value={tenant} onChange={(e) => setTenant(e.target.value)} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" data-tour="campaigns-account">
                <option value="">{t("campaigns.allAccounts")}</option>
                {accounts.data?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            )}
            {canManage && <Button onClick={() => nav("/campaigns/new")} data-tour="campaigns-new"><Plus className="size-4" />{t("campaigns.new")}</Button>}
          </div>
        } />

      {tot && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4" data-tour="campaigns-kpis">
          <Kpi icon={Users} label={t("campaigns.kpi.audience")} value={fmt.num(tot.subscribed)} to="/campaigns/contacts" hue="indigo"
            sub={t("campaigns.kpi.audienceSub", { contacts: fmt.num(tot.contacts), unsub: fmt.num(tot.unsubscribed) })} />
          <Kpi icon={MailCheck} label={t("campaigns.kpi.delivered")} value={fmt.num(tot.mails_sent)} to="/campaigns" hue="emerald"
            sub={t("campaigns.kpi.deliveredSub", { rate: pct(tot.delivery_rate), failed: fmt.num(tot.mails_failed), bounced: fmt.num(tot.mails_bounced) })} />
          <Kpi icon={MailOpen} label={t("campaigns.kpi.openRate")} value={pct(tot.open_rate)} to="/campaigns" hue="sky"
            sub={t("campaigns.kpi.openSub", { opened: fmt.num(tot.opened) })} />
          <Kpi icon={MousePointerClick} label={t("campaigns.kpi.clickRate")} value={pct(tot.click_rate)} to="/campaigns" hue="violet"
            sub={t("campaigns.kpi.clickSub", { clicked: fmt.num(tot.clicked), unsub: fmt.num(tot.unsubscribes) })} />
        </div>
      )}

      {ov.data && (
        <div className="mb-6 grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Panel title={t("campaigns.trend")} icon={BarChart3} note={t("campaigns.last30")}>
            <Columns points={ov.data.days} ariaLabel={t("campaigns.trend")} height={160} label={(p) => fmt.day(String(p.day))}
              series={[{ key: "sent", label: t("campaigns.m.sent"), color: "#6366f1" }, { key: "opened", label: t("campaigns.m.opened"), color: "#0ea5e9" }, { key: "clicked", label: t("campaigns.m.clicked"), color: "#a855f7" }]} />
          </Panel>
          <Panel title={t("campaigns.upcoming")} icon={CalendarClock}>
            {!ov.data.upcoming.length ? <p className="text-sm text-slate-500">{t("campaigns.noUpcoming")}</p> : (
              <ul className="space-y-2">
                {ov.data.upcoming.map((c) => (
                  <li key={c.id}>
                    <Link to={`/campaigns/${c.id}`} className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-slate-50">
                      <span className="flex size-10 shrink-0 flex-col items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                        <span className="text-[10px] font-semibold uppercase leading-none">{c.scheduled_at ? new Date(c.scheduled_at).toLocaleString(undefined, { month: "short" }) : ""}</span>
                        <span className="text-sm font-bold leading-none">{c.scheduled_at ? new Date(c.scheduled_at).getDate() : ""}</span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-800">{c.name}</span>
                        <span className="block truncate text-xs text-slate-500">{fmtDate(c.scheduled_at)}{c.total ? ` · ${t("campaigns.recipientsN", { count: c.total })}` : ""}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {tot && tot.templates_pending > 0 && (
              <Link to="/campaigns/templates" className="mt-4 flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 hover:bg-amber-100">
                <LayoutTemplate className="size-4" />{t("campaigns.templatesPending", { count: tot.templates_pending })}
              </Link>
            )}
          </Panel>
        </div>
      )}

      <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80" data-tour="campaigns-list">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
          <Segmented value={status} onChange={setStatus} size="sm" options={[["", t("campaigns.all")], ...CAMPAIGN_STATUSES.map((s) => [s, t(`campaigns.status.${s}`)] as [string, string])]} />
          <div className="relative ml-auto">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("campaigns.search")} className="w-60 rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm" />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">{t("campaigns.col.campaign")}</th>
                <th className="px-3 py-2">{t("campaigns.col.status")}</th>
                <th className="px-3 py-2 text-right">{t("campaigns.col.recipients")}</th>
                <th className="px-3 py-2">{t("campaigns.col.performance")}</th>
                <th className="px-3 py-2">{t("campaigns.col.when")}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.isPending ? <EmptyRow cols={6}><Spinner /></EmptyRow> : list.error ? <EmptyRow cols={6}><Alert>{list.error.message}</Alert></EmptyRow> : !list.data.length ? (
                <EmptyRow cols={6}>
                  <div className="py-6">
                    <Send className="mx-auto mb-2 size-8 text-slate-300" />
                    <p>{t("campaigns.empty")}</p>
                    {canManage && <Button className="mt-3" onClick={() => nav("/campaigns/new")}><Plus className="size-4" />{t("campaigns.new")}</Button>}
                  </div>
                </EmptyRow>
              ) : list.data.map((c) => (
                <tr key={c.id} className="cursor-pointer hover:bg-slate-50" onClick={() => nav(`/campaigns/${c.id}`)}>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{c.name}</div>
                    <div className="max-w-md truncate text-xs text-slate-500">{c.subject || "—"}{(accounts.data?.length ?? 0) > 1 ? ` · ${c.tenant_name}` : ""}</div>
                  </td>
                  <td className="px-3 py-3">
                    <Badge tone={statusTone(c.status)}>{t(`campaigns.status.${c.status}`)}</Badge>
                    {c.status === "sending" && c.total > 0 && <Progress c={c} />}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">{c.total ? fmt.num(c.total) : "—"}</td>
                  <td className="px-3 py-3">
                    {c.sent > 0 ? (
                      <div className="flex gap-4 text-xs">
                        <Stat icon={MailOpen} v={pct(c.open_rate)} label={t("campaigns.m.opened")} />
                        <Stat icon={MousePointerClick} v={pct(c.click_rate)} label={t("campaigns.m.clicked")} />
                        {c.failed > 0 && <Stat icon={AlertTriangle} v={fmt.num(c.failed)} label={t("campaigns.m.failed")} bad />}
                        {c.bounced > 0 && <Stat icon={Undo2} v={fmt.num(c.bounced)} label={t("campaigns.m.bounced")} bad />}
                        {c.unsubscribed > 0 && <Stat icon={UserMinus} v={fmt.num(c.unsubscribed)} label={t("campaigns.m.unsubscribed")} />}
                      </div>
                    ) : <span className="text-xs text-slate-400">—</span>}
                  </td>
                  <td className="px-3 py-3 text-xs text-slate-500">
                    {c.status === "scheduled" ? t("campaigns.when.scheduled", { at: fmtDate(c.scheduled_at) })
                      : c.finished_at ? t("campaigns.when.sent", { at: fmtDate(c.finished_at) })
                      : c.started_at ? t("campaigns.when.started", { at: fmtDate(c.started_at) })
                      : t("campaigns.when.created", { at: fmtDate(c.created_at) })}
                  </td>
                  <td className="px-3 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                    {canManage && <button title={t("campaigns.duplicate")} onClick={() => dup.mutate(c.id)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Copy className="size-4" /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function Stat({ icon: Icon, v, label, bad }: { icon: typeof MailOpen; v: string; label: string; bad?: boolean }) {
  return (
    <span title={label} className={cx("inline-flex items-center gap-1 tabular-nums", bad ? "text-red-600" : "text-slate-700")}>
      <Icon className={cx("size-3.5", bad ? "text-red-400" : "text-slate-400")} />{v}
    </span>
  );
}

function Progress({ c }: { c: CampaignRow }) {
  const done = c.sent + c.failed + c.bounced + c.skipped;
  return (
    <div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-slate-100">
      <div className="h-full rounded-full bg-gradient-to-r from-sky-500 to-indigo-500 transition-all" style={{ width: `${(100 * done) / Math.max(1, c.total)}%` }} />
    </div>
  );
}
