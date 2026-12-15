import { useMutation } from "@tanstack/react-query";
import { useAccountLinks } from "@/modules/network/scope";
import { CircleAlert, IdCard, Mail, Search, Smartphone, Users } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Check, EmptyRow, Spinner, cx, fmtDate } from "@/ui";
import {
  KYC_STATUSES, SERVICE_STATUSES, fmtData, fmtDay, statusTone, useCustomerAccounts, useCustomers, useCustomersChanged,
  useServices, type Service,
} from "./customers";

type Tab = "customers" | "services";

/** /customers: a shop's customers, their eSIMs and services, and what the shop asks them. */
export function CustomersPage() {
  const t = useT();
  const me = useMe().data;
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "services" ? "services" : "customers";
  // Data settings moved to each shop in Storefronts; an old link to the tab says where.
  const movedSettings = params.get("tab") === "settings";
  const accounts = useCustomerAccounts();
  const rows = accounts.data ?? [];
  const tenant = params.get("account") ?? "";
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const waiting = rows.reduce((n, a) => n + (tenant && a.id !== tenant ? 0 : a.kyc_waiting), 0);
  const stock = rows.reduce((n, a) => n + (tenant && a.id !== tenant ? 0 : a.awaiting_stock), 0);
  const total = rows.reduce((n, a) => n + (tenant && a.id !== tenant ? 0 : a.customers), 0);
  const active = rows.reduce((n, a) => n + (tenant && a.id !== tenant ? 0 : a.active_services), 0);
  const canShops = !!me?.permissions.includes("storefront.view");
  return (
    <div>
      <PageHeader refresh title={t("customers.title")} subtitle={t("customers.subtitle")} />
      {accounts.error && <Alert>{accounts.error.message}</Alert>}
      {movedSettings && (
        <Alert tone="info">
          {t("customers.settingsMoved")}{" "}
          {canShops && <Link to={tenant ? `/storefronts/${tenant}?section=customer-data` : "/storefronts"} className="font-medium text-brand hover:underline">{t("customers.settingsMovedLink")}</Link>}
        </Alert>
      )}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={<Users className="size-4" />} label={t("customers.kpi.customers")} value={total} />
        <Kpi icon={<Smartphone className="size-4" />} label={t("customers.kpi.active")} value={active} />
        <Kpi icon={<IdCard className="size-4" />} label={t("customers.kpi.kyc")} value={waiting} warn={waiting > 0}
          onClick={() => { set("tab", "customers"); set("kyc", "submitted"); }} />
        <Kpi icon={<CircleAlert className="size-4" />} label={t("customers.kpi.stock")} value={stock} warn={stock > 0}
          onClick={() => { set("tab", "services"); set("status", "awaiting_stock"); }} />
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex rounded-xl bg-slate-100 p-1 text-sm">
          {(["customers", "services"] as Tab[]).map((k) => (
            <button key={k} onClick={() => set("tab", k === "customers" ? "" : k)}
              className={cx("rounded-lg px-3 py-1.5 font-medium", tab === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`customers.tabs.${k}`)}
            </button>
          ))}
        </div>
        {rows.length > 1 && (
          <select value={tenant} onChange={(e) => set("account", e.target.value)}
            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand">
            <option value="">{t("customers.allAccounts")}</option>
            {rows.map((a) => <option key={a.id} value={a.id}>{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</option>)}
          </select>
        )}
        {canShops && (
          <Link to={tenant ? `/storefronts/${tenant}?section=customer-data` : "/storefronts"} className="ml-auto text-sm font-medium text-brand hover:underline">
            {t("customers.dataSettingsLink")}
          </Link>
        )}
      </div>
      {tab === "customers" && <CustomersTab tenant={tenant} kyc={params.get("kyc") ?? ""} setKyc={(v) => set("kyc", v)} />}
      {tab === "services" && <ServicesTab tenant={tenant} status={params.get("status") ?? ""} setStatus={(v) => set("status", v)} />}
    </div>
  );
}

/** One account's customers and services, for its partner page (no account picker; the
 * list's own filters stay on the page instead of the address). */
export function AccountCustomers({ tenantId }: { tenantId: string }) {
  const t = useT();
  const me = useMe().data;
  const accounts = useCustomerAccounts();
  const a = accounts.data?.find((x) => x.id === tenantId);
  const [tab, setTab] = useState<Tab>("customers");
  const [params] = useSearchParams();
  const links = useAccountLinks();
  const [kyc, setKyc] = useState(() => params.get("kyc") ?? "");
  const [status, setStatus] = useState("");
  const canShops = !!me?.permissions.includes("storefront.view");
  return (
    <div>
      {accounts.error && <Alert>{accounts.error.message}</Alert>}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={<Users className="size-4" />} label={t("customers.kpi.customers")} value={a?.customers ?? 0} />
        <Kpi icon={<Smartphone className="size-4" />} label={t("customers.kpi.active")} value={a?.active_services ?? 0} />
        <Kpi icon={<IdCard className="size-4" />} label={t("customers.kpi.kyc")} value={a?.kyc_waiting ?? 0} warn={(a?.kyc_waiting ?? 0) > 0}
          onClick={() => { setTab("customers"); setKyc("submitted"); }} />
        <Kpi icon={<CircleAlert className="size-4" />} label={t("customers.kpi.stock")} value={a?.awaiting_stock ?? 0} warn={(a?.awaiting_stock ?? 0) > 0}
          onClick={() => { setTab("services"); setStatus("awaiting_stock"); }} />
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex rounded-xl bg-slate-100 p-1 text-sm">
          {(["customers", "services"] as Tab[]).map((k) => (
            <button key={k} onClick={() => setTab(k)}
              className={cx("rounded-lg px-3 py-1.5 font-medium", tab === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`customers.tabs.${k}`)}
            </button>
          ))}
        </div>
        {canShops && (
          <Link to={links.storefront(tenantId, "customer-data")} className="ml-auto text-sm font-medium text-brand hover:underline">
            {t("customers.dataSettingsLink")}
          </Link>
        )}
      </div>
      {tab === "customers" && <CustomersTab tenant={tenantId} kyc={kyc} setKyc={setKyc} />}
      {tab === "services" && <ServicesTab tenant={tenantId} status={status} setStatus={setStatus} />}
    </div>
  );
}

function Kpi({ icon, label, value, warn, onClick }: { icon: ReactNode; label: string; value: number; warn?: boolean; onClick?: () => void }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag onClick={onClick} className={cx("rounded-2xl bg-white p-4 text-left ring-1", warn ? "ring-amber-300" : "ring-slate-200/80", onClick && "hover:shadow-md")}>
      <div className={cx("flex items-center gap-2 text-xs font-medium", warn ? "text-amber-700" : "text-slate-500")}>{icon}{label}</div>
      <div className="mt-1 text-2xl font-semibold text-slate-900">{value}</div>
    </Tag>
  );
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        className="w-72 rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
    </div>
  );
}

