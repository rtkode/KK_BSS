import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, IdCard, MapPin, Mail, RotateCcw, Search, ShieldCheck, Smartphone, Users } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, EmptyRow, Spinner, cx, fmtDate } from "@/ui";
import {
  KYC_STATUSES, SERVICE_STATUSES, fmtData, fmtDay, statusTone, useCustomerAccounts, useCustomers, useCustomersChanged, useDataSettings,
  useServices, type DataSettings, type DataSettingsOut, type FieldMode, type Service,
} from "./customers";

type Tab = "customers" | "services" | "settings";

/** /customers: a shop's customers, their eSIMs and services, and what the shop asks them. */
export function CustomersPage() {
  const t = useT();
  const me = useMe().data;
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "customers";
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
  const canSettings = !!me?.permissions.includes("customers.settings");
  return (
    <div>
      <PageHeader title={t("customers.title")} subtitle={t("customers.subtitle")} />
      {accounts.error && <Alert>{accounts.error.message}</Alert>}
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
          {(["customers", "services", "settings"] as Tab[]).map((k) => (
            <button key={k} onClick={() => set("tab", k === "customers" ? "" : k)}
              className={cx("rounded-lg px-3 py-1.5 font-medium", tab === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`customers.tabs.${k}`)}
            </button>
          ))}
        </div>
        {rows.length > 1 && (
          <select value={tenant} onChange={(e) => set("account", e.target.value)}
            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand">
            {tab !== "settings" && <option value="">{t("customers.allAccounts")}</option>}
            {rows.map((a) => <option key={a.id} value={a.id}>{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</option>)}
          </select>
        )}
      </div>
      {tab === "customers" && <CustomersTab tenant={tenant} kyc={params.get("kyc") ?? ""} setKyc={(v) => set("kyc", v)} />}
      {tab === "services" && <ServicesTab tenant={tenant} status={params.get("status") ?? ""} setStatus={(v) => set("status", v)} />}
      {tab === "settings" && <SettingsTab tenant={tenant || (rows.find((a) => a.own)?.id ?? "")} canEdit={canSettings} />}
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
                    <Link to={`/customers/${c.id}`} className="font-medium text-slate-900 hover:text-brand">{c.name}</Link>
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
                      <Link to={`/customers/${s.customer_id}`} className="font-medium text-slate-900 hover:text-brand">{s.customer_name}</Link>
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
                    <div>{t("customers.dataOf", { used: s.data_used_mb == null ? "—" : fmtData(s.data_used_mb), total: fmtData(s.data_mb) })}</div>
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

// ---------------------------------------------------------------- data settings

const FIELD_MODES: FieldMode[] = ["required", "optional", "hidden"];
const editable = (s: DataSettingsOut): DataSettings => ({
  fields: s.fields, titles: s.titles, allowed_countries: s.allowed_countries, check_location: s.check_location,
  check_address: s.check_address, unknown_location: s.unknown_location, blocked_message: s.blocked_message,
  kyc_data: s.kyc_data, kyc_full: s.kyc_full, kyc_documents: s.kyc_documents, kyc_hold: s.kyc_hold,
  require_terms: s.require_terms, terms_url: s.terms_url, ask_marketing: s.ask_marketing, send_how_to: s.send_how_to,
});

/** Where the shops get a visitor's country (set once by the platform for every shop), and the
 *  country they see for the person looking now, so a location check can be tested. */
function LocationSource({ block }: { block: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["customers", "location"], queryFn: () => call(api.GET("/api/v1/customers/settings/location")) });
  const [mode, setMode] = useState<"auto" | "ip" | "cdn">("auto");
  const [headers, setHeaders] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (q.data) { setMode(q.data.mode); setHeaders(q.data.headers.join(", ")); }
  }, [q.data]);
  const done = (d: unknown, text: string) => { qc.setQueryData(["customers", "location"], d); setNote({ ok: true, text }); };
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/customers/settings/location", { body: { mode, headers: headers.split(",").map((h) => h.trim()).filter(Boolean) } })),
    onSuccess: (d) => done(d, t("customers.geo.saved")),
    onError: (e) => setNote({ ok: false, text: e.message }),
  });
  const refresh = useMutation({
    mutationFn: () => call(api.POST("/api/v1/customers/settings/location/database")),
    onSuccess: (d) => done(d, t("customers.geo.dbUpdated")),
    onError: (e) => setNote({ ok: false, text: e.message }),
  });
  if (!q.data) return null;
  const d = q.data;
  const ro = !d.can_edit;
  const dirty = mode !== d.mode || headers !== d.headers.join(", ");
  return (
    <div className="ml-7 space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-sm">
      <div className="font-medium text-slate-800">{t("customers.geo.title")}</div>
      <div className="space-y-1.5">
        {(["ip", "cdn", "auto"] as const).map((m) => (
          <label key={m} className={cx("flex items-start gap-2", ro && "opacity-80")}>
            <input type="radio" name="geo-mode" className="mt-1" disabled={ro} checked={mode === m} onChange={() => setMode(m)} />
            <span><span className="font-medium text-slate-700">{t(`customers.geo.mode_${m}`)}</span>
              <span className="block text-xs text-slate-500">{t(`customers.geo.mode_${m}Hint`)}</span></span>
          </label>
        ))}
      </div>
      {mode !== "ip" && (
        <label className="block text-xs font-medium text-slate-600">{t("customers.geo.headers")}
          <input disabled={ro} value={headers} onChange={(e) => setHeaders(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-xs font-normal" />
        </label>
      )}
      {mode !== "cdn" && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          {d.database_ready
            ? t("customers.geo.dbReady", { date: d.database_updated_at ? fmtDate(d.database_updated_at) : "" })
            : <span className="text-amber-700">{t("customers.geo.dbMissing")}</span>}
          {d.can_edit && <Button variant="secondary" className="!px-2 !py-1 text-xs" busy={refresh.isPending} onClick={() => refresh.mutate()}>{t("customers.geo.dbUpdate")}</Button>}
        </div>
      )}
      {d.can_edit && dirty && <Button className="text-xs" busy={save.isPending} onClick={() => save.mutate()}>{t("customers.geo.save")}</Button>}
      {ro && <p className="text-xs text-slate-500">{t("customers.geo.platformOnly")}</p>}
      {note && <p className={cx("text-xs", note.ok ? "text-emerald-700" : "text-red-700")}>{note.text}</p>}
      <div className="border-t border-slate-200 pt-2 text-xs">
        {d.country ? (
          <p className="flex items-center gap-1.5 text-slate-600"><MapPin className="size-3.5" />
            {t("customers.set.whereSeen", { country: d.country, source: d.source === "ip" ? t("customers.geo.fromIp") : (d.source ?? "") })}</p>
        ) : (
          <p className={block ? "text-amber-800" : "text-slate-600"}>
            {t(d.mode === "ip" ? "customers.geo.unknownIp" : "customers.set.whereUnknown", { headers: d.headers.join(", ") })}{block ? ` ${t("customers.set.whereUnknownBlocked")}` : ""}
          </p>
        )}
        {d.test_country && <p className="mt-1 text-amber-700">{t("customers.geo.testCountry", { country: d.test_country })}</p>}
      </div>
    </div>
  );
}