function useDebounced(v: string) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const h = window.setTimeout(() => setD(v), 300);
    return () => window.clearTimeout(h);
  }, [v]);
  return d;
}

// ---------------------------------------------------------------- customers

function CustomersTab({ tenant, kyc, setKyc }: { tenant: string; kyc: string; setKyc: (v: string) => void }) {
  const t = useT();
  const links = useAccountLinks();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const list = useCustomers(tenant, dq, kyc, page);
  const d = list.data;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder={t("customers.search")} />
        <select value={kyc} onChange={(e) => { setKyc(e.target.value); setPage(1); }} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
          <option value="">{t("customers.kycAll")}</option>
          {KYC_STATUSES.map((k) => <option key={k} value={k}>{t(`customers.kyc.${k}`)}</option>)}
        </select>
        {d && <span className="text-sm text-slate-500">{t("customers.count", { count: d.total })}</span>}
      </div>
      <div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200/80">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2.5">{t("customers.col.customer")}</th>
              <th className="px-4 py-2.5">{t("customers.col.account")}</th>
              <th className="px-4 py-2.5">{t("customers.col.country")}</th>
              <th className="px-4 py-2.5">{t("customers.col.kyc")}</th>
              <th className="px-4 py-2.5">{t("customers.col.services")}</th>
              <th className="px-4 py-2.5">{t("customers.col.lastOrder")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.isPending ? <EmptyRow cols={6}><Spinner /></EmptyRow> : list.error ? <EmptyRow cols={6}>{list.error.message}</EmptyRow>
              : d!.items.length === 0 ? <EmptyRow cols={6}>{t("customers.empty")}</EmptyRow>
              : d!.items.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <Link to={links.customer(c.id)} className="font-medium text-slate-900 hover:text-brand">{c.name}</Link>
                    <div className="text-xs text-slate-500">{c.email}{c.status === "blocked" && <> · <span className="text-red-600">{t("customers.blocked")}</span></>}</div>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{c.tenant_name}</td>
                  <td className="px-4 py-2.5 text-slate-600">{c.country ?? "—"}</td>
                  <td className="px-4 py-2.5"><Badge tone={statusTone(c.kyc_status)}>{t(`customers.kyc.${c.kyc_status}`)}</Badge></td>
                  <td className="px-4 py-2.5 text-slate-600">{t("customers.servicesCount", { active: c.active_services, count: c.services })}</td>
                  <td className="px-4 py-2.5 text-slate-600">{fmtDate(c.last_order_at)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {d && d.total > 50 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("customers.prev")}</Button>
          <span className="text-slate-500">{page} / {Math.ceil(d.total / 50)}</span>
          <Button variant="secondary" disabled={page * 50 >= d.total} onClick={() => setPage(page + 1)}>{t("customers.next")}</Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- services

function ServicesTab({ tenant, status, setStatus }: { tenant: string; status: string; setStatus: (v: string) => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [expiring, setExpiring] = useState(false);
  const list = useServices(tenant, status, useDebounced(q), expiring);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox value={q} onChange={setQ} placeholder={t("customers.searchServices")} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
          <option value="">{t("customers.statusAll")}</option>
          {SERVICE_STATUSES.map((s) => <option key={s} value={s}>{t(`customers.status.${s}`)}</option>)}
        </select>
        <Check label={t("customers.expiringSoon")} checked={expiring} onChange={setExpiring} />
      </div>
      <ServiceTable rows={list.data} loading={list.isPending} error={list.error?.message} showCustomer />
    </div>
  );
}

export function ServiceTable({ rows, loading, error, showCustomer }: { rows?: Service[]; loading?: boolean; error?: string; showCustomer?: boolean }) {
  const t = useT();
  const links = useAccountLinks();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("customers.manage");
  const changed = useCustomersChanged();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const act = useMutation({
    mutationFn: ({ s, action, status }: { s: Service; action: "issue" | "resend" | "status"; status?: string }) => {
      const path = { params: { path: { service_id: s.id } } };
      if (action === "issue") return call(api.POST("/api/v1/customers/services/{service_id}/issue", path));
      if (action === "resend") return call(api.POST("/api/v1/customers/services/{service_id}/resend", path));
      return call(api.POST("/api/v1/customers/services/{service_id}/status", { ...path, body: { status: status as "active" } }));
    },
    onSuccess: (r) => { setNote({ ok: r.ok, text: r.message }); changed(); },
    onError: (e) => setNote({ ok: false, text: e.message }),
  });
  const cols = showCustomer ? 7 : 6;
  return (
    <div className="space-y-2">
      {note && <Alert tone={note.ok ? "success" : "error"}>{note.text}</Alert>}
      <div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200/80">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              {showCustomer && <th className="px-4 py-2.5">{t("customers.col.customer")}</th>}
              <th className="px-4 py-2.5">{t("customers.col.plan")}</th>
              <th className="px-4 py-2.5">{t("customers.col.esim")}</th>
              <th className="px-4 py-2.5">{t("customers.col.status")}</th>
              <th className="px-4 py-2.5">{t("customers.col.usage")}</th>
              <th className="px-4 py-2.5">{t("customers.col.validity")}</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? <EmptyRow cols={cols}><Spinner /></EmptyRow> : error ? <EmptyRow cols={cols}>{error}</EmptyRow>
              : !rows?.length ? <EmptyRow cols={cols}>{t("customers.noServices")}</EmptyRow>
              : rows.map((s) => (
                <tr key={s.id} className="align-top hover:bg-slate-50">
                  {showCustomer && (
                    <td className="px-4 py-2.5">
                      <Link to={links.customer(s.customer_id)} className="font-medium text-slate-900 hover:text-brand">{s.customer_name}</Link>
                      <div className="text-xs text-slate-500">{s.tenant_name}</div>
                    </td>
                  )}
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-800">{s.plan_name}</div>
                    <div className="text-xs text-slate-500">
                      {s.service === "full" ? t("customers.full", { min: s.voice_minutes ?? 0, sms: s.sms_count ?? 0 }) : t("customers.dataOnly")}
                      {" · "}{t(`customers.billing.${s.billing_type}`)}{s.order_number && <> · {s.order_number}</>}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    {s.sim_id ? <Link to={`/inventory/sims/${s.sim_id}`} className="font-mono text-xs text-slate-700 hover:text-brand">{s.iccid}</Link> : <span className="text-xs text-slate-400">{t("customers.notIssued")}</span>}
                    {s.msisdn && <div className="text-xs text-slate-500">{s.msisdn}</div>}
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge tone={statusTone(s.status)}>{t(`customers.status.${s.status}`)}</Badge>
                    {s.status_note && <div className="mt-1 max-w-56 text-xs text-slate-500">{s.status_note}</div>}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">
                    <div>{t("customers.dataOf", { used: s.data_used_mb == null ? "—" : fmtData(s.data_used_mb), total: s.data_unlimited ? t("catalogues.unlimited") : fmtData(s.data_mb) })}</div>
                    {s.usage_updated_at ? <div className="text-slate-400">{fmtDate(s.usage_updated_at)}</div> : <div className="text-slate-400">{t("customers.noUsage")}</div>}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">
                    <div>{t("customers.days", { count: s.validity_days ?? 0 })}</div>
                    {s.expires_at ? <div>{t("customers.until", { date: fmtDay(s.expires_at), count: s.days_left ?? 0 })}</div>
                      : s.status === "ready" ? <div className="text-slate-400">{t("customers.startsOnUse")}</div> : null}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {canManage && (
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {s.status === "awaiting_stock" && <Button busy={act.isPending} onClick={() => act.mutate({ s, action: "issue" })}>{t("customers.issue")}</Button>}
                        {s.sim_id && ["ready", "active", "suspended"].includes(s.status) && (
                          <Button variant="secondary" busy={act.isPending} onClick={() => act.mutate({ s, action: "resend" })}><Mail className="size-3.5" />{t("customers.resend")}</Button>
                        )}
                        {s.moves.length > 0 && (
                          <select value="" onChange={(e) => { if (e.target.value && window.confirm(t("customers.confirmStatus", { status: t(`customers.status.${e.target.value}`) }))) act.mutate({ s, action: "status", status: e.target.value }); }}
                            className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
                            <option value="">{t("customers.change")}</option>
                            {s.moves.map((m) => <option key={m} value={m}>{t(`customers.move.${m}`)}</option>)}
                          </select>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