function SettingsTab({ tenant, canEdit }: { tenant: string; canEdit: boolean }) {
  const t = useT();
  const q = useDataSettings(tenant);
  const changed = useCustomersChanged();
  const [form, setForm] = useState<DataSettings | null>(null);
  const [countries, setCountries] = useState("");
  const [titles, setTitles] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (q.data) {
      setForm(editable(q.data));
      setCountries((q.data.allowed_countries ?? []).join(", "));
      setTitles((q.data.titles ?? []).join(", "));
    }
  }, [q.data]);
  const save = useMutation({
    mutationFn: (body: DataSettings) => call(api.PUT("/api/v1/customers/settings", { params: { query: { tenant_id: tenant } }, body })),
    onSuccess: () => { setSaved(true); changed(); },
  });
  const reset = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/customers/settings", { params: { query: { tenant_id: tenant } } })),
    onSuccess: () => changed(),
  });
  if (q.isPending || !form) return q.error ? <Alert>{q.error.message}</Alert> : <Spinner />;
  const s = q.data!;
  const ro = !canEdit;
  const patch = (p: Partial<DataSettings>) => { setForm({ ...form, ...p }); setSaved(false); };
  const setMode = (key: string, svc: "data" | "full", m: FieldMode) => patch({ fields: { ...form.fields, [key]: { ...form.fields[key]!, [svc]: m } } });
  const toggleDoc = (d: string, on: boolean) => {
    const docs = new Set(form.kyc_documents ?? []);
    if (on) docs.add(d as never); else docs.delete(d as never);
    patch({ kyc_documents: [...docs] as DataSettings["kyc_documents"] });
  };
  const submit = () => save.mutate({
    ...form,
    allowed_countries: countries.split(/[\s,;]+/).map((c) => c.trim().toUpperCase()).filter(Boolean),
    titles: titles.split(",").map((x) => x.trim()).filter(Boolean),
  });
  return (
    <div className="space-y-5">
      <Alert tone="info">
        {s.source === "own" ? t("customers.set.own", { name: s.tenant_name }) : s.source === "inherited" ? t("customers.set.inherited", { name: s.source_name ?? "" }) : t("customers.set.default")}
        {s.updated_by && s.source === "own" && <> {t("customers.set.updated", { by: s.updated_by, at: fmtDate(s.updated_at) })}</>}
      </Alert>

      <Card title={t("customers.set.fieldsTitle")}>
        <p className="mb-3 text-sm text-slate-600">{t("customers.set.fieldsHint")}</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="py-2 pr-4">{t("customers.set.detail")}</th><th className="py-2 pr-4">{t("customers.set.data")}</th><th className="py-2">{t("customers.set.full")}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr><td className="py-2 pr-4 font-medium text-slate-800">{t("customers.field.email")}</td><td className="py-2 pr-4 text-slate-500">{t("customers.mode.always")}</td><td className="py-2 text-slate-500">{t("customers.mode.always")}</td></tr>
              {s.field_keys.map((k) => (
                <tr key={k}>
                  <td className="py-2 pr-4 font-medium text-slate-800">{t(`customers.field.${k}`)}</td>
                  {(["data", "full"] as const).map((svc) => (
                    <td key={svc} className="py-1.5 pr-4">
                      <select disabled={ro} value={form.fields[k]?.[svc] ?? "hidden"} onChange={(e) => setMode(k, svc, e.target.value as FieldMode)}
                        className={cx("rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm", form.fields[k]?.[svc] === "required" && "border-brand/50 font-medium text-brand-ink")}>
                        {FIELD_MODES.map((m) => <option key={m} value={m}>{t(`customers.mode.${m}`)}</option>)}
                      </select>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <label className="mt-4 block text-sm font-medium text-slate-700">{t("customers.set.titles")}
          <input disabled={ro} value={titles} onChange={(e) => { setTitles(e.target.value); setSaved(false); }} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal" />
        </label>
      </Card>

      <Card title={t("customers.set.locationTitle")}>
        <div className="flex items-start gap-2 text-sm text-slate-600"><MapPin className="mt-0.5 size-4 shrink-0 text-slate-400" />{t("customers.set.locationHint")}</div>
        <div className="mt-3 space-y-3">
          <label className="block text-sm font-medium text-slate-700">{t("customers.set.countries")}
            <input disabled={ro} value={countries} placeholder="IN, GB, AE" onChange={(e) => { setCountries(e.target.value); setSaved(false); }}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm font-normal uppercase" />
            <span className="mt-1 block text-xs font-normal text-slate-500">{t("customers.set.countriesHint")}</span>
          </label>
          <Check disabled={ro} label={t("customers.set.checkLocation")} hint={t("customers.set.checkLocationHint")} checked={form.check_location ?? false} onChange={(v) => patch({ check_location: v })} />
          {form.check_location && (
            <label className="ml-7 block text-sm text-slate-700">{t("customers.set.unknown")}
              <select disabled={ro} value={form.unknown_location} onChange={(e) => patch({ unknown_location: e.target.value as "allow" })} className="ml-2 rounded-lg border border-slate-300 px-2 py-1 text-sm">
                <option value="allow">{t("customers.set.unknownAllow")}</option>
                <option value="block">{t("customers.set.unknownBlock")}</option>
              </select>
            </label>
          )}
          <LocationSource block={!!form.check_location && form.unknown_location === "block"} />
          <Check disabled={ro} label={t("customers.set.checkAddress")} hint={t("customers.set.checkAddressHint")} checked={form.check_address ?? false} onChange={(v) => patch({ check_address: v })} />
          <label className="block text-sm font-medium text-slate-700">{t("customers.set.blockedMessage")}
            <input disabled={ro} value={form.blocked_message ?? ""} placeholder={t("customers.set.blockedPlaceholder")} onChange={(e) => patch({ blocked_message: e.target.value || null })}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal" />
          </label>
        </div>
      </Card>

      <Card title={t("customers.set.kycTitle")}>
        <div className="flex items-start gap-2 text-sm text-slate-600"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-slate-400" />{t("customers.set.kycHint")}</div>
        <div className="mt-3 space-y-3">
          <Check disabled={ro} label={t("customers.set.kycData")} checked={form.kyc_data ?? false} onChange={(v) => patch({ kyc_data: v })} />
          <Check disabled={ro} label={t("customers.set.kycFull")} checked={form.kyc_full ?? false} onChange={(v) => patch({ kyc_full: v })} />
          {(form.kyc_data || form.kyc_full) && (
            <div className="ml-7 space-y-3">
              <div className="text-sm font-medium text-slate-700">{t("customers.set.documents")}</div>
              <div className="flex flex-wrap gap-4">
                {s.documents.map((d) => <Check key={d} disabled={ro} label={t(`customers.doc.${d}`)} checked={(form.kyc_documents ?? []).includes(d as never)} onChange={(v) => toggleDoc(d, v)} />)}
              </div>
              <Check disabled={ro} label={t("customers.set.kycHold")} hint={t("customers.set.kycHoldHint")} checked={form.kyc_hold ?? true} onChange={(v) => patch({ kyc_hold: v })} />
            </div>
          )}
        </div>
      </Card>

      <Card title={t("customers.set.consentTitle")}>
        <div className="space-y-3">
          <Check disabled={ro} label={t("customers.set.terms")} checked={form.require_terms ?? false} onChange={(v) => patch({ require_terms: v })} />
          {form.require_terms && (
            <input disabled={ro} value={form.terms_url ?? ""} placeholder="https://yourshop.com/terms" onChange={(e) => patch({ terms_url: e.target.value || null })}
              className="ml-7 w-[calc(100%-1.75rem)] rounded-xl border border-slate-300 px-3 py-2 text-sm" />
          )}
          <Check disabled={ro} label={t("customers.set.marketing")} checked={form.ask_marketing ?? false} onChange={(v) => patch({ ask_marketing: v })} />
        </div>
      </Card>

      <Card title={t("customers.set.emailsTitle")}>
        <p className="mb-3 text-sm text-slate-600">{t("customers.set.emailsHint")}</p>
        <ul className="mb-3 list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>{t("customers.set.emailOrder")}</li>
          <li>{t("customers.set.emailEsim")}</li>
          <li>{t("customers.set.emailKyc")}</li>
        </ul>
        <Check disabled={ro} label={t("customers.set.howTo")} hint={t("customers.set.howToHint")} checked={form.send_how_to ?? true} onChange={(v) => patch({ send_how_to: v })} />
        <Link to="/settings/mail" className="mt-3 inline-block text-sm font-medium text-brand hover:underline">{t("customers.set.editEmails")}</Link>
      </Card>

      {save.error && <Alert>{save.error.message}</Alert>}
      {saved && <Alert tone="success">{t("customers.set.saved")}</Alert>}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button busy={save.isPending} onClick={submit}>{s.source === "own" ? t("customers.set.save") : t("customers.set.saveOwn")}</Button>
          {s.source === "own" && (
            <Button variant="secondary" busy={reset.isPending} onClick={() => window.confirm(t("customers.set.resetConfirm")) && reset.mutate()}>
              <RotateCcw className="size-4" />{t("customers.set.reset")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
